// The dataset from docs/SPEC.md, built once at startup.
const AUTHOR_COUNT = 100;
const BOOK_COUNT = 1000;
const GENRES = ["FICTION", "MYSTERY", "SCIENCE", "HISTORY", "FANTASY"];

export const books = Array.from({ length: BOOK_COUNT }, (_, i) => {
  const n = i + 1;
  return {
    id: String(n),
    title: `Book ${n}`,
    year: 1900 + (n % 125),
    pages: 100 + ((n * 7) % 900),
    rating: (n % 50) / 10,
    genre: GENRES[n % GENRES.length],
    authorId: ((n - 1) % AUTHOR_COUNT) + 1,
  };
});

export const authors = Array.from({ length: AUTHOR_COUNT }, (_, i) => {
  const n = i + 1;
  return {
    id: String(n),
    name: `Author ${n}`,
    books: books.filter((book) => book.authorId === n),
  };
});

export const NEW_BOOK_ID = String(BOOK_COUNT + 1);

export function bookById(id) {
  return /^[1-9]\d*$/.test(id) ? (books[Number(id) - 1] ?? null) : null;
}

/** Batch function behind the author DataLoader. */
export async function authorsByIds(ids) {
  return ids.map((id) => authors[id - 1]);
}
