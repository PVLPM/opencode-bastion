import { cpus } from "node:os";

import { describe, expect, it } from "vitest";

import {
  decodeProcArgs2,
  decodeRusage,
  decodeTaskInfo,
} from "../../../../src/modules/resource-monitor/collect/darwin/task";

describe("decodeProcArgs2", () => {
  it("reads argc argv after the exec path, skipping NUL padding", () => {
    const parts = [
      Buffer.alloc(4),
      Buffer.from("/usr/local/bin/node\0"),
      Buffer.from("/usr/local/bin/node\0"),
      Buffer.from("/opt/harness/claude\0"),
      Buffer.from("\0"),
      Buffer.from("HOME=/Users/test\0"),
    ];
    parts[0]?.writeInt32LE(2, 0);
    expect(decodeProcArgs2(Buffer.concat(parts))).toBe("/usr/local/bin/node /opt/harness/claude");
  });

  it("returns undefined when the buffer has no arguments", () => {
    const bytes = Buffer.alloc(8);
    bytes.writeInt32LE(0, 0);
    expect(decodeProcArgs2(bytes)).toBeUndefined();
  });
});

describe("decodeTaskInfo", () => {
  it("reads the process name, ppid and start time", () => {
    const buffer = Buffer.alloc(136);
    buffer.writeUInt32LE(9, 16); // pbi_ppid
    buffer.writeBigUInt64LE(1_700_000_000n, 120); // pbi_start_tvsec
    buffer.write("opencode-cli", 64, "utf8"); // pbi_name
    expect(decodeTaskInfo(buffer)).toEqual({
      name: "opencode-cli",
      ppid: 9,
      startTime: 1_700_000_000_000,
    });
  });

  it("falls back to the short comm when pbi_name is empty", () => {
    const buffer = Buffer.alloc(136);
    buffer.write("opencode", 48, "utf8"); // pbi_comm
    expect(decodeTaskInfo(buffer).name).toBe("opencode");
  });
});

describe("decodeRusage", () => {
  it("reads phys_footprint and user+system nanoseconds on the Intel timebase", () => {
    const buffer = Buffer.alloc(296);
    buffer.writeBigUInt64LE(2_000_000_000n, 16); // ri_user_time
    buffer.writeBigUInt64LE(1_000_000_000n, 24); // ri_system_time
    buffer.writeBigUInt64LE(35n * 1024n * 1024n, 72); // ri_phys_footprint
    expect(decodeRusage(buffer, { numer: 1, denom: 1 })).toEqual({
      cpuSeconds: 3,
      memory: 35 * 1024 * 1024,
    });
  });

  it("scales arm64 mach absolute ticks by the timebase", () => {
    const buffer = Buffer.alloc(296);
    buffer.writeBigUInt64LE(12_000_000n, 16); // ri_user_time
    buffer.writeBigUInt64LE(12_000_000n, 24); // ri_system_time
    expect(decodeRusage(buffer, { numer: 125, denom: 3 }).cpuSeconds).toBe(1);
  });
});

describe("createDarwinCollector", () => {
  it.skipIf(process.platform !== "darwin" || process.versions.bun === undefined)(
    "reads its own process and the machine counters through libproc",
    async () => {
      const { createDarwinCollector } = await import(
        "../../../../src/modules/resource-monitor/collect/darwin"
      );
      const collector = createDarwinCollector(cpus().length);
      const snapshot = collector.snapshot();
      const row = snapshot.processes.find((entry) => entry.pid === process.pid);
      expect(row?.name).not.toBe("");
      expect(row?.command).toBeTruthy();
      expect(row?.memory).toBeGreaterThan(0);
      expect(snapshot.system.totalMemory).toBeGreaterThan(0);
      expect(snapshot.system.busyTime).toBeGreaterThanOrEqual(0);
    },
  );

  it.skipIf(process.platform !== "darwin" || process.versions.bun === undefined)(
    "reads private memory for a caller-supplied service root outside the tree",
    async () => {
      const { createDarwinCollector } = await import(
        "../../../../src/modules/resource-monitor/collect/darwin"
      );
      const collector = createDarwinCollector(cpus().length, undefined);
      const snapshot = collector.snapshot([process.ppid]);
      const row = snapshot.processes.find((entry) => entry.pid === process.ppid);
      expect(row?.memory).toBeGreaterThan(0);
    },
  );
});
