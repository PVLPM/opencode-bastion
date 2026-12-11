import { readFileSync, readdirSync } from "node:fs";

import type { ProcessRow, RawSnapshot } from "../model/types";
import { parseCmdline } from "./linux/cmdline";
import { parseSmapsRollup } from "./linux/smaps";
import { parseMeminfo, parseProcessStat, parseSystemStat, USER_HZ } from "./linux/stat";
import { clientPidOf, enrichTracked } from "./tracked";
import type { Collector } from "./types";

const MS_PER_TICK = 1000 / USER_HZ;
/** `comm` in /proc/<pid>/stat holds 15 bytes, then the kernel cuts the name. */
const COMM_LENGTH = 15;

/** Linux cuts `comm` to 15 bytes; a tracked row restores the argv[0] base name. */
export function processName(comm: string, command: string | undefined): string {
  if (comm.length !== COMM_LENGTH || command === undefined) return comm;
  // shortcut: an argv[0] containing a space is cut at it in the joined command line.
  const name = command.split(" ")[0]?.split("/").pop();
  return name === undefined || name === "" ? comm : name;
}

function read(path: string): Buffer | undefined {
  try {
    return readFileSync(path);
  } catch {
    // A process can exit between readdir and read; EACCES on smaps (hidepid) leaves it at 0.
    return undefined;
  }
}

export function createLinuxCollector(cores: number, clientPid = clientPidOf()): Collector {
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
    snapshot(extraPids: readonly number[] = []): RawSnapshot {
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
      const processes = enrichTracked(
        rows,
        process.pid,
        clientPid,
        extraPids,
        commandOf,
        (row) => ({
          cpuTime: row.cpuTime,
          memory: memoryOf(row.pid),
        }),
      ).map((row) => {
        const name = processName(row.name, row.command);
        return name === row.name ? row : { ...row, name };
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
