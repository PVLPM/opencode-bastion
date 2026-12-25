import { describe, expect, it } from "vitest";

import {
  chartSegments,
  formatCpu,
  formatMemory,
  formatSystem,
  memoryPeakLabel,
  memoryPeakValue,
  memorySeries,
  peakLabel,
  peakValue,
  seriesPeak,
  sparkline,
  splitPid,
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
  it("maps values onto eight levels of the window's own peak and leaves gaps", () => {
    expect(sparkline([0, 100, undefined, 50])).toBe("▁█ ▅");
    expect(sparkline([1, 3, 2])).toBe("▃█▆");
    expect(sparkline([])).toBe("");
  });

  it("draws a flat baseline when the peak is zero", () => {
    expect(sparkline([0, 0])).toBe("▁▁");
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

describe("seriesPeak", () => {
  it("takes the highest known value and ignores unknown samples", () => {
    expect(seriesPeak([undefined, 3, 1])).toBe(3);
    expect(seriesPeak([])).toBe(0);
  });
});

describe("peakLabel", () => {
  it("labels the peak in the same formatting as every other CPU value", () => {
    expect(peakLabel([2, 6.25, undefined])).toBe("peak 6.3%");
    expect(peakLabel([])).toBe("peak 0%");
  });

  it("offers the value alone for a scale that labels only the number", () => {
    expect(peakValue([2, 6.25, undefined])).toBe("6.3%");
    expect(peakValue([])).toBe("0%");
  });
});

describe("memorySeries and memoryPeakLabel", () => {
  it("projects history onto private memory and labels the peak in bytes", () => {
    const history: ResourceSample[] = [
      {
        time: 1,
        groups: [{ id: "opencode", memory: 512 * 1024 * 1024, processes: 1 }],
        system: { usedMemory: 1, totalMemory: 2 },
      },
      {
        time: 2,
        groups: [{ id: "opencode", memory: 1024 ** 3, processes: 1 }],
        system: { usedMemory: 1, totalMemory: 2 },
      },
    ];
    expect(memorySeries(history)).toEqual([512 * 1024 * 1024, 1024 ** 3]);
    expect(memoryPeakLabel(memorySeries(history))).toBe("peak 1.0 GB");
    expect(memoryPeakValue(memorySeries(history))).toBe("1.0 GB");
    expect(memoryPeakLabel([])).toBe("peak 0 B");
    expect(memoryPeakValue([])).toBe("0 B");
  });
});

describe("chartSegments", () => {
  it("scales the window's own peak to the full height and splits at unknown values", () => {
    expect(chartSegments([0, 100, undefined, 50, 90], 100, 40)).toEqual([
      "M 0 40 L 25 0",
      "M 75 20 L 100 4",
    ]);
    expect(chartSegments([2, 6, 3], 100, 40)).toEqual(["M 0 27 L 50 0 L 100 20"]);
  });

  it("draws the flat baseline when the peak is zero or the window is empty", () => {
    expect(chartSegments([], 100, 40)).toEqual(["M 0 40 L 100 40"]);
    expect(chartSegments([0, 0], 100, 40)).toEqual(["M 0 40 L 100 40"]);
    expect(chartSegments([undefined, undefined], 100, 40)).toEqual(["M 0 40 L 100 40"]);
  });
});

describe("splitPid", () => {
  it("splits the pid suffix a process row carries, so a view can mute it", () => {
    expect(splitPid("Window · pid 4120")).toEqual(["Window", " · pid 4120"]);
    expect(splitPid("OpenCode.exe · pid 10")).toEqual(["OpenCode.exe", " · pid 10"]);
    expect(splitPid("playwright")).toEqual(["playwright", undefined]);
  });
});
