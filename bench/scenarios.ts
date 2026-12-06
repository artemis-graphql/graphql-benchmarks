import { author, book, bookIdsOfAuthor, BOOK_COUNT, range } from "./dataset.ts";

export interface Scenario {
  name: string;
  title: string;
  description: string;
  query: string;
  variables?: Record<string, unknown>;
  /** The exact `data` a correct server returns. */
  expected: () => unknown;
}

const scalars = (n: number) => {
  const { id, title, year, pages, rating, genre } = book(n);
  return { id, title, year, pages, rating, genre };
};

const bookParts = (n: number, withAuthor: boolean) => {
  const { id, title, year, genre, authorId } = book(n);
  return { id, title, year, genre, ...(withAuthor ? { author: author(authorId) } : {}) };
};

const newBook = { title: "The Benchmark", year: 2026, pages: 321, rating: 4.5, genre: "SCIENCE", authorId: "7" };

export const scenarios: Scenario[] = [
  {
    name: "hello",
    title: "Hello",
    description: "One constant field. Measures the fixed cost of an HTTP request, parsing, validation and execution.",
    query: `{ hello }`,
    expected: () => ({ hello: "world" }),
  },
  {
    name: "single-object",
    title: "Single object",
    description: "One book by id, passed as a variable, with every scalar field.",
    query: `query Book($id: ID!) { book(id: $id) { id title year pages rating genre } }`,
    variables: { id: "42" },
    expected: () => ({ book: scalars(42) }),
  },
  {
    name: "list-100",
    title: "List of 100",
    description: "100 objects with six scalar fields each (600 leaf values).",
    query: `{ books(first: 100) { id title year pages rating genre } }`,
    expected: () => ({ books: range(100).map(scalars) }),
  },
  {
    name: "list-1000",
    title: "List of 1,000",
    description: "1,000 objects with six scalar fields each (6,000 leaf values). Dominated by field execution and serialization.",
    query: `{ books(first: 1000) { id title year pages rating genre } }`,
    expected: () => ({ books: range(BOOK_COUNT).map(scalars) }),
  },
  {
    name: "nested",
    title: "Nested lists",
    description: "50 authors, each with their 10 books, resolved synchronously from memory.",
    query: `{ authors(first: 50) { id name books { id title year genre } } }`,
    expected: () => ({
      authors: range(50).map((n) => ({
        ...author(n),
        books: bookIdsOfAuthor(n).map((id) => {
          const { title, year, genre } = book(id);
          return { id: String(id), title, year, genre };
        }),
      })),
    }),
  },
  {
    name: "dataloader",
    title: "DataLoader",
    description: "100 books, each resolving its author through the framework's batching mechanism.",
    query: `{ books(first: 100) { id title author { id name } } }`,
    expected: () => ({
      books: range(100).map((n) => {
        const { id, title, authorId } = book(n);
        return { id, title, author: author(authorId) };
      }),
    }),
  },
  {
    name: "fragments",
    title: "Fragments and directives",
    description: "Aliases, named and inline fragments, variables, @include and @skip. Heavier on parsing and validation.",
    query: `query Complex($id: ID!, $withAuthor: Boolean!, $skipPages: Boolean!) {
  first: book(id: $id) { ...BookParts }
  second: book(id: "2") { ...BookParts }
  missing: book(id: "0") { id }
  top: books(first: 5) { __typename id ... on Book { title pages @skip(if: $skipPages) } }
  writers: authors(first: 3) { ...AuthorParts books { ...BookParts } }
}
fragment BookParts on Book { id title year genre author @include(if: $withAuthor) { ...AuthorParts } }
fragment AuthorParts on Author { id name }`,
    variables: { id: "42", withAuthor: true, skipPages: true },
    expected: () => ({
      first: bookParts(42, true),
      second: bookParts(2, true),
      missing: null,
      top: range(5).map((n) => ({ __typename: "Book", id: String(n), title: `Book ${n}` })),
      writers: range(3).map((n) => ({ ...author(n), books: bookIdsOfAuthor(n).map((id) => bookParts(id, true)) })),
    }),
  },
  {
    name: "mutation",
    title: "Mutation",
    description: "A mutation taking an input object as a variable. Measures input coercion; nothing is stored.",
    query: `mutation AddBook($input: AddBookInput!) { addBook(input: $input) { id title year pages rating genre author { id name } } }`,
    variables: { input: newBook },
    expected: () => {
      const { authorId, ...fields } = newBook;
      return { addBook: { id: String(BOOK_COUNT + 1), ...fields, author: author(Number(authorId)) } };
    },
  },
];
