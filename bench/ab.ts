// Interleaved A/B benchmark: builds and starts the base and head versions of
// each server side by side on the same machine, then alternates short
// measurement windows between them so runner differences and drift cancel out.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import { join } from "node:path";
import { k6Version, runLoad, type LoadResult } from "./k6.ts";
import { describePinning, resolvePinning, setActivePin, type CpuPin } from "./pin.ts";
import { roundLoad } from "./run.ts";
import type { Scenario } from "./scenarios.ts";
import {
  build,
  loadServers,
  ROOT,
  serverVersion,
  slug,
  start,
  type RunOptions,
  type RunningServer,
  type ServerDef,
} from "./servers.ts";
import { validate, type Validated } from "./validate.ts";

export interface AbOptions extends RunOptions {
  /** Checkout of the base commit whose servers/<name>/ is measured against head. */
  baseDir: string;
  vus: number;
  /** Length of each measured window. */
  duration: string;
  /** Interleaved rounds per scenario (each round measures both base and head once). */
  rounds: number;
  /** Discarded load put on every scenario on both servers right after start. "0" skips it. */
  serverWarmup: string;
  /** Pin the servers and k6 to separate CPUs on Linux when possible. Defaults to true. */
  pin?: boolean;
  /** Called after each server finishes so partial results survive a timeout. */
  onServer?: (results: AbResults) => void;
}

export interface AbRound {
  /** Which version ran first in this round. */
  first: "base" | "head";
  base: LoadResult;
  head: LoadResult;
}

export interface AbScenarioResult {
  status: "ok" | "invalid" | "error";
  error?: string;
  /** Every interleaved round, in the order it ran. */
  rounds: AbRound[];
}

export interface AbServerResult {
  name: string;
  displayName: string;
  language: string;
  http: string;
  url: string;
  baseVersion?: string;
  headVersion?: string;
  status: "ok" | "new" | "removed" | "build-failed" | "start-failed";
  /** Which version failed when status is build-failed or start-failed. */
  failedSide?: "base" | "head";
  error?: string;
  baseStartupMs?: number;
  headStartupMs?: number;
  scenarios: Record<string, AbScenarioResult>;
}

export interface AbResults {
  meta: {
    date: string;
    baseCommit?: string;
    headCommit?: string;
    runtime: string;
    vus: number;
    duration: string;
    rounds: number;
    serverWarmup?: string;
    cpus: string;
    memory: string;
    /** CPUs pinned to the servers and to k6, when CPU pinning was active. */
    cpuset?: CpuPin;
    k6?: string;
    host: { platform: string; arch: string; cpu: string; cores: number; memoryGb: number };
  };
  scenarios: { name: string; title: string; description: string }[];
  servers: AbServerResult[];
}

function gitCommit(dir: string): string | undefined {
  const result = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: dir, encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : undefined;
}

function median(values: number[]): number {
  const sorted = [...values].sort((x, y) => x - y);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const int = (n: number) => Math.round(n).toLocaleString("en-US");
const percent = (ratio: number) => `${ratio > 0 ? "+" : ratio < 0 ? "−" : ""}${(Math.abs(ratio) * 100).toFixed(1)}%`;

async function abServer(
  baseDef: ServerDef,
  headDef: ServerDef,
  scenarios: Scenario[],
  options: AbOptions,
): Promise<AbServerResult> {
  const base: ServerDef = { ...baseDef, tag: "base" };
  const head: ServerDef = { ...headDef, tag: "head" };
  const result: AbServerResult = {
    name: headDef.name,
    displayName: headDef.displayName,
    language: headDef.language,
    http: headDef.http,
    url: headDef.url,
    baseVersion: serverVersion(baseDef),
    headVersion: serverVersion(headDef),
    status: "ok",
    scenarios: {},
  };

  console.log(`\n${headDef.displayName} (${options.runtime}, A/B)`);
  for (const [side, server] of [
    ["base", base],
    ["head", head],
  ] as const) {
    process.stdout.write(`  build ${side} ... `);
    if (!build(server, options.runtime)) {
      const log = `results/logs/${slug(server)}.build.log`;
      console.log(`failed, see ${log}`);
      return { ...result, status: "build-failed", failedSide: side, error: `see ${log}` };
    }
    console.log("ok");
  }

  let baseRunning: RunningServer;
  try {
    baseRunning = await start(base, { ...options, port: options.port });
  } catch (error) {
    console.log(`  start base failed: ${(error as Error).message}`);
    return { ...result, status: "start-failed", failedSide: "base", error: (error as Error).message };
  }
  result.baseStartupMs = baseRunning.startupMs;
  console.log(`  base ready in ${baseRunning.startupMs} ms (port ${options.port})`);

  let headRunning: RunningServer;
  try {
    headRunning = await start(head, { ...options, port: options.port + 1 });
  } catch (error) {
    await baseRunning.stop();
    console.log(`  start head failed: ${(error as Error).message}`);
    return { ...result, status: "start-failed", failedSide: "head", error: (error as Error).message };
  }
  result.headStartupMs = headRunning.startupMs;
  console.log(`  head ready in ${headRunning.startupMs} ms (port ${options.port + 1})`);

  try {
    // Validate every scenario on both servers up front. Each side keeps its
    // own expected response length in case formatting changed between versions.
    const validated = new Map<string, { base: Validated; head: Validated }>();
    for (const scenario of scenarios) {
      let baseValid: Validated;
      try {
        baseValid = await validate(baseRunning.url, scenario);
      } catch (error) {
        result.scenarios[scenario.name] = { status: "invalid", error: `base: ${(error as Error).message}`, rounds: [] };
        continue;
      }
      let headValid: Validated;
      try {
        headValid = await validate(headRunning.url, scenario);
      } catch (error) {
        result.scenarios[scenario.name] = { status: "invalid", error: `head: ${(error as Error).message}`, rounds: [] };
        continue;
      }
      validated.set(scenario.name, { base: baseValid, head: headValid });
    }

    // Warm both servers across every valid scenario once before any measurement
    // so JIT runtimes reach steady state before round 1.
    if (validated.size > 0 && !/^0+[a-z]*$/.test(options.serverWarmup)) {
      process.stdout.write("  warm-up ... ");
      for (const scenario of scenarios) {
        const pair = validated.get(scenario.name);
        if (!pair) continue;
        try {
          runLoad({ url: baseRunning.url, vus: options.vus, ...pair.base, duration: options.serverWarmup });
          runLoad({ url: headRunning.url, vus: options.vus, ...pair.head, duration: options.serverWarmup });
        } catch {
          // The measured rounds below report any load error.
        }
      }
      console.log("done");
    }

    for (let index = 0; index < scenarios.length; index++) {
      const scenario = scenarios[index];
      process.stdout.write(`  ${scenario.name.padEnd(14)} `);
      const pair = validated.get(scenario.name);
      if (!pair) {
        console.log(`INVALID  ${result.scenarios[scenario.name].error}`);
        continue;
      }

      const rounds: AbRound[] = [];
      try {
        for (let round = 0; round < options.rounds; round++) {
          // Flip the order every round, and also stagger the starting side across
          // scenarios so odd round counts remain balanced overall.
          const first: "base" | "head" = (index + round) % 2 === 0 ? "base" : "head";
          const measure = (side: "base" | "head") =>
            roundLoad(
              runLoad({
                url: side === "base" ? baseRunning.url : headRunning.url,
                vus: options.vus,
                ...(side === "base" ? pair.base : pair.head),
                duration: options.duration,
              }),
            );
          const firstSample = measure(first);
          const secondSample = measure(first === "base" ? "head" : "base");
          rounds.push(
            first === "base"
              ? { first, base: firstSample, head: secondSample }
              : { first, base: secondSample, head: firstSample },
          );
        }
        result.scenarios[scenario.name] = { status: "ok", rounds };
        const baseMed = median(rounds.map((r) => r.base.rps));
        const headMed = median(rounds.map((r) => r.head.rps));
        const maxFail = Math.max(...rounds.flatMap((r) => [r.base.failRate, r.head.failRate]));
        const failText = maxFail > 0 ? `  ${(maxFail * 100).toFixed(2)}% failed` : "";
        if (baseMed > 0 && headMed > 0 && rounds.every((r) => r.base.rps > 0)) {
          const delta = headMed / baseMed - 1;
          const spread = Math.max(...rounds.map((r) => Math.abs(r.head.rps / r.base.rps - 1 - delta)));
          const spreadText = rounds.length > 1 ? ` ±${(spread * 100).toFixed(1)}%` : "";
          console.log(
            `${int(baseMed).padStart(7)} → ${int(headMed).padStart(7)} req/s  ${percent(delta).padStart(7)}${spreadText}${failText}`,
          );
        } else {
          console.log(`${int(baseMed).padStart(7)} → ${int(headMed).padStart(7)} req/s${failText}`);
        }
      } catch (error) {
        result.scenarios[scenario.name] = { status: "error", error: (error as Error).message, rounds };
        console.log(`ERROR  ${(error as Error).message}`);
      }
    }
  } finally {
    try {
      await headRunning.stop();
    } finally {
      await baseRunning.stop();
    }
  }
  return result;
}

export async function benchAb(serverNames: string[], scenarios: Scenario[], options: AbOptions): Promise<AbResults> {
  const baseServersDir = join(options.baseDir, "servers");
  if (!existsSync(baseServersDir)) throw new Error(`base checkout has no servers/ directory: ${options.baseDir}`);
  const baseMap = new Map(loadServers(baseServersDir).map((server) => [server.name, server]));
  const headMap = new Map(loadServers().map((server) => [server.name, server]));

  // Both versions get the same CPUs. Only one of them is under load at a time,
  // so they never compete for them, and k6 keeps its own.
  const plan = resolvePinning({ enabled: options.pin ?? true, runtime: options.runtime, cpus: options.cpus });
  console.log(describePinning(plan));

  const results: AbResults = {
    meta: {
      date: new Date().toISOString(),
      baseCommit: gitCommit(options.baseDir),
      headCommit: gitCommit(ROOT),
      runtime: options.runtime,
      vus: options.vus,
      duration: options.duration,
      rounds: options.rounds,
      serverWarmup: options.serverWarmup,
      cpus: options.cpus,
      memory: options.memory,
      cpuset: plan.active ? plan.pin : undefined,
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

  setActivePin(plan.active ? plan.pin : undefined);
  try {
    for (const name of serverNames) {
      const baseDef = baseMap.get(name);
      const headDef = headMap.get(name);
      if (!baseDef && !headDef) {
        throw new Error(`unknown server "${name}"; available: ${[...headMap.keys()].join(", ")}`);
      }
      if (!baseDef && headDef) {
        console.log(`\n${headDef.displayName}: skipped A/B (new in this branch)`);
        results.servers.push({
          name: headDef.name,
          displayName: headDef.displayName,
          language: headDef.language,
          http: headDef.http,
          url: headDef.url,
          headVersion: serverVersion(headDef),
          status: "new",
          scenarios: {},
        });
      } else if (baseDef && !headDef) {
        console.log(`\n${baseDef.displayName}: skipped A/B (removed in this branch)`);
        results.servers.push({
          name: baseDef.name,
          displayName: baseDef.displayName,
          language: baseDef.language,
          http: baseDef.http,
          url: baseDef.url,
          baseVersion: serverVersion(baseDef),
          status: "removed",
          scenarios: {},
        });
      } else {
        results.servers.push(await abServer(baseDef!, headDef!, scenarios, options));
      }
      options.onServer?.(results);
    }
  } finally {
    setActivePin(undefined);
  }
  return results;
}

/** True when every measured server built, started, validated and had no failed requests. */
export function allAbPassed(results: AbResults): boolean {
  return results.servers.every((server) => {
    if (server.status === "new" || server.status === "removed") return true;
    return (
      server.status === "ok" &&
      Object.values(server.scenarios).every(
        (scenario) =>
          scenario.status === "ok" &&
          scenario.rounds.length > 0 &&
          scenario.rounds.every((round) => !round.base.failRate && !round.head.failRate),
      )
    );
  });
}
