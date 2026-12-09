import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activePin } from "./pin.ts";
import { ROOT } from "./servers.ts";

export interface LoadResult {
  requests: number;
  /** Requests per second over the measured window. */
  rps: number;
  /** Share of requests that did not return the expected response, 0..1. */
  failRate: number;
  /** Milliseconds. */
  latency: { avg: number; p50: number; p90: number; p95: number; p99: number; max: number };
}

export interface LoadOptions {
  url: string;
  body: string;
  expectedLength: number;
  vus: number;
}

export function k6Version(): string | undefined {
  const result = spawnSync("k6", ["version"], { encoding: "utf8" });
  return result.status === 0 ? /v[\d.]+/.exec(result.stdout)?.[0] : undefined;
}

/** Runs a k6 script with the given environment and returns its parsed summary. */
function runK6(script: string, options: LoadOptions, env: Record<string, string>): any {
  const dir = mkdtempSync(join(tmpdir(), "graphql-benchmarks-"));
  const summary = join(dir, "summary.json");
  try {
    const k6Args = ["run", "--quiet", "--no-usage-report", "--log-output=none", join(ROOT, "k6", script)];
    const k6Cpus = activePin()?.k6;
    const command = k6Cpus ? "taskset" : "k6";
    const args = k6Cpus ? ["-c", k6Cpus, "k6", ...k6Args] : k6Args;
    const result = spawnSync(command, args, {
      env: {
        ...process.env,
        BENCH_URL: options.url,
        BENCH_BODY: options.body,
        BENCH_EXPECTED_LENGTH: String(options.expectedLength),
        BENCH_VUS: String(options.vus),
        BENCH_SUMMARY: summary,
        ...env,
      },
      encoding: "utf8",
      stdio: ["ignore", "ignore", "pipe"],
    });
    if (result.error) throw new Error(`could not run k6: ${result.error.message}`);
    if (result.status !== 0) throw new Error(`k6 exited with ${result.status}: ${result.stderr.trim().slice(-500)}`);
    return JSON.parse(readFileSync(summary, "utf8"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface MeasuredLoadResult extends LoadResult {
  /** Exact wall duration of k6's measured window, ms. */
  durationMs: number;
}

export function runLoad(options: LoadOptions & { duration: string }): MeasuredLoadResult {
  const { metrics, state } = runK6("bench.js", options, { BENCH_DURATION: options.duration });
  const duration = metrics.http_req_duration.values;
  const requests = metrics.http_reqs.values.count;
  const rps = metrics.http_reqs.values.rate;
  const durationMs =
    typeof state?.testRunDurationMs === "number" && state.testRunDurationMs > 0
      ? state.testRunDurationMs
      : rps > 0
        ? (requests / rps) * 1000
        : 0;
  return {
    requests,
    rps,
    durationMs,
    failRate: 1 - metrics.checks.values.rate,
    latency: {
      avg: duration.avg,
      p50: duration.med,
      p90: duration["p(90)"],
      p95: duration["p(95)"],
      p99: duration["p(99)"],
      max: duration.max,
    },
  };
}

export interface CurveResult {
  /** Correct responses received in each second of the run. */
  perSecond: number[];
  /** Share of requests that did not return the expected response, 0..1. */
  failRate: number;
}

/** Puts load on the server for a number of seconds and reports throughput second by second. */
export function runCurve(options: LoadOptions & { seconds: number }): CurveResult {
  const { metrics } = runK6("curve.js", options, { BENCH_SECONDS: String(options.seconds) });
  const perSecond: number[] = [];
  for (let second = 0; second < options.seconds; second++) {
    perSecond.push(metrics[`bench_completed{second:${second}}`]?.values.count ?? 0);
  }
  return { perSecond, failRate: 1 - metrics.checks.values.rate };
}
