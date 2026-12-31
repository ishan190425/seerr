import Slider from '@app/components/Slider';
import defineMessages from '@app/utils/defineMessages';
import { BookOpenIcon } from '@heroicons/react/24/outline';
import { ArrowRightCircleIcon } from '@heroicons/react/24/outline';
import Link from 'next/link';
import { useIntl } from 'react-intl';
import useSWR from 'swr';

const messages = defineMessages('components.Discover.BookSlider', {
  recentBooks: 'Recent Books',
});

interface LibraryBook {
  foreignBookId: string;
  title: string;
  authorName: string;
  coverUrl?: string;
}

const BookPosterCard = ({ book }: { book: LibraryBook }) => (
  <div className="relative flex aspect-[2/3] w-36 flex-shrink-0 items-center justify-center overflow-hidden rounded-xl bg-gray-800 ring-1 ring-gray-700 sm:w-36 md:w-44">
    <BookOpenIcon className="h-10 w-10 text-gray-600" />
    {book.coverUrl && (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={book.coverUrl}
        alt=""
        loading="lazy"
        className="absolute inset-0 h-full w-full object-cover"
      />
    )}
    <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-gray-900 via-gray-900/80 to-transparent p-2 pt-6">
      <div className="line-clamp-2 text-sm font-bold leading-tight text-white">
        {book.title}
      </div>
      <div className="truncate text-xs text-gray-400">{book.authorName}</div>
    </div>
  </div>
);

const BookSliderPlaceholder = () => (
  <div className="animate-pulse">
    <div className="aspect-[2/3] w-36 rounded-xl bg-gray-700 sm:w-36 md:w-44" />
  </div>
);

const BookSlider = () => {
  const intl = useIntl();
  const { data: libraryBooks, error } = useSWR<LibraryBook[]>(
    '/api/v1/book/library',
    { revalidateOnFocus: false }
  );

  if (libraryBooks && libraryBooks.length === 0) {
    return null;
  }

  return (
    <>
      <div className="slider-header">
        <Link href="/discover/books" className="slider-title min-w-0 pr-16">
          <span className="truncate">
            {intl.formatMessage(messages.recentBooks)}
          </span>
          <ArrowRightCircleIcon />
        </Link>
      </div>
      <Slider
        sliderKey="books"
        isLoading={!libraryBooks && !error}
        isEmpty={false}
        placeholder={<BookSliderPlaceholder />}
        items={(libraryBooks ?? []).slice(0, 20).map((book) => (
          <BookPosterCard key={book.foreignBookId} book={book} />
        ))}
      />
    </>
  );
};

export default BookSlider;
