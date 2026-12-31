import Button from '@app/components/Common/Button';
import Header from '@app/components/Common/Header';
import LoadingSpinner from '@app/components/Common/LoadingSpinner';
import PageTitle from '@app/components/Common/PageTitle';
import useToasts from '@app/hooks/useToasts';
import { Permission, useUser } from '@app/hooks/useUser';
import defineMessages from '@app/utils/defineMessages';
import { BookOpenIcon } from '@heroicons/react/24/outline';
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
});

interface BookResult {
  foreignBookId: string;
  title: string;
  authorName: string;
  coverUrl?: string;
  inLibrary: boolean;
}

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
      {query && !data && !error && <LoadingSpinner />}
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
            <li key={book.foreignBookId} className="flex flex-col">
              <div className="relative flex aspect-[2/3] items-center justify-center overflow-hidden rounded-xl bg-gray-800 ring-1 ring-gray-700">
                <BookOpenIcon className="h-12 w-12 text-gray-600" />
                {book.coverUrl && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={book.coverUrl}
                    alt=""
                    loading="lazy"
                    className="absolute inset-0 h-full w-full object-cover"
                  />
                )}
              </div>
              <div className="mt-2 flex-1">
                <div className="line-clamp-2 font-bold text-white">
                  {book.title}
                </div>
                <div className="truncate text-sm text-gray-400">
                  {book.authorName}
                </div>
              </div>
              {hasPermission(Permission.REQUEST) && (
                <Button
                  buttonType="primary"
                  className="mt-2 w-full"
                  disabled={isRequested || pending.includes(book.foreignBookId)}
                  onClick={() => requestBook(book)}
                >
                  {intl.formatMessage(
                    isRequested ? messages.requested : messages.request
                  )}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
};

export default DiscoverBooks;
