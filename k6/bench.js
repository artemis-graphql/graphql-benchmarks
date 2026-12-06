import http from "k6/http";
import { check } from "k6";

// Driven by bench/k6.ts, which passes everything through the environment.
const url = __ENV.BENCH_URL;
const body = __ENV.BENCH_BODY;
const expectedLength = Number(__ENV.BENCH_EXPECTED_LENGTH);
const params = { headers: { "Content-Type": "application/json", Accept: "application/json" } };

export const options = {
  vus: Number(__ENV.BENCH_VUS),
  duration: __ENV.BENCH_DURATION,
  summaryTrendStats: ["avg", "min", "med", "p(90)", "p(95)", "p(99)", "max"],
};

export default function () {
  const res = http.post(url, body, params);
  // The runner has already compared the full response with the expected data
  // and recorded its length, so a length comparison is a cheap integrity check.
  check(res, { ok: (r) => r.status === 200 && r.body.length === expectedLength });
}

export function handleSummary(data) {
  return { [__ENV.BENCH_SUMMARY]: JSON.stringify(data) };
}
