import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, openSync, readdirSync, readFileSync } from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";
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

  const deadline = Date.now() + startTimeoutMs;
  while (Date.now() < deadline) {
    if (await ready(url)) return { url, startupMs: Date.now() - startedAt, startedAt, launchMs, memoryMb, stop };
    if (child && child.exitCode !== null) break;
    await sleep(READY_POLL_MS);
  }
  await stop();
  throw new Error(`did not become ready; see results/logs/${slug(server)}.run.log`);
}
