import { installRootOf, isUnder } from "../model/install-root";
import { ancestorsOf, descendantsOf, indexByPid } from "../model/tree";
import type { ProcessRow } from "../model/types";

/**
 * The rows the collector must resolve a command and private memory for: the
 * server, its tree, its Desktop ancestors and the app processes beside them.
 * `commandOf` runs only for ancestors and Desktop candidates, never per row.
 */
export function trackedKeys(
  rows: readonly ProcessRow[],
  serverPid: number,
  execPath: string,
  caseInsensitive: boolean,
  commandOf: (row: ProcessRow) => string | undefined,
): ReadonlySet<string> {
  const byPid = indexByPid(rows);
  const keys = new Set<string>();
  const server = byPid.get(serverPid);
  if (server !== undefined) keys.add(server.key);
  for (const row of descendantsOf(byPid, rows, serverPid)) keys.add(row.key);

  const root = installRootOf(execPath);
  let desktop: ProcessRow | undefined;
  for (const row of ancestorsOf(byPid, serverPid)) {
    const command = commandOf(row);
    if (command === undefined || !isUnder(command, root, caseInsensitive)) break;
    keys.add(row.key);
    desktop = row;
  }
  if (desktop !== undefined) {
    for (const row of descendantsOf(byPid, rows, desktop.pid)) {
      if (keys.has(row.key)) continue;
      const command = commandOf(row);
      if (command !== undefined && isUnder(command, root, caseInsensitive)) keys.add(row.key);
    }
  }
  return keys;
}

/** Rows outside the tracked set keep CPU and memory 0; only tracked rows pay for usage and command. */
export function enrichTracked(
  rows: readonly ProcessRow[],
  serverPid: number,
  execPath: string,
  caseInsensitive: boolean,
  commandOf: (row: ProcessRow) => string | undefined,
  usageOf: (row: ProcessRow) => Pick<ProcessRow, "cpuTime" | "memory">,
): readonly ProcessRow[] {
  const tracked = trackedKeys(rows, serverPid, execPath, caseInsensitive, commandOf);
  return rows.map((row) => {
    if (!tracked.has(row.key)) return row;
    const enriched = { ...row, ...usageOf(row) };
    const command = commandOf(row);
    return command === undefined ? enriched : { ...enriched, command };
  });
}
