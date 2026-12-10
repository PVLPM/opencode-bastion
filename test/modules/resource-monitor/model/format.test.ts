import { describe, expect, it } from "vitest";

import {
  chartSegments,
  formatCpu,
  formatDetails,
  formatMemory,
  formatSystem,
  linkLine,
  sparkline,
  windowSeries,
} from "../../../../src/modules/resource-monitor/model/format";
import type { ResourceSample } from "../../../../src/modules/resource-monitor/model/types";

const cpuCases: readonly (readonly [number | undefined, string])[] = [
  [undefined, "—"],
  [0, "0%"],
  [0.4, "0.4%"],
  [9.94, "9.9%"],
  [12.3, "12%"],
  [100, "100%"],
];

const memoryCases: readonly (readonly [number, string])[] = [
  [0, "0 B"],
  [512, "512 B"],
  [1536, "1.5 kB"],
  [24 * 1024, "24 kB"],
  [820 * 1024 * 1024, "820 MB"],
  [1.4 * 1024 ** 3, "1.4 GB"],
];

const sample: ResourceSample = {
  time: 0,
  groups: [
    { id: "opencode", cpuPct: 6, memory: 512 * 1024 * 1024, processes: 2 },
    { id: "harness", cpuPct: 4, memory: 180 * 1024 * 1024, processes: 1 },
    { id: "mcp", memory: 96 * 1024 * 1024, processes: 1 },
    { id: "shared", memory: 24 * 1024 * 1024, processes: 1 },
    { id: "unattributed", cpuPct: 0, memory: 0, processes: 0 },
  ],
  system: { cpuPct: 42, usedMemory: 27_400_000_000, totalMemory: 34_200_000_000 },
};

describe("formatCpu", () => {
  it.each(cpuCases)("formats %s", (value, expected) => {
    expect(formatCpu(value)).toBe(expected);
  });
});

describe("formatMemory", () => {
  it.each(memoryCases)("formats %s", (value, expected) => {
    expect(formatMemory(value)).toBe(expected);
  });
});

describe("formatSystem", () => {
  it("shows system CPU and used of total", () => {
    expect(formatSystem(sample)).toBe("System 42% · 25.5/31.9 GB");
  });
});

describe("sparkline", () => {
  it("maps values to eight levels and leaves unknown gaps blank", () => {
    expect(sparkline([0, 100, undefined, 50])).toBe("▁█ ▅");
    expect(sparkline([])).toBe("");
  });
});

describe("formatDetails", () => {
  it("lists every group, the shared mark, the system line and the linked endpoints", () => {
    const text = formatDetails(sample, [{ name: "hindsight", source: "plugin", state: "local" }]);
    expect(text).toContain("OpenCode");
    expect(text).toContain("Agent harnesses");
    expect(text).toContain("MCP servers");
    expect(text).toContain("Shared services (also used by other apps)");
    expect(text).toContain("Unattributed");
    expect(text).toContain("System 42%");
    expect(text).toContain("hindsight: local");
  });
});

describe("linkLine", () => {
  it("says a remote endpoint carries no local CPU or RAM", () => {
    expect(linkLine({ name: "docs", source: "mcp", state: "remote" })).toBe(
      "docs: no local CPU/RAM",
    );
    expect(linkLine({ name: "hindsight", source: "plugin", state: "local" })).toBe(
      "hindsight: local",
    );
    expect(linkLine({ name: "hindsight", source: "plugin", state: "unresolved" })).toBe(
      "hindsight: unresolved",
    );
  });
});

describe("windowSeries", () => {
  it("projects history onto total CPU and keeps unknown points as gaps", () => {
    const unknown: ResourceSample = {
      time: 1,
      groups: [{ id: "opencode", memory: 1024, processes: 1 }],
      system: { usedMemory: 1, totalMemory: 2 },
    };
    const known: ResourceSample = {
      time: 2,
      groups: [{ id: "opencode", cpuPct: 50, memory: 1024, processes: 1 }],
      system: { usedMemory: 1, totalMemory: 2 },
    };
    expect(windowSeries([unknown, known])).toEqual([undefined, 50]);
  });
});

describe("chartSegments", () => {
  it("maps 0..100 onto the full height and splits at unknown values", () => {
    expect(chartSegments([0, 100, undefined, 50, 90], 100, 40)).toEqual([
      "M 0 40 L 25 0",
      "M 75 20 L 100 4",
    ]);
  });

  it("returns nothing for an empty window", () => {
    expect(chartSegments([], 100, 40)).toEqual([]);
  });
});
