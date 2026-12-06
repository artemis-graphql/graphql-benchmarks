import { authors, bookById, books, NEW_BOOK_ID } from "./data.js";

export const resolvers = {
  Query: {
    hello: () => "world",
    book: (_, { id }) => bookById(id),
    books: (_, { first }) => books.slice(0, Math.max(first, 0)),
    authors: (_, { first }) => authors.slice(0, Math.max(first, 0)),
  },
  Mutation: {
    addBook: (_, { input }) => ({ ...input, id: NEW_BOOK_ID, authorId: Number(input.authorId) }),
  },
  Book: {
    author: (book, _, context) => context.authorLoader.load(book.authorId),
  },
};
