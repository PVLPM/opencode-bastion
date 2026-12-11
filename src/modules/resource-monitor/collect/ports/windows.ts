import { dlopen, FFIType } from "bun:ffi";

import { parseTcpTable } from "./tcp-table";
import type { Listeners } from "./types";

const AF_INET = 2;
// TCP_TABLE_CLASS in iphlpapi.h: 3 = TCP_TABLE_OWNER_PID_LISTENER.
const TCP_TABLE_OWNER_PID_LISTENER = 3;
// shortcut: IPv4 only; an [::1]-only service stays unresolved on Windows, add AF_INET6 when needed.
const ERROR_INSUFFICIENT_BUFFER = 122;

/** Runs only when the environment is read (a subscribe), never per sample tick. */
export function listListeners(): Listeners {
  const iphlpapi = dlopen("iphlpapi.dll", {
    GetExtendedTcpTable: {
      args: [FFIType.ptr, FFIType.ptr, FFIType.i32, FFIType.u32, FFIType.u32, FFIType.u32],
      returns: FFIType.u32,
    },
  });
  const getTable = iphlpapi.symbols.GetExtendedTcpTable;
  const size = new Uint32Array([0]);
  let status = getTable(null, size, 0, AF_INET, TCP_TABLE_OWNER_PID_LISTENER, 0);
  if (status !== ERROR_INSUFFICIENT_BUFFER) return new Map();
  const buffer = Buffer.alloc(size[0] ?? 0);
  status = getTable(buffer, size, 0, AF_INET, TCP_TABLE_OWNER_PID_LISTENER, 0);
  if (status !== 0) return new Map();
  const listeners = new Map<number, number>();
  for (const owner of parseTcpTable(buffer)) listeners.set(owner.port, owner.pid);
  return listeners;
}
