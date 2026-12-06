import { spawnSync } from "node:child_process";
import { cpus, totalmem } from "node:os";
import { isDeepStrictEqual } from "node:util";
import { k6Version, runLoad, type LoadResult } from "./k6.ts";
import type { Scenario } from "./scenarios.ts";
import { build, postJson, ROOT, serverVersion, start, type RunOptions, type ServerDef } from "./servers.ts";

export interface BenchOptions extends RunOptions {
  vus: number;
  duration: string;
  warmup: string;
  /** Load put on every scenario after the server starts, before any measurement. "0" skips it. */
  serverWarmup: string;
  /** Validate responses only; skip the load test. */
  validateOnly: boolean;
}

export interface ScenarioResult extends Partial<LoadResult> {
  status: "ok" | "invalid" | "error";
  error?: string;
  /** Server memory right after the measured window, MiB. */
  memoryMb?: number;
}

export interface ServerResult {
  name: string;
  displayName: string;
  language: string;
  http: string;
  url: string;
  version?: string;
  notes?: string;
  status: "ok" | "build-failed" | "start-failed";
  error?: string;
  startupMs?: number;
  scenarios: Record<string, ScenarioResult>;
}

export interface Results {
  meta: {
    date: string;
    commit?: string;
    runtime: string;
    vus: number;
    duration: string;
    warmup: string;
    serverWarmup?: string;
    cpus: string;
    memory: string;
    k6?: string;
    host: { platform: string; arch: string; cpu: string; cores: number; memoryGb: number };
  };
  scenarios: { name: string; title: string; description: string }[];
  servers: ServerResult[];
}

interface Validated {
  body: string;
  expectedLength: number;
}

/** Sends the scenario once and compares the response with the expected data. */
async function validate(url: string, scenario: Scenario): Promise<Validated> {
  const body = JSON.stringify({ query: scenario.query, variables: scenario.variables });
  const { status, text } = await postJson(url, body, 10_000);
  if (status !== 200) throw new Error(`HTTP ${status}: ${text.slice(0, 300)}`);
  let json: { data?: unknown; errors?: unknown };
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`response is not JSON: ${text.slice(0, 300)}`);
  }
  if (json.errors) throw new Error(`GraphQL errors: ${JSON.stringify(json.errors).slice(0, 300)}`);
  if (!isDeepStrictEqual(json.data, scenario.expected())) {
    throw new Error(`unexpected data: ${JSON.stringify(json.data).slice(0, 300)}`);
  }
  return { body, expectedLength: text.length };
}

function round(result: LoadResult): LoadResult {
  const r = (n: number) => Math.round(n * 100) / 100;
  const { avg, p50, p90, p95, p99, max } = result.latency;
  return {
    requests: result.requests,
    rps: r(result.rps),
    failRate: Math.round(result.failRate * 1e6) / 1e6,
    latency: { avg: r(avg), p50: r(p50), p90: r(p90), p95: r(p95), p99: r(p99), max: r(max) },
  };
}

async function benchServer(server: ServerDef, scenarios: Scenario[], options: BenchOptions): Promise<ServerResult> {
  const { name, displayName, language, http, url, notes } = server;
  const result: ServerResult = {
    name, displayName, language, http, url, notes,
    version: serverVersion(server),
    status: "ok",
    scenarios: {},
  };

  console.log(`\n${displayName} (${options.runtime})`);
  process.stdout.write("  build ... ");
  if (!build(server, options.runtime)) {
    console.log(`failed, see results/logs/${name}.build.log`);
    return { ...result, status: "build-failed" };
  }
  console.log("ok");

  let running;
  try {
    running = await start(server, options);
  } catch (error) {
    console.log(`  start failed: ${(error as Error).message}`);
    return { ...result, status: "start-failed", error: (error as Error).message };
  }
  result.startupMs = running.startupMs;
  console.log(`  ready in ${running.startupMs} ms`);

  try {
    // Runtimes with a JIT are far from steady state when they first answer.
    // Exercising every scenario up front keeps the first measured scenario
    // from paying for that, which the per-scenario warm-up alone does not.
    if (!options.validateOnly && !/^0+[a-z]*$/.test(options.serverWarmup)) {
      process.stdout.write("  warm-up ... ");
      for (const scenario of scenarios) {
        try {
          const validated = await validate(running.url, scenario);
          runLoad({ url: running.url, vus: options.vus, ...validated, duration: options.serverWarmup });
        } catch {
          // The measured pass below reports the problem.
        }
      }
      console.log("done");
    }
    for (const scenario of scenarios) {
      process.stdout.write(`  ${scenario.name.padEnd(14)} `);
      let validated: Validated;
      try {
        validated = await validate(running.url, scenario);
      } catch (error) {
        result.scenarios[scenario.name] = { status: "invalid", error: (error as Error).message };
        console.log(`INVALID  ${(error as Error).message}`);
        continue;
      }
      if (options.validateOnly) {
        result.scenarios[scenario.name] = { status: "ok" };
        console.log("valid");
        continue;
      }
      try {
        const load = { url: running.url, vus: options.vus, ...validated };
        runLoad({ ...load, duration: options.warmup });
        const measured = round(runLoad({ ...load, duration: options.duration }));
        const memoryMb = running.memoryMb();
        result.scenarios[scenario.name] = {
          status: "ok",
          ...measured,
          memoryMb: memoryMb === undefined ? undefined : Math.round(memoryMb),
        };
        const failures = measured.failRate > 0 ? `  ${(measured.failRate * 100).toFixed(2)}% failed` : "";
        console.log(`${Math.round(measured.rps).toLocaleString("en-US").padStart(9)} req/s  p99 ${measured.latency.p99} ms${failures}`);
      } catch (error) {
        result.scenarios[scenario.name] = { status: "error", error: (error as Error).message };
        console.log(`ERROR  ${(error as Error).message}`);
      }
    }
  } finally {
    await running.stop();
  }
  return result;
}

export async function bench(servers: ServerDef[], scenarios: Scenario[], options: BenchOptions): Promise<Results> {
  const commit = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT, encoding: "utf8" });
  const results: Results = {
    meta: {
      date: new Date().toISOString(),
      commit: commit.status === 0 ? commit.stdout.trim() : undefined,
      runtime: options.runtime,
      vus: options.vus,
      duration: options.duration,
      warmup: options.warmup,
      serverWarmup: options.serverWarmup,
      cpus: options.cpus,
      memory: options.memory,
      k6: k6Version(),
      host: {
        platform: process.platform,
        arch: process.arch,
        cpu: cpus()[0]?.model ?? "unknown",
        cores: cpus().length,
        memoryGb: Math.round(totalmem() / 2 ** 30),
      },
    },
    scenarios: scenarios.map(({ name, title, description }) => ({ name, title, description })),
    servers: [],
  };
  for (const server of servers) results.servers.push(await benchServer(server, scenarios, options));
  return results;
}

/** True when every server built, started and returned valid responses without failed requests. */
export function allPassed(results: Results): boolean {
  return results.servers.every(
    (server) =>
      server.status === "ok" &&
      Object.values(server.scenarios).every((scenario) => scenario.status === "ok" && !scenario.failRate),
  );
}
