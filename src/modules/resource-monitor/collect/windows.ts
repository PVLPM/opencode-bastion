import { dlopen, FFIType, ptr } from "bun:ffi";

import type { ProcessRow, RawSnapshot, SystemRow } from "../model/types";
import { clientPidOf, enrichTracked } from "./tracked";
import type { Collector } from "./types";
import { decodeCommandLine } from "./windows/command-line";
import { parseSpi } from "./windows/spi";

const STATUS_INFO_LENGTH_MISMATCH = -1073741820;
const SYSTEM_PROCESS_INFORMATION = 5;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const PROCESS_COMMAND_LINE_INFORMATION = 60;
const INITIAL_BUFFER_BYTES = 2 * 1024 * 1024;
const PATH_BUFFER_CHARS = 32_768;
const COMMAND_LINE_BYTES = 2 * PATH_BUFFER_CHARS + 16;
const HUNDRED_NS_PER_SECOND = 10_000_000;

/** `rootPid` exists for the out-of-process number check; the server uses its own pid. */
export function createWindowsCollector(
  cores: number,
  rootPid = process.pid,
  clientPid = clientPidOf(),
): Collector {
  const ntdll = dlopen("ntdll.dll", {
    NtQuerySystemInformation: {
      args: [FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.ptr],
      returns: FFIType.i32,
    },
    NtQueryInformationProcess: {
      args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.ptr],
      returns: FFIType.i32,
    },
  });
  const kernel32 = dlopen("kernel32.dll", {
    GetSystemTimes: {
      args: [FFIType.ptr, FFIType.ptr, FFIType.ptr],
      returns: FFIType.i32,
    },
    GlobalMemoryStatusEx: { args: [FFIType.ptr], returns: FFIType.i32 },
    OpenProcess: {
      args: [FFIType.u32, FFIType.i32, FFIType.u32],
      returns: FFIType.ptr,
    },
    QueryFullProcessImageNameW: {
      args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr],
      returns: FFIType.i32,
    },
    CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
  });
  const querySystemInformation = ntdll.symbols.NtQuerySystemInformation;
  const queryInformationProcess = ntdll.symbols.NtQueryInformationProcess;
  const getSystemTimes = kernel32.symbols.GetSystemTimes;
  const globalMemoryStatusEx = kernel32.symbols.GlobalMemoryStatusEx;
  const openProcess = kernel32.symbols.OpenProcess;
  const queryFullProcessImageName = kernel32.symbols.QueryFullProcessImageNameW;
  const closeHandle = kernel32.symbols.CloseHandle;

  let buffer = Buffer.alloc(INITIAL_BUFFER_BYTES);
  const returned = new Uint32Array(1);
  const commands = new Map<string, string | null>();
  const commandLine = Buffer.alloc(COMMAND_LINE_BYTES);

  function commandLineOf(handle: number): string | null {
    const status = queryInformationProcess(
      handle,
      PROCESS_COMMAND_LINE_INFORMATION,
      commandLine,
      commandLine.length,
      null,
    );
    return status === 0 ? (decodeCommandLine(commandLine, ptr(commandLine)) ?? null) : null;
  }

  function querySpi(): Buffer {
    for (;;) {
      const status = querySystemInformation(
        SYSTEM_PROCESS_INFORMATION,
        buffer,
        buffer.length,
        returned,
      );
      if (status === STATUS_INFO_LENGTH_MISMATCH) {
        buffer = Buffer.alloc(Math.max(returned[0] ?? 0, buffer.length * 2));
        continue;
      }
      if (status !== 0) {
        throw new Error(`NtQuerySystemInformation failed: 0x${(status >>> 0).toString(16)}`);
      }
      return buffer;
    }
  }

  function systemTimes(): Pick<SystemRow, "busyTime" | "totalTime"> {
    const idle = new BigUint64Array(1);
    const kernel = new BigUint64Array(1);
    const user = new BigUint64Array(1);
    if (getSystemTimes(idle, kernel, user) === 0) throw new Error("GetSystemTimes failed");
    const idleTime = Number(idle[0] ?? 0n);
    const kernelTime = Number(kernel[0] ?? 0n);
    const userTime = Number(user[0] ?? 0n);
    return {
      busyTime: (kernelTime + userTime - idleTime) / HUNDRED_NS_PER_SECOND,
      totalTime: (kernelTime + userTime) / HUNDRED_NS_PER_SECOND,
    };
  }

  function memory(): Pick<SystemRow, "totalMemory" | "freeMemory"> {
    const raw = Buffer.alloc(64);
    raw.writeUInt32LE(64, 0);
    if (globalMemoryStatusEx(raw) === 0) throw new Error("GlobalMemoryStatusEx failed");
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    return {
      totalMemory: Number(view.getBigUint64(8, true)),
      freeMemory: Number(view.getBigUint64(16, true)),
    };
  }

  function commandOf(row: ProcessRow): string | undefined {
    const cached = commands.get(row.key);
    if (cached !== undefined) return cached ?? undefined;
    const handle = openProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, row.pid);
    let command: string | null = null;
    if (handle !== 0) {
      command = commandLineOf(handle);
      if (command === null) {
        const path = Buffer.alloc(PATH_BUFFER_CHARS * 2);
        const length = new Uint32Array([PATH_BUFFER_CHARS]);
        if (queryFullProcessImageName(handle, 0, path, length) !== 0) {
          command = path.toString("utf16le", 0, (length[0] ?? 0) * 2);
        }
      }
      closeHandle(handle);
    }
    commands.set(row.key, command);
    return command ?? undefined;
  }

  return {
    cores,
    snapshot(extraPids: readonly number[] = []): RawSnapshot {
      const time = Date.now();
      const bytes = querySpi();
      const rows = parseSpi(bytes, ptr(bytes), time);
      const live = new Set<string>();
      for (const row of rows) live.add(row.key);
      for (const key of commands.keys()) {
        if (!live.has(key)) commands.delete(key);
      }
      const processes = enrichTracked(rows, rootPid, clientPid, extraPids, commandOf, (row) => ({
        cpuTime: row.cpuTime,
        memory: row.memory,
      }));
      return { time, processes, system: { ...systemTimes(), ...memory() } };
    },
  };
}
