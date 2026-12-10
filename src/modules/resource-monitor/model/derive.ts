import { fileName, type Attribution } from "./attribution";
import {
  GROUP_ORDER,
  type ComponentRow,
  type GroupId,
  type GroupSample,
  type ProcessRow,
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

/** One process before the tree order and depth are resolved. */
interface Pending {
  readonly key: string;
  readonly group: GroupId;
  readonly label: string;
  readonly detail?: string;
  readonly ppid: number;
  readonly pid: number;
  readonly memory: number;
  readonly cpuPct?: number;
}

const RUNTIME_LABEL = "Server + JS plugins (shared runtime)";

/**
 * The tree order: a parent before its children, biggest footprint first at each
 * level. A row whose parent is in another group starts its own branch, so the
 * indentation never implies a relationship the groups do not have.
 */
function ordered(group: readonly Pending[]): readonly ComponentRow[] {
  const byPid = new Map<number, Pending>();
  for (const row of group) byPid.set(row.pid, row);
  const children = new Map<string, Pending[]>();
  const roots: Pending[] = [];
  for (const row of group) {
    const parent = byPid.get(row.ppid);
    if (parent === undefined) {
      roots.push(row);
      continue;
    }
    const list = children.get(parent.key);
    if (list === undefined) children.set(parent.key, [row]);
    else list.push(row);
  }
  const byFootprint = (left: Pending, right: Pending): number =>
    (right.memory ?? 0) - (left.memory ?? 0) || left.pid - right.pid;
  roots.sort(byFootprint);
  const rows: ComponentRow[] = [];
  const visit = (row: Pending, depth: number): void => {
    let out: ComponentRow = { key: row.key, group: row.group, label: row.label, depth };
    if (row.detail !== undefined) out = { ...out, detail: row.detail };
    if (row.memory !== undefined) out = { ...out, memory: row.memory };
    if (row.cpuPct !== undefined) out = { ...out, cpuPct: row.cpuPct };
    rows.push(out);
    const list = children.get(row.key);
    if (list === undefined) return;
    list.sort(byFootprint);
    for (const child of list) visit(child, depth + 1);
  };
  for (const root of roots) visit(root, 0);
  return rows;
}

function labelOf(row: ProcessRow, attribution: Attribution): string {
  if (row.key === attribution.runtime?.key) return RUNTIME_LABEL;
  return attribution.names.get(row.key) ?? `${fileName(row)} Â· pid ${row.pid}`;
}

/**
 * A config entry is an npm spec, a path or a URL. The row has one line, so a
 * path or URL shows only the directory a reader recognizes, while a scoped
 * package keeps its scope and an npm spec drops its version range.
 */
function shortPlugin(name: string): string {
  const trimmed = name.replace(/[\\/]+$/, "");
  if (trimmed.startsWith("@")) {
    const [scope, rest] = trimmed.split("/");
    const pkg = rest?.split("@")[0];
    return pkg === undefined ? trimmed : `${scope ?? ""}/${pkg}`;
  }
  const spec = trimmed.indexOf("@");
  if (spec > 0) return trimmed.slice(0, spec);
  const segment = trimmed.split(/[\\/]/).pop() ?? trimmed;
  return segment.replace(/\.git$/, "");
}

function detailOf(row: ProcessRow, attribution: Attribution): string | undefined {
  if (row.key !== attribution.runtime?.key) return undefined;
  const plugins = attribution.runtime?.plugins ?? [];
  return plugins.length === 0 ? undefined : plugins.map(shortPlugin).join(", ");
}

/**
 * A configured name identifies an endpoint, not a process, so several rows may
 * carry it. The pid keeps them apart, and a name that labels one row is left
 * alone.
 */
function distinguish(pending: Map<GroupId, Pending[]>): void {
  const counts = new Map<string, number>();
  for (const list of pending.values()) {
    for (const row of list) counts.set(row.label, (counts.get(row.label) ?? 0) + 1);
  }
  for (const [id, list] of pending) {
    pending.set(
      id,
      list.map((row) => {
        if ((counts.get(row.label) ?? 0) < 2) return row;
        return { ...row, label: `${row.label} · pid ${row.pid}` };
      }),
    );
  }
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
  attribution: Attribution,
): ResourceSample {
  const before = new Map<string, number>();
  if (previous !== undefined) {
    for (const row of previous.processes) before.set(row.key, row.cpuTime);
  }
  const seconds = elapsedMs / 1000;
  const members = new Map<GroupId, Member>();
  const pending = new Map<GroupId, Pending[]>();
  for (const row of next.processes) {
    const id = attribution.groups.get(row.key);
    if (id === undefined) continue;
    const entry = members.get(id) ?? { cpu: undefined, memory: 0, count: 0 };
    const start = before.get(row.key);
    const delta = start === undefined ? Number.NaN : row.cpuTime - start;
    let cpuPct: number | undefined;
    if (seconds > 0 && Number.isFinite(delta)) {
      cpuPct = percent(delta / seconds, cores);
      entry.cpu = (entry.cpu ?? 0) + cpuPct;
    }
    entry.memory += row.memory;
    entry.count += 1;
    members.set(id, entry);
    const detail = detailOf(row, attribution);
    const list = pending.get(id) ?? [];
    let out: Pending = {
      key: row.key,
      group: id,
      label: labelOf(row, attribution),
      ppid: row.ppid,
      pid: row.pid,
      memory: row.memory,
    };
    if (detail !== undefined) out = { ...out, detail };
    if (cpuPct !== undefined) out = { ...out, cpuPct };
    list.push(out);
    pending.set(id, list);
  }

  distinguish(pending);
  const rows: ComponentRow[] = [];
  const groups: GroupSample[] = GROUP_ORDER.map((id) => {
    const entry = members.get(id);
    const base = { id, memory: entry?.memory ?? 0, processes: entry?.count ?? 0 };
    const list = pending.get(id);
    if (list !== undefined) rows.push(...ordered(list));
    if (id === "mcp") {
      for (const name of attribution.remote) {
        rows.push({
          key: `remote:${name}`,
          group: "mcp",
          label: `${name} (remote MCP): no local CPU/RAM`,
          depth: 0,
        });
      }
    }
    return entry?.cpu === undefined ? base : { ...base, cpuPct: entry.cpu };
  });
  const busyDelta = previous === undefined ? 0 : next.system.busyTime - previous.system.busyTime;
  const totalDelta = previous === undefined ? 0 : next.system.totalTime - previous.system.totalTime;
  const system = {
    usedMemory: Math.max(0, next.system.totalMemory - next.system.freeMemory),
    totalMemory: next.system.totalMemory,
  };
  if (totalDelta <= 0) return { time: next.time, groups, system, rows };
  return {
    time: next.time,
    groups,
    system: { ...system, cpuPct: percent(busyDelta / totalDelta, 1) },
    rows,
  };
}
