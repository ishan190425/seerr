import ReadarrAPI from '@server/api/servarr/readarr';
import { Permission } from '@server/lib/permissions';
import { getSettings } from '@server/lib/settings';
import logger from '@server/logger';
import { isAuthenticated } from '@server/middleware/auth';
import { Router } from 'express';
import path from 'path';
import fs from 'fs';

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

    const authorIds = [...new Set(monitored.map((b) => b.authorId))];
    const filesByBook = new Map<number, boolean>();
    for (const authorId of authorIds) {
      try {
        const files = await readarr.api.getBookFilesByAuthor(authorId);
        for (const f of files) {
          filesByBook.set(f.bookId, true);
        }
      } catch {
        // author file query failed — skip
      }
    }

    return res.status(200).json(
      monitored.map((book) => {
        const coverImage = book.images?.find((i) => i.coverType === 'cover');
        const coverUrl =
          coverImage?.remoteUrl ?? book.remoteCover ?? coverImage?.url;

        return {
          id: book.id,
          foreignBookId: book.foreignBookId,
          title: book.title,
          authorName: book.author?.authorName,
          coverUrl,
          hasFile: filesByBook.has(book.id),
          addedDate: (book as unknown as { added?: string }).added ?? null,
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
        const recentCoverImage = book?.images?.find(
          (i) => i.coverType === 'cover'
        );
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

bookRoutes.get('/:bookId/download', async (req, res, next) => {
  const bookId = Number(req.params.bookId);
  const readarr = getReadarr();

  if (!readarr || isNaN(bookId)) {
    return next({ status: 404, message: 'Book not found.' });
  }

  try {
    const files = await readarr.api.getBookFiles(bookId);

    if (!files.length) {
      return next({ status: 404, message: 'No file available for this book.' });
    }

    const bookFile = files[0];
    const filePath = bookFile.path;

    if (!filePath.startsWith('/mnt/media/')) {
      return next({ status: 403, message: 'File is outside the media path.' });
    }

    if (!fs.existsSync(filePath)) {
      return next({ status: 404, message: 'Book file not found on disk.' });
    }

    const filename = path.basename(filePath);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${filename.replace(/"/g, '\\"')}"`
    );
    res.sendFile(filePath);
  } catch (e) {
    logger.error('Failed to download book', {
      label: 'API',
      errorMessage: e.message,
      bookId,
    });
    return next({ status: 500, message: 'Unable to download book.' });
  }
});

export default bookRoutes;
