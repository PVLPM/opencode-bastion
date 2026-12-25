import { dlopen, FFIType } from "bun:ffi";

import type { ProcessRow, RawSnapshot, SystemRow } from "../model/types";
import { decodeProcArgs2, decodeRusage, decodeTaskInfo } from "./darwin/task";
import { clientPidOf, enrichTracked } from "./tracked";
import type { Collector } from "./types";

const PROC_ALL_PIDS = 1;
const PROC_PIDTBSDINFO = 3;
const RUSAGE_INFO_V4 = 4;
const HOST_CPU_LOAD_INFO = 3;
const HOST_VM_INFO64 = 4;
const TICKS_PER_SECOND = 100;
const PID_BYTES = 4;
const TASK_INFO_BYTES = 136;
/** `struct rusage_info_v4` in <sys/resource.h>: a 16-byte uuid, then 35 u64 fields. */
const RUSAGE_BYTES = 16 + 35 * 8;
const PATH_BYTES = 4096;
const CPU_LOAD_INTS = 4;
const VM_INFO_INTS = 64;
const VM_FREE = 0;
const VM_INACTIVE = 8;
const UINT32_RANGE = 2 ** 32;
const KERN_PROCARGS2 = 49;
const CTL_KERN = 1;

function wrapDelta(current: number, previous: number): number {
  const delta = current - previous;
  return delta < 0 ? delta + UINT32_RANGE : delta;
}

export function createDarwinCollector(cores: number, clientPid = clientPidOf()): Collector {
  const lib = dlopen("/usr/lib/libSystem.B.dylib", {
    proc_listpids: {
      args: [FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.i32],
      returns: FFIType.i32,
    },
    proc_pidinfo: {
      args: [FFIType.i32, FFIType.i32, FFIType.u64, FFIType.ptr, FFIType.i32],
      returns: FFIType.i32,
    },
    proc_pid_rusage: { args: [FFIType.i32, FFIType.i32, FFIType.ptr], returns: FFIType.i32 },
    proc_pidpath: { args: [FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
    mach_host_self: { args: [], returns: FFIType.u32 },
    mach_timebase_info: { args: [FFIType.ptr], returns: FFIType.i32 },
    host_statistics64: {
      args: [FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.ptr],
      returns: FFIType.i32,
    },
    sysctlbyname: {
      args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u64],
      returns: FFIType.i32,
    },
    sysctl: {
      args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u64],
      returns: FFIType.i32,
    },
  });
  const procListpids = lib.symbols.proc_listpids;
  const procPidinfo = lib.symbols.proc_pidinfo;
  const procPidRusage = lib.symbols.proc_pid_rusage;
  const procPidpath = lib.symbols.proc_pidpath;
  const hostStatistics64 = lib.symbols.host_statistics64;
  const sysctlbyname = lib.symbols.sysctlbyname;
  const sysctlProcargs = lib.symbols.sysctl;
  const host = lib.symbols.mach_host_self();

  const timebaseBytes = Buffer.alloc(8);
  if (lib.symbols.mach_timebase_info(timebaseBytes) !== 0) {
    throw new Error("mach_timebase_info failed");
  }
  const timebase = {
    numer: timebaseBytes.readUInt32LE(0),
    denom: timebaseBytes.readUInt32LE(4),
  };

  function sysctl(name: string, size: number): Buffer {
    const value = Buffer.alloc(size);
    const length = new BigUint64Array([BigInt(size)]);
    if (sysctlbyname(Buffer.from(`${name}\0`), value, length, null, 0n) !== 0) {
      throw new Error(`sysctlbyname(${name}) failed`);
    }
    return value;
  }

  const pageSize = sysctl("hw.pagesize", 4).readUInt32LE(0);
  const totalMemory = Number(sysctl("hw.memsize", 8).readBigUInt64LE(0));

  const commands = new Map<string, string | null>();

  let lastCpu = { user: 0, system: 0, idle: 0, nice: 0 };
  let seenCpu = false;
  const total = { user: 0, system: 0, idle: 0, nice: 0 };

  function cpuTimes(): Pick<SystemRow, "busyTime" | "totalTime"> {
    const load = Buffer.alloc(CPU_LOAD_INTS * 4);
    const count = new Uint32Array([CPU_LOAD_INTS]);
    if (hostStatistics64(host, HOST_CPU_LOAD_INFO, load, count) !== 0) {
      throw new Error("host_statistics64(HOST_CPU_LOAD_INFO) failed");
    }
    const view = new DataView(load.buffer, load.byteOffset, load.byteLength);
    const current = {
      user: view.getUint32(0, true),
      system: view.getUint32(4, true),
      idle: view.getUint32(8, true),
      nice: view.getUint32(12, true), // CPU_STATE_NICE
    };
    if (!seenCpu) {
      total.user = current.user;
      total.system = current.system;
      total.idle = current.idle;
      total.nice = current.nice;
      seenCpu = true;
    } else {
      total.user += wrapDelta(current.user, lastCpu.user);
      total.system += wrapDelta(current.system, lastCpu.system);
      total.idle += wrapDelta(current.idle, lastCpu.idle);
      total.nice += wrapDelta(current.nice, lastCpu.nice);
    }
    lastCpu = current;
    return {
      busyTime: (total.user + total.system + total.nice) / TICKS_PER_SECOND,
      totalTime: (total.user + total.system + total.nice + total.idle) / TICKS_PER_SECOND,
    };
  }

  function memory(): Pick<SystemRow, "totalMemory" | "freeMemory"> {
    const stats = Buffer.alloc(VM_INFO_INTS * 4);
    const count = new Uint32Array([VM_INFO_INTS]);
    if (hostStatistics64(host, HOST_VM_INFO64, stats, count) !== 0) {
      throw new Error("host_statistics64(HOST_VM_INFO64) failed");
    }
    const view = new DataView(stats.buffer, stats.byteOffset, stats.byteLength);
    // The free count already includes the speculative pages, which `vm_stat` lists apart.
    const freePages = view.getUint32(VM_FREE, true) + view.getUint32(VM_INACTIVE, true);
    return { totalMemory, freeMemory: freePages * pageSize };
  }

  function commandLineOf(pid: number): string | undefined {
    const name = new Int32Array([CTL_KERN, KERN_PROCARGS2, pid]);
    const size = new BigUint64Array([0n]);
    if (sysctlProcargs(name, name.length, null, size, null, 0n) !== 0) return undefined;
    const length = Number(size[0] ?? 0n);
    if (length <= 0) return undefined;
    const bytes = Buffer.alloc(length);
    if (sysctlProcargs(name, name.length, bytes, size, null, 0n) !== 0) return undefined;
    return decodeProcArgs2(bytes);
  }

  function commandOf(row: ProcessRow): string | undefined {
    const cached = commands.get(row.key);
    if (cached !== undefined) return cached ?? undefined;
    const path = Buffer.alloc(PATH_BYTES);
    const length = procPidpath(row.pid, path, path.length) ?? 0;
    const image = length > 0 ? path.toString("utf8", 0, length) : undefined;
    const command = commandLineOf(row.pid) ?? image;
    commands.set(row.key, command ?? null);
    return command;
  }

  function usageOf(pid: number): Pick<ProcessRow, "cpuTime" | "memory"> {
    const buffer = Buffer.alloc(RUSAGE_BYTES);
    if (procPidRusage(pid, RUSAGE_INFO_V4, buffer) !== 0) {
      return { cpuTime: Number.NaN, memory: 0 };
    }
    const usage = decodeRusage(buffer, timebase);
    return { cpuTime: usage.cpuSeconds, memory: usage.memory };
  }

  return {
    cores,
    snapshot(extraPids: readonly number[] = []): RawSnapshot {
      const time = Date.now();
      const bytes = procListpids(PROC_ALL_PIDS, 0, null, 0) ?? 0;
      if (bytes <= 0) throw new Error("proc_listpids failed");
      const pids = Buffer.alloc(bytes);
      const written = procListpids(PROC_ALL_PIDS, 0, pids, pids.length) ?? -1;
      if (written < 0) throw new Error("proc_listpids failed");
      const rows: ProcessRow[] = [];
      for (let offset = 0; offset + PID_BYTES <= written; offset += PID_BYTES) {
        const pid = pids.readInt32LE(offset);
        if (pid <= 0) continue;
        const info = Buffer.alloc(TASK_INFO_BYTES);
        const size = procPidinfo(pid, PROC_PIDTBSDINFO, 0n, info, info.length) ?? 0;
        if (size <= 0) continue;
        const task = decodeTaskInfo(info);
        rows.push({
          key: `${pid}:${task.startTime}`,
          pid,
          ppid: task.ppid,
          name: task.name,
          cpuTime: Number.NaN,
          memory: 0,
          startTime: task.startTime,
        });
      }
      const live = new Set(rows.map((row) => row.key));
      for (const key of commands.keys()) {
        if (!live.has(key)) commands.delete(key);
      }
      const processes = enrichTracked(rows, process.pid, clientPid, extraPids, commandOf, (row) =>
        usageOf(row.pid),
      );
      return {
        time,
        processes,
        system: { ...cpuTimes(), ...memory() },
      };
    },
  };
}
