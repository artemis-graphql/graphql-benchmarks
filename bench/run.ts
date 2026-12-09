import { spawnSync } from "node:child_process";
import { cpus, totalmem } from "node:os";
import { benchStartup, benchWarm, type Failed, type StartupResult, type WarmResult } from "./cold.ts";
import { k6Version, runLoad, type LoadResult } from "./k6.ts";
import { describePinning, resolvePinning, setActivePin, type CpuPin } from "./pin.ts";
import type { Scenario } from "./scenarios.ts";
import { build, ROOT, serverVersion, start, type RunOptions, type ServerDef } from "./servers.ts";
import { validate, type Validated } from "./validate.ts";

export interface BenchOptions extends RunOptions {
  vus: number;
  duration: string;
  warmup: string;
  /** Load put on every scenario after the server starts, before any measurement. "0" skips it. */
  serverWarmup: string;
  /** Cold starts timed per server by the startup benchmark. 0 skips it. */
  startupRuns: number;
  /** Fresh processes the warm-up benchmark puts under load per server. 0 skips it. */
  warmRuns: number;
  /** Seconds of load in each of those runs. */
  warmSeconds: number;
  /** The scenario both of them send. */
  coldScenario: Scenario;
  /** Validate responses only; skip the load test. */
  validateOnly: boolean;
  /** Pin the server and k6 to separate CPUs on Linux when possible. Defaults to true. */
  pin?: boolean;
}

export interface ScenarioResult extends Partial<LoadResult> {
  status: "ok" | "invalid" | "error";
  error?: string;
  /** Server memory right after the measured window, MiB. */
  memoryMb?: number;
  /** Server CPU time per request over the measured window, ms. */
  cpuMsPerRequest?: number;
  /** Average server CPU cores used over the measured window. */
  cpuCores?: number;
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
  /** How long the process that ran the scenarios took to start. One sample; `startup` has the benchmark. */
  startupMs?: number;
  startup?: StartupResult | Failed;
  warm?: WarmResult | Failed;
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
    /** The scenario the startup and warm-up benchmarks send. */
    coldScenario?: string;
    startupRuns?: number;
    warmRuns?: number;
    warmSeconds?: number;
    cpus: string;
    memory: string;
    /** CPUs pinned to the server and to k6, when CPU pinning was active. */
    cpuset?: CpuPin;
    k6?: string;
    host: { platform: string; arch: string; cpu: string; cores: number; memoryGb: number };
  };
  scenarios: { name: string; title: string; description: string }[];
  servers: ServerResult[];
}

export function roundLoad(result: LoadResult): LoadResult {
  const r = (n: number) => Math.round(n * 100) / 100;
  const { avg, p50, p90, p95, p99, max } = result.latency;
  return {
    requests: result.requests,
    rps: r(result.rps),
    failRate: Math.round(result.failRate * 1e6) / 1e6,
    latency: { avg: r(avg), p50: r(p50), p90: r(p90), p95: r(p95), p99: r(p99), max: r(max) },
  };
}

/** Runs the startup and warm-up benchmarks, each on processes of its own. */
async function benchCold(server: ServerDef, result: ServerResult, options: BenchOptions): Promise<void> {
  const int = (n: number) => Math.round(n).toLocaleString("en-US");
  if (options.startupRuns > 0) {
    process.stdout.write("  startup ... ");
    const startup = await benchStartup(server, options.coldScenario, options, options.startupRuns);
    result.startup = startup;
    console.log(
      "error" in startup
        ? `ERROR  ${startup.error}`
        : `ready in ${int(startup.readyMs.median)} ms, first ${options.coldScenario.name} in ${int(startup.firstQueryMs.median)} ms (median of ${startup.runs})`,
    );
  }
  if (options.warmRuns > 0) {
    process.stdout.write("  warming ... ");
    const warm = await benchWarm(server, options.coldScenario, options, options.warmRuns, options.warmSeconds);
    result.warm = warm;
    if ("error" in warm) console.log(`ERROR  ${warm.error}`);
    else {
      const reached = warm.warmSeconds === null ? "not reached" : `after ${warm.warmSeconds} s`;
      console.log(
        `${Math.round(warm.firstSecondShare * 100)}% of ${int(warm.steadyRps)} req/s in the first second, 90% ${reached}`,
      );
    }
  }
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

  if (!options.validateOnly) await benchCold(server, result, options);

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
        const cpuBefore = await running.cpuMs();
        const raw = runLoad({ ...load, duration: options.duration });
        const cpuAfter = await running.cpuMs();
        const measured = roundLoad(raw);
        const memoryMb = running.memoryMb();
        const cpuDeltaMs =
          cpuBefore !== undefined && cpuAfter !== undefined && cpuAfter >= cpuBefore ? cpuAfter - cpuBefore : undefined;
        const cpuMsPerRequest =
          cpuDeltaMs !== undefined && raw.requests > 0 ? Math.round((cpuDeltaMs / raw.requests) * 1e4) / 1e4 : undefined;
        const cpuCores =
          cpuDeltaMs !== undefined && raw.durationMs > 0 ? Math.round((cpuDeltaMs / raw.durationMs) * 1e3) / 1e3 : undefined;
        result.scenarios[scenario.name] = {
          status: "ok",
          ...measured,
          memoryMb: memoryMb === undefined ? undefined : Math.round(memoryMb),
          cpuMsPerRequest,
          cpuCores,
        };
        const failures = measured.failRate > 0 ? `  ${(measured.failRate * 100).toFixed(2)}% failed` : "";
        const cpu =
          cpuMsPerRequest !== undefined && cpuCores !== undefined
            ? `  ${cpuMsPerRequest.toFixed(cpuMsPerRequest < 1 ? 3 : 2)} ms CPU/req (${cpuCores.toFixed(2)} cores)`
            : "";
        console.log(`${Math.round(measured.rps).toLocaleString("en-US").padStart(9)} req/s  p99 ${measured.latency.p99} ms${cpu}${failures}`);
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
  const plan = options.validateOnly
    ? undefined
    : resolvePinning({ enabled: options.pin ?? true, runtime: options.runtime, cpus: options.cpus });
  if (plan) console.log(describePinning(plan));
  setActivePin(plan?.active ? plan.pin : undefined);

  try {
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
        coldScenario: options.coldScenario.name,
        startupRuns: options.startupRuns,
        warmRuns: options.warmRuns,
        warmSeconds: options.warmSeconds,
        cpus: options.cpus,
        memory: options.memory,
        cpuset: plan?.active ? plan.pin : undefined,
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
  } finally {
    setActivePin(undefined);
  }
}

/** True when every server built, started and returned valid responses without failed requests. */
export function allPassed(results: Results): boolean {
  return results.servers.every(
    (server) =>
      server.status === "ok" &&
      !(server.startup && "error" in server.startup) &&
      !(server.warm && ("error" in server.warm || server.warm.failRate)) &&
      Object.values(server.scenarios).every((scenario) => scenario.status === "ok" && !scenario.failRate),
  );
}
