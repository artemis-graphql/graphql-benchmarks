import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { WARM_SHARE, type Spread, type StartupResult, type WarmResult } from "./cold.ts";
import type { Results, ScenarioResult, ServerResult } from "./run.ts";
import { ROOT } from "./servers.ts";

const START = "<!-- results:start -->";
const END = "<!-- results:end -->";

const int = (n: number) => Math.round(n).toLocaleString("en-US");
const ms = (n: number) => (n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(2));
const cpuMs = (n: number) => (n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n >= 1 ? n.toFixed(2) : n.toFixed(3));
const cores = (n: number) => n.toFixed(2);

const hasCpuData = (results: Results) =>
  results.servers.some((server) =>
    Object.values(server.scenarios).some((s) => s.cpuMsPerRequest !== undefined || s.cpuCores !== undefined),
  );

function table(header: string[], rows: string[][], align: string[]): string {
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  return [line(header), line(align), ...rows.map(line)].join("\n");
}

const link = (server: ServerResult) => `[${server.displayName}](${server.url})`;

function cell(server: ServerResult, scenario: ScenarioResult | undefined): string {
  if (server.status !== "ok") return "—";
  if (!scenario) return "—";
  if (scenario.status === "invalid") return "invalid";
  if (scenario.status === "error" || scenario.rps === undefined) return "error";
  return int(scenario.rps) + (scenario.failRate ? " ⚠️" : "");
}

/** Geometric mean of requests per second over the scenarios a server completed. */
function score(server: ServerResult, scenarioNames: string[]): number {
  const rates = scenarioNames.map((name) => server.scenarios[name]?.rps ?? 0);
  if (rates.some((rate) => rate <= 0)) return 0;
  return Math.exp(rates.reduce((sum, rate) => sum + Math.log(rate), 0) / rates.length);
}

function summaryTable(results: Results): string {
  const names = results.scenarios.map((scenario) => scenario.name);
  const servers = [...results.servers].sort((a, b) => score(b, names) - score(a, names));
  return table(
    ["Server", "Language", ...results.scenarios.map((scenario) => scenario.title)],
    servers.map((server) => [link(server), server.language, ...names.map((name) => cell(server, server.scenarios[name]))]),
    [":--", ":--", ...names.map(() => "--:")],
  );
}

function settings(results: Results): string {
  const { meta } = results;
  const limits = meta.runtime === "docker" ? `, each server limited to ${meta.cpus} CPUs and ${meta.memory} of memory` : "";
  const pinning = meta.cpuset ? ` (server on CPUs ${meta.cpuset.server}, k6 on ${meta.cpuset.k6})` : "";
  return (
    `Requests per second, higher is better. ${meta.vus} concurrent connections for ${meta.duration} after a ${meta.warmup} warm-up${limits}${pinning}. ${meta.serverWarmup && !/^0+[a-z]*$/.test(meta.serverWarmup) ? `Each server first takes ${meta.serverWarmup} of discarded load on every scenario. ` : ""}` +
    `Measured ${meta.date.slice(0, 10)} on ${meta.host.cpu} (${meta.host.cores} cores, ${meta.host.memoryGb} GB, ${meta.host.platform}/${meta.host.arch})` +
    `${meta.commit ? ` at commit \`${meta.commit}\`` : ""}.`
  );
}

function cpuCell(server: ServerResult, scenario: ScenarioResult | undefined): string {
  if (server.status !== "ok" || !scenario) return "—";
  if (scenario.status === "invalid") return "invalid";
  if (scenario.status === "error" || scenario.rps === undefined) return "error";
  if (scenario.cpuMsPerRequest === undefined) return "—";
  return cpuMs(scenario.cpuMsPerRequest) + (scenario.failRate ? " ⚠️" : "");
}

function coresCell(server: ServerResult, scenario: ScenarioResult | undefined): string {
  if (server.status !== "ok" || !scenario) return "—";
  if (scenario.status === "invalid") return "invalid";
  if (scenario.status === "error" || scenario.rps === undefined) return "error";
  if (scenario.cpuCores === undefined) return "—";
  return cores(scenario.cpuCores);
}

/** Geometric mean of CPU ms per request over the scenarios a server completed (lower is better). */
function cpuScore(server: ServerResult, scenarioNames: string[]): number {
  const costs = scenarioNames.map((name) => server.scenarios[name]?.cpuMsPerRequest ?? 0);
  if (costs.some((cost) => cost <= 0)) return Infinity;
  return Math.exp(costs.reduce((sum, cost) => sum + Math.log(cost), 0) / costs.length);
}

function cpuSection(results: Results): string[] {
  if (!hasCpuData(results)) return [];
  const names = results.scenarios.map((scenario) => scenario.name);
  const titles = results.scenarios.map((scenario) => scenario.title);
  const align = [":--", ":--", ...names.map(() => "--:")];
  const servers = [...results.servers].sort(
    (a, b) => cpuScore(a, names) - cpuScore(b, names) || score(b, names) - score(a, names),
  );
  const limit = results.meta.runtime === "docker" ? ` Each container is limited to ${results.meta.cpus} CPUs.` : "";
  return [
    "",
    "## CPU time",
    "",
    table(
      ["Server", "Language", ...titles],
      servers.map((server) => [link(server), server.language, ...names.map((name) => cpuCell(server, server.scenarios[name]))]),
      align,
    ),
    "",
    "Server CPU milliseconds per request over the measured window, lower is better. " +
      "Servers are ordered by the geometric mean of their CPU time per request across all scenarios. " +
      "Unlike throughput, CPU time per request stays comparable across single-core and multi-core servers and when the load generator is the bottleneck.",
    "",
    "### Cores used",
    "",
    table(
      ["Server", "Language", ...titles],
      servers.map((server) => [link(server), server.language, ...names.map((name) => coresCell(server, server.scenarios[name]))]),
      align,
    ),
    "",
    `Average CPU cores used by each server during each scenario's measured window (CPU time divided by window duration).${limit}`,
  ];
}

export function readmeBlock(results: Results): string {
  const parts = [
    ...(hasCpuData(results) ? ["CPU time"] : []),
    "latency",
    "memory",
    ...(results.servers.some((server) => server.startup || server.warm) ? ["startup", "warm-up"] : []),
  ];
  const list = `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  return `${summaryTable(results)}\n\n${settings(results)}\n\n[Full report with ${list}](./REPORT.md)`;
}

const measured = <T extends object>(value: T | { error: string } | undefined): T | undefined =>
  value && !("error" in value) ? value : undefined;

function serversTable(results: Results): string {
  // Results written before the startup benchmark existed only have the one sample.
  const legacy = !results.servers.some((server) => server.startup);
  const rows = results.servers.map((server) => [
    link(server),
    server.version ?? "",
    server.language,
    server.http,
    ...(legacy ? [server.status === "ok" && server.startupMs !== undefined ? `${int(server.startupMs)} ms` : server.status] : []),
    server.notes ?? "",
  ]);
  const text = table(
    ["Server", "Version", "Language", "HTTP stack", ...(legacy ? ["Startup"] : []), "Notes"],
    rows,
    [":--", ":--", ":--", ":--", ...(legacy ? ["--:"] : []), ":--"],
  );
  if (!legacy) return text;
  const docker = results.meta.runtime === "docker" ? ", including container start" : "";
  return `${text}\n\nStartup is the time from launching the server until it answers its first GraphQL request${docker}.`;
}

/** Servers that were not measured by one of the cold benchmarks, as list items. */
function unmeasured(results: Results, key: "startup" | "warm"): string[] {
  return results.servers
    .filter((server) => !measured<object>(server[key]))
    .map((server) => {
      const value = server[key];
      const reason = server.status !== "ok" ? server.status : value && "error" in value ? value.error : "not run";
      return `- ${server.displayName}: not measured (${reason.replaceAll("\n", " ").slice(0, 200)})`;
    });
}

function startupSection(results: Results): string[] {
  const { meta } = results;
  const rows = results.servers
    .flatMap((server) => {
      const startup = measured<StartupResult>(server.startup);
      return startup ? [{ server, startup }] : [];
    })
    .sort((a, b) => a.startup.readyMs.median - b.startup.readyMs.median);
  if (!results.servers.some((server) => server.startup)) return [];

  const docker = rows.some(({ startup }) => startup.launchMs);
  const range = ({ min, max }: Spread) => `${int(min)}–${int(max)} ms`;
  const out = ["", "## Startup", ""];
  if (rows.length) {
    out.push(
      table(
        ["Server", "Ready", "Range", `First \`${meta.coldScenario}\``, ...(docker ? ["Container launch"] : []), "Memory"],
        rows.map(({ server, startup }) => [
          link(server),
          `${int(startup.readyMs.median)} ms`,
          range(startup.readyMs),
          `${int(startup.firstQueryMs.median)} ms`,
          ...(docker ? [startup.launchMs ? `${int(startup.launchMs.median)} ms` : ""] : []),
          startup.idleMemoryMb === undefined ? "" : `${int(startup.idleMemoryMb)} MiB`,
        ]),
        [":--", "--:", "--:", "--:", ...(docker ? ["--:"] : []), "--:"],
      ),
      "",
    );
  }
  out.push(
    `Lower is better. Each server is started from scratch ${meta.startupRuns} times; the table shows the median, and the range from the fastest start to the slowest. ` +
      "**Ready** is the time from launching the server until it answers `{ __typename }`. " +
      `**First \`${meta.coldScenario}\`** is the time from launch until it has also returned a correct response to that scenario, which includes whatever a server puts off until its first real query. ` +
      (docker
        ? "**Container launch** is the part of both that `docker run` takes to create and start the container, before the server's process exists. "
        : "") +
      "**Memory** is the server's memory right after that first query, before any load.",
  );
  const skipped = unmeasured(results, "startup");
  if (skipped.length) out.push("", ...skipped);
  return out;
}

const BARS = "▁▂▃▄▅▆▇█";

/** One character per second, scaled to the highest second of the curve. */
function sparkline(curve: number[]): string {
  const top = Math.max(...curve, 1);
  return curve.map((value) => BARS[Math.min(BARS.length - 1, Math.floor((value / top) * BARS.length))]).join("");
}

function warmSection(results: Results): string[] {
  const { meta } = results;
  if (!results.servers.some((server) => server.warm)) return [];
  const rows = results.servers
    .flatMap((server) => {
      const warm = measured<WarmResult>(server.warm);
      return warm ? [{ server, warm }] : [];
    })
    .sort(
      (a, b) =>
        (a.warm.warmSeconds ?? Infinity) - (b.warm.warmSeconds ?? Infinity) ||
        b.warm.firstSecondShare - a.warm.firstSecondShare,
    );

  const share = `${Math.round(WARM_SHARE * 100)}%`;
  const reached = (seconds: number | null) => (seconds === null ? "never" : seconds === 0 ? "< 1 s" : `${seconds} s`);
  const out = ["", "## Warm-up", ""];
  if (rows.length) {
    out.push(
      table(
        ["Server", `Time to ${share}`, "Per run", "First second", "Full speed", `Throughput, second by second`],
        rows.map(({ server, warm }) => [
          link(server),
          reached(warm.warmSeconds),
          warm.warmSecondsPerRun.map(reached).join(", "),
          `${Math.round(warm.firstSecondShare * 100)}%`,
          `${int(warm.steadyRps)} req/s` + (warm.failRate ? " ⚠️" : ""),
          `\`${sparkline(warm.curve)}\``,
        ]),
        [":--", "--:", "--:", "--:", "--:", ":--"],
      ),
      "",
    );
  }
  const limits = meta.runtime === "docker" ? `, limited to ${meta.cpus} CPUs` : "";
  out.push(
    `How long a freshly started server takes to reach its full speed. Each server is started from scratch ${meta.warmRuns} times and put under load at once: ` +
      `${meta.vus} concurrent connections sending \`${meta.coldScenario}\` for ${meta.warmSeconds} seconds${limits}. The numbers come from the median of the runs, second by second.`,
    "",
    `- **Full speed** is the median throughput over the last third of the run. Compare it with the scenario's own table below: a server that is much slower here was still warming up when the run ended.`,
    `- **Time to ${share}** is how long the load has run when throughput reaches ${share} of full speed and stays there for three seconds. **Per run** is the same for each run on its own, to show how much it varies.`,
    "- **First second** is the throughput of the first second of load, as a share of full speed.",
    "- The last column draws one bar per second, scaled to that server's own best second.",
    "",
    "Runtimes that compile at run time warm up by handling requests, so these times belong to this load and this CPU limit. A server that receives less traffic takes longer to warm up, and one with more cores to spare for its compiler takes less.",
  );
  const skipped = unmeasured(results, "warm");
  if (skipped.length) out.push("", ...skipped);
  return out;
}

export function renderReport(results: Results): string {
  const out: string[] = [
    "# Benchmark report",
    "",
    "Generated by `node bench/cli.ts report`. Do not edit by hand.",
    "",
    "## Summary",
    "",
    summaryTable(results),
    "",
    settings(results),
    "",
    "Servers are ordered by the geometric mean of their requests per second across all scenarios. " +
      "`invalid` means the server returned a wrong response and was not measured; ⚠️ means some requests failed under load.",
    ...cpuSection(results),
    "",
    "## Servers",
    "",
    serversTable(results),
    ...startupSection(results),
    ...warmSection(results),
    "",
    "## Scenarios",
  ];

  for (const scenario of results.scenarios) {
    const measured = results.servers
      .filter((server) => server.scenarios[scenario.name]?.rps !== undefined)
      .sort((a, b) => server_rps(b, scenario.name) - server_rps(a, scenario.name));
    const skipped = results.servers.filter((server) => !measured.includes(server));
    const best = measured.length ? server_rps(measured[0], scenario.name) : 0;

    out.push("", `### ${scenario.title}`, "", scenario.description, "");
    if (measured.length) {
      const showCpu = measured.some(
        (server) =>
          server.scenarios[scenario.name].cpuMsPerRequest !== undefined ||
          server.scenarios[scenario.name].cpuCores !== undefined,
      );
      out.push(
        table(
          ["Server", "Requests/s", "Relative", "p50", "p95", "p99", "Max", "Failed", ...(showCpu ? ["CPU/req", "Cores"] : []), "Memory"],
          measured.map((server) => {
            const s = server.scenarios[scenario.name];
            const latency = s.latency!;
            return [
              link(server),
              int(s.rps!),
              `${((s.rps! / best) * 100).toFixed(0)}%`,
              `${ms(latency.p50)} ms`,
              `${ms(latency.p95)} ms`,
              `${ms(latency.p99)} ms`,
              `${ms(latency.max)} ms`,
              s.failRate ? `${(s.failRate * 100).toFixed(2)}%` : "0",
              ...(showCpu
                ? [
                    s.cpuMsPerRequest === undefined ? "" : `${cpuMs(s.cpuMsPerRequest)} ms`,
                    s.cpuCores === undefined ? "" : cores(s.cpuCores),
                  ]
                : []),
              s.memoryMb === undefined ? "" : `${int(s.memoryMb)} MiB`,
            ];
          }),
          [":--", "--:", "--:", "--:", "--:", "--:", "--:", "--:", ...(showCpu ? ["--:", "--:"] : []), "--:"],
        ),
      );
    }
    for (const server of skipped) {
      const s = server.scenarios[scenario.name];
      const reason = server.status !== "ok" ? server.status : (s?.error ?? s?.status ?? "not run");
      out.push("", `- ${server.displayName}: not measured (${reason.replaceAll("\n", " ").slice(0, 200)})`);
    }
  }
  return out.join("\n") + "\n";
}

function server_rps(server: ServerResult, scenario: string): number {
  return server.scenarios[scenario]?.rps ?? 0;
}

/** Writes REPORT.md and refreshes the results block in README.md. */
export function writeReport(results: Results): void {
  writeFileSync(join(ROOT, "REPORT.md"), renderReport(results));
  const readmePath = join(ROOT, "README.md");
  const readme = readFileSync(readmePath, "utf8");
  const start = readme.indexOf(START);
  const end = readme.indexOf(END);
  if (start === -1 || end === -1) throw new Error("README.md is missing the results markers");
  writeFileSync(readmePath, `${readme.slice(0, start + START.length)}\n\n${readmeBlock(results)}\n\n${readme.slice(end)}`);
}
