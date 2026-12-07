# GraphQL Benchmarks

Performance benchmarks for GraphQL servers. Every server implements the same schema over the same data, has its responses checked against a reference, and is then load tested scenario by scenario.

Inspired by the [Federation Gateway Audit](https://github.com/graphql-hive/federation-gateway-audit), with the same idea applied to speed rather than compatibility: one shared suite, every implementation in the open, results anyone can reproduce.

## Results

<!-- results:start -->

| Server | Language | Hello | Single object | List of 100 | List of 1,000 | Nested lists | DataLoader | Fragments and directives | Mutation |
| :-- | :-- | --: | --: | --: | --: | --: | --: | --: | --: |
| [Artemis](https://github.com/artemis-graphql/graphql) | Rust | 23,122 | 20,308 | 8,229 | 1,432 | 2,454 | 4,721 | 7,564 | 18,256 |
| [Hot Chocolate](https://github.com/ChilliCream/graphql-platform) | C# | 15,590 | 14,650 | 7,358 | 1,253 | 2,968 | 2,204 | 4,896 | 11,368 |
| [async-graphql](https://github.com/async-graphql/async-graphql) | Rust | 20,118 | 16,265 | 3,558 | 466 | 1,604 | 2,453 | 4,615 | 13,749 |
| [GraphQL Java](https://github.com/graphql-java/graphql-java) | Java | 14,554 | 11,156 | 3,759 | 702 | 1,513 | 3,192 | 3,866 | 9,799 |
| [Juniper](https://github.com/graphql-rust/juniper) | Rust | 21,679 | 17,930 | 3,703 | 539 | 1,274 | 1,475 | 2,372 | 15,128 |
| [Spring for GraphQL](https://github.com/spring-projects/spring-graphql) | Java | 9,481 | 9,197 | 3,675 | 622 | 1,170 | 2,521 | 3,168 | 7,502 |
| [GraphQL Java (GraalVM native image)](https://github.com/graphql-java/graphql-java) | Java | 9,904 | 7,795 | 2,659 | 479 | 1,065 | 2,299 | 2,875 | 6,882 |
| [GraphQL Yoga (Bun)](https://github.com/graphql-hive/graphql-yoga) | JavaScript | 5,404 | 5,065 | 2,701 | 662 | 1,378 | 2,122 | 2,673 | 4,514 |
| [gqlgen](https://github.com/99designs/gqlgen) | Go | 17,496 | 14,686 | 1,698 | 200 | 457 | 1,145 | 2,430 | 12,299 |
| [GraphQL Yoga](https://github.com/graphql-hive/graphql-yoga) | JavaScript | 4,574 | 4,315 | 2,421 | 553 | 1,087 | 1,900 | 2,343 | 3,833 |
| [Apollo Server (Bun)](https://github.com/apollographql/apollo-server) | JavaScript | 5,712 | 5,077 | 1,195 | 167 | 438 | 1,173 | 1,819 | 4,591 |
| [Apollo Server](https://github.com/apollographql/apollo-server) | JavaScript | 5,071 | 4,414 | 1,283 | 178 | 450 | 1,051 | 1,637 | 4,039 |
| [Strawberry](https://github.com/strawberry-graphql/strawberry) | Python | 908 | 473 | 219 | 34 | 74 | 121 | 116 | 390 |

Requests per second, higher is better. 50 concurrent connections for 15s after a 5s warm-up, each server limited to 2 CPUs and 2g of memory. Each server first takes 5s of discarded load on every scenario. Measured 2026-12-07 on AMD EPYC 7763 64-Core Processor (4 cores, 16 GB, linux/x64) at commit `ce5fdbd`.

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
