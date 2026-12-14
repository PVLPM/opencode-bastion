import { describe, expect, it } from "vitest";

import { breakdown } from "../../../../src/modules/resource-monitor/model/breakdown";
import type {
  ComponentRow,
  ResourceSample,
} from "../../../../src/modules/resource-monitor/model/types";

const MB = 1024 * 1024;

function sampleOf(rows: readonly ComponentRow[]): ResourceSample {
  return {
    time: 0,
    groups: [
      { id: "opencode", cpuPct: 6.25, memory: 512 * MB, processes: 2 },
      { id: "harness", memory: 0, processes: 0 },
      { id: "mcp", memory: 64 * MB, processes: 1 },
      { id: "shared", memory: 0, processes: 0 },
      { id: "unattributed", memory: 0, processes: 0 },
    ],
    system: { usedMemory: 1, totalMemory: 2 },
    rows,
  };
}

describe("breakdown", () => {
  it("keeps the groups in their fixed order with formatted subtotals", () => {
    const groups = breakdown(sampleOf([]));
    expect(groups.map((group) => group.id)).toEqual(["opencode", "harness", "mcp", "shared"]);
    expect(groups.map((group) => group.label)).toEqual([
      "OpenCode",
      "Agent harnesses",
      "MCP servers",
      "Shared services",
    ]);
    expect(groups[0]?.cpu).toBe("6.3%");
    expect(groups[0]?.memory).toBe("512 MB");
    expect(groups[1]?.empty).toBe(true);
  });

  it("shows a dash for a group with no processes and for a row with nothing to measure", () => {
    const remoteOnly = sampleOf([
      {
        key: "remote:docs",
        group: "mcp",
        label: "docs",
        remote: true,
        depth: 0,
      },
    ]);
    const groups = breakdown({
      ...remoteOnly,
      groups: remoteOnly.groups.map((group) =>
        group.id === "mcp" ? { id: group.id, memory: 0, processes: 0 } : group,
      ),
    });
    const harness = groups[1];
    expect(harness?.empty).toBe(true);
    expect(harness?.cpu).toBe("—");
    expect(harness?.memory).toBe("—");
    const remote = groups[2]?.rows[0];
    expect(remote?.label).toBe("docs");
    expect(remote?.remote).toBe(true);
    expect(remote?.cpu).toBe("—");
    expect(remote?.memory).toBe("—");
    // The group has a row to open even though there is no local number to total.
    expect(groups[2]?.empty).toBe(false);
    expect(groups[2]?.cpu).toBe("—");
    expect(groups[2]?.memory).toBe("—");
  });

  it("gives every group only its own rows, in the order the sample lists them", () => {
    const groups = breakdown(
      sampleOf([
        {
          key: "desktop:10",
          group: "opencode",
          label: "OpenCode.exe · pid 10",
          depth: 0,
          cpuPct: 1,
          memory: 300 * MB,
        },
        {
          key: "runtime:20",
          group: "opencode",
          label: "Server + JS plugins (shared runtime)",
          detail: "hindsight, other",
          depth: 1,
          cpuPct: 2,
          memory: 212 * MB,
        },
        {
          key: "postgres:30",
          group: "mcp",
          label: "postgres.exe · pid 30",
          depth: 0,
          cpuPct: 0.5,
          memory: 64 * MB,
        },
      ]),
    );
    expect(groups[0]?.rows.map((row) => row.key)).toEqual(["desktop:10", "runtime:20"]);
    expect(groups[0]?.rows.map((row) => row.depth)).toEqual([0, 1]);
    expect(groups[0]?.rows[1]?.detail).toBe("hindsight, other");
    expect(groups[1]?.rows).toHaveLength(0);
    expect(groups[2]?.rows.map((row) => row.label)).toEqual(["postgres.exe · pid 30"]);
  });

  it("lists an unattributed group only while it has rows", () => {
    expect(breakdown(sampleOf([])).some((group) => group.id === "unattributed")).toBe(false);
    const listed = breakdown(
      sampleOf([
        {
          key: "stray:9",
          group: "unattributed",
          label: "node · pid 9",
          depth: 0,
          cpuPct: 1,
          memory: 8 * MB,
        },
      ]),
    );
    expect(listed.map((group) => group.id)).toEqual([
      "opencode",
      "harness",
      "mcp",
      "shared",
      "unattributed",
    ]);
    expect(listed[4]?.rows.map((row) => row.key)).toEqual(["stray:9"]);
  });

  it("marks the rail of each ancestor with a later sibling and the last child", () => {
    const groups = breakdown(
      sampleOf([
        { key: "a", group: "opencode", label: "a", depth: 0, memory: 70 * MB },
        { key: "b", group: "opencode", label: "b", depth: 1, memory: 60 * MB },
        { key: "c", group: "opencode", label: "c", depth: 2, memory: 50 * MB },
        { key: "d", group: "opencode", label: "d", depth: 2, memory: 40 * MB },
        { key: "e", group: "opencode", label: "e", depth: 1, memory: 30 * MB },
        { key: "f", group: "opencode", label: "f", depth: 0, memory: 20 * MB },
        { key: "g", group: "opencode", label: "g", depth: 1, memory: 10 * MB },
      ]),
    );
    expect(groups[0]?.rows.map((row) => [row.label, row.guides, row.last])).toEqual([
      ["a", [], true],
      ["b", [true], false],
      ["c", [true, true], false],
      ["d", [true, true], true],
      ["e", [true], true],
      ["f", [], true],
      ["g", [false], true],
    ]);
  });
});
