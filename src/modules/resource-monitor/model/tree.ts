import type { ProcessRow } from "./types";

type ByPid = ReadonlyMap<number, ProcessRow>;

export function indexByPid(processes: readonly ProcessRow[]): ByPid {
  const byPid = new Map<number, ProcessRow>();
  for (const row of processes) byPid.set(row.pid, row);
  return byPid;
}

/** A parent link is valid only when the parent is not younger than the child. */
export function parentOf(byPid: ByPid, row: ProcessRow): ProcessRow | undefined {
  const parent = byPid.get(row.ppid);
  if (parent === undefined || parent.pid === row.pid) return undefined;
  return parent.startTime <= row.startTime ? parent : undefined;
}

export function descendantsOf(
  byPid: ByPid,
  processes: readonly ProcessRow[],
  rootPid: number,
): readonly ProcessRow[] {
  const children = new Map<number, ProcessRow[]>();
  for (const row of processes) {
    const parent = parentOf(byPid, row);
    if (parent === undefined) continue;
    const list = children.get(parent.pid);
    if (list === undefined) children.set(parent.pid, [row]);
    else list.push(row);
  }
  const seen = new Set<number>([rootPid]);
  const out: ProcessRow[] = [];
  const queue = [rootPid];
  let index = 0;
  while (index < queue.length) {
    const pid = queue[index];
    index += 1;
    if (pid === undefined) continue;
    for (const child of children.get(pid) ?? []) {
      if (seen.has(child.pid)) continue;
      seen.add(child.pid);
      out.push(child);
      queue.push(child.pid);
    }
  }
  return out;
}

export function ancestorsOf(byPid: ByPid, pid: number): readonly ProcessRow[] {
  const out: ProcessRow[] = [];
  const seen = new Set<number>([pid]);
  let current = byPid.get(pid);
  while (current !== undefined) {
    const parent = parentOf(byPid, current);
    if (parent === undefined || seen.has(parent.pid)) break;
    seen.add(parent.pid);
    out.push(parent);
    current = parent;
  }
  return out;
}
