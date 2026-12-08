#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { renderComparison } from "./compare.ts";
import { writeReport } from "./report.ts";
import { allPassed, bench, type Results } from "./run.ts";
import { scenarios as allScenarios } from "./scenarios.ts";
import { loadServers, ROOT, serverVersion, type Runtime } from "./servers.ts";

const USAGE = `Usage: node bench/cli.ts <command> [options]

Commands:
  list       List servers and scenarios
  validate   Build and start each server and check its responses, without load
  run        Validate, then load test every scenario and write the results
  report     Regenerate REPORT.md and the README table from a results file
  compare    Print the change in requests per second between two results
             files, as the comment CI leaves on a pull request
  schema     Check that the schema copies under servers/ match schema.graphql

Options:
  --server <a,b>      Only these servers (directory names under servers/)
  --scenario <a,b>    Only these scenarios
  --runtime <name>    docker (default) or native
  --vus <n>           Concurrent connections (default 50)
  --duration <time>   Measured window per scenario (default 15s)
  --warmup <time>     Discarded warm-up before each measurement (default 5s)
  --server-warmup <time>  Discarded load on every scenario right after a server
                      starts, before anything is measured (default 5s, 0 to skip)
  --startup-runs <n>  Cold starts timed per server (default 10, 0 to skip)
  --warm-runs <n>     Fresh processes put under load per server to see how
                      long each takes to reach full speed (default 3, 0 to skip)
  --warm-duration <time>  Load in each of those runs (default 30s, at least 10s)
  --cold-scenario <name>  Scenario both of them send (default list-100)
  --cpus <n>          CPU limit per server, docker only (default 2)
  --no-pin            Do not pin the server and k6 to separate CPUs on Linux
  --memory <size>     Memory limit per server, docker only (default 2g)
  --port <n>          Port the server listens on (default 8000)
  --out <file>        Results file (default results/latest.json)
  --in <file>         Results file to report on (default results/latest.json)
  --base <file>       Results file compare measures --in against
  --changed <file>    For compare: a list of the paths that changed between the
                      two, one per line (git diff --name-only). Servers under
                      none of them show how much the two runs differ by chance
`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    server: { type: "string" },
    scenario: { type: "string" },
    runtime: { type: "string", default: "docker" },
    vus: { type: "string", default: "50" },
    duration: { type: "string", default: "15s" },
    warmup: { type: "string", default: "5s" },
    "server-warmup": { type: "string", default: "5s" },
    "startup-runs": { type: "string", default: "10" },
    "warm-runs": { type: "string", default: "3" },
    "warm-duration": { type: "string", default: "30s" },
    "cold-scenario": { type: "string", default: "list-100" },
    cpus: { type: "string", default: "2" },
    "no-pin": { type: "boolean", default: false },
    memory: { type: "string", default: "2g" },
    port: { type: "string", default: "8000" },
    out: { type: "string", default: "results/latest.json" },
    in: { type: "string", default: "results/latest.json" },
    base: { type: "string" },
    changed: { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});

function pick<T extends { name: string }>(all: T[], filter: string | undefined, kind: string): T[] {
  if (!filter) return all;
  return filter.split(",").map((name) => {
    const found = all.find((item) => item.name === name.trim());
    if (!found) throw new Error(`unknown ${kind} "${name}"; available: ${all.map((item) => item.name).join(", ")}`);
    return found;
  });
}

function count(value: string, flag: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${flag} must be a whole number, 0 or more`);
  return n;
}

/** Whole seconds in a duration such as "30s", "2m" or "45". */
function seconds(value: string, flag: string): number {
  const match = /^(\d+)(s|m)?$/.exec(value);
  if (!match) throw new Error(`${flag} must be a number of seconds or minutes, such as 30s or 2m`);
  return Number(match[1]) * (match[2] === "m" ? 60 : 1);
}

/** SDL-first servers keep a copy of the schema; this makes sure none has drifted. */
const SCHEMA_COPIES = [
  "servers/apollo-server/schema.graphql",
  "servers/apollo-server-bun/schema.graphql",
  "servers/artemis/schema.graphql",
  "servers/graphql-yoga/schema.graphql",
  "servers/graphql-yoga-bun/schema.graphql",
  "servers/gqlgen/graph/schema.graphqls",
  "servers/graphql-java/src/main/resources/schema.graphqls",
  "servers/graphql-java-native/src/main/resources/schema.graphqls",
  "servers/spring-graphql/src/main/resources/graphql/schema.graphqls",
];

function checkSchema(): boolean {
  const reference = readFileSync(join(ROOT, "schema.graphql"), "utf8");
  let same = true;
  for (const copy of SCHEMA_COPIES) {
    const matches = readFileSync(join(ROOT, copy), "utf8") === reference;
    console.log(`${matches ? "ok     " : "DIFFERS"}  ${copy}`);
    same &&= matches;
  }
  return same;
}

async function main(): Promise<number> {
  const command = positionals[0];
  if (values.help || !command) {
    console.log(USAGE);
    return command ? 0 : 1;
  }

  if (command === "list") {
    console.log("Servers:");
    for (const server of loadServers()) {
      console.log(`  ${server.name.padEnd(20)} ${server.displayName} ${serverVersion(server) ?? ""} (${server.language}, ${server.http})`);
    }
    console.log("\nScenarios:");
    for (const scenario of allScenarios) console.log(`  ${scenario.name.padEnd(16)} ${scenario.description}`);
    return 0;
  }

  if (command === "schema") return checkSchema() ? 0 : 1;

  if (command === "report") {
    const results: Results = JSON.parse(readFileSync(resolve(ROOT, values.in), "utf8"));
    writeReport(results);
    console.log("Wrote REPORT.md and updated README.md");
    return 0;
  }

  if (command === "compare") {
    if (!values.base) throw new Error("compare needs --base <file>");
    const read = (file: string): Results => JSON.parse(readFileSync(resolve(ROOT, file), "utf8"));
    const changed = values.changed === undefined ? undefined : readFileSync(resolve(ROOT, values.changed), "utf8").split("\n").filter(Boolean);
    process.stdout.write(renderComparison(read(values.base), read(values.in), changed));
    return 0;
  }

  if (command === "validate" || command === "run") {
    if (values.runtime !== "docker" && values.runtime !== "native") throw new Error("--runtime must be docker or native");
    const warmSeconds = seconds(values["warm-duration"], "--warm-duration");
    if (warmSeconds < 10) throw new Error("--warm-duration must be at least 10s");
    const results = await bench(
      pick(loadServers(), values.server, "server"),
      pick(allScenarios, values.scenario, "scenario"),
      {
        runtime: values.runtime as Runtime,
        port: Number(values.port),
        cpus: values.cpus,
        memory: values.memory,
        pin: !values["no-pin"],
        vus: Number(values.vus),
        duration: values.duration,
        warmup: values.warmup,
        serverWarmup: values["server-warmup"],
        startupRuns: count(values["startup-runs"], "--startup-runs"),
        warmRuns: count(values["warm-runs"], "--warm-runs"),
        warmSeconds,
        coldScenario: pick(allScenarios, values["cold-scenario"], "scenario")[0],
        validateOnly: command === "validate",
      },
    );
    if (command === "run") {
      const out = resolve(ROOT, values.out);
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, JSON.stringify(results, null, 2) + "\n");
      console.log(`\nWrote ${values.out}`);
    }
    const passed = allPassed(results);
    if (!passed) console.log("\nSome servers failed to build, start, or return the expected responses.");
    return passed ? 0 : 1;
  }

  console.error(`Unknown command "${command}"\n\n${USAGE}`);
  return 1;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(`error: ${error.message}`);
    process.exit(1);
  },
);
