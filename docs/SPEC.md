# Server specification

What a server must do to be part of the benchmark. The goal is that every implementation does the same work, written the way its framework's documentation would have you write it.

## HTTP

- Listen on `0.0.0.0` on the port given in the `PORT` environment variable, defaulting to `8000`.
- Serve GraphQL over HTTP at `POST /graphql`, accepting a JSON body with `query`, `variables` and `operationName`.
- Answer with status `200` and a JSON body for successful operations.
- Be ready to serve as soon as the port accepts requests. The runner polls with `{ __typename }`.

## Schema

Implement [`schema.graphql`](../schema.graphql) exactly: same type names, field names, arguments and nullability. Schema-first servers keep a copy of the file; `node bench/cli.ts schema` checks that the copies have not drifted.

## Data

All data is generated once at startup from these formulas and kept in memory. `n` is the 1-based number of the item.

**Authors**: 100, `n` from 1 to 100.

| Field | Value |
| :-- | :-- |
| `id` | `n` as a string |
| `name` | `"Author " + n` |
| `books` | every book whose author is `n`, ordered by id (10 books each) |

**Books**: 1,000, `n` from 1 to 1000.

| Field | Value |
| :-- | :-- |
| `id` | `n` as a string |
| `title` | `"Book " + n` |
| `year` | `1900 + n % 125` |
| `pages` | `100 + (n * 7) % 900` |
| `rating` | `(n % 50) / 10` |
| `genre` | `[FICTION, MYSTERY, SCIENCE, HISTORY, FANTASY][n % 5]` |
| `author` | author number `(n - 1) % 100 + 1` |

The reference implementation is [`bench/dataset.ts`](../bench/dataset.ts).

## Resolvers

- `hello` returns `"world"`.
- `book(id)` returns the book, or `null` for an unknown or malformed id.
- `books(first)` and `authors(first)` return the first `first` items ordered by id. A value above the total returns everything.
- `addBook(input)` returns a book with id `"1001"` and the fields from the input, with `author` resolved from `authorId`. It stores nothing, so the server's state never changes during a run.
- `Book.author` must go through the framework's batching mechanism (DataLoader or its equivalent) with an asynchronous batch function, so that the 100 authors of the `dataloader` scenario are loaded in one batch rather than 100 lookups. Create one loader per request with within-request caching enabled, following the framework's documentation.
- Everything else is read straight from memory.

## Configuration

- Build in release mode and run as a single process.
- Configure each server following its framework's documented production best practices so the implementations are as equivalent as each library allows. Mention anything that affects the numbers in the `notes` of `server.json`.
- Turn off request logging, playgrounds, IDEs and landing pages. Keep introspection consistent across servers.
- Enable bounded parsed-and-validated document caching (and compiled-operation caching where built in) wherever the framework provides or officially documents it. Caching responses or resolver/DataLoader results across requests is not allowed, nor are client-dependent protocols (such as Automatic Persisted Queries) or third-party query JIT compilers outside the framework's standard execution engine.
- Do not special-case the benchmark's queries.

## `server.json`

```json
{
  "displayName": "async-graphql",
  "language": "Rust",
  "http": "axum",
  "url": "https://github.com/async-graphql/async-graphql",
  "version": { "file": "Cargo.lock", "pattern": "name = \"async-graphql\"\\nversion = \"([^\"]+)\"" },
  "native": { "build": "cargo build --release --locked", "start": "./target/release/server" },
  "notes": "DataLoader with its default 1 ms batching delay."
}
```

- `http`: the HTTP stack the library is served with.
- `version`: a file in the server directory and a regular expression whose first group captures the library version, so the report never goes stale.
- `native`: the commands used by `--runtime native`, run from the server directory.
- `notes`: what a reader needs to know to interpret this server's numbers.

The `Dockerfile` in the same directory must build the server from that directory alone and start it as the default command.
