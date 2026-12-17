import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

import {
  formatCpu as frozenCpu,
  formatMemory as frozenMemory,
  peakLabel as frozenPeakLabel,
} from "../../../src/modules/resource-monitor/model/format";
import type { ResourceSample } from "../../../src/modules/resource-monitor/model/types";

// gui/lib/monitor/format.js is plain CommonJS, loaded by the host's Rune runtime rather than by a
// bundler, so the tests load it the same way in plain Node.
const require = createRequire(import.meta.url);

interface FormatModule {
  readonly barHeights: (
    values: readonly (number | undefined)[],
    height: number,
  ) => readonly (number | undefined)[];
  readonly formatCpu: (pct: number | undefined) => string;
  readonly formatMemory: (bytes: number) => string;
  readonly peakLabel: (values: readonly (number | undefined)[]) => string;
  readonly totalCpu: (sample: ResourceSample) => number | undefined;
  readonly totalMemory: (sample: ResourceSample) => number;
  readonly windowSeries: (history: readonly ResourceSample[]) => readonly (number | undefined)[];
}

// SAFETY: gui/lib/monitor/format.js is plain CommonJS, so a runtime require is the only loader; the
// declared shape repeats its module.exports and is checked against behavior by these tests.
const format = require("../../../gui/lib/monitor/format.js") as FormatModule;

// Every shape a reading can take: an absent one, zero, fractions on both sides of the one-decimal
// rule, exact boundaries, large values, and the two values the collector can send but nothing
// formats specially.
const cpuValues: readonly (number | undefined)[] = [
  undefined,
  0,
  0.04,
  0.4,
  4.2,
  9.94,
  9.95,
  10,
  12.3,
  42.5,
  99.9,
  100,
  1234.5,
  -1,
];

const memoryValues: readonly number[] = [
  0,
  1,
  512,
  1023,
  1024,
  1536,
  10 * 1024,
  24 * 1024,
  820 * 1024 * 1024,
  1.4 * 1024 ** 3,
  10 * 1024 ** 3,
  1024 ** 4,
  5 * 1024 ** 4,
  1e15,
  Number.MAX_SAFE_INTEGER,
];

describe("format parity with the frozen model", () => {
  // The number a user reads must not change between the 2.4/2.5 GUI and the Rune half.
  it.each(cpuValues)("formats CPU %s as src/model/format.ts does", (value) => {
    expect(format.formatCpu(value)).toBe(frozenCpu(value));
  });

  it.each(memoryValues)("formats %s bytes as src/model/format.ts does", (value) => {
    expect(format.formatMemory(value)).toBe(frozenMemory(value));
  });

  // One tuple per window, so `it.each` hands the whole series to the test.
  const peaks: ReadonlyArray<readonly [(number | undefined)[]]> = [
    [[]],
    [[undefined]],
    [[0]],
    [[0.4, 9.94, undefined, 12.3]],
    [[100, 0]],
  ];

  it.each(peaks)("names the peak of %j as src/model/format.ts does", (values) => {
    expect(format.peakLabel(values)).toBe(frozenPeakLabel(values));
  });
});

describe("barHeights", () => {
  const cases: ReadonlyArray<
    readonly [(number | undefined)[], number, readonly (number | undefined)[]]
  > = [
    // Scaled to the window's own peak, bottom-aligned by the row that draws them.
    [[50, 25, 0], 14, [14, 7, 0]],
    [[], 14, []],
    // A sample with no reading draws nothing instead of a zero the collector never measured.
    [[5, undefined, 10], 10, [5, undefined, 10]],
    // No visible minimum: a reading that rounds to under half a point draws nothing, as the frozen
    // chart's line sits on its floor. Lifting it to one point would draw 0.5% of a 30% peak at 7% of
    // the height, which is a value nothing measured.
    [[0.1, 100], 10, [0, 10]],
    [[0.5, 30], 14, [0, 14]],
    // A value above the peak is clamped to the drawn height, as the frozen chart's y is.
    [[120], 10, [10]],
    // Negative time deltas are not a load; the floor is the baseline.
    [[-3, 10], 10, [0, 10]],
    // A window whose peak is zero has no shape to draw and says so in its caption.
    [[0, 0], 14, [0, 0]],
  ];

  it.each(cases)("turns %j at %s points into %j", (values, height, expected) => {
    expect(format.barHeights(values, height)).toEqual(expected);
  });
});

describe("totals over a sample", () => {
  const sample: ResourceSample = {
    time: 3,
    groups: [
      { id: "opencode", cpuPct: 6, memory: 512 * 1024 * 1024, processes: 2 },
      { id: "harness", cpuPct: 4, memory: 180 * 1024 * 1024, processes: 1 },
      { id: "mcp", memory: 1024 * 1024, processes: 1 },
      { id: "shared", memory: 0, processes: 0 },
      { id: "unattributed", memory: 0, processes: 0 },
    ],
    system: { usedMemory: 1, totalMemory: 2 },
  };

  it("sums the groups' CPU and leaves an unmeasured group out", () => {
    expect(format.totalCpu(sample)).toBe(10);
    expect(format.totalMemory(sample)).toBe(693 * 1024 * 1024);
  });

  it("keeps the window's unanswered samples as gaps", () => {
    const bare: ResourceSample = { time: 4, groups: [], system: { usedMemory: 0, totalMemory: 1 } };
    expect(format.windowSeries([sample, bare])).toEqual([10, undefined]);
  });
});
