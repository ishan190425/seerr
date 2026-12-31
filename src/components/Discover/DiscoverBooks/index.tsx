import Button from '@app/components/Common/Button';
import Header from '@app/components/Common/Header';
import LoadingSpinner from '@app/components/Common/LoadingSpinner';
import PageTitle from '@app/components/Common/PageTitle';
import useToasts from '@app/hooks/useToasts';
import { Permission, useUser } from '@app/hooks/useUser';
import defineMessages from '@app/utils/defineMessages';
import {
  ArrowDownTrayIcon,
  BookOpenIcon,
} from '@heroicons/react/24/outline';
import axios from 'axios';
import { useState } from 'react';
import { useIntl } from 'react-intl';
import useSWR from 'swr';

const messages = defineMessages('components.Discover.DiscoverBooks', {
  books: 'Books',
  searchplaceholder: 'Search by title or author',
  search: 'Search',
  request: 'Request',
  requested: 'Requested',
  requestsuccess: '<strong>{title}</strong> requested successfully!',
  requesterror: 'Something went wrong while requesting the book.',
  searcherror: 'Unable to search books right now.',
  noresults: 'No results.',
  yourlibrary: 'Your Library',
  recentlyadded: 'Recently Added',
  nolibrarybooks: 'No books in your library yet.',
});

interface BookResult {
  foreignBookId: string;
  title: string;
  authorName: string;
  coverUrl?: string;
  inLibrary: boolean;
}

interface LibraryBook {
  id: number;
  foreignBookId: string;
  title: string;
  authorName: string;
  coverUrl?: string;
  hasFile: boolean;
  addedDate?: string;
}

interface RecentBook {
  foreignBookId: string;
  title: string;
  authorName: string;
  coverUrl?: string;
  date: string;
  eventType: string;
}

const BookCard = ({
  foreignBookId,
  title,
  authorName,
  coverUrl,
  action,
}: {
  foreignBookId: string;
  title: string;
  authorName: string;
  coverUrl?: string;
  action?: React.ReactNode;
}) => (
  <li key={foreignBookId} className="flex flex-col">
    <div className="relative flex aspect-[2/3] items-center justify-center overflow-hidden rounded-xl bg-gray-800 ring-1 ring-gray-700">
      <BookOpenIcon className="h-12 w-12 text-gray-600" />
      {coverUrl && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={coverUrl}
          alt=""
          loading="lazy"
          className="absolute inset-0 h-full w-full object-cover"
        />
      )}
    </div>
    <div className="mt-2 flex-1">
      <div className="line-clamp-2 font-bold text-white">{title}</div>
      <div className="truncate text-sm text-gray-400">{authorName}</div>
    </div>
    {action}
  </li>
);

const DiscoverBooks = () => {
  const intl = useIntl();
  const { addToast } = useToasts();
  const { hasPermission } = useUser();
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const [pending, setPending] = useState<string[]>([]);
  const [requested, setRequested] = useState<string[]>([]);
  const { data, error } = useSWR<BookResult[]>(
    query ? `/api/v1/book/search?query=${encodeURIComponent(query)}` : null,
    { revalidateOnFocus: false }
  );

  const { data: libraryBooks } = useSWR<LibraryBook[]>(
    !query ? '/api/v1/book/library' : null,
    { revalidateOnFocus: false }
  );

  const { data: recentBooks } = useSWR<RecentBook[]>(
    !query ? '/api/v1/book/recent' : null,
    { revalidateOnFocus: false }
  );

  const requestBook = async (book: BookResult) => {
    setPending((ids) => [...ids, book.foreignBookId]);
    try {
      await axios.post('/api/v1/book/request', {
        foreignBookId: book.foreignBookId,
        term: query,
      });
      setRequested((ids) => [...ids, book.foreignBookId]);
      addToast(
        <span>
          {intl.formatMessage(messages.requestsuccess, {
            title: book.title,
            strong: (msg: React.ReactNode) => <strong>{msg}</strong>,
          })}
        </span>,
        { appearance: 'success' }
      );
    } catch {
      addToast(intl.formatMessage(messages.requesterror), {
        appearance: 'error',
      });
    } finally {
      setPending((ids) => ids.filter((id) => id !== book.foreignBookId));
    }
  };

  const isSearching = !!query;

  return (
    <>
      <PageTitle title={intl.formatMessage(messages.books)} />
      <div className="mb-4">
        <Header>{intl.formatMessage(messages.books)}</Header>
      </div>
      <form
        className="mb-6 flex max-w-xl space-x-2"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery(input.trim());
        }}
      >
        <input
          type="search"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={intl.formatMessage(messages.searchplaceholder)}
          aria-label={intl.formatMessage(messages.searchplaceholder)}
          className="w-full rounded-md border border-gray-600 bg-gray-700 text-white"
        />
        <Button buttonType="primary" type="submit">
          {intl.formatMessage(messages.search)}
        </Button>
      </form>

      {isSearching ? (
        <>
          {!data && !error && <LoadingSpinner />}
          {error && (
            <p className="text-gray-400">
              {intl.formatMessage(messages.searcherror)}
            </p>
          )}
          {data?.length === 0 && (
            <p className="text-gray-400">
              {intl.formatMessage(messages.noresults)}
            </p>
          )}
          <ul className="cards-vertical">
            {data?.map((book) => {
              const isRequested =
                book.inLibrary || requested.includes(book.foreignBookId);

              return (
                <BookCard
                  key={book.foreignBookId}
                  {...book}
                  action={
                    hasPermission(Permission.REQUEST) ? (
                      <Button
                        buttonType="primary"
                        className="mt-2 w-full"
                        disabled={
                          isRequested ||
                          pending.includes(book.foreignBookId)
                        }
                        onClick={() => requestBook(book)}
                      >
                        {intl.formatMessage(
                          isRequested ? messages.requested : messages.request
                        )}
                      </Button>
                    ) : undefined
                  }
                />
              );
            })}
          </ul>
        </>
      ) : (
        <>
          {recentBooks && recentBooks.length > 0 && (
            <div className="mb-8">
              <h2 className="mb-4 text-xl font-bold text-gray-100">
                {intl.formatMessage(messages.recentlyadded)}
              </h2>
              <ul className="cards-vertical">
                {recentBooks.map((book, i) => (
                  <BookCard
                    key={`${book.foreignBookId}-${i}`}
                    foreignBookId={book.foreignBookId}
                    title={book.title}
                    authorName={book.authorName}
                    coverUrl={book.coverUrl}
                  />
                ))}
              </ul>
            </div>
          )}

          {libraryBooks === undefined && <LoadingSpinner />}

          {libraryBooks && libraryBooks.length > 0 && (
            <div className="mb-8">
              <h2 className="mb-4 text-xl font-bold text-gray-100">
                {intl.formatMessage(messages.yourlibrary)}
              </h2>
              <ul className="cards-vertical">
                {libraryBooks.map((book) => (
                  <BookCard
                    key={book.foreignBookId}
                    foreignBookId={book.foreignBookId}
                    title={book.title}
                    authorName={book.authorName}
                    coverUrl={book.coverUrl}
                    action={
                      book.hasFile ? (
                        <a
                          href={`/api/v1/book/${book.id}/download`}
                          download
                          className="mt-2 flex w-full items-center justify-center gap-2 rounded-md bg-indigo-600 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-500"
                        >
                          <ArrowDownTrayIcon className="h-4 w-4" />
                          Download
                        </a>
                      ) : undefined
                    }
                  />
                ))}
              </ul>
            </div>
          )}

          {libraryBooks && libraryBooks.length === 0 && !recentBooks?.length && (
            <p className="text-gray-400">
              {intl.formatMessage(messages.nolibrarybooks)}
            </p>
          )}
        </>
      )}
    </>
  );
};

export default DiscoverBooks;
