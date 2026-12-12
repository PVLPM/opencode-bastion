import { isShellOrTerminal } from "../model/attribution";
import { descendantsOf, indexByPid, parentOf } from "../model/tree";
import type { ProcessRow } from "../model/types";

/**
 * The parent the host says launched this server: Desktop sets its client id on
 * the sidecar. A TUI or CLI server has no such parent, and its parent is a shell.
 */
export function clientPidOf(
  env: { readonly OPENCODE_CLIENT?: string | undefined } = process.env,
  ppid: number = process.ppid,
): number | undefined {
  return env.OPENCODE_CLIENT === "desktop" ? ppid : undefined;
}

function addTree(
  rows: readonly ProcessRow[],
  byPid: ReadonlyMap<number, ProcessRow>,
  rootPid: number,
  keys: Set<string>,
): void {
  const root = byPid.get(rootPid);
  if (root !== undefined) keys.add(root.key);
  for (const row of descendantsOf(byPid, rows, rootPid)) keys.add(row.key);
}

/**
 * The rows the collector must resolve a command and private memory for: the
 * server, its tree, the client's subtree and any caller-supplied service roots.
 */
export function trackedKeys(
  rows: readonly ProcessRow[],
  serverPid: number,
  clientPid: number | undefined,
  extraPids: readonly number[] = [],
): ReadonlySet<string> {
  const byPid = indexByPid(rows);
  const keys = new Set<string>();
  addTree(rows, byPid, serverPid, keys);
  const server = byPid.get(serverPid);
  const parent = server === undefined ? undefined : parentOf(byPid, server);
  if (parent !== undefined && parent.pid === clientPid && !isShellOrTerminal(parent.name)) {
    addTree(rows, byPid, parent.pid, keys);
  }
  for (const pid of extraPids) addTree(rows, byPid, pid, keys);
  return keys;
}

/** Rows outside the tracked set keep CPU and memory 0; only tracked rows pay for usage and command. */
export function enrichTracked(
  rows: readonly ProcessRow[],
  serverPid: number,
  clientPid: number | undefined,
  extraPids: readonly number[],
  commandOf: (row: ProcessRow) => string | undefined,
  usageOf: (row: ProcessRow) => Pick<ProcessRow, "cpuTime" | "memory">,
): readonly ProcessRow[] {
  const tracked = trackedKeys(rows, serverPid, clientPid, extraPids);
  return rows.map((row) => {
    if (!tracked.has(row.key)) return row;
    const enriched = { ...row, ...usageOf(row) };
    const command = commandOf(row);
    return command === undefined ? enriched : { ...enriched, command };
  });
}
