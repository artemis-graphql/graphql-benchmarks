# GraphQL Benchmarks

Performance benchmarks for GraphQL servers. Every server implements the same schema over the same data, has its responses checked against a reference, and is then load tested scenario by scenario.

Inspired by the [Federation Gateway Audit](https://github.com/graphql-hive/federation-gateway-audit), with the same idea applied to speed rather than compatibility: one shared suite, every implementation in the open, results anyone can reproduce.

## Results

<!-- results:start -->

| Server | Language | Hello | Single object | List of 100 | List of 1,000 | Nested lists | DataLoader | Fragments and directives | Mutation |
| :-- | :-- | --: | --: | --: | --: | --: | --: | --: | --: |
| [Artemis](https://github.com/artemis-graphql/graphql) | Rust | 53,945 | 50,915 | 21,444 | 3,628 | 6,564 | 10,380 | 21,835 | 50,480 |
| [Hot Chocolate](https://github.com/ChilliCream/graphql-platform) | C# | 36,537 | 34,550 | 16,025 | 2,335 | 5,867 | 3,618 | 9,569 | 24,866 |
| [GraphQL Java](https://github.com/graphql-java/graphql-java) | Java | 35,391 | 27,094 | 8,334 | 1,456 | 3,248 | 6,791 | 8,552 | 23,600 |
| [async-graphql](https://github.com/async-graphql/async-graphql) | Rust | 52,404 | 41,215 | 7,151 | 831 | 2,663 | 4,131 | 8,225 | 32,532 |
| [Juniper](https://github.com/graphql-rust/juniper) | Rust | 47,870 | 41,677 | 6,283 | 772 | 1,925 | 2,190 | 4,158 | 34,928 |
| [Spring for GraphQL](https://github.com/spring-projects/spring-graphql) | Java | 28,068 | 21,127 | 7,745 | 1,114 | 2,039 | 3,985 | 5,987 | 18,305 |
| [GraphQL Java (GraalVM native image)](https://github.com/graphql-java/graphql-java) | Java | 27,754 | 18,908 | 5,435 | 886 | 1,930 | 4,382 | 5,526 | 16,060 |
| [GraphQL Yoga (Bun)](https://github.com/graphql-hive/graphql-yoga) | JavaScript | 14,205 | 12,757 | 6,468 | 1,400 | 2,981 | 4,939 | 6,121 | 10,989 |
| [GraphQL Yoga](https://github.com/graphql-hive/graphql-yoga) | JavaScript | 12,111 | 11,218 | 5,638 | 1,163 | 2,394 | 4,212 | 5,218 | 9,631 |
| [gqlgen](https://github.com/99designs/gqlgen) | Go | 42,164 | 35,136 | 3,055 | 307 | 659 | 1,759 | 4,185 | 22,152 |
| [Apollo Server (Bun)](https://github.com/apollographql/apollo-server) | JavaScript | 15,680 | 12,699 | 2,330 | 294 | 776 | 2,196 | 3,673 | 11,277 |
| [Apollo Server](https://github.com/apollographql/apollo-server) | JavaScript | 15,958 | 12,784 | 2,408 | 305 | 773 | 2,086 | 3,388 | 10,782 |
| [Strawberry](https://github.com/strawberry-graphql/strawberry) | Python | 1,829 | 881 | 420 | 66 | 154 | 235 | 236 | 745 |

Requests per second, higher is better. 50 concurrent connections for 15s after a 5s warm-up, each server limited to 2 CPUs and 2g of memory. Each server first takes 5s of discarded load on every scenario. Measured 2026-12-08 on AMD EPYC 9V45 96-Core Processor (4 cores, 16 GB, linux/x64) at commit `b7235d5`.

[Full report with latency, memory, startup and warm-up](./REPORT.md)

<!-- results:end -->

## Servers

| Server | Language | HTTP stack |
| :-- | :-- | :-- |
| [Apollo Server](./servers/apollo-server) | JavaScript | standalone (node:http) |
| [Apollo Server (Bun)](./servers/apollo-server-bun) | JavaScript | standalone (Bun's node:http) |
| [Artemis](./servers/artemis) | Rust | axum |
| [async-graphql](./servers/async-graphql) | Rust | axum |
| [gqlgen](./servers/gqlgen) | Go | net/http |
| [GraphQL Java](./servers/graphql-java) | Java | Javalin (Jetty, virtual threads) |
| [GraphQL Java (GraalVM native image)](./servers/graphql-java-native) | Java | Javalin (Jetty, virtual threads) |
| [GraphQL Yoga](./servers/graphql-yoga) | JavaScript | node:http |
| [GraphQL Yoga (Bun)](./servers/graphql-yoga-bun) | JavaScript | Bun.serve |
| [Hot Chocolate](./servers/hot-chocolate) | C# | ASP.NET Core (Kestrel) |
| [Juniper](./servers/juniper) | Rust | axum |
| [Spring for GraphQL](./servers/spring-graphql) | Java | Spring MVC (Tomcat, virtual threads) |
| [Strawberry](./servers/strawberry) | Python | ASGI on uvicorn |

[Artemis](https://github.com/artemis-graphql/graphql) is developed by the maintainers of this repository. It is unreleased and pinned to a git commit, and it follows the same rules as every other server.

Some servers are measured on a second runtime as well: Apollo Server and GraphQL Yoga on [Bun](https://bun.sh) next to Node.js, and GraphQL Java compiled ahead of time with [Oracle GraalVM](https://www.graalvm.org) native-image next to the JVM. Each variant is a server of its own with the same schema, data and resolvers as the original, so the two rows can be compared directly.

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

- Each server runs as one process with the configuration its documentation recommends. Node.js, Bun and Python servers therefore use a single core, while the Rust, Go, JVM and .NET servers use every core they are given.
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
- **Benchmark** runs on every pull request that changes a server, the runner or the schema. It runs the whole suite and commits the updated results, report and table above to the pull request's branch, so the new numbers are reviewed with the change. Pull requests that only touch documentation do not start it, nor do pull requests with the `skip-benchmark` label, and pull requests from forks get the results as an artifact instead of a commit. It can also be started by hand from the Actions tab, for example to try a few servers or scenarios.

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
