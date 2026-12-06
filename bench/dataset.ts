// Reference implementation of the dataset described in docs/SPEC.md.
// Every server reproduces these formulas in its own language.

export const AUTHOR_COUNT = 100;
export const BOOK_COUNT = 1000;
export const GENRES = ["FICTION", "MYSTERY", "SCIENCE", "HISTORY", "FANTASY"];

export interface Book {
  id: string;
  title: string;
  year: number;
  pages: number;
  rating: number;
  genre: string;
  authorId: number;
}

export interface Author {
  id: string;
  name: string;
}

export function book(n: number): Book {
  return {
    id: String(n),
    title: `Book ${n}`,
    year: 1900 + (n % 125),
    pages: 100 + ((n * 7) % 900),
    rating: (n % 50) / 10,
    genre: GENRES[n % GENRES.length],
    authorId: ((n - 1) % AUTHOR_COUNT) + 1,
  };
}

export function author(n: number): Author {
  return { id: String(n), name: `Author ${n}` };
}

/** Ids of the books written by author `n`, ascending. */
export function bookIdsOfAuthor(n: number): number[] {
  const ids: number[] = [];
  for (let id = n; id <= BOOK_COUNT; id += AUTHOR_COUNT) ids.push(id);
  return ids;
}

export function range(count: number): number[] {
  return Array.from({ length: count }, (_, i) => i + 1);
}
