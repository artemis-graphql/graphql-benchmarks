import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { cpus as osCpus } from "node:os";
import { join } from "node:path";
import type { Runtime } from "./servers.ts";

export interface CpuPin {
  /** Linux CPU list for the server (e.g. "0,2" or "0-1"). */
  server: string;
  /** Linux CPU list for k6 (e.g. "1,3" or "2-3"). */
  k6: string;
}

export interface CpuSplit {
  server: number[];
  k6: number[];
  /** True when the server and k6 had to share at least one physical core. */
  sharedPhysicalCore: boolean;
}

export interface Topology {
  /**
   * Physical cores, each as a sorted list of its available sibling CPU IDs,
   * ordered by the core's lowest CPU ID. When topology cannot be read, each
   * available CPU is placed in a group of its own and `known` is false.
   */
  cores: number[][];
  /** False when the kernel's sibling lists could not be read. */
  known: boolean;
}

export type PinningPlan =
  | { active: true; pin: CpuPin; sharedPhysicalCore: boolean; topologyKnown: boolean }
  | { active: false; reason: string };

export interface PlanPinningInput {
  enabled: boolean;
  runtime: Runtime;
  cpus: string;
  platform: NodeJS.Platform;
  topology: () => Topology;
  hasTaskset: () => boolean;
}

const SYS_CPU = "/sys/devices/system/cpu";

/** Parses a Linux CPU list such as "0-1", "0,2" or "0-3,8-11". */
export function parseCpuList(text: string): number[] | undefined {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const cpus = new Set<number>();
  for (const part of trimmed.split(",")) {
    const range = /^(\d+)(?:-(\d+))?$/.exec(part.trim());
    if (!range) return undefined;
    const start = Number(range[1]);
    const end = range[2] === undefined ? start : Number(range[2]);
    if (end < start) return undefined;
    for (let cpu = start; cpu <= end; cpu++) cpus.add(cpu);
  }
  return [...cpus].sort((a, b) => a - b);
}

/** Formats CPU numbers into the compact Linux list form accepted by Docker and taskset. */
export function formatCpuList(cpus: number[]): string {
  const sorted = [...new Set(cpus)].sort((a, b) => a - b);
  const ranges: string[] = [];
  for (let i = 0; i < sorted.length; ) {
    const start = sorted[i];
    let end = start;
    while (i + 1 < sorted.length && sorted[i + 1] === end + 1) end = sorted[++i];
    ranges.push(start === end ? `${start}` : `${start}-${end}`);
    i++;
  }
  return ranges.join(",");
}

/** Extracts `Cpus_allowed_list` from `/proc/self/status` so cpuset cgroups are respected. */
export function parseAllowedCpus(procStatus: string): number[] | undefined {
  const match = /^Cpus_allowed_list:\s*(.+)$/m.exec(procStatus);
  return match ? parseCpuList(match[1]) : undefined;
}

/**
 * Groups available logical CPUs into physical cores using the kernel's sibling
 * lists (from `/sys/devices/system/cpu/cpu<n>/topology/`).
 *
 * When a CPU's sibling list cannot be read, it becomes a group of its own and
 * `known` is false so the caller knows the split is by CPU number only.
 */
export function buildTopology(availableCpus: number[], siblingLists: ReadonlyMap<number, string>): Topology {
  const available = [...new Set(availableCpus)].sort((a, b) => a - b);
  const availableSet = new Set(available);
  const seen = new Set<number>();
  const cores: number[][] = [];
  let knownCount = 0;

  for (const cpu of available) {
    if (seen.has(cpu)) continue;
    const raw = siblingLists.get(cpu);
    const parsed = raw !== undefined ? parseCpuList(raw) : undefined;
    if (parsed && parsed.length > 0) {
      knownCount++;
      const group = parsed.filter((id) => availableSet.has(id) && !seen.has(id));
      if (!group.includes(cpu)) group.push(cpu);
      group.sort((a, b) => a - b);
      for (const id of group) seen.add(id);
      cores.push(group);
    } else {
      seen.add(cpu);
      cores.push([cpu]);
    }
  }

  return { cores, known: available.length > 0 && knownCount === cores.length };
}

/**
 * Splits the host's CPUs between the server and k6.
 *
 * Returns undefined when the host cannot give the server `serverCpus` CPUs
 * while leaving k6 at least one CPU of its own.
 *
 * Strategy:
 * - Pack whole physical cores for the server first (in CPU order), so the
 *   server and k6 stay on disjoint physical cores whenever possible — e.g. on
 *   a 4-vCPU hyperthreaded runner with siblings (0,2) and (1,3), `--cpus 2`
 *   gives the server 0,2 and k6 1,3 instead of splitting both cores. On larger
 *   machines, packing whole cores keeps `--cpus 2` meaning the same 1 physical
 *   core (2 hyperthreads) while handing k6 the full complement.
 * - If the requested count ends partway through a physical core (e.g.
 *   `--cpus 1` on a 4-vCPU hyperthreaded host) and whole physical cores still
 *   remain for k6, leave that core's remaining sibling(s) unused rather than
 *   giving them to k6 so the two still do not share a physical core.
 * - When no whole physical core remains for k6 (e.g. `--cpus 3` on a 4-vCPU
 *   hyperthreaded host, or `--cpus 1` on a 2-vCPU single-core host), give k6
 *   the leftover sibling(s) of the split core. Sharing that core is
 *   unavoidable, but pinning still separates their logical CPUs and removes
 *   CFS quota throttling bursts.
 * - When topology could not be read (`topology.known === false`), every CPU is
 *   its own group, so this gives the first `serverCpus` CPUs to the server and
 *   the rest to k6. That is exact on non-HT hosts and on hosts with adjacent
 *   siblings (0-1, 2-3), and still keeps logical CPUs disjoint otherwise.
 */
export function selectCpuSplit(topology: Topology, serverCpus: number): CpuSplit | undefined {
  if (!Number.isInteger(serverCpus) || serverCpus < 1) return undefined;
  const total = topology.cores.reduce((sum, core) => sum + core.length, 0);
  if (total - serverCpus < 1) return undefined;

  const server: number[] = [];
  const untouchedK6: number[] = [];
  const sharedSiblings: number[] = [];

  for (const core of topology.cores) {
    const need = serverCpus - server.length;
    if (need === 0) {
      untouchedK6.push(...core);
    } else if (core.length <= need) {
      server.push(...core);
    } else {
      server.push(...core.slice(0, need));
      sharedSiblings.push(...core.slice(need));
    }
  }

  // Keep k6 off any physical core the server is using as long as k6 still has
  // at least one untouched physical core of its own.
  const shareCore = untouchedK6.length === 0;
  const k6 = shareCore ? sharedSiblings : untouchedK6;
  server.sort((a, b) => a - b);
  k6.sort((a, b) => a - b);

  return { server, k6, sharedPhysicalCore: shareCore && sharedSiblings.length > 0 };
}

/** Decides whether CPU pinning can be used and which CPUs go to the server and k6. */
export function planPinning(input: PlanPinningInput): PinningPlan {
  if (!input.enabled) return { active: false, reason: "disabled with --no-pin" };
  if (input.platform !== "linux") return { active: false, reason: `host is ${input.platform}, not Linux` };
  if (input.runtime !== "docker") return { active: false, reason: `not used with --runtime ${input.runtime}` };

  const trimmed = input.cpus.trim();
  const serverCount = Number(trimmed);
  if (!trimmed || !Number.isInteger(serverCount) || serverCount < 1) {
    return { active: false, reason: `--cpus ${input.cpus} is not a whole number` };
  }

  const topology = input.topology();
  const total = topology.cores.reduce((sum, core) => sum + core.length, 0);
  const split = selectCpuSplit(topology, serverCount);
  if (!split) {
    return {
      active: false,
      reason: `host has ${total} CPUs, need at least ${serverCount + 1} to pin ${serverCount} to the server and leave k6 at least 1`,
    };
  }

  if (!input.hasTaskset()) return { active: false, reason: "taskset is not installed" };

  return {
    active: true,
    pin: { server: formatCpuList(split.server), k6: formatCpuList(split.k6) },
    sharedPhysicalCore: split.sharedPhysicalCore,
    topologyKnown: topology.known,
  };
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

function readAvailableCpus(sysCpuDir = SYS_CPU, procStatusPath = "/proc/self/status"): number[] {
  const online = readText(join(sysCpuDir, "online"));
  const onlineCpus = online !== undefined ? parseCpuList(online) : undefined;
  const procStatus = readText(procStatusPath);
  const allowedCpus = procStatus !== undefined ? parseAllowedCpus(procStatus) : undefined;

  if (onlineCpus?.length && allowedCpus?.length) {
    const allowed = new Set(allowedCpus);
    const both = onlineCpus.filter((cpu) => allowed.has(cpu));
    if (both.length) return both;
  }
  if (allowedCpus?.length) return allowedCpus;
  if (onlineCpus?.length) return onlineCpus;
  return Array.from({ length: osCpus().length }, (_, i) => i);
}

/** Reads the host's CPU sibling topology from sysfs. */
export function readTopology(sysCpuDir = SYS_CPU, procStatusPath = "/proc/self/status"): Topology {
  const available = readAvailableCpus(sysCpuDir, procStatusPath);
  const siblingLists = new Map<number, string>();
  for (const cpu of available) {
    const topo = join(sysCpuDir, `cpu${cpu}`, "topology");
    const list = readText(join(topo, "thread_siblings_list")) ?? readText(join(topo, "core_cpus_list"));
    if (list !== undefined) siblingLists.set(cpu, list);
  }
  return buildTopology(available, siblingLists);
}

function hasTaskset(): boolean {
  // `-pc <pid>` checks both that taskset is installed and that it supports `-c` CPU lists.
  return spawnSync("taskset", ["-pc", String(process.pid)], { stdio: "ignore" }).status === 0;
}

/** Resolves CPU pinning for the current host and options. */
export function resolvePinning(options: { enabled: boolean; runtime: Runtime; cpus: string }): PinningPlan {
  return planPinning({
    ...options,
    platform: process.platform,
    topology: () => readTopology(),
    hasTaskset,
  });
}

/** Human-readable summary printed at the start of a run. */
export function describePinning(plan: PinningPlan): string {
  if (!plan.active) return `CPU pinning: off (${plan.reason})`;
  const note = !plan.topologyKnown
    ? " (topology unreadable, split by CPU number)"
    : plan.sharedPhysicalCore
      ? " (shares a physical core)"
      : "";
  return `CPU pinning: server on ${plan.pin.server}, k6 on ${plan.pin.k6}${note}`;
}

let currentPin: CpuPin | undefined;

/** Sets the CPU pinning consulted by server starts and k6 runs. */
export function setActivePin(pin: CpuPin | undefined): void {
  currentPin = pin;
}

/** Returns the active CPU pinning, if any. */
export function activePin(): CpuPin | undefined {
  return currentPin;
}
