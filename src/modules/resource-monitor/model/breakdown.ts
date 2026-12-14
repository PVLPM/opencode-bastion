import { formatCpu, formatMemory } from "./format";
import {
  GROUP_LABEL,
  GROUP_ORDER,
  type ComponentRow,
  type GroupId,
  type ResourceSample,
} from "./types";

/** One line of the breakdown, formatted for display. */
export interface BreakdownRow {
  readonly key: string;
  readonly label: string;
  readonly detail?: string;
  readonly depth: number;
  /** One rail per ancestor level: true while that ancestor has a later sibling. */
  readonly guides: readonly boolean[];
  /** True when the row is its parent's last child, so its elbow ends at the midpoint. */
  readonly last: boolean;
  /** A configured remote MCP server: the name alone, with no local numbers. */
  readonly remote: boolean;
  readonly cpu: string;
  readonly memory: string;
}

/** One group with its subtotal; an empty group has no rows to expand. */
export interface BreakdownGroup {
  readonly id: GroupId;
  readonly label: string;
  readonly cpu: string;
  readonly memory: string;
  readonly empty: boolean;
  readonly rows: readonly BreakdownRow[];
}

function rowOf(row: ComponentRow, guides: readonly boolean[], last: boolean): BreakdownRow {
  const line: BreakdownRow = {
    key: row.key,
    label: row.label,
    depth: row.depth,
    guides,
    last,
    remote: row.remote === true,
    cpu: formatCpu(row.cpuPct),
    memory: row.memory === undefined ? "—" : formatMemory(row.memory),
  };
  return row.detail === undefined ? line : { ...line, detail: row.detail };
}

/** Whether another row at this depth follows before the branch closes. */
function hasLaterSibling(rows: readonly ComponentRow[], index: number, depth: number): boolean {
  for (let next = index + 1; next < rows.length; next += 1) {
    const row = rows[next];
    if (row === undefined) continue;
    if (row.depth === depth) return true;
    if (row.depth < depth) return false;
  }
  return false;
}

/**
 * The preorder list with its rail state: `guides[i]` keeps the rail of the
 * ancestor at depth i while that ancestor has a later sibling, and `last` says
 * this row is its parent's last child. A root has no parent, so it is last.
 */
function rowsOf(group: readonly ComponentRow[]): readonly BreakdownRow[] {
  const out: BreakdownRow[] = [];
  const continues: boolean[] = [];
  group.forEach((row, index) => {
    const later = hasLaterSibling(group, index, row.depth);
    const guides = Array.from({ length: row.depth }, (_, level) => continues[level] === true);
    out.push(rowOf(row, guides, row.depth === 0 || !later));
    continues[row.depth] = later;
    continues.length = row.depth + 1;
  });
  return out;
}

/**
 * The groups in their fixed order with their own rows. Unattributed is absent
 * while it has no rows: there is nothing to attribute, so it has no dash to
 * show. Every other empty group stays with a dash, never `0 B`: zero would
 * claim a measurement that did not happen.
 */
export function breakdown(sample: ResourceSample): readonly BreakdownGroup[] {
  const rows = sample.rows ?? [];
  return GROUP_ORDER.map((id) => {
    const group = sample.groups.find((entry) => entry.id === id);
    const measured = group !== undefined && group.processes > 0;
    const own = rows.filter((row) => row.group === id);
    return {
      id,
      label: GROUP_LABEL[id],
      // A remote-only group has rows to open even though it has no local number.
      empty: own.length === 0,
      cpu: measured ? formatCpu(group?.cpuPct) : "—",
      memory: measured ? formatMemory(group?.memory ?? 0) : "—",
      rows: rowsOf(own),
    };
  }).filter((group) => group.id !== "unattributed" || group.rows.length > 0);
}
