import logger from '@server/logger';
import ServarrBase from './base';

export interface ReadarrBookOptions {
  searchTerm: string;
  qualityProfileId: number;
  metadataProfileId: number;
  tags: number[];
  rootFolderPath: string;
  foreignBookId: string;
  monitored?: boolean;
  searchNow?: boolean;
}

export interface ReadarrAuthor {
  id: number;
  authorName: string;
  foreignAuthorId: string;
  monitored: boolean;
  qualityProfileId: number;
  metadataProfileId: number;
  rootFolderPath: string;
  tags: number[];
}

export interface ReadarrBook {
  id: number;
  title: string;
  foreignBookId: string;
  monitored: boolean;
  author: ReadarrAuthor;
  authorId: number;
  remoteCover?: string;
  editions: ReadarrEdition[];
  images: { url: string; coverType: string; remoteUrl?: string }[];
  grabbed: boolean;
  bookFileCount: number;
  tags: number[];
}

export interface ReadarrEdition {
  id: number;
  bookId: number;
  foreignEditionId: string;
  title: string;
  language: string;
  monitored: boolean;
  isbn13?: string;
  pageCount?: number;
  images: { url: string; coverType: string }[];
}

export interface ReadarrHistoryRecord {
  id: number;
  bookId: number;
  authorId: number;
  sourceTitle: string;
  quality: { quality: { id: number; name: string } };
  date: string;
  eventType: string;
  data: Record<string, string>;
  book?: ReadarrBook;
}

export interface ReadarrBookFile {
  id: number;
  bookId: number;
  path: string;
  size: number;
  quality: { quality: { id: number; name: string } };
}

export interface MetadataProfile {
  id: number;
  name: string;
}

const mainTitle = (title: string) =>
  (title ?? '')
    .split(/[;:([]/)[0]
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

class ReadarrAPI extends ServarrBase<{ bookId: number }> {
  constructor({ url, apiKey }: { url: string; apiKey: string }) {
    super({ url, apiKey, cacheName: 'readarr', apiName: 'Readarr' });
  }

  public getBooks = async (): Promise<ReadarrBook[]> => {
    try {
      const response = await this.axios.get<ReadarrBook[]>('/book');
      return response.data;
    } catch (e) {
      throw new Error(`[Readarr] Failed to retrieve books: ${e.message}`, {
        cause: e,
      });
    }
  };

  public getBookFiles = async (
    bookId: number
  ): Promise<ReadarrBookFile[]> => {
    try {
      const response = await this.axios.get<ReadarrBookFile[]>('/bookfile', {
        params: { bookId },
      });
      return response.data;
    } catch (e) {
      throw new Error(
        `[Readarr] Failed to retrieve book files: ${e.message}`,
        { cause: e }
      );
    }
  };

  public getBookFilesByAuthor = async (
    authorId: number
  ): Promise<ReadarrBookFile[]> => {
    try {
      const response = await this.axios.get<ReadarrBookFile[]>('/bookfile', {
        params: { authorId },
      });
      return response.data;
    } catch (e) {
      throw new Error(
        `[Readarr] Failed to retrieve book files: ${e.message}`,
        { cause: e }
      );
    }
  };

  public getBook = async ({ id }: { id: number }): Promise<ReadarrBook> => {
    try {
      const response = await this.axios.get<ReadarrBook>(`/book/${id}`);
      return response.data;
    } catch (e) {
      throw new Error(`[Readarr] Failed to retrieve book: ${e.message}`, {
        cause: e,
      });
    }
  };

  public async getBookByForeignId(foreignBookId: string): Promise<ReadarrBook> {
    try {
      const response = await this.axios.get<ReadarrBook[]>('/book/lookup', {
        params: { term: `edition:${foreignBookId}` },
      });

      if (!response.data[0]) {
        throw new Error('Book not found');
      }

      return response.data[0];
    } catch (e) {
      logger.error('Error retrieving book by foreign ID', {
        label: 'Readarr API',
        errorMessage: e.message,
        foreignBookId,
      });
      throw e;
    }
  }

  // Librarr's /book/lookup returns no author and can't look up by ID; /search does both
  public searchBook = async (term: string): Promise<ReadarrBook[]> => {
    try {
      const response = await this.axios.get<{ book?: ReadarrBook }[]>(
        '/search',
        { params: { term }, timeout: 60000 }
      );
      return response.data.flatMap(({ book }) =>
        book?.author?.foreignAuthorId ? [book] : []
      );
    } catch (e) {
      throw new Error(`[Readarr] Failed to search books: ${e.message}`, {
        cause: e,
      });
    }
  };

  // Indexers are searched by the monitored edition's title, often a translation by default
  private async monitorEnglishEdition(bookId: number, title: string) {
    try {
      const { data: editions } = await this.axios.get<ReadarrEdition[]>(
        '/edition',
        { params: { bookId } }
      );
      const best = editions
        .filter(
          (e) =>
            mainTitle(e.title) === mainTitle(title) &&
            ['eng', 'en', 'English', '', undefined, null].includes(e.language)
        )
        .sort(
          (x, y) =>
            Number(!x.language) - Number(!y.language) ||
            x.title.length - y.title.length
        )[0];

      if (!best || best.monitored) {
        return;
      }

      const book = await this.getBook({ id: bookId });
      await this.axios.put(`/book/${bookId}`, {
        ...book,
        editions: editions.map((e) => ({ ...e, monitored: e.id === best.id })),
      });
    } catch (e) {
      logger.warn('Could not select a book edition', {
        label: 'Readarr API',
        errorMessage: e.message,
        bookId,
      });
    }
  }

  public addBook = async (
    options: ReadarrBookOptions
  ): Promise<ReadarrBook> => {
    try {
      const lookupResult = await this.searchBook(options.searchTerm);
      const existing = lookupResult.find(
        (b) => b.foreignBookId === options.foreignBookId
      );

      if (existing?.id && existing.bookFileCount > 0) {
        logger.info('Book already exists and has files. Skipping add.', {
          label: 'Readarr',
          book: existing,
        });
        return existing;
      }

      if (existing?.id && !existing.monitored) {
        const response = await this.axios.put<ReadarrBook>('/book', {
          ...existing,
          monitored: true,
          tags: Array.from(
            new Set([...(existing.tags ?? []), ...options.tags])
          ),
        });

        if (options.searchNow) {
          this.searchBookCommand(response.data.id);
        }

        return response.data;
      }

      if (existing?.id) {
        if (options.searchNow && existing.bookFileCount === 0) {
          this.searchBookCommand(existing.id);
        }
        return existing;
      }

      const bookData = existing;
      if (!bookData) {
        throw new Error('Book not found in lookup');
      }

      const response = await this.axios.post<ReadarrBook>('/book', {
        ...bookData,
        qualityProfileId: options.qualityProfileId,
        metadataProfileId: options.metadataProfileId,
        rootFolderPath: options.rootFolderPath,
        monitored: options.monitored ?? true,
        tags: options.tags,
        addOptions: {
          searchForNewBook: false,
        },
        author: {
          ...bookData.author,
          qualityProfileId: options.qualityProfileId,
          metadataProfileId: options.metadataProfileId,
          rootFolderPath: options.rootFolderPath,
          monitored: true,
          tags: options.tags,
        },
      });

      if (response.data.id) {
        logger.info('Readarr accepted request', { label: 'Readarr' });
        await this.monitorEnglishEdition(response.data.id, bookData.title);
        if (options.searchNow ?? true) {
          this.searchBookCommand(response.data.id);
        }
      } else {
        throw new Error('Failed to add book to Readarr');
      }
      return response.data;
    } catch (e) {
      logger.error('Failed to add book to Readarr', {
        label: 'Readarr',
        errorMessage: e.message,
        options,
        response: e?.response?.data,
      });
      throw new Error('Failed to add book to Readarr', { cause: e });
    }
  };

  public async searchBookCommand(bookId: number): Promise<void> {
    logger.info('Executing book search command', {
      label: 'Readarr API',
      bookId,
    });

    try {
      await this.runCommand('BookSearch', { bookIds: [bookId] });
    } catch (e) {
      logger.error(
        'Something went wrong while executing Readarr book search.',
        {
          label: 'Readarr API',
          errorMessage: e.message,
          bookId,
        }
      );
    }
  }

  public getHistory = async (
    pageSize = 20
  ): Promise<ReadarrHistoryRecord[]> => {
    return this.getHistoryRecords<ReadarrHistoryRecord>(pageSize, {
      includeBook: 'true',
    });
  };

  public getMetadataProfiles = async (): Promise<MetadataProfile[]> => {
    try {
      const data = await this.getRolling<MetadataProfile[]>(
        '/metadataprofile',
        undefined,
        3600
      );
      return data;
    } catch (e) {
      throw new Error(
        `[Readarr] Failed to retrieve metadata profiles: ${e.message}`,
        { cause: e }
      );
    }
  };

  public clearCache = ({
    foreignBookId,
    externalId,
  }: {
    foreignBookId?: string | null;
    externalId?: number | null;
  }) => {
    if (foreignBookId) {
      this.removeCache('/book/lookup', {
        term: `edition:${foreignBookId}`,
      });
    }
    if (externalId) {
      this.removeCache(`/book/${externalId}`);
    }
  };
}

export default ReadarrAPI;
