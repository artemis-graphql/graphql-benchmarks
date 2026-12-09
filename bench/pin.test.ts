import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { renderComparison } from "./compare.ts";
import {
  buildTopology,
  describePinning,
  formatCpuList,
  parseAllowedCpus,
  parseCpuList,
  planPinning,
  readTopology,
  selectCpuSplit,
} from "./pin.ts";
import { readmeBlock, renderReport } from "./report.ts";
import type { Results } from "./run.ts";

function siblingsMap(entries: Record<number, string>): Map<number, string> {
  return new Map(Object.entries(entries).map(([cpu, list]) => [Number(cpu), list]));
}

test("parseCpuList and formatCpuList handle ranges, lists and invalid input", () => {
  assert.deepEqual(parseCpuList("0-1\n"), [0, 1]);
  assert.deepEqual(parseCpuList("0,2"), [0, 2]);
  assert.deepEqual(parseCpuList("0-2,4,6-7"), [0, 1, 2, 4, 6, 7]);
  assert.deepEqual(parseCpuList(""), []);
  assert.equal(parseCpuList("3-1"), undefined);
  assert.equal(parseCpuList("0,foo"), undefined);

  assert.equal(formatCpuList([0]), "0");
  assert.equal(formatCpuList([0, 1]), "0-1");
  assert.equal(formatCpuList([2, 0]), "0,2");
  assert.equal(formatCpuList([1, 2, 3, 5, 6, 7]), "1-3,5-7");
  assert.equal(formatCpuList([0, 1, 4]), "0-1,4");
});

test("parseAllowedCpus reads Cpus_allowed_list from /proc/self/status", () => {
  const status = "Name:\tnode\nCpus_allowed:\tf\nCpus_allowed_list:\t0-1,4-5\nMems_allowed:\t1\n";
  assert.deepEqual(parseAllowedCpus(status), [0, 1, 4, 5]);
  assert.equal(parseAllowedCpus("Name:\tnode\n"), undefined);
});

test("4-vCPU hyperthreaded runner with adjacent siblings (0-1 and 2-3)", () => {
  const topo = buildTopology([0, 1, 2, 3], siblingsMap({ 0: "0-1", 1: "0-1", 2: "2-3", 3: "2-3" }));
  assert.equal(topo.known, true);
  assert.deepEqual(topo.cores, [[0, 1], [2, 3]]);

  const split = selectCpuSplit(topo, 2);
  assert.deepEqual(split, { server: [0, 1], k6: [2, 3], sharedPhysicalCore: false });
});

test("4-vCPU hyperthreaded runner with interleaved siblings (0,2 and 1,3)", () => {
  const topo = buildTopology([0, 1, 2, 3], siblingsMap({ 0: "0,2", 1: "1,3", 2: "0,2", 3: "1,3" }));
  assert.equal(topo.known, true);
  assert.deepEqual(topo.cores, [[0, 2], [1, 3]]);

  assert.deepEqual(selectCpuSplit(topo, 2), { server: [0, 2], k6: [1, 3], sharedPhysicalCore: false });
  // --cpus 1 leaves sibling 2 idle so k6 stays on the untouched physical core (1,3).
  assert.deepEqual(selectCpuSplit(topo, 1), { server: [0], k6: [1, 3], sharedPhysicalCore: false });
  // --cpus 3 uses both physical cores, so k6 has to share the second core on CPU 3.
  assert.deepEqual(selectCpuSplit(topo, 3), { server: [0, 1, 2], k6: [3], sharedPhysicalCore: true });
  // --cpus 4 leaves nothing for k6.
  assert.equal(selectCpuSplit(topo, 4), undefined);
});

test("2-vCPU machine (single HT core vs two physical cores)", () => {
  const ht = buildTopology([0, 1], siblingsMap({ 0: "0-1", 1: "0-1" }));
  assert.equal(selectCpuSplit(ht, 2), undefined);
  assert.deepEqual(selectCpuSplit(ht, 1), { server: [0], k6: [1], sharedPhysicalCore: true });

  const twoCores = buildTopology([0, 1], siblingsMap({ 0: "0", 1: "1" }));
  assert.equal(selectCpuSplit(twoCores, 2), undefined);
  assert.deepEqual(selectCpuSplit(twoCores, 1), { server: [0], k6: [1], sharedPhysicalCore: false });
});

test("many-core machines pack whole physical cores", () => {
  const eightInterleaved = buildTopology(
    [0, 1, 2, 3, 4, 5, 6, 7],
    siblingsMap({ 0: "0,4", 1: "1,5", 2: "2,6", 3: "3,7", 4: "0,4", 5: "1,5", 6: "2,6", 7: "3,7" }),
  );
  assert.deepEqual(selectCpuSplit(eightInterleaved, 2), {
    server: [0, 4],
    k6: [1, 2, 3, 5, 6, 7],
    sharedPhysicalCore: false,
  });
  assert.deepEqual(selectCpuSplit(eightInterleaved, 4), {
    server: [0, 1, 4, 5],
    k6: [2, 3, 6, 7],
    sharedPhysicalCore: false,
  });
  // Odd count leaves sibling 5 idle so server and k6 do not share core 1.
  assert.deepEqual(selectCpuSplit(eightInterleaved, 3), {
    server: [0, 1, 4],
    k6: [2, 3, 6, 7],
    sharedPhysicalCore: false,
  });

  const sixteen = Array.from({ length: 16 }, (_, i) => i);
  const sixteenMap = new Map(sixteen.map((cpu) => [cpu, `${cpu % 8},${(cpu % 8) + 8}`]));
  const sixteenTopo = buildTopology(sixteen, sixteenMap);
  const split16 = selectCpuSplit(sixteenTopo, 2)!;
  assert.equal(formatCpuList(split16.server), "0,8");
  assert.equal(formatCpuList(split16.k6), "1-7,9-15");
  assert.equal(split16.sharedPhysicalCore, false);

  const nonHt = buildTopology(
    [0, 1, 2, 3, 4, 5, 6, 7],
    new Map([0, 1, 2, 3, 4, 5, 6, 7].map((c) => [c, String(c)])),
  );
  assert.deepEqual(selectCpuSplit(nonHt, 2), {
    server: [0, 1],
    k6: [2, 3, 4, 5, 6, 7],
    sharedPhysicalCore: false,
  });
});

test("unreadable and partial topology degrades to a numerical split", () => {
  const unreadable = buildTopology([0, 1, 2, 3], new Map());
  assert.equal(unreadable.known, false);
  assert.deepEqual(selectCpuSplit(unreadable, 2), { server: [0, 1], k6: [2, 3], sharedPhysicalCore: false });

  const partial = buildTopology([0, 1, 2, 3], siblingsMap({ 0: "0,2", 2: "0,2" }));
  assert.equal(partial.known, false);
  assert.deepEqual(selectCpuSplit(partial, 2), { server: [0, 2], k6: [1, 3], sharedPhysicalCore: false });
});

test("readTopology reads sysfs sibling lists and respects Cpus_allowed_list", () => {
  const dir = mkdtempSync(join(tmpdir(), "graphql-bench-sysfs-"));
  try {
    writeFileSync(join(dir, "online"), "0-3\n");
    for (const [cpu, file, content] of [
      [0, "thread_siblings_list", "0,2\n"],
      [1, "core_cpus_list", "1,3\n"],
      [2, "thread_siblings_list", "0,2\n"],
      [3, "core_cpus_list", "1,3\n"],
    ] as const) {
      const topoDir = join(dir, `cpu${cpu}`, "topology");
      mkdirSync(topoDir, { recursive: true });
      writeFileSync(join(topoDir, file), content);
    }
    const statusPath = join(dir, "status");
    writeFileSync(statusPath, "Cpus_allowed_list:\t0-3\n");

    const full = readTopology(dir, statusPath);
    assert.equal(full.known, true);
    assert.deepEqual(full.cores, [[0, 2], [1, 3]]);

    // Restricted cpuset cgroup: only CPUs 0 and 1 allowed.
    writeFileSync(statusPath, "Cpus_allowed_list:\t0-1\n");
    const restricted = readTopology(dir, statusPath);
    assert.equal(restricted.known, true);
    assert.deepEqual(restricted.cores, [[0], [1]]);

    // Missing sysfs topology files: falls back cleanly with known = false.
    const emptySys = join(dir, "empty-sys");
    mkdirSync(emptySys);
    writeFileSync(join(emptySys, "online"), "0-3\n");
    const missing = readTopology(emptySys, join(dir, "no-such-status"));
    assert.equal(missing.known, false);
    assert.deepEqual(missing.cores, [[0], [1], [2], [3]]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("planPinning handles every fallback reason and active output", () => {
  const fourInterleaved = () =>
    buildTopology([0, 1, 2, 3], siblingsMap({ 0: "0,2", 1: "1,3", 2: "0,2", 3: "1,3" }));
  const base = {
    enabled: true,
    runtime: "docker" as const,
    cpus: "2",
    platform: "linux" as NodeJS.Platform,
    topology: fourInterleaved,
    hasTaskset: () => true,
  };

  const active = planPinning(base);
  assert.deepEqual(active, {
    active: true,
    pin: { server: "0,2", k6: "1,3" },
    sharedPhysicalCore: false,
    topologyKnown: true,
  });
  assert.equal(describePinning(active), "CPU pinning: server on 0,2, k6 on 1,3");

  assert.equal(
    describePinning(planPinning({ ...base, enabled: false })),
    "CPU pinning: off (disabled with --no-pin)",
  );
  assert.equal(
    describePinning(planPinning({ ...base, platform: "darwin" })),
    "CPU pinning: off (host is darwin, not Linux)",
  );
  assert.equal(
    describePinning(planPinning({ ...base, runtime: "native" })),
    "CPU pinning: off (not used with --runtime native)",
  );
  assert.equal(
    describePinning(planPinning({ ...base, cpus: "1.5" })),
    "CPU pinning: off (--cpus 1.5 is not a whole number)",
  );
  assert.equal(
    describePinning(planPinning({ ...base, cpus: "0" })),
    "CPU pinning: off (--cpus 0 is not a whole number)",
  );
  assert.equal(
    describePinning(planPinning({ ...base, hasTaskset: () => false })),
    "CPU pinning: off (taskset is not installed)",
  );
  assert.equal(
    describePinning(
      planPinning({ ...base, topology: () => buildTopology([0, 1], siblingsMap({ 0: "0-1", 1: "0-1" })) }),
    ),
    "CPU pinning: off (host has 2 CPUs, need at least 3 to pin 2 to the server and leave k6 at least 1)",
  );
  assert.equal(
    describePinning(planPinning({ ...base, topology: () => buildTopology([0, 1, 2, 3], new Map()) })),
    "CPU pinning: server on 0-1, k6 on 2-3 (topology unreadable, split by CPU number)",
  );
  assert.equal(
    describePinning(planPinning({ ...base, cpus: "3" })),
    "CPU pinning: server on 0-2, k6 on 3 (shares a physical core)",
  );
});

test("report and compare render cpuset when present and stay unchanged when absent", () => {
  const sample: Results = {
    meta: {
      date: "2026-12-08T00:00:00.000Z",
      commit: "abc1234",
      runtime: "docker",
      vus: 50,
      duration: "15s",
      warmup: "5s",
      serverWarmup: "5s",
      cpus: "2",
      memory: "2g",
      host: { platform: "linux", arch: "x64", cpu: "AMD EPYC", cores: 4, memoryGb: 16 },
    },
    scenarios: [{ name: "hello", title: "Hello", description: "Constant field." }],
    servers: [
      {
        name: "demo",
        displayName: "Demo",
        language: "Rust",
        http: "axum",
        url: "https://example.com",
        status: "ok",
        scenarios: {
          hello: {
            status: "ok",
            requests: 150000,
            rps: 10000,
            failRate: 0,
            latency: { avg: 5, p50: 4, p90: 8, p95: 9, p99: 12, max: 20 },
          },
        },
      },
    ],
  };

  const withoutPin = readmeBlock(sample);
  assert.ok(withoutPin.includes("each server limited to 2 CPUs and 2g of memory. Each server first takes"));
  assert.ok(!withoutPin.includes("server on CPUs"));

  const pinned: Results = { ...sample, meta: { ...sample.meta, cpuset: { server: "0,2", k6: "1,3" } } };
  const withPin = readmeBlock(pinned);
  assert.ok(withPin.includes("each server limited to 2 CPUs and 2g of memory (server on CPUs 0,2, k6 on 1,3)."));
  assert.ok(renderReport(pinned).includes("(server on CPUs 0,2, k6 on 1,3)"));

  assert.ok(!renderComparison(sample, sample).includes("different settings"));
  assert.ok(renderComparison(sample, pinned).includes("`cpuset` unset → server 0,2, k6 1,3"));
});
