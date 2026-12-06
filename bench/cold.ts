// Benchmarks of a server that has only just been started: how long it takes
// to answer at all, and how long it then takes to reach its full speed.
// Every sample uses a fresh process, so nothing here is warmed up.
import { runCurve } from "./k6.ts";
import type { Scenario } from "./scenarios.ts";
import { start, type RunOptions, type ServerDef } from "./servers.ts";
import { validate } from "./validate.ts";

export interface Spread {
  median: number;
  min: number;
  max: number;
}

export interface Failed {
  error: string;
}

export interface StartupResult {
  /** Cold starts measured. */
  runs: number;
  /** Launch until the first answer to `{ __typename }`, ms. */
  readyMs: Spread;
  /** Launch until the first correct answer to the cold scenario, ms. */
  firstQueryMs: Spread;
  /** The part of both spent in `docker run`, before the server process exists, ms. Docker only. */
  launchMs?: Spread;
  /** Memory right after the first query, MiB. Median of the runs. */
  idleMemoryMb?: number;
}

export interface WarmResult {
  /** Fresh processes measured. */
  runs: number;
  /** Requests completed in each second after load began. Median of the runs. */
  curve: number[];
  /** Requests per second once throughput has levelled off: the median of the last third of the curve. */
  steadyRps: number;
  /** Throughput of the first second as a share of `steadyRps`, 0..1. */
  firstSecondShare: number;
  /** Seconds of load until throughput stays at or above 90% of `steadyRps`. Null when it never does. */
  warmSeconds: number | null;
  /** The same, for each run on its own. */
  warmSecondsPerRun: (number | null)[];
  /** Share of requests that did not return the expected response, 0..1. Worst run. */
  failRate: number;
}

/** Share of the steady throughput a server has to reach to count as warm. */
export const WARM_SHARE = 0.9;
/** How many consecutive seconds it has to stay there, so that one lucky second does not count. */
const SUSTAIN_SECONDS = 3;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const spread = (values: number[]): Spread => ({
  median: Math.round(median(values)),
  min: Math.min(...values),
  max: Math.max(...values),
});

/** Starts the server from scratch `runs` times and times each start. */
export async function benchStartup(
  server: ServerDef,
  scenario: Scenario,
  options: RunOptions,
  runs: number,
): Promise<StartupResult | Failed> {
  const ready: number[] = [];
  const firstQuery: number[] = [];
  const launch: number[] = [];
  const memory: number[] = [];
  try {
    for (let run = 0; run < runs; run++) {
      const running = await start(server, options);
      try {
        await validate(running.url, scenario);
        firstQuery.push(Date.now() - running.startedAt);
        ready.push(running.startupMs);
        if (running.launchMs !== undefined) launch.push(running.launchMs);
        const memoryMb = running.memoryMb();
        if (memoryMb !== undefined) memory.push(memoryMb);
      } finally {
        await running.stop();
      }
    }
  } catch (error) {
    return { error: (error as Error).message };
  }
  return {
    runs,
    readyMs: spread(ready),
    firstQueryMs: spread(firstQuery),
    launchMs: launch.length === runs ? spread(launch) : undefined,
    idleMemoryMb: memory.length ? Math.round(median(memory)) : undefined,
  };
}

/** Requests per second the curve settles at, and how long it takes to get there. */
export function analyzeCurve(curve: number[]): Pick<WarmResult, "steadyRps" | "firstSecondShare" | "warmSeconds"> {
  const steadyRps = median(curve.slice(-Math.max(SUSTAIN_SECONDS, Math.floor(curve.length / 3))));
  let warmSeconds: number | null = null;
  for (let second = 0; second + SUSTAIN_SECONDS <= curve.length && steadyRps > 0; second++) {
    if (curve.slice(second, second + SUSTAIN_SECONDS).every((rps) => rps >= WARM_SHARE * steadyRps)) {
      warmSeconds = second;
      break;
    }
  }
  return { steadyRps, firstSecondShare: steadyRps > 0 ? curve[0] / steadyRps : 0, warmSeconds };
}

/**
 * Starts the server from scratch `runs` times and puts load on it straight
 * away, recording how throughput develops second by second.
 */
export async function benchWarm(
  server: ServerDef,
  scenario: Scenario,
  options: RunOptions & { vus: number },
  runs: number,
  seconds: number,
): Promise<WarmResult | Failed> {
  const curves: number[][] = [];
  let failRate = 0;
  try {
    for (let run = 0; run < runs; run++) {
      const running = await start(server, options);
      try {
        // One request, to learn the expected response before the load starts.
        const validated = await validate(running.url, scenario);
        const result = runCurve({ url: running.url, vus: options.vus, ...validated, seconds });
        curves.push(result.perSecond);
        failRate = Math.max(failRate, result.failRate);
      } finally {
        await running.stop();
      }
    }
  } catch (error) {
    return { error: (error as Error).message };
  }
  const curve = curves[0].map((_, second) => Math.round(median(curves.map((perSecond) => perSecond[second]))));
  const analysis = analyzeCurve(curve);
  return {
    runs,
    curve,
    steadyRps: Math.round(analysis.steadyRps),
    firstSecondShare: Math.round(analysis.firstSecondShare * 1000) / 1000,
    warmSeconds: analysis.warmSeconds,
    warmSecondsPerRun: curves.map((perSecond) => analyzeCurve(perSecond).warmSeconds),
    failRate: Math.round(failRate * 1e6) / 1e6,
  };
}
