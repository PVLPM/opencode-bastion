import { describe, expect, it } from "vitest";

import { footerParts } from "../../../../src/modules/resource-monitor/model/format";
import type { ResourceSample } from "../../../../src/modules/resource-monitor/model/types";

function sample(time: number, cpu: number | undefined): ResourceSample {
  return {
    time,
    groups: [
      cpu === undefined
        ? { id: "opencode", memory: 1024, processes: 1 }
        : { id: "opencode", cpuPct: cpu, memory: 1024, processes: 1 },
      { id: "harness", memory: 0, processes: 0 },
      { id: "mcp", memory: 0, processes: 0 },
      { id: "shared", memory: 0, processes: 0 },
      { id: "unattributed", memory: 0, processes: 0 },
    ],
    system: { usedMemory: 1, totalMemory: 2 },
  };
}

describe("footerParts", () => {
  it("shows CPU and the private total, and a dash before the first CPU sample", () => {
    expect(footerParts(sample(1, 12.3))).toEqual(["CPU 12%", " · RAM 1.0 kB"]);
    expect(footerParts(sample(1, undefined))).toEqual(["CPU —", " · RAM 1.0 kB"]);
    expect(footerParts(undefined)).toBeUndefined();
  });
});
