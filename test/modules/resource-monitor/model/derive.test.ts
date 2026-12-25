import { describe, expect, it } from "vitest";

import type { Attribution } from "../../../../src/modules/resource-monitor/model/attribution";
import { deriveSample } from "../../../../src/modules/resource-monitor/model/derive";
import type { GroupId } from "../../../../src/modules/resource-monitor/model/types";
import { processRow, rawSnapshot } from "../fixtures";

function attributionOf(entries: readonly (readonly [number, GroupId])[]): Attribution {
  const groups = new Map<string, GroupId>();
  for (const [pid, id] of entries) groups.set(`${pid}:1700000000000`, id);
  return { groups, names: new Map(), remote: [] };
}

describe("deriveSample", () => {
  it("normalizes CPU to the whole machine", () => {
    const before = rawSnapshot([processRow({ pid: 10, cpuTime: 0 })]);
    const after = rawSnapshot([processRow({ pid: 10, cpuTime: 1, memory: 100 })], {}, 1_000);
    const sample = deriveSample(before, after, 1_000, 16, attributionOf([[10, "opencode"]]));
    // one full core for one second on a 16-core machine
    expect(sample.groups[0]).toMatchObject({
      id: "opencode",
      cpuPct: 6.25,
      memory: 100,
      processes: 1,
    });
  });

  it("has no CPU on the first sample and none for a process new in this tick", () => {
    const first = deriveSample(
      undefined,
      rawSnapshot([processRow({ pid: 10 })]),
      1_000,
      8,
      attributionOf([[10, "mcp"]]),
    );
    expect(first.groups.every((group) => group.cpuPct === undefined)).toBe(true);
    const before = rawSnapshot([processRow({ pid: 10, cpuTime: 5 })]);
    const after = rawSnapshot([processRow({ pid: 11, cpuTime: 5 })], {}, 1_000);
    const next = deriveSample(before, after, 1_000, 8, attributionOf([[11, "mcp"]]));
    expect(next.groups.find((group) => group.id === "mcp")).toMatchObject({ processes: 1 });
    expect(next.groups.find((group) => group.id === "mcp")?.cpuPct).toBeUndefined();
  });

  it("keeps an unknown previous CPU out of the tick a process becomes tracked", () => {
    const before = rawSnapshot([processRow({ pid: 10, cpuTime: Number.NaN })]);
    const after = rawSnapshot([processRow({ pid: 10, cpuTime: 120, memory: 100 })], {}, 1_000);
    const sample = deriveSample(before, after, 1_000, 8, attributionOf([[10, "mcp"]]));
    const mcp = sample.groups.find((group) => group.id === "mcp");
    expect(mcp).toMatchObject({ memory: 100, processes: 1 });
    expect(mcp?.cpuPct).toBeUndefined();
    const next = rawSnapshot([processRow({ pid: 10, cpuTime: 121, memory: 100 })], {}, 2_000);
    const settled = deriveSample(after, next, 1_000, 8, attributionOf([[10, "mcp"]]));
    expect(settled.groups.find((group) => group.id === "mcp")?.cpuPct).toBeCloseTo(12.5);
  });

  it("sums groups from a partition where every measured pid is in exactly one group", () => {
    const before = rawSnapshot([
      processRow({ pid: 1, cpuTime: 10, memory: 10 }),
      processRow({ pid: 2, cpuTime: 10, memory: 20 }),
      processRow({ pid: 3, cpuTime: 10, memory: 30 }),
    ]);
    const after = rawSnapshot(
      [
        processRow({ pid: 1, cpuTime: 11, memory: 10 }),
        processRow({ pid: 2, cpuTime: 11, memory: 20 }),
        processRow({ pid: 3, cpuTime: 11, memory: 30 }),
      ],
      {},
      1_000,
    );
    const sample = deriveSample(
      before,
      after,
      1_000,
      4,
      attributionOf([
        [1, "opencode"],
        [2, "mcp"],
        [3, "shared"],
      ]),
    );
    const memory = sample.groups.reduce((sum, group) => sum + group.memory, 0);
    const cpu = sample.groups.reduce((sum, group) => sum + (group.cpuPct ?? 0), 0);
    expect(memory).toBe(60);
    expect(cpu).toBeCloseTo((3 / 4) * 100);
    expect(sample.groups.map((group) => group.id)).toEqual([
      "opencode",
      "harness",
      "mcp",
      "shared",
      "unattributed",
    ]);
  });

  it("ignores a process that is not in the partition", () => {
    const before = rawSnapshot([processRow({ pid: 1 }), processRow({ pid: 2 })]);
    const after = rawSnapshot([processRow({ pid: 1 }), processRow({ pid: 2 })], {}, 1_000);
    const sample = deriveSample(before, after, 1_000, 8, attributionOf([[1, "opencode"]]));
    expect(sample.groups.reduce((sum, group) => sum + group.processes, 0)).toBe(1);
  });

  it("clamps a backwards counter to zero", () => {
    const before = rawSnapshot([processRow({ pid: 1, cpuTime: 10 })]);
    const after = rawSnapshot([processRow({ pid: 1, cpuTime: 9 })], {}, 1_000);
    const sample = deriveSample(before, after, 1_000, 4, attributionOf([[1, "opencode"]]));
    expect(sample.groups[0]?.cpuPct).toBe(0);
  });

  it("derives system CPU from busy over total and system memory as total minus free", () => {
    const before = rawSnapshot([], {
      busyTime: 100,
      totalTime: 400,
      totalMemory: 1_000,
      freeMemory: 500,
    });
    const after = rawSnapshot(
      [],
      { busyTime: 320, totalTime: 800, totalMemory: 1_000, freeMemory: 250 },
      1_000,
    );
    const sample = deriveSample(before, after, 1_000, 8, attributionOf([]));
    expect(sample.system.cpuPct).toBeCloseTo((220 / 400) * 100);
    expect(sample.system).toMatchObject({ usedMemory: 750, totalMemory: 1_000 });
  });

  it("has no system CPU when the system counters did not advance", () => {
    const raw = rawSnapshot([], { busyTime: 100, totalTime: 400 });
    expect(deriveSample(raw, raw, 1_000, 8, attributionOf([])).system.cpuPct).toBeUndefined();
  });

  it("lists one row per process, biggest first, with a child indented under its parent", () => {
    const snapshot = rawSnapshot([
      processRow({ pid: 1, ppid: 0, memory: 10 }),
      processRow({ pid: 2, ppid: 1, memory: 5 }),
      processRow({ pid: 3, ppid: 0, memory: 20 }),
    ]);
    const sample = deriveSample(
      snapshot,
      snapshot,
      1_000,
      8,
      attributionOf([
        [1, "opencode"],
        [2, "opencode"],
        [3, "opencode"],
      ]),
    );
    expect(sample.rows?.map((row) => [row.label, row.depth])).toEqual([
      ["node · pid 3", 0],
      ["node · pid 1", 0],
      ["node · pid 2", 1],
    ]);
  });

  it("orders rows by memory, then pid, whatever order they were discovered in", () => {
    const processes = [
      processRow({ pid: 4, ppid: 0, memory: 20 }),
      processRow({ pid: 1, ppid: 0, memory: 10 }),
      processRow({ pid: 3, ppid: 0, memory: 20 }),
      processRow({ pid: 2, ppid: 0, memory: 30 }),
    ];
    const owners = attributionOf(processes.map((row) => [row.pid, "opencode"]));
    for (const found of [processes, [...processes].reverse()]) {
      const snapshot = rawSnapshot(found);
      const sample = deriveSample(snapshot, snapshot, 1_000, 8, owners);
      expect(sample.rows?.map((row) => row.label)).toEqual([
        "node · pid 2",
        "node · pid 3",
        "node · pid 4",
        "node · pid 1",
      ]);
    }
  });

  it("keeps a larger child under its smaller parent, with siblings biggest first", () => {
    const snapshot = rawSnapshot([
      processRow({ pid: 1, ppid: 0, memory: 10 }),
      processRow({ pid: 2, ppid: 1, memory: 30 }),
      processRow({ pid: 3, ppid: 1, memory: 20 }),
    ]);
    const sample = deriveSample(
      snapshot,
      snapshot,
      1_000,
      8,
      attributionOf([
        [1, "opencode"],
        [2, "opencode"],
        [3, "opencode"],
      ]),
    );
    expect(sample.rows?.map((row) => [row.label, row.depth])).toEqual([
      ["node · pid 1", 0],
      ["node · pid 2", 1],
      ["node · pid 3", 1],
    ]);
  });

  it("labels an unnamed Electron child by its role, keeping the pid", () => {
    const snapshot = rawSnapshot([
      processRow({
        pid: 1,
        name: "OpenCode.exe",
        command: '"C:/app/OpenCode.exe" --type=renderer --user-data-dir="C:/data"',
        memory: 10,
      }),
      processRow({
        pid: 2,
        name: "OpenCode.exe",
        command:
          '"C:/app/OpenCode.exe" --type=utility --utility-sub-type=network.mojom.NetworkService',
        memory: 5,
      }),
      processRow({ pid: 3, name: "OpenCode.exe", command: '"C:/app/OpenCode.exe"', memory: 4 }),
    ]);
    const sample = deriveSample(
      snapshot,
      snapshot,
      1_000,
      8,
      attributionOf([
        [1, "opencode"],
        [2, "opencode"],
        [3, "opencode"],
      ]),
    );
    expect(sample.rows?.map((row) => row.label)).toEqual([
      "Window · pid 1",
      "Network service · pid 2",
      "OpenCode.exe · pid 3",
    ]);
  });

  it("labels a matched process by its configured name and the rest by executable and pid", () => {
    const snapshot = rawSnapshot([
      processRow({ pid: 1, name: "hindsight-api.exe", memory: 10 }),
      processRow({ pid: 2, name: "postgres.exe", memory: 5 }),
    ]);
    const attribution: Attribution = {
      groups: new Map([
        ["1:1700000000000", "shared"],
        ["2:1700000000000", "shared"],
      ]),
      names: new Map([["1:1700000000000", "hindsight"]]),
      remote: [],
    };
    const sample = deriveSample(snapshot, snapshot, 1_000, 8, attribution);
    expect(sample.rows?.map((row) => row.label)).toEqual(["hindsight", "postgres.exe · pid 2"]);
  });

  it("labels the runtime row with its plugins and marks the Desktop process", () => {
    const snapshot = rawSnapshot([
      processRow({ pid: 1, memory: 10 }),
      processRow({ pid: 2, memory: 5 }),
    ]);
    const attribution: Attribution = {
      groups: new Map([
        ["1:1700000000000", "opencode"],
        ["2:1700000000000", "opencode"],
      ]),
      names: new Map(),
      remote: [],
      runtime: { key: "1:1700000000000", plugins: ["opencode-bastion", "superpowers"] },
      desktop: "2:1700000000000",
    };
    const sample = deriveSample(snapshot, snapshot, 1_000, 8, attribution);
    expect(sample.rows?.[0]).toMatchObject({
      label: "Server + JS plugins (shared runtime)",
      detail: "opencode-bastion, superpowers",
    });
    // The Desktop process is named by its row alone; a leftover note would say nothing new.
    expect(sample.rows?.[1]?.detail).toBeUndefined();
  });

  it("adds a configured remote MCP as a name-only row with no local numbers", () => {
    const snapshot = rawSnapshot([processRow({ pid: 1, memory: 10 })]);
    const attribution: Attribution = {
      groups: new Map([["1:1700000000000", "mcp"]]),
      names: new Map([["1:1700000000000", "playwright"]]),
      remote: ["docs"],
    };
    const sample = deriveSample(snapshot, snapshot, 1_000, 8, attribution);
    expect(sample.rows?.map((row) => row.label)).toEqual(["playwright", "docs"]);
    expect(sample.rows?.[1]?.remote).toBe(true);
    expect(sample.rows?.[1]?.memory).toBeUndefined();
    expect(sample.rows?.[1]?.cpuPct).toBeUndefined();
    // A configured remote server has no process, so it never changes the group totals.
    expect(sample.groups.find((group) => group.id === "mcp")?.processes).toBe(1);
  });

  it("adds a pid when one configured name labels more than one row", () => {
    const snapshot = rawSnapshot([
      processRow({ pid: 10 }),
      processRow({ pid: 11 }),
      processRow({ pid: 12 }),
    ]);
    const attribution: Attribution = {
      groups: new Map([
        ["10:1700000000000", "opencode"],
        ["11:1700000000000", "opencode"],
        ["12:1700000000000", "mcp"],
      ]),
      names: new Map([
        ["10:1700000000000", "Hindsight PostgreSQL"],
        ["11:1700000000000", "Hindsight PostgreSQL"],
        ["12:1700000000000", "browse"],
      ]),
      remote: [],
    };
    const sample = deriveSample(snapshot, snapshot, 1_000, 8, attribution);
    const labels = sample.rows?.map((row) => row.label) ?? [];
    expect(labels).toContain("Hindsight PostgreSQL · pid 10");
    expect(labels).toContain("Hindsight PostgreSQL · pid 11");
    // A name that labels one row needs no pid to stay unambiguous.
    expect(labels).toContain("browse");
  });

  it("lists the runtime's plugin names on one line", () => {
    const snapshot = rawSnapshot([processRow({ pid: 1, memory: 10 })]);
    const attribution: Attribution = {
      groups: new Map([["1:1700000000000", "opencode"]]),
      names: new Map(),
      remote: [],
      runtime: {
        key: "1:1700000000000",
        plugins: ["coding-agents", "superpowers", "@kyan-plugins/run-meter", "bar-baz"],
      },
    };
    const sample = deriveSample(snapshot, snapshot, 1_000, 8, attribution);
    expect(sample.rows?.[0]?.detail).toBe(
      "coding-agents, superpowers, @kyan-plugins/run-meter, bar-baz",
    );
  });
});
