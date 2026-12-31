import type { PlexMetadata } from '@server/api/plexapi';
import ReadarrAPI from '@server/api/servarr/readarr';
import RadarrAPI from '@server/api/servarr/radarr';
import SonarrAPI from '@server/api/servarr/sonarr';
import { MediaType } from '@server/constants/media';
import { getRepository } from '@server/datasource';
import Media from '@server/entity/Media';
import { getSettings } from '@server/lib/settings';
import logger from '@server/logger';
import { Router } from 'express';
import { getAdminPlex, plexImageHandler } from './activity';

const feedRoutes = Router();

export interface FeedEvent {
  kind: 'watched' | 'added' | 'upgraded';
  mediaType: string;
  title: string;
  subtitle?: string;
  user?: string;
  at: number;
  thumb?: string;
  /** Plex rating keys used to enrich the event lazily (never sent to clients) */
  itemKey?: string;
  showKey?: string;
  // Enriched, notification-style fields (filled in per page)
  season?: number;
  episode?: number;
  /** All episode numbers when several episodes were grouped into one event */
  episodes?: number[];
  year?: number;
  quality?: string;
  previousQuality?: string;
  runtime?: number;
  imdbId?: string;
  rating?: number;
  genres?: string[];
  art?: string;
}

// The merged feed is rebuilt at most once a minute and paginated from
// memory — deep enough for a long scroll without hammering Plex
let cachedFeed: FeedEvent[] = [];
let cachedFeedAt = 0;
let building: Promise<void> | null = null;
const FEED_CACHE_TTL = 60_000;
const HISTORY_DEPTH = 1000;
const ARRIVALS_DAYS = 120;
const DEFAULT_FEED_DAYS = 1;

// Item metadata rarely changes, so cache it for a long time keyed by ratingKey
const metadataCache = new Map<string, Promise<PlexMetadata | null>>();
const METADATA_CACHE_MAX = 5000;

// An import counts as an upgrade when the previous file was deleted for
// that reason shortly before it
const UPGRADE_WINDOW_MS = 30 * 60_000;

interface Deletion {
  at: number;
  quality?: string;
}

// Returns the deletion that this import replaced, if any
const matchUpgrade = (
  importedAt: number,
  deletions: Deletion[] | undefined
): Deletion | undefined =>
  deletions?.find(
    ({ at }) => at <= importedAt + 60_000 && importedAt - at < UPGRADE_WINDOW_MS
  );

/**
 * Upgrades from Radarr/Sonarr history, matched back to Plex items through
 * Seerr's media table so they get the same poster/IMDb enrichment
 */
const collectUpgrades = async (): Promise<FeedEvent[]> => {
  const settings = getSettings();
  const events: FeedEvent[] = [];

  const [radarrResults, sonarrResults] = await Promise.all([
    Promise.all(
      settings.radarr.map((instance) =>
        new RadarrAPI({
          apiKey: instance.apiKey,
          url: RadarrAPI.buildUrl(instance, '/api/v3'),
        })
          .getHistory()
          .catch(() => [])
      )
    ),
    Promise.all(
      settings.sonarr.map((instance) =>
        new SonarrAPI({
          apiKey: instance.apiKey,
          url: SonarrAPI.buildUrl(instance, '/api/v3'),
        })
          .getHistory()
          .catch(() => [])
      )
    ),
  ]);

  const mediaRepository = getRepository(Media);

  for (const records of radarrResults) {
    const deletions = new Map<number, Deletion[]>();
    for (const record of records) {
      if (
        record.eventType === 'movieFileDeleted' &&
        record.data?.reason === 'Upgrade'
      ) {
        deletions.set(record.movieId, [
          ...(deletions.get(record.movieId) ?? []),
          {
            at: Date.parse(record.date),
            quality: record.quality?.quality?.name,
          },
        ]);
      }
    }
    const upgrades = records
      .filter(
        (record) =>
          record.eventType === 'downloadFolderImported' && record.movie
      )
      .map((record) => ({
        record,
        replaced: matchUpgrade(
          Date.parse(record.date),
          deletions.get(record.movieId)
        ),
      }))
      .filter(({ replaced }) => replaced);
    const tmdbIds = [
      ...new Set(
        upgrades.map(({ record }) => record.movie?.tmdbId).filter(Boolean)
      ),
    ] as number[];
    const media = tmdbIds.length
      ? await mediaRepository
          .createQueryBuilder('media')
          .where('media.tmdbId IN (:...tmdbIds)', { tmdbIds })
          .andWhere('media.mediaType = :mediaType', {
            mediaType: MediaType.MOVIE,
          })
          .getMany()
      : [];
    const keyByTmdb = new Map(
      media.map((m) => [m.tmdbId, m.ratingKey ?? m.ratingKey4k ?? undefined])
    );
    for (const { record, replaced } of upgrades) {
      const movie = record.movie;
      if (!movie) {
        continue;
      }
      events.push({
        kind: 'upgraded',
        mediaType: 'movie',
        title: movie.title,
        year: movie.year,
        quality: record.quality?.quality?.name,
        previousQuality: replaced?.quality,
        runtime: movie.runtime || undefined,
        at: Date.parse(record.date),
        itemKey: movie.tmdbId ? keyByTmdb.get(movie.tmdbId) : undefined,
      });
    }
  }

  for (const records of sonarrResults) {
    const deletions = new Map<number, Deletion[]>();
    for (const record of records) {
      if (
        record.eventType === 'episodeFileDeleted' &&
        record.data?.reason === 'Upgrade'
      ) {
        deletions.set(record.episodeId, [
          ...(deletions.get(record.episodeId) ?? []),
          {
            at: Date.parse(record.date),
            quality: record.quality?.quality?.name,
          },
        ]);
      }
    }
    const upgrades = records
      .filter(
        (record) =>
          record.eventType === 'downloadFolderImported' &&
          record.series &&
          record.episode
      )
      .map((record) => ({
        record,
        replaced: matchUpgrade(
          Date.parse(record.date),
          deletions.get(record.episodeId)
        ),
      }))
      .filter(({ replaced }) => replaced);
    const tvdbIds = [
      ...new Set(
        upgrades.map(({ record }) => record.series?.tvdbId).filter(Boolean)
      ),
    ] as number[];
    const media = tvdbIds.length
      ? await mediaRepository
          .createQueryBuilder('media')
          .where('media.tvdbId IN (:...tvdbIds)', { tvdbIds })
          .andWhere('media.mediaType = :mediaType', {
            mediaType: MediaType.TV,
          })
          .getMany()
      : [];
    const keyByTvdb = new Map(
      media.map((m) => [m.tvdbId, m.ratingKey ?? m.ratingKey4k ?? undefined])
    );
    for (const { record, replaced } of upgrades) {
      const series = record.series;
      const episode = record.episode;
      if (!series || !episode) {
        continue;
      }
      events.push({
        kind: 'upgraded',
        mediaType: 'episode',
        title: series.title,
        subtitle: episode.title,
        season: episode.seasonNumber,
        episode: episode.episodeNumber,
        year: series.year,
        quality: record.quality?.quality?.name,
        previousQuality: replaced?.quality,
        runtime: episode.runtime || series.runtime || undefined,
        at: Date.parse(record.date),
        showKey: series.tvdbId ? keyByTvdb.get(series.tvdbId) : undefined,
      });
    }
  }

  return events;
};

const ratingKeyFromKey = (key?: string): string | undefined =>
  key?.match(/\/library\/metadata\/(\d+)/)?.[1];

const getCachedMetadata = (
  fetcher: (key: string) => Promise<PlexMetadata>,
  key: string
): Promise<PlexMetadata | null> => {
  let cached = metadataCache.get(key);
  if (!cached) {
    if (metadataCache.size >= METADATA_CACHE_MAX) {
      metadataCache.clear();
    }
    cached = fetcher(key).catch(() => null);
    metadataCache.set(key, cached);
  }
  return cached;
};

const SOURCE_TAGS: [RegExp, string][] = [
  [/\bremux\b/i, 'Remux'],
  [/\bweb[-. ]?dl\b/i, 'WEBDL'],
  [/\bweb[-. ]?rip\b/i, 'WEBRip'],
  [/\bweb\b/i, 'WEB'],
  [/\b(blu[-. ]?ray|bdrip|brrip)\b/i, 'Bluray'],
  [/\bhdtv\b/i, 'HDTV'],
  [/\b(dvd|dvdrip)\b/i, 'DVD'],
];

const RESOLUTIONS: Record<string, string> = {
  '4k': '2160p',
  '2160': '2160p',
  '1080': '1080p',
  '720': '720p',
  '576': '576p',
  '480': '480p',
  sd: 'SD',
};

const qualityLabel = (item: PlexMetadata): string | undefined => {
  const media = item.Media?.[0];
  if (!media) {
    return undefined;
  }
  const resolution = media.videoResolution
    ? (RESOLUTIONS[media.videoResolution.toLowerCase()] ??
      `${media.videoResolution}p`)
    : undefined;
  const file = media.Part?.[0]?.file ?? '';
  const source = SOURCE_TAGS.find(([re]) => re.test(file))?.[1];
  return [source, resolution].filter(Boolean).join('-') || undefined;
};

const imdbIdOf = (item?: PlexMetadata | null): string | undefined =>
  item?.Guid?.find((g) => g.id.startsWith('imdb://'))?.id.replace(
    'imdb://',
    ''
  );

const enrichEvent = async (
  fetcher: (key: string) => Promise<PlexMetadata>,
  event: FeedEvent
): Promise<FeedEvent> => {
  const { itemKey, showKey, ...publicEvent } = event;
  if (!itemKey && !showKey) {
    return publicEvent;
  }
  const [item, show] = await Promise.all([
    itemKey ? getCachedMetadata(fetcher, itemKey) : Promise.resolve(null),
    showKey ? getCachedMetadata(fetcher, showKey) : Promise.resolve(null),
  ]);
  // Rating, genres and the IMDb id come from the series for episodes
  const info = show ?? item;
  if (!info) {
    return publicEvent;
  }
  return {
    ...publicEvent,
    year: info.year ?? publicEvent.year,
    quality: publicEvent.quality ?? (item ? qualityLabel(item) : undefined),
    runtime:
      publicEvent.runtime ??
      (item?.duration && !publicEvent.episodes
        ? Math.round(item.duration / 60_000)
        : undefined),
    imdbId: imdbIdOf(show) ?? imdbIdOf(item),
    rating: info.audienceRating ?? info.rating,
    genres: info.Genre?.slice(0, 3).map((g) => g.tag),
    art: info.art ?? item?.grandparentArt ?? item?.art,
    thumb: publicEvent.thumb ?? info.thumb,
  };
};

const collectBookEvents = async (): Promise<FeedEvent[]> => {
  const settings = getSettings();
  const server =
    settings.readarr.find((r) => r.isDefault) ?? settings.readarr[0];
  if (!server) {
    return [];
  }

  const api = new ReadarrAPI({
    apiKey: server.apiKey,
    url: ReadarrAPI.buildUrl(server, '/api/v1'),
  });

  const history = await api.getHistory();
  return history
    .filter(
      (record) =>
        record.eventType === 'bookFileImported' ||
        record.eventType === 'downloadImported'
    )
    .map((record) => {
      const book = record.book;
      const edition =
        book?.editions?.find((e) => e.monitored) ?? book?.editions?.[0];
      const coverUrl =
        book?.remoteCover ??
        edition?.images?.find((i) => i.coverType === 'cover')?.url;

      return {
        kind: 'added' as const,
        mediaType: 'book',
        title: book?.title ?? record.sourceTitle,
        subtitle: book?.author?.authorName,
        at: Date.parse(record.date),
        thumb: coverUrl,
      };
    });
};

const buildFeed = async (): Promise<void> => {
  const plex = await getAdminPlex();
  if (!plex) {
    cachedFeed = [];
    cachedFeedAt = Date.now();
    return;
  }

  const settings = getSettings();
  const libraries = settings.plex.libraries.filter((l) => l.enabled);
  const since = Date.now() - 1000 * 60 * 60 * 24 * ARRIVALS_DAYS;

  const [upgrades, bookEvents, history, accounts, ...libraryItems] =
    await Promise.all([
      collectUpgrades().catch((e) => {
        logger.warn('Failed to collect upgrades for feed', {
          label: 'Feed',
          errorMessage: e.message,
        });
        return [] as FeedEvent[];
      }),
      collectBookEvents().catch((e) => {
        logger.warn('Failed to collect book events for feed', {
          label: 'Feed',
          errorMessage: e.message,
        });
        return [] as FeedEvent[];
      }),
      plex.plexClient.getWatchHistory(HISTORY_DEPTH),
      plex.plexClient
        .getServerAccounts()
        .catch(() => new Map<number, string>()),
      ...libraries.map((library) =>
        plex.plexClient
          .getRecentlyAdded(library.id, { addedAt: since }, library.type)
          .catch(() => [])
      ),
    ]);

  const events: FeedEvent[] = [...upgrades, ...bookEvents];

  for (const item of history) {
    const isEpisode = item.type === 'episode';
    events.push({
      kind: 'watched',
      mediaType: item.type,
      title: isEpisode ? (item.grandparentTitle ?? item.title) : item.title,
      subtitle: isEpisode ? item.title : undefined,
      season: isEpisode ? item.parentIndex : undefined,
      episode: isEpisode ? item.index : undefined,
      user:
        (item.accountID != null ? accounts.get(item.accountID) : undefined) ??
        'Someone',
      at: item.viewedAt * 1000,
      thumb: item.grandparentThumb ?? item.parentThumb ?? item.thumb,
      itemKey: item.ratingKey ?? ratingKeyFromKey(item.key),
      showKey: isEpisode ? ratingKeyFromKey(item.grandparentKey) : undefined,
    });
  }

  for (const item of libraryItems.flat()) {
    const isEpisode = item.type === 'episode';
    events.push({
      kind: 'added',
      mediaType: item.type,
      title: isEpisode ? (item.grandparentTitle ?? item.title) : item.title,
      subtitle: isEpisode ? item.title : undefined,
      season: isEpisode ? item.parentIndex : undefined,
      episode: isEpisode ? item.index : undefined,
      year: item.year,
      at: item.addedAt * 1000,
      thumb: item.grandparentThumb ?? item.parentThumb ?? item.thumb,
      itemKey: item.ratingKey,
      showKey: isEpisode ? item.grandparentRatingKey : undefined,
    });
  }

  events.sort((a, b) => b.at - a.at);
  cachedFeed = groupEpisodeBatches(events);
  cachedFeedAt = Date.now();
};

// Episodes of the same show/season downloaded or upgraded within this window
// of each other collapse into a single "12x01-12" event
const BATCH_WINDOW_MS = 3 * 60 * 60_000;

const groupEpisodeBatches = (sorted: FeedEvent[]): FeedEvent[] => {
  const result: FeedEvent[] = [];
  // key -> group (open while new events keep landing inside the window)
  const open = new Map<string, { event: FeedEvent; earliest: number }>();

  for (const event of sorted) {
    const groupable =
      (event.kind === 'added' || event.kind === 'upgraded') &&
      event.mediaType === 'episode' &&
      event.season != null &&
      event.episode != null;
    if (!groupable) {
      result.push(event);
      continue;
    }
    const key = `${event.kind}|${event.title}|${event.season}`;
    const group = open.get(key);
    // Events are newest-first, so a match must lie within the window of
    // the group's earliest member
    if (group && group.earliest - event.at < BATCH_WINDOW_MS) {
      const first = group.event;
      first.episodes = [...(first.episodes ?? [first.episode as number])];
      if (!first.episodes.includes(event.episode as number)) {
        first.episodes.push(event.episode as number);
      }
      if (first.quality !== event.quality) {
        first.quality = undefined;
      }
      if (first.previousQuality !== event.previousQuality) {
        first.previousQuality = undefined;
      }
      group.earliest = event.at;
      continue;
    }
    const copy: FeedEvent = { ...event };
    result.push(copy);
    open.set(key, { event: copy, earliest: event.at });
  }

  for (const event of result) {
    if (event.episodes && event.episodes.length > 1) {
      event.episodes.sort((a, b) => a - b);
      // A batch has no single episode title or runtime
      event.subtitle = undefined;
      event.runtime = undefined;
    } else {
      delete event.episodes;
    }
  }
  return result;
};

feedRoutes.get('/', async (req, res) => {
  try {
    if (Date.now() - cachedFeedAt > FEED_CACHE_TTL) {
      // Coalesce concurrent rebuilds
      building = building ?? buildFeed().finally(() => (building = null));
      await building;
    }

    const offset = Math.max(0, Number(req.query.offset) || 0);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));

    // Only show as much history as the user asked for (1 day by default)
    const feedDays = Math.max(
      1,
      Number(req.user?.settings?.feedDays) || DEFAULT_FEED_DAYS
    );
    const cutoff = Date.now() - feedDays * 24 * 60 * 60_000;
    const visible = cachedFeed.filter((event) => event.at >= cutoff);
    const page = visible.slice(offset, offset + limit);

    // Enrich only the requested page; metadata is cached across requests
    const plex = await getAdminPlex();
    const fetcher = (key: string) =>
      plex
        ? plex.plexClient.getMetadata(key)
        : Promise.reject(new Error('plex not configured'));
    const events = await Promise.all(
      page.map((event) => enrichEvent(fetcher, event))
    );

    return res.status(200).json({
      events,
      offset,
      total: visible.length,
      hasMore: offset + limit < visible.length,
    });
  } catch (e) {
    logger.error('Failed to build feed', {
      label: 'Feed',
      errorMessage: e.message,
    });
    return res.status(500).json({ events: [], hasMore: false });
  }
});

feedRoutes.get('/image', plexImageHandler);

export default feedRoutes;
