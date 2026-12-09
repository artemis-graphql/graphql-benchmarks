import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, openSync, readdirSync, readFileSync } from "node:fs";
import { request, type RequestOptions } from "node:http";
import { connect } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { activePin } from "./pin.ts";

export const ROOT = resolve(import.meta.dirname, "..");
export const SERVERS_DIR = join(ROOT, "servers");
export const LOG_DIR = join(ROOT, "results", "logs");

export interface ServerDef {
  /** Directory name under servers/. */
  name: string;
  displayName: string;
  language: string;
  /** The HTTP stack the GraphQL library is served with. */
  http: string;
  url: string;
  /** Where to read the library version from, relative to the server directory. */
  version?: { file: string; pattern: string };
  /** Commands for running without Docker, executed in the server directory. */
  native: { build: string; start: string };
  /** Anything a reader needs to know to interpret this server's numbers. */
  notes?: string;
  /** Optional suffix that separates two instances of the same server (for A/B runs). */
  tag?: string;
  dir: string;
}

export type Runtime = "docker" | "native";

export interface RunOptions {
  runtime: Runtime;
  port: number;
  cpus: string;
  memory: string;
}

export function loadServers(serversDir = SERVERS_DIR): ServerDef[] {
  return readdirSync(serversDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(serversDir, entry.name, "server.json")))
    .map((entry) => {
      const dir = join(serversDir, entry.name);
      const def = JSON.parse(readFileSync(join(dir, "server.json"), "utf8"));
      return { ...def, name: entry.name, dir } as ServerDef;
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function serverVersion(server: ServerDef): string | undefined {
  if (!server.version) return undefined;
  try {
    const text = readFileSync(join(server.dir, server.version.file), "utf8");
    return new RegExp(server.version.pattern).exec(text)?.[1];
  } catch {
    return undefined;
  }
}

export const slug = (server: ServerDef) => (server.tag ? `${server.name}-${server.tag}` : server.name);
const image = (server: ServerDef) => `graphql-benchmarks/${slug(server)}`;
const container = (server: ServerDef) => `graphql-benchmarks-${slug(server)}`;

function logFile(server: ServerDef, kind: string): number {
  mkdirSync(LOG_DIR, { recursive: true });
  return openSync(join(LOG_DIR, `${slug(server)}.${kind}.log`), "w");
}

/** Builds the server. Output goes to results/logs/<server>.build.log. */
export function build(server: ServerDef, runtime: Runtime): boolean {
  const log = logFile(server, "build");
  const stdio = ["ignore", log, log] as const;
  const result =
    runtime === "docker"
      ? spawnSync("docker", ["build", "-t", image(server), "."], { cwd: server.dir, stdio: [...stdio] })
      : spawnSync("sh", ["-c", server.native.build], { cwd: server.dir, stdio: [...stdio] });
  return result.status === 0;
}

export interface RunningServer {
  url: string;
  /** Time from launching the server until it answered its first GraphQL request. */
  startupMs: number;
  /** When the server was launched, as a `Date.now()` timestamp. */
  startedAt: number;
  /** The part of the startup spent in `docker run` creating and starting the container. Docker only. */
  launchMs?: number;
  /** Resident memory of the server in MiB, or undefined when it cannot be measured. */
  memoryMb(): number | undefined;
  /** Cumulative CPU time of the server in milliseconds, or undefined when it cannot be measured. */
  cpuMs(): Promise<number | undefined>;
  stop(): Promise<void>;
}

function portOpen(port: number): Promise<boolean> {
  return new Promise((done) => {
    const socket = connect({ port, host: "127.0.0.1" });
    socket.once("connect", () => (socket.destroy(), done(true)));
    socket.once("error", () => done(false));
  });
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function waitForPort(port: number, open: boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await portOpen(port)) === open) return true;
    await sleep(100);
  }
  return false;
}

export interface PostResult {
  status: number;
  text: string;
}

/**
 * Posts a JSON body on a fresh connection.
 *
 * The load test blocks the event loop for its whole duration, so a pooled
 * keep-alive connection (as `fetch` uses) would sit idle past the server's
 * keep-alive timeout and fail when reused for the next request.
 */
export function postJson(url: string, body: string, timeoutMs: number): Promise<PostResult> {
  return new Promise((done, fail) => {
    const req = request(
      url,
      {
        method: "POST",
        agent: false,
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "Content-Length": Buffer.byteLength(body),
          Connection: "close",
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => done({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
        res.on("error", fail);
      },
    );
    req.on("timeout", () => req.destroy(new Error(`no response within ${timeoutMs} ms`)));
    req.on("error", fail);
    req.end(body);
  });
}

async function ready(url: string): Promise<boolean> {
  try {
    const res = await postJson(url, JSON.stringify({ query: "{ __typename }" }), 2000);
    return res.status === 200;
  } catch {
    return false;
  }
}

function parseMemory(text: string): number | undefined {
  // `docker stats` prints e.g. "123.4MiB / 2GiB".
  const match = /([\d.]+)\s*(KiB|MiB|GiB|kB|MB|GB)/.exec(text);
  if (!match) return undefined;
  const scale: Record<string, number> = { KiB: 1 / 1024, kB: 1 / 1000, MiB: 1, MB: 1, GiB: 1024, GB: 1000 };
  return Number(match[1]) * scale[match[2]];
}

let cachedDockerHost: string | undefined;

function dockerHost(): string {
  if (cachedDockerHost !== undefined) return cachedDockerHost;
  if (process.env.DOCKER_HOST) return (cachedDockerHost = process.env.DOCKER_HOST);
  const inspected = spawnSync("docker", ["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"], {
    encoding: "utf8",
  });
  const fromContext = inspected.status === 0 ? inspected.stdout.trim() : "";
  if (fromContext) return (cachedDockerHost = fromContext);
  const macSock = join(homedir(), ".docker", "run", "docker.sock");
  if (!existsSync("/var/run/docker.sock") && existsSync(macSock)) {
    return (cachedDockerHost = `unix://${macSock}`);
  }
  return (cachedDockerHost = "unix:///var/run/docker.sock");
}

/**
 * Reads a container's cumulative CPU time in milliseconds from the Docker
 * Engine stats API (`one-shot=true` returns a single snapshot without the
 * 1-second delta wait, and works for minimal/distroless/scratch images too).
 */
export function dockerStatsCpuMs(host: string, containerName: string, timeoutMs = 5_000): Promise<number | undefined> {
  const path = `/containers/${encodeURIComponent(containerName)}/stats?stream=false&one-shot=true`;
  let reqOptions: RequestOptions;
  if (host.startsWith("unix://")) {
    reqOptions = {
      socketPath: host.slice("unix://".length),
      path,
      method: "GET",
      agent: false,
      headers: { Connection: "close" },
      timeout: timeoutMs,
    };
  } else if (host.startsWith("http://") || host.startsWith("tcp://")) {
    if (process.env.DOCKER_TLS_VERIFY && process.env.DOCKER_TLS_VERIFY !== "0") return Promise.resolve(undefined);
    let parsed: URL;
    try {
      parsed = new URL(host.replace(/^tcp:\/\//, "http://"));
    } catch {
      return Promise.resolve(undefined);
    }
    reqOptions = {
      hostname: parsed.hostname,
      port: parsed.port || 2375,
      path,
      method: "GET",
      agent: false,
      headers: { Connection: "close" },
      timeout: timeoutMs,
    };
  } else {
    return Promise.resolve(undefined);
  }

  return new Promise((done) => {
    const req = request(reqOptions, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        if (res.statusCode !== 200) return done(undefined);
        try {
          const stats = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          const totalUsage = stats?.cpu_stats?.cpu_usage?.total_usage;
          done(typeof totalUsage === "number" && Number.isFinite(totalUsage) && totalUsage >= 0 ? totalUsage / 1e6 : undefined);
        } catch {
          done(undefined);
        }
      });
      res.on("error", () => done(undefined));
    });
    req.on("timeout", () => {
      req.destroy();
      done(undefined);
    });
    req.on("error", () => done(undefined));
    req.end();
  });
}

/** Parses `ps` cumulative CPU time (`MM:SS.cc`, `HH:MM:SS`, or `DD-HH:MM:SS`) into milliseconds. */
export function parsePsTimeMs(text: string): number | undefined {
  const match = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(text.trim());
  if (!match) return undefined;
  const days = Number(match[1] ?? 0);
  const hours = Number(match[2] ?? 0);
  const minutes = Number(match[3]);
  const seconds = Number(match[4]);
  return (((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000;
}

/** Parses process group id and total CPU ticks (`utime + stime`) from Linux `/proc/<pid>/stat`. */
export function parseProcStat(stat: string): { pgrp: number; ticks: number } | undefined {
  const close = stat.lastIndexOf(")");
  if (close === -1) return undefined;
  const fields = stat.slice(close + 2).trim().split(/\s+/);
  const pgrp = Number(fields[2]);
  const ticks = Number(fields[11]) + Number(fields[12]);
  if (!Number.isFinite(pgrp) || !Number.isFinite(ticks) || ticks < 0) return undefined;
  return { pgrp, ticks };
}

let cachedClkTck: number | undefined;

function linuxClkTck(): number {
  if (cachedClkTck !== undefined) return cachedClkTck;
  const result = spawnSync("getconf", ["CLK_TCK"], { encoding: "utf8" });
  const parsed = result.status === 0 ? Number(result.stdout.trim()) : NaN;
  return (cachedClkTck = Number.isFinite(parsed) && parsed > 0 ? parsed : 100);
}

function processGroupCpuMs(pgid: number): number | undefined {
  // On Linux, /proc/<pid>/stat gives clock-tick (typically 10 ms) precision,
  // whereas procps `ps` rounds `time` to whole seconds.
  if (process.platform === "linux") {
    try {
      let ticks = 0;
      let found = false;
      for (const entry of readdirSync("/proc")) {
        if (!/^\d+$/.test(entry)) continue;
        let stat: string;
        try {
          stat = readFileSync(`/proc/${entry}/stat`, "utf8");
        } catch {
          continue;
        }
        const parsed = parseProcStat(stat);
        if (parsed && parsed.pgrp === pgid) {
          ticks += parsed.ticks;
          found = true;
        }
      }
      return found ? (ticks * 1000) / linuxClkTck() : undefined;
    } catch {
      // Fall back to `ps` if /proc is unavailable.
    }
  }
  const ps = spawnSync("ps", ["-axo", "pgid=,time="], { encoding: "utf8" });
  if (ps.status !== 0) return undefined;
  let totalMs = 0;
  let found = false;
  for (const line of (ps.stdout ?? "").split("\n")) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 2 || Number(parts[0]) !== pgid) continue;
    const ms = parsePsTimeMs(parts[1]);
    if (ms !== undefined) {
      totalMs += ms;
      found = true;
    }
  }
  return found ? totalMs : undefined;
}

/** Pause between readiness probes. It bounds how precisely startup can be timed. */
const READY_POLL_MS = 10;

/** Starts a built server and waits until it answers GraphQL requests. */
export async function start(server: ServerDef, options: RunOptions, startTimeoutMs = 120_000): Promise<RunningServer> {
  const { port, runtime } = options;
  if (await portOpen(port)) throw new Error(`port ${port} is already in use`);

  const url = `http://127.0.0.1:${port}/graphql`;
  const log = logFile(server, "run");
  let child: ChildProcess | undefined;
  let launchMs: number | undefined;

  // Removing a leftover container is not part of the server's startup.
  if (runtime === "docker") spawnSync("docker", ["rm", "-f", container(server)], { stdio: "ignore" });
  const startedAt = Date.now();

  if (runtime === "docker") {
    // Host networking keeps Docker's userland proxy out of the request path.
    // It is only reliable on Linux, so other platforms publish the port.
    const network =
      process.platform === "linux" ? ["--network", "host"] : ["--publish", `127.0.0.1:${port}:${port}`];
    // When pinned, --cpuset-cpus replaces --cpus so the container gets dedicated
    // CPUs without CFS quota bursts.
    const serverCpus = activePin()?.server;
    const cpuLimit = serverCpus ? ["--cpuset-cpus", serverCpus] : ["--cpus", options.cpus];
    const args = [
      "run", "--detach", "--name", container(server), ...network,
      ...cpuLimit, "--memory", options.memory,
      "--env", `PORT=${port}`, image(server),
    ];
    const result = spawnSync("docker", args, { stdio: ["ignore", log, log] });
    if (result.status !== 0) throw new Error("docker run failed");
    launchMs = Date.now() - startedAt;
  } else {
    child = spawn("sh", ["-c", `exec ${server.native.start}`], {
      cwd: server.dir,
      env: { ...process.env, PORT: String(port) },
      stdio: ["ignore", log, log],
      detached: true,
    });
  }

  const stop = async () => {
    if (runtime === "docker") {
      spawnSync("docker", ["logs", container(server)], { stdio: ["ignore", log, log] });
      spawnSync("docker", ["rm", "-f", container(server)], { stdio: "ignore" });
    } else if (child?.pid) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // already gone
      }
    }
    await waitForPort(port, false, 15_000);
  };

  const memoryMb = () => {
    if (runtime === "docker") {
      const stats = spawnSync("docker", ["stats", "--no-stream", "--format", "{{.MemUsage}}", container(server)], {
        encoding: "utf8",
      });
      return parseMemory(stats.stdout ?? "");
    }
    // The server was started as a process group leader; sum the group's RSS.
    const ps = spawnSync("ps", ["-axo", "pgid=,rss="], { encoding: "utf8" });
    let kb = 0;
    for (const line of (ps.stdout ?? "").split("\n")) {
      const [pgid, rss] = line.trim().split(/\s+/).map(Number);
      if (pgid === child?.pid) kb += rss;
    }
    return kb > 0 ? kb / 1024 : undefined;
  };

  const cpuMs = async (): Promise<number | undefined> => {
    if (runtime === "docker") return dockerStatsCpuMs(dockerHost(), container(server));
    if (!child?.pid) return undefined;
    return processGroupCpuMs(child.pid);
  };

  const deadline = Date.now() + startTimeoutMs;
  while (Date.now() < deadline) {
    if (await ready(url)) return { url, startupMs: Date.now() - startedAt, startedAt, launchMs, memoryMb, cpuMs, stop };
    if (child && child.exitCode !== null) break;
    await sleep(READY_POLL_MS);
  }
  await stop();
  throw new Error(`did not become ready; see results/logs/${slug(server)}.run.log`);
}
