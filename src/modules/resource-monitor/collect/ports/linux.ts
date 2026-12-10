import { readFileSync, readdirSync, readlinkSync } from "node:fs";

import { parseProcessStat } from "../linux/stat";
import type { Listeners } from "./types";

const LISTEN_STATE = "0A";

export interface TcpListener {
  readonly port: number;
  readonly inode: number;
}

function read(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    // The table can disappear between reads; no listeners then.
    return undefined;
  }
}

/** `/proc/net/tcp{,6}` rows in LISTEN state, with the socket inode from column 9. */
export function parseNetTcp(text: string): readonly TcpListener[] {
  const listeners: TcpListener[] = [];
  for (const line of text.split("\n").slice(1)) {
    const fields = line.trim().split(/\s+/u);
    if (fields.length <= 9) continue;
    if (fields[3] !== LISTEN_STATE) continue;
    const local = fields[1];
    const inodeField = fields[9];
    if (local === undefined || inodeField === undefined) continue;
    const port = Number.parseInt(local.slice(local.lastIndexOf(":") + 1), 16);
    const inode = Number(inodeField);
    if (!Number.isInteger(port) || port <= 0 || !Number.isInteger(inode)) continue;
    listeners.push({ port, inode });
  }
  return listeners;
}

function startTicksOf(pid: number): number | undefined {
  const stat = read(`/proc/${pid}/stat`);
  return stat === undefined ? undefined : parseProcessStat(stat)?.startTicks;
}

function ownersOf(inodes: ReadonlySet<number>): ReadonlyMap<number, number> {
  const owners = new Map<number, number>();
  const starts = new Map<number, number | undefined>();
  function startOf(pid: number): number | undefined {
    if (!starts.has(pid)) starts.set(pid, startTicksOf(pid));
    return starts.get(pid);
  }
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/u.test(entry)) continue;
    let fds: readonly string[];
    try {
      fds = readdirSync(`/proc/${entry}/fd`);
    } catch {
      continue;
    }
    for (const fd of fds) {
      let link: string;
      try {
        link = readlinkSync(`/proc/${entry}/fd/${fd}`);
      } catch {
        continue;
      }
      const match = /^socket:\[(\d+)\]$/u.exec(link);
      if (match === null) continue;
      const inode = Number(match[1]);
      if (!inodes.has(inode)) continue;
      const pid = Number(entry);
      const current = owners.get(inode);
      if (current === undefined) {
        owners.set(inode, pid);
        continue;
      }
      // Forks share the listen socket; the earliest process is the master that owns it.
      const start = startOf(pid);
      const currentStart = startOf(current);
      if (start !== undefined && (currentStart === undefined || start < currentStart)) {
        owners.set(inode, pid);
      }
    }
  }
  return owners;
}

/**
 * Resolves every listening port to its owning pid. Runs only when the
 * environment is read (a subscribe), never per sample tick.
 */
export function listListeners(): Listeners {
  const pairs: TcpListener[] = [];
  const inodes = new Set<number>();
  for (const file of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    const text = read(file);
    if (text === undefined) continue;
    for (const pair of parseNetTcp(text)) {
      pairs.push(pair);
      inodes.add(pair.inode);
    }
  }
  if (inodes.size === 0) return new Map();
  const owners = ownersOf(inodes);
  const listeners = new Map<number, number>();
  for (const pair of pairs) {
    const pid = owners.get(pair.inode);
    if (pid !== undefined) listeners.set(pair.port, pid);
  }
  return listeners;
}
