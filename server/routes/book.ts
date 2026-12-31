import ReadarrAPI from '@server/api/servarr/readarr';
import { Permission } from '@server/lib/permissions';
import { getSettings } from '@server/lib/settings';
import logger from '@server/logger';
import { isAuthenticated } from '@server/middleware/auth';
import { Router } from 'express';

const bookRoutes = Router();

const getReadarr = () => {
  const { readarr } = getSettings();
  const server = readarr.find((r) => r.isDefault) ?? readarr[0];

  return server
    ? {
        server,
        api: new ReadarrAPI({
          apiKey: server.apiKey,
          url: ReadarrAPI.buildUrl(server, '/api/v1'),
        }),
      }
    : undefined;
};

bookRoutes.get('/library', async (req, res, next) => {
  const readarr = getReadarr();

  if (!readarr) {
    return next({ status: 404, message: 'No book server is configured.' });
  }

  try {
    const books = await readarr.api.getBooks();
    const monitored = books.filter((b) => b.monitored);

    return res.status(200).json(
      monitored.map((book) => {
        const coverImage = (book as Record<string, unknown[]>).images?.find(
          (i: Record<string, unknown>) => i.coverType === 'cover'
        ) as Record<string, string> | undefined;
        const coverUrl =
          coverImage?.remoteUrl ?? book.remoteCover ?? coverImage?.url;

        return {
          foreignBookId: book.foreignBookId,
          title: book.title,
          authorName: book.author?.authorName,
          coverUrl,
          addedDate: (book as Record<string, unknown>).added ?? null,
        };
      })
    );
  } catch (e) {
    logger.error('Failed to get book library', {
      label: 'API',
      errorMessage: e.message,
    });
    return next({ status: 500, message: 'Unable to retrieve book library.' });
  }
});

bookRoutes.get('/recent', async (req, res, next) => {
  const readarr = getReadarr();

  if (!readarr) {
    return next({ status: 404, message: 'No book server is configured.' });
  }

  try {
    const history = await readarr.api.getHistory();

    const importEvents = history.filter(
      (record) =>
        record.eventType === 'bookFileImported' ||
        record.eventType === 'downloadImported'
    );

    return res.status(200).json(
      importEvents.map((record) => {
        const book = record.book;
        const recentCoverImage = (book as Record<string, unknown[]> | undefined)?.images?.find(
          (i: Record<string, unknown>) => i.coverType === 'cover'
        ) as Record<string, string> | undefined;
        const coverUrl =
          recentCoverImage?.remoteUrl ?? book?.remoteCover ?? recentCoverImage?.url;

        return {
          foreignBookId: book?.foreignBookId,
          title: book?.title ?? record.sourceTitle,
          authorName: book?.author?.authorName,
          coverUrl,
          date: record.date,
          eventType: record.eventType,
        };
      })
    );
  } catch (e) {
    logger.error('Failed to get recent books', {
      label: 'API',
      errorMessage: e.message,
    });
    return next({ status: 500, message: 'Unable to retrieve recent books.' });
  }
});

bookRoutes.get('/search', async (req, res, next) => {
  const query = req.query.query;
  const readarr = getReadarr();

  if (typeof query !== 'string' || !query.trim()) {
    return next({ status: 400, message: 'A search query is required.' });
  }

  if (!readarr) {
    return next({ status: 404, message: 'No book server is configured.' });
  }

  try {
    const books = await readarr.api.searchBook(query.trim());

    return res.status(200).json(
      books.map((book) => ({
        foreignBookId: book.foreignBookId,
        title: book.title,
        authorName: book.author.authorName,
        coverUrl: book.remoteCover,
        inLibrary: !!book.id && book.monitored,
      }))
    );
  } catch (e) {
    logger.error('Failed to search books', {
      label: 'API',
      errorMessage: e.message,
    });
    return next({ status: 500, message: 'Unable to search books.' });
  }
});

bookRoutes.post(
  '/request',
  isAuthenticated(Permission.REQUEST),
  async (req, res, next) => {
    const { foreignBookId, term } = req.body ?? {};
    const readarr = getReadarr();

    if (typeof foreignBookId !== 'string' || typeof term !== 'string') {
      return next({
        status: 400,
        message: 'foreignBookId and term are required.',
      });
    }

    if (!readarr) {
      return next({ status: 404, message: 'No book server is configured.' });
    }

    try {
      const { server, api } = readarr;
      const book = await api.addBook({
        foreignBookId,
        searchTerm: term,
        qualityProfileId: server.activeProfileId,
        metadataProfileId: server.activeMetadataProfileId,
        rootFolderPath: server.activeDirectory,
        tags: server.tags,
        searchNow: !server.preventSearch,
      });

      logger.info('Book requested', {
        label: 'API',
        title: book.title,
        userId: req.user?.id,
      });
      return res.status(201).json({ foreignBookId });
    } catch (e) {
      logger.error('Failed to request book', {
        label: 'API',
        errorMessage: e.message,
        foreignBookId,
      });
      return next({ status: 500, message: 'Unable to request book.' });
    }
  }
);

export default bookRoutes;
