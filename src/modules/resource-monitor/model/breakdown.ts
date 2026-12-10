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

function rowOf(row: ComponentRow): BreakdownRow {
  const line: BreakdownRow = {
    key: row.key,
    label: row.label,
    depth: row.depth,
    cpu: formatCpu(row.cpuPct),
    memory: row.memory === undefined ? "—" : formatMemory(row.memory),
  };
  return row.detail === undefined ? line : { ...line, detail: row.detail };
}

/**
 * The five groups in their fixed order with their own rows. An empty group
 * shows a dash, never `0 B`: zero would claim a measurement that did not happen.
 */
export function breakdown(sample: ResourceSample): readonly BreakdownGroup[] {
  const rows = sample.rows ?? [];
  return GROUP_ORDER.map((id) => {
    const group = sample.groups.find((entry) => entry.id === id);
    const empty = group === undefined || group.processes === 0;
    return {
      id,
      label: GROUP_LABEL[id],
      empty,
      cpu: empty ? "—" : formatCpu(group?.cpuPct),
      memory: empty ? "—" : formatMemory(group?.memory ?? 0),
      rows: rows.filter((row) => row.group === id).map(rowOf),
    };
  });
}
