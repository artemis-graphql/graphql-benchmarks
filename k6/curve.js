import http from "k6/http";
import { check } from "k6";
import { Counter } from "k6/metrics";

// Driven by bench/k6.ts. Like bench.js, but also counts the responses that
// arrive in each second of the run, so the runner can see throughput change
// over time instead of one average.
const url = __ENV.BENCH_URL;
const body = __ENV.BENCH_BODY;
const expectedLength = Number(__ENV.BENCH_EXPECTED_LENGTH);
const seconds = Number(__ENV.BENCH_SECONDS);
const params = { headers: { "Content-Type": "application/json", Accept: "application/json" } };

const completed = new Counter("bench_completed");

// k6 only reports a tagged slice of a metric in the summary when a threshold
// refers to it, so every second gets a threshold that always passes.
const thresholds = {};
for (let second = 0; second < seconds; second++) thresholds[`bench_completed{second:${second}}`] = ["count>=0"];

export const options = {
  vus: Number(__ENV.BENCH_VUS),
  duration: `${seconds}s`,
  thresholds,
};

export function setup() {
  return { startedAt: Date.now() };
}

export default function ({ startedAt }) {
  const res = http.post(url, body, params);
  if (check(res, { ok: (r) => r.status === 200 && r.body.length === expectedLength })) {
    completed.add(1, { second: String(Math.floor((Date.now() - startedAt) / 1000)) });
  }
}

export function handleSummary(data) {
  return { [__ENV.BENCH_SUMMARY]: JSON.stringify(data) };
}
