import type { Results, ServerResult } from "./run.ts";

/** First line of the comment, which is how the workflow finds the one to update. */
export const MARKER = "<!-- benchmark-delta -->";

/** Share of the untouched servers' changes that the noise threshold covers. */
const NOISE_QUANTILE = 0.95;
/** The threshold when too few untouched servers exist to measure the noise. */
const FALLBACK_NOISE = 0.05;
/** Unchanged servers a scenario needs before their median counts as the runner's shift. */
const MIN_UNTOUCHED = 3;

/** Paths outside servers/ that change what every server's numbers mean. */
const HARNESS = [/^bench\//, /^k6\//, /^schema\.graphql$/, /^\.node-version$/, /^\.github\/workflows\/benchmark\.yml$/];

const int = (n: number) => Math.round(n).toLocaleString("en-US");
const percent = (ratio: number, digits = 1) => `${ratio > 0 ? "+" : ratio < 0 ? "−" : ""}${(Math.abs(ratio) * 100).toFixed(digits)}%`;

function table(header: string[], rows: string[][]): string {
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  return [line(header), line(header.map((_, i) => (i ? "--:" : ":--"))), ...rows.map(line)].join("\n");
}

function quantile(sorted: number[], q: number): number {
  const at = q * (sorted.length - 1);
  const low = Math.floor(at);
  return sorted[low] + (sorted[Math.min(low + 1, sorted.length - 1)] - sorted[low]) * (at - low);
}

/** What a server did on a scenario when it has no requests per second to show. */
function unmeasured(server: ServerResult | undefined, scenario: string): string {
  if (!server) return "—";
  if (server.status !== "ok") return server.status;
  const result = server.scenarios[scenario];
  return !result ? "—" : result.status === "ok" ? "error" : result.status;
}

interface Change {
  server: ServerResult;
  scenario: string;
  before: number;
  after: number;
  /** Relative change in requests per second: 0.1 is 10% faster. */
  delta: number;
}

/**
 * The servers a pull request changes, from the paths it touches. `all` is set
 * when it changes the runner, the load script or the schema, which every
 * server's numbers depend on.
 */
export function touchedServers(paths: string[]): { all: boolean; names: Set<string> } {
  const names = new Set<string>();
  let all = false;
  for (const path of paths) {
    const server = /^servers\/([^/]+)\//.exec(path);
    if (server) names.add(server[1]);
    else if (HARNESS.some((pattern) => pattern.test(path))) all = true;
  }
  return { all, names };
}

/**
 * A pull request comment that sets the results of a run next to those of the
 * base branch. The two were measured by different runs, often on different
 * machines, so the servers the pull request leaves alone are used to measure
 * what the runner did on its own, and that is taken out of the other numbers.
 */
export function renderComparison(before: Results, after: Results, changedPaths?: string[]): string {
  const touched = changedPaths ? touchedServers(changedPaths) : undefined;
  const isTouched = (server: ServerResult) => !touched || touched.all || touched.names.has(server.name);
  const baseline = new Map(before.servers.map((server) => [server.name, server]));
  const scenarios = after.scenarios.filter((scenario) => before.scenarios.some(({ name }) => name === scenario.name));

  const changes = new Map<string, Change>();
  const key = (server: ServerResult, scenario: string) => `${server.name}\n${scenario}`;
  for (const server of after.servers) {
    for (const { name } of scenarios) {
      const was = baseline.get(server.name)?.scenarios[name]?.rps;
      const now = server.scenarios[name]?.rps;
      if (was && now) changes.set(key(server, name), { server, scenario: name, before: was, after: now, delta: now / was - 1 });
    }
  }

  // What the same code did between the two runs is the runner, not the change.
  // Each scenario gets its own shift, because a different machine does not slow
  // every kind of work down equally.
  const untouched = [...changes.values()].filter((change) => !isTouched(change.server));
  const shifts = new Map<string, number>();
  for (const { name } of scenarios) {
    const deltas = untouched.filter((change) => change.scenario === name).map((change) => change.delta).sort((x, y) => x - y);
    if (deltas.length >= MIN_UNTOUCHED) shifts.set(name, quantile(deltas, 0.5));
  }
  const adjusted = shifts.size === scenarios.length && scenarios.length > 0;
  /** The change with the runner's own shift taken out, when that is known. */
  const net = (change: Change) => (adjusted ? (1 + change.delta) / (1 + shifts.get(change.scenario)!) - 1 : change.delta);
  const spread = untouched.map((change) => Math.abs(net(change))).sort((x, y) => x - y);
  const noise = adjusted ? quantile(spread, NOISE_QUANTILE) : FALLBACK_NOISE;
  const title = (scenario: string) => scenarios.find(({ name }) => name === scenario)?.title ?? scenario;

  const servers = [...after.servers].sort((x, y) => Number(isTouched(y)) - Number(isTouched(x)));
  const mark = (server: ServerResult) => (touched && !touched.all && isTouched(server) ? " ✏️" : "");
  const geomean = (deltas: number[]) => Math.exp(deltas.reduce((sum, delta) => sum + Math.log(1 + delta), 0) / deltas.length) - 1;

  const deltaRows = servers.map((server) => {
    const own = scenarios.flatMap(({ name }) => changes.get(key(server, name)) ?? []);
    return [
      server.displayName + mark(server),
      ...scenarios.map(({ name }) => {
        const change = changes.get(key(server, name));
        if (!change) return server.scenarios[name]?.rps ? "new" : unmeasured(server, name);
        const text = percent(net(change)) + (server.scenarios[name].failRate ? " ⚠️" : "");
        return Math.abs(net(change)) > noise ? `**${text}**` : text;
      }),
      own.length ? percent(geomean(own.map(net))) : "—",
    ];
  });
  if (adjusted) {
    const all = scenarios.map(({ name }) => shifts.get(name)!);
    deltaRows.push(["_Runner (taken out above)_", ...all.map((shift) => `_${percent(shift)}_`), `_${percent(geomean(all))}_`]);
  }

  const absoluteRows = servers.map((server) => [
    server.displayName,
    ...scenarios.map(({ name }) => {
      const was = baseline.get(server.name)?.scenarios[name]?.rps;
      const now = server.scenarios[name]?.rps;
      return `${was ? int(was) : unmeasured(baseline.get(server.name), name)} → ${now ? int(now) : unmeasured(server, name)}`;
    }),
  ]);

  const commit = (results: Results) => (results.meta.commit ? `\`${results.meta.commit}\`` : "an unknown commit");
  const out = [
    MARKER,
    "## Benchmark delta",
    "",
    `Change in requests per second: this run at ${commit(after)} against the base branch's results, ` +
      `measured ${before.meta.date.slice(0, 10)} at ${commit(before)}. Positive is faster.`,
    "",
  ];

  // Why the numbers may differ for reasons other than the change.
  const host = (results: Results) => `${results.meta.host.cpu} (${results.meta.host.cores} cores)`;
  if (host(before) !== host(after)) {
    out.push(`> [!WARNING]`, `> The two runs used different machines: ${host(before)} before, ${host(after)} now.`, "");
  }
  const formatCpuset = (results: Results) =>
    results.meta.cpuset ? `server ${results.meta.cpuset.server}, k6 ${results.meta.cpuset.k6}` : undefined;
  const diffs = (["vus", "duration", "warmup", "serverWarmup", "cpus", "memory", "runtime", "k6"] as const)
    .filter((name) => before.meta[name] !== after.meta[name])
    .map((name) => `\`${name}\` ${before.meta[name] ?? "unset"} → ${after.meta[name] ?? "unset"}`);
  if (formatCpuset(before) !== formatCpuset(after)) {
    diffs.push(`\`cpuset\` ${formatCpuset(before) ?? "unset"} → ${formatCpuset(after) ?? "unset"}`);
  }
  if (diffs.length) {
    out.push(`> [!WARNING]`, `> The two runs used different settings: ${diffs.join(", ")}.`, "");
  }

  if (adjusted) {
    const worst = untouched.reduce((x, y) => (Math.abs(net(y)) > Math.abs(net(x)) ? y : x));
    const count = new Set(untouched.map((change) => change.server.name)).size;
    out.push(
      `The ${count} servers this pull request does not change show what the runner did on its own: the last row is their median change in each scenario, ` +
        `and it is taken out of every other number in the table. What is left of their own changes is the noise: ` +
        `${percent(quantile(spread, 0.5)).replace("+", "±")} at the median and ${percent(net(worst))} at most (${worst.server.displayName}, ${title(worst.scenario)}). ` +
        `Changes in **bold** are larger than ${Math.round(NOISE_QUANTILE * 100)}% of theirs (±${(noise * 100).toFixed(1)}%). ✏️ marks the servers this pull request changes.`,
    );
  } else {
    out.push(
      `${touched?.all ? "This pull request changes the benchmark itself, so no server is left to show what the runner did on its own" : "Too few unchanged servers to show what the runner did on its own"}: ` +
        `these are the raw changes between the two runs. Changes in **bold** are larger than ±${(noise * 100).toFixed(0)}%; hosted runners often differ by more than that between runs.`,
    );
  }

  out.push(
    "",
    table(["Server", ...scenarios.map((scenario) => scenario.title), "Geometric mean"], deltaRows),
    "",
    "<details>",
    "<summary>Requests per second, before → after</summary>",
    "",
    table(["Server", ...scenarios.map((scenario) => scenario.title)], absoluteRows),
    "",
    "</details>",
  );

  const removed = before.servers.filter((server) => !after.servers.some(({ name }) => name === server.name));
  if (removed.length) out.push("", `Not in this run: ${removed.map((server) => server.displayName).join(", ")}.`);
  return out.join("\n") + "\n";
}
