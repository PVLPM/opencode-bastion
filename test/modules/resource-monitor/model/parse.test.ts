import { describe, expect, it } from "vitest";

import {
  parseSample,
  parseSubscribeResult,
} from "../../../../src/modules/resource-monitor/model/parse";
import type { ResourceSample } from "../../../../src/modules/resource-monitor/model/types";
import type { StoredValue } from "../../../../src/shared/settings";

// `satisfies` keeps the literal type, which is assignable to the parser's JSON input.
const sample = {
  time: 1_700_000_000_000,
  groups: [
    { id: "opencode", cpuPct: 6.25, memory: 512 * 1024 * 1024, processes: 3 },
    { id: "shared", memory: 1024, processes: 1 },
  ],
  system: { usedMemory: 2048, totalMemory: 4096 },
} satisfies ResourceSample;

describe("parseSample", () => {
  it("round-trips a sample and keeps an absent cpuPct absent", () => {
    const parsed = parseSample(sample);
    expect(parsed).toEqual(sample);
    expect(parsed?.groups[1]?.cpuPct).toBeUndefined();
  });

  const rejected: readonly (readonly [string, unknown])[] = [
    ["null", null],
    ["a string", "x"],
    ["a missing time", { groups: [], system: { usedMemory: 0, totalMemory: 1 } }],
    ["a group without memory", { ...sample, groups: [{ id: "opencode", processes: 1 }] }],
    ["an unknown group id", { ...sample, groups: [{ id: "other", memory: 1, processes: 1 }] }],
    ["a string memory", { ...sample, groups: [{ id: "mcp", memory: "1", processes: 1 }] }],
    ["a negative memory", { ...sample, groups: [{ id: "mcp", memory: -1, processes: 1 }] }],
    ["a system without totals", { ...sample, system: { cpuPct: 1 } }],
  ];

  it.each(rejected)("rejects %s", (_name, value) => {
    // Malformed input crosses the wire as JSON; the test feeds it as unknown.
    expect(parseSample(value as StoredValue | undefined)).toBeUndefined();
  });
});

describe("parseSubscribeResult", () => {
  it("keeps an absent sample absent and validates history and servers", () => {
    const parsed = parseSubscribeResult({
      history: [sample],
      servers: [{ name: "hindsight", source: "plugin", state: "local" }],
    });
    expect(parsed?.history).toEqual([sample]);
    expect(parsed?.sample).toBeUndefined();
    expect(parsed?.servers[0]).toEqual({ name: "hindsight", source: "plugin", state: "local" });
  });

  it.each([
    ["a bad history entry", { history: [{ time: "x" }], servers: [] }],
    ["an unknown state", { history: [], servers: [{ name: "a", source: "mcp", state: "gone" }] }],
    ["missing servers", { history: [] }],
  ] as const)("rejects %s", (_name, value) => {
    expect(parseSubscribeResult(value)).toBeUndefined();
  });
});
