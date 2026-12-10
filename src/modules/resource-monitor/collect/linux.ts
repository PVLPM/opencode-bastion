import { readFileSync, readdirSync } from "node:fs";

import type { ProcessRow, RawSnapshot } from "../model/types";
import { parseCmdline } from "./linux/cmdline";
import { parseSmapsRollup } from "./linux/smaps";
import { parseMeminfo, parseProcessStat, parseSystemStat, USER_HZ } from "./linux/stat";
import { trackedKeys } from "./tracked";
import type { Collector } from "./types";

const MS_PER_TICK = 1000 / USER_HZ;

function read(path: string): Buffer | undefined {
  try {
    return readFileSync(path);
  } catch {
    // A process can exit between readdir and read; EACCES on smaps (hidepid) leaves it at 0.
    return undefined;
  }
}

export function createLinuxCollector(cores: number): Collector {
  function commandOf(row: ProcessRow): string | undefined {
    const bytes = read(`/proc/${row.pid}/cmdline`);
    if (bytes === undefined) return undefined;
    const command = parseCmdline(bytes);
    return command === "" ? undefined : command;
  }

  function memoryOf(pid: number): number {
    const text = read(`/proc/${pid}/smaps_rollup`);
    return text === undefined ? 0 : parseSmapsRollup(text.toString("utf8"));
  }

  return {
    cores,
    snapshot(): RawSnapshot {
      const time = Date.now();
      const systemStat = parseSystemStat(read("/proc/stat")?.toString("utf8") ?? "");
      const memory = parseMeminfo(read("/proc/meminfo")?.toString("utf8") ?? "");
      if (systemStat === undefined || memory === undefined) {
        throw new Error("Cannot read /proc/stat or /proc/meminfo");
      }
      const rows: ProcessRow[] = [];
      for (const entry of readdirSync("/proc")) {
        if (!/^\d+$/u.test(entry)) continue;
        const stat = parseProcessStat(read(`/proc/${entry}/stat`)?.toString("utf8") ?? "");
        if (stat === undefined) continue;
        const startTime = systemStat.bootTimeMs + stat.startTicks * MS_PER_TICK;
        rows.push({
          key: `${stat.pid}:${startTime}`,
          pid: stat.pid,
          ppid: stat.ppid,
          name: stat.name,
          cpuTime: stat.cpuSeconds,
          memory: 0,
          startTime,
        });
      }
      const tracked = trackedKeys(rows, process.pid, process.execPath, false, commandOf);
      const processes = rows.map((row) => {
        if (!tracked.has(row.key)) return row;
        const enriched = { ...row, memory: memoryOf(row.pid) };
        const command = commandOf(row);
        return command === undefined ? enriched : { ...enriched, command };
      });
      return {
        time,
        processes,
        system: {
          busyTime: systemStat.busySeconds,
          totalTime: systemStat.totalSeconds,
          ...memory,
        },
      };
    },
  };
}
