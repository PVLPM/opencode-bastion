import {
  GROUP_ORDER,
  type GroupId,
  type GroupSample,
  type RawSnapshot,
  type ResourceSample,
} from "./types";

function percent(part: number, whole: number): number {
  if (whole <= 0) return 0;
  return Math.min(100, Math.max(0, (part / whole) * 100));
}

interface Member {
  cpu: number | undefined;
  memory: number;
  count: number;
}

/**
 * The one place CPU becomes a percentage. Processes are matched to their
 * previous row by `key`, so a reused PID starts unknown instead of showing the
 * dead process's time. A member measured for the first time in this tick
 * contributes no CPU until a later tick; memory is known immediately.
 */
export function deriveSample(
  previous: RawSnapshot | undefined,
  next: RawSnapshot,
  elapsedMs: number,
  cores: number,
  groups: ReadonlyMap<string, GroupId>,
): ResourceSample {
  const before = new Map<string, number>();
  if (previous !== undefined) {
    for (const row of previous.processes) before.set(row.key, row.cpuTime);
  }
  const seconds = elapsedMs / 1000;
  const members = new Map<GroupId, Member>();
  for (const row of next.processes) {
    const id = groups.get(row.key);
    if (id === undefined) continue;
    const entry = members.get(id) ?? { cpu: undefined, memory: 0, count: 0 };
    const start = before.get(row.key);
    const delta = start === undefined ? Number.NaN : row.cpuTime - start;
    if (seconds > 0 && Number.isFinite(delta)) {
      const cpu = percent(delta / seconds, cores);
      entry.cpu = (entry.cpu ?? 0) + cpu;
    }
    entry.memory += row.memory;
    entry.count += 1;
    members.set(id, entry);
  }
  const rows: GroupSample[] = GROUP_ORDER.map((id) => {
    const entry = members.get(id);
    const base = { id, memory: entry?.memory ?? 0, processes: entry?.count ?? 0 };
    return entry?.cpu === undefined ? base : { ...base, cpuPct: entry.cpu };
  });
  const busyDelta = previous === undefined ? 0 : next.system.busyTime - previous.system.busyTime;
  const totalDelta = previous === undefined ? 0 : next.system.totalTime - previous.system.totalTime;
  const system = {
    usedMemory: Math.max(0, next.system.totalMemory - next.system.freeMemory),
    totalMemory: next.system.totalMemory,
  };
  if (totalDelta <= 0) return { time: next.time, groups: rows, system };
  return {
    time: next.time,
    groups: rows,
    system: { ...system, cpuPct: percent(busyDelta / totalDelta, 1) },
  };
}
