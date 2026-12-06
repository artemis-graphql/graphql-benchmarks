# GraphQL Benchmarks

Performance benchmarks for GraphQL servers. Every server implements the same schema over the same data, has its responses checked against a reference, and is then load tested scenario by scenario.

Inspired by the [Federation Gateway Audit](https://github.com/graphql-hive/federation-gateway-audit), with the same idea applied to speed rather than compatibility: one shared suite, every implementation in the open, results anyone can reproduce.

## Results

<!-- results:start -->

| Server | Language | Hello | Single object | List of 100 | List of 1,000 | Nested lists | DataLoader | Fragments and directives | Mutation |
| :-- | :-- | --: | --: | --: | --: | --: | --: | --: | --: |
| [Artemis](https://github.com/artemis-graphql/graphql) | Rust | 50,922 | 48,786 | 16,249 | 2,361 | 4,301 | 8,682 | 15,981 | 43,304 |
| [Hot Chocolate](https://github.com/ChilliCream/graphql-platform) | C# | 31,367 | 32,066 | 15,319 | 2,177 | 5,526 | 3,463 | 9,496 | 23,906 |
| [GraphQL Java](https://github.com/graphql-java/graphql-java) | Java | 32,024 | 25,509 | 7,867 | 1,319 | 2,884 | 5,858 | 7,190 | 21,808 |
| [async-graphql](https://github.com/async-graphql/async-graphql) | Rust | 46,824 | 38,109 | 5,848 | 676 | 2,496 | 3,852 | 7,585 | 29,423 |
| [Juniper](https://github.com/graphql-rust/juniper) | Rust | 48,660 | 42,992 | 6,128 | 737 | 1,825 | 2,414 | 4,045 | 33,985 |
| [Spring for GraphQL](https://github.com/spring-projects/spring-graphql) | Java | 25,299 | 22,322 | 7,877 | 1,111 | 2,022 | 4,363 | 6,208 | 17,650 |
| [GraphQL Yoga](https://github.com/graphql-hive/graphql-yoga) | JavaScript | 11,376 | 10,255 | 5,206 | 1,077 | 2,160 | 3,879 | 4,813 | 9,075 |
| [gqlgen](https://github.com/99designs/gqlgen) | Go | 38,008 | 31,395 | 2,582 | 265 | 618 | 1,648 | 3,656 | 21,743 |
| [Apollo Server](https://github.com/apollographql/apollo-server) | JavaScript | 15,085 | 12,120 | 2,286 | 291 | 737 | 2,002 | 3,244 | 10,194 |
| [Strawberry](https://github.com/strawberry-graphql/strawberry) | Python | 1,684 | 802 | 403 | 63 | 146 | 187 | 204 | 579 |

Requests per second, higher is better. 50 concurrent connections for 15s after a 5s warm-up, each server limited to 2 CPUs and 2g of memory. Each server first takes 5s of discarded load on every scenario. Measured 2026-12-06 on AMD EPYC 9V45 96-Core Processor (4 cores, 16 GB, linux/x64) at commit `83c79e0`.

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

1. Builds it, in Docker by default, limited to 2 CPUs and 2 GB of memory.
2. Times its startup: starts it from scratch 10 times and records how long it takes to answer its first request, and its first `list-100` query.
3. Measures how it warms up: starts it from scratch 3 more times, puts 30 seconds of `list-100` load on it at once, and records the throughput second by second.
4. Starts it once more for the scenarios. Sends each scenario once and compares the response with the expected data. A server that returns anything else is reported as `invalid` and is not measured for that scenario.
5. Puts 5 seconds of discarded load on every scenario, so that runtimes with a JIT compiler reach a steady state before anything is measured.
6. Warms each scenario up for another 5 seconds, then measures it for 15 seconds with [k6](https://k6.io) using 50 concurrent connections that send requests back to back. Every response is checked during the run.
7. Records requests per second, latency percentiles, the share of failed requests, and the server's memory use.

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

The startup and warm-up benchmarks have their own settings: `--startup-runs`, `--warm-runs`, `--warm-duration` and `--cold-scenario`. Setting a number of runs to 0 skips that benchmark, which is useful when you only want the scenarios:

```bash
node bench/cli.ts run --startup-runs 0 --warm-runs 0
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
