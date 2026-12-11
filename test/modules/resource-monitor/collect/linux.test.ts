import { cpus } from "node:os";

import { describe, expect, it } from "vitest";

import {
  createLinuxCollector,
  processName,
} from "../../../../src/modules/resource-monitor/collect/linux";
import { parseCmdline } from "../../../../src/modules/resource-monitor/collect/linux/cmdline";
import { parseSmapsRollup } from "../../../../src/modules/resource-monitor/collect/linux/smaps";
import {
  parseMeminfo,
  parseProcessStat,
  parseSystemStat,
} from "../../../../src/modules/resource-monitor/collect/linux/stat";

describe("parseProcessStat", () => {
  it("reads ppid, cpu ticks and start ticks past a comm with spaces and parens", () => {
    const line =
      "4242 (opencode (cli)) S 1 4242 4242 0 -1 4194304 1000 0 0 0 120 30 0 0 20 0 1 0 987654 1000000 500 18446744073709551615";
    expect(parseProcessStat(line)).toEqual({
      pid: 4242,
      ppid: 1,
      cpuSeconds: 1.5,
      startTicks: 987654,
      name: "opencode (cli)",
    });
  });
});

describe("parseSystemStat", () => {
  it("sums cpu time and treats idle plus iowait as idle", () => {
    const text = "cpu  100 0 50 800 50 0 0 0 0 0\ncpu0 1 2 3 4\nbtime 1700000000\n";
    expect(parseSystemStat(text)).toEqual({
      busySeconds: 1.5,
      totalSeconds: 10,
      bootTimeMs: 1_700_000_000_000,
    });
  });

  it("excludes guest time that is already counted in user and nice", () => {
    const text = "cpu  100 0 50 800 50 0 0 0 40 30\nbtime 1700000000\n";
    expect(parseSystemStat(text)).toEqual({
      busySeconds: 1.5,
      totalSeconds: 10,
      bootTimeMs: 1_700_000_000_000,
    });
  });
});

describe("parseMeminfo", () => {
  it("reads MemTotal and MemAvailable in bytes", () => {
    const text =
      "MemTotal:       32768000 kB\nMemFree:         8000000 kB\nMemAvailable:   16384000 kB\n";
    expect(parseMeminfo(text)).toEqual({
      totalMemory: 32_768_000 * 1024,
      freeMemory: 16_384_000 * 1024,
    });
  });
});

describe("parseSmapsRollup", () => {
  it("sums private clean, dirty and hugetlb", () => {
    const text =
      "Rss:              400000 kB\nPrivate_Clean:     10000 kB\nPrivate_Dirty:     20000 kB\nPrivate_Hugetlb:    1000 kB\nSwap:                  0 kB\n";
    expect(parseSmapsRollup(text)).toBe(31_000 * 1024);
  });
});

describe("parseCmdline", () => {
  it("joins NUL separated argv and drops the trailing terminator", () => {
    expect(parseCmdline(Buffer.from("uvx\0hindsight\0serve\0"))).toBe("uvx hindsight serve");
    expect(parseCmdline(Buffer.alloc(0))).toBe("");
  });
});

describe("processName", () => {
  it("restores a 15-byte comm from the argv[0] base name", () => {
    expect(processName("claude-agent-sd", "/usr/local/bin/claude-agent-sdk --serve")).toBe(
      "claude-agent-sdk",
    );
    expect(processName("playwright-mcp", "/usr/bin/node /opt/playwright/mcp.js")).toBe(
      "playwright-mcp",
    );
  });

  it("keeps the comm when the command line is unavailable", () => {
    expect(processName("claude-agent-sd", undefined)).toBe("claude-agent-sd");
  });
});

describe("createLinuxCollector", () => {
  it.skipIf(process.platform !== "linux")(
    "reads its own process and the machine counters from procfs",
    () => {
      const collector = createLinuxCollector(cpus().length);
      const snapshot = collector.snapshot();
      const row = snapshot.processes.find((entry) => entry.pid === process.pid);
      expect(row?.name).not.toBe("");
      expect(row?.command).toBeTruthy();
      expect(row?.memory).toBeGreaterThan(0);
      expect(snapshot.system.totalMemory).toBeGreaterThan(0);
      expect(snapshot.system.busyTime).toBeGreaterThan(0);
    },
  );

  it.skipIf(process.platform !== "linux")(
    "reads private memory for a caller-supplied service root outside the tree",
    () => {
      const collector = createLinuxCollector(cpus().length, undefined);
      const snapshot = collector.snapshot([process.ppid]);
      const row = snapshot.processes.find((entry) => entry.pid === process.ppid);
      expect(row?.memory).toBeGreaterThan(0);
    },
  );
});
