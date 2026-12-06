# GraphQL Benchmarks

Performance benchmarks for GraphQL servers. Every server implements the same schema over the same data, has its responses checked against a reference, and is then load tested scenario by scenario.

Inspired by the [Federation Gateway Audit](https://github.com/graphql-hive/federation-gateway-audit), with the same idea applied to speed rather than compatibility: one shared suite, every implementation in the open, results anyone can reproduce.

## Results

<!-- results:start -->

| Server | Language | Hello | Single object | List of 100 | List of 1,000 | Nested lists | DataLoader | Fragments and directives | Mutation |
| :-- | :-- | --: | --: | --: | --: | --: | --: | --: | --: |
| [Artemis](https://github.com/artemis-graphql/graphql) | Rust | 22,810 | 20,863 | 8,569 | 1,491 | 2,543 | 4,691 | 7,539 | 18,224 |
| [Hot Chocolate](https://github.com/ChilliCream/graphql-platform) | C# | 15,842 | 14,991 | 7,335 | 1,323 | 3,049 | 2,198 | 4,911 | 11,032 |
| [async-graphql](https://github.com/async-graphql/async-graphql) | Rust | 20,135 | 15,991 | 4,065 | 564 | 1,915 | 2,663 | 4,683 | 13,945 |
| [Juniper](https://github.com/graphql-rust/juniper) | Rust | 21,696 | 18,016 | 3,719 | 533 | 1,269 | 1,588 | 2,558 | 15,093 |
| [Spring for GraphQL](https://github.com/spring-projects/spring-graphql) | Java | 3,117 | 4,966 | 3,566 | 629 | 1,209 | 2,547 | 2,400 | 7,602 |
| [gqlgen](https://github.com/99designs/gqlgen) | Go | 17,309 | 14,802 | 1,575 | 202 | 471 | 1,166 | 2,358 | 12,538 |
| [Apollo Server](https://github.com/apollographql/apollo-server) | JavaScript | 4,980 | invalid | 1,244 | 172 | 438 | 1,054 | 1,633 | 4,195 |
| [GraphQL Java](https://github.com/graphql-java/graphql-java) | Java | 9,563 | 10,093 | invalid | 804 | 1,809 | 3,553 | 3,031 | 9,808 |
| [GraphQL Yoga](https://github.com/graphql-hive/graphql-yoga) | JavaScript | 4,642 | invalid | 2,461 | 576 | 1,113 | 1,917 | 2,441 | 3,911 |
| [Strawberry](https://github.com/strawberry-graphql/strawberry) | Python | 939 | invalid | 216 | 33 | 74 | 139 | 130 | 411 |

Requests per second, higher is better. 50 concurrent connections for 15s after a 5s warm-up, each server limited to 2 CPUs and 2g of memory. Measured 2026-12-06 on AMD EPYC 7763 64-Core Processor (4 cores, 16 GB, linux/x64) at commit `74639c4`.

[Full report with latency and memory](./REPORT.md)

<!-- results:end -->

## Servers

| Server | Language | HTTP stack |
| :-- | :-- | :-- |
| [Apollo Server](./servers/apollo-server) | JavaScript | standalone (node:http) |
| [Artemis](./servers/artemis) | Rust | axum |
| [async-graphql](./servers/async-graphql) | Rust | axum |
| [gqlgen](./servers/gqlgen) | Go | net/http |
| [GraphQL Java](./servers/graphql-java) | Java | Javalin (Jetty, virtual threads) |
| [GraphQL Yoga](./servers/graphql-yoga) | JavaScript | node:http |
| [Hot Chocolate](./servers/hot-chocolate) | C# | ASP.NET Core (Kestrel) |
| [Juniper](./servers/juniper) | Rust | axum |
| [Spring for GraphQL](./servers/spring-graphql) | Java | Spring MVC (Tomcat, virtual threads) |
| [Strawberry](./servers/strawberry) | Python | ASGI on uvicorn |

[Artemis](https://github.com/artemis-graphql/graphql) is developed by the maintainers of this repository. It is unreleased and pinned to a git commit, and it follows the same rules as every other server.

A benchmark of a GraphQL library is also a benchmark of the HTTP stack it is served with, so the stack is always listed next to the result.

## Scenarios

| Scenario | What it measures |
| :-- | :-- |
| `hello` | One constant field: the fixed cost of an HTTP request, parsing, validation and execution. |
| `single-object` | One object by id, passed as a variable. |
| `list-100` | 100 objects with six scalar fields each. |
| `list-1000` | 1,000 objects with six scalar fields each: field execution and serialization. |
| `nested` | 50 authors with their 10 books each, resolved synchronously. |
| `dataloader` | 100 books, each resolving its author through the framework's batching mechanism. |
| `fragments` | Aliases, fragments, variables, `@include` and `@skip`: heavier on parsing and validation. |
| `mutation` | A mutation taking an input object as a variable. |

The queries and the expected responses live in [`bench/scenarios.ts`](./bench/scenarios.ts).

## Method

For every server, the runner:

1. Builds it and starts it, in Docker by default, limited to 2 CPUs and 2 GB of memory.
2. Sends each scenario once and compares the response with the expected data. A server that returns anything else is reported as `invalid` and is not measured for that scenario.
3. Puts 5 seconds of discarded load on every scenario, so that runtimes with a JIT compiler reach a steady state before anything is measured.
4. Warms each scenario up for another 5 seconds, then measures it for 15 seconds with [k6](https://k6.io) using 50 concurrent connections that send requests back to back. Every response is checked during the run.
5. Records requests per second, latency percentiles, the share of failed requests, and the server's memory use.

Things to keep in mind when reading the numbers:

- Each server runs as one process with the configuration its documentation recommends. Node.js and Python servers therefore use a single core, while the Rust, Go, JVM and .NET servers use every core they are given.
- Caches that a framework turns on by default, such as parsed-document caches, stay on. Response caching is not allowed. Each server's notes in the report say what applies.
- The load generator runs on the same machine as the server. On a small machine the fastest servers can be limited by k6 rather than by themselves.
- Hosted CI runners are noisy. Use them to compare servers within one run, not across runs.

The full rules are in [docs/SPEC.md](./docs/SPEC.md).

## Running

Requirements: Node.js 24 or newer, Docker, and [k6](https://grafana.com/docs/k6/latest/set-up/install-k6/). The runner itself has no dependencies to install.

```bash
node bench/cli.ts list                           # servers and scenarios
node bench/cli.ts validate                       # build, start and check every server, without load
node bench/cli.ts run                            # the full benchmark, writes results/latest.json
node bench/cli.ts report                         # regenerate REPORT.md and the table above
```

Narrow a run with `--server` and `--scenario`, and tune it with `--vus`, `--duration`, `--warmup`, `--server-warmup`, `--cpus` and `--memory`:

```bash
node bench/cli.ts run --server async-graphql,juniper --scenario hello,list-1000 --duration 30s
```

To run without Docker, pass `--runtime native`. Each server is then built and started with the commands in its `server.json`, which needs that server's toolchain installed.

Build and server logs are written to `results/logs/`.

### In CI

- **CI** runs on every pull request. It builds each server in Docker and validates its responses.
- **Benchmark** is started by hand from the Actions tab. It runs the suite, attaches the results as an artifact, and can commit the updated report.

## Adding a server

1. Create `servers/<name>/` with an implementation of [`schema.graphql`](./schema.graphql) that follows [docs/SPEC.md](./docs/SPEC.md).
2. Add a `Dockerfile` that listens on `$PORT`, and a `server.json` describing it. Any existing server is a good template.
3. Run `node bench/cli.ts validate --server <name>` until every scenario is valid.

## Roadmap

- Federation scenarios: gateways and routers in front of a set of subgraphs.
- Multi-process variants of the single-threaded runtimes.
- Subscriptions, `@defer` and `@stream`.
- More servers. Pull requests are welcome.

## License

[MIT](./LICENSE)
