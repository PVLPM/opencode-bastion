import type { BreakdownGroup } from "./breakdown";
import type { GroupId } from "./types";

/** Fixed columns, so every number lands under the one above it. */
const MARK = 2;
const CHEVRON = 2;
const LABEL = 36;
const CPU = 7;
const GAP = 1;
const MEMORY = 10;
export const DETAILS_WIDTH = MARK + CHEVRON + LABEL + CPU + GAP + MEMORY;

export const DETAILS_HINTS = "↑/↓ select · space expand/collapse · a all groups";

function fit(text: string, width: number): string {
  if (text.length <= width) return text;
  return `${text.slice(0, Math.max(0, width - 1))}…`;
}

function cell(text: string, width: number): string {
  return fit(text, width).padEnd(width);
}

function right(text: string, width: number): string {
  return fit(text, width).padStart(width);
}

export function groupLine(group: BreakdownGroup, selected: boolean, expanded: boolean): string {
  const mark = selected ? "›" : " ";
  const chevron = group.empty ? " " : expanded ? "▾" : "▸";
  return `${mark} ${chevron} ${cell(group.label, LABEL)}${right(group.cpu, CPU)} ${right(group.memory, MEMORY)}`;
}

export function rowLine(label: string, cpu: string, memory: string, depth: number): string {
  const indent = Math.min(depth, 6) * 2;
  const prefix = " ".repeat(MARK + CHEVRON + indent);
  return `${prefix}${cell(label, LABEL - indent)}${right(cpu, CPU)} ${right(memory, MEMORY)}`;
}

function detailLine(detail: string, depth: number): string {
  const indent = MARK + CHEVRON + Math.min(depth, 6) * 2;
  return `${" ".repeat(indent + 2)}${fit(detail, DETAILS_WIDTH - indent - 2)}`;
}

/** The five groups as fixed-width lines; an expanded group adds its own rows. */
export function detailsLines(
  groups: readonly BreakdownGroup[],
  expanded: ReadonlySet<GroupId>,
  selected: GroupId | undefined,
): readonly string[] {
  const lines: string[] = [];
  for (const group of groups) {
    const open = expanded.has(group.id);
    lines.push(groupLine(group, group.id === selected, open));
    if (!open || group.empty) continue;
    for (const row of group.rows) {
      lines.push(rowLine(row.label, row.cpu, row.memory, row.depth));
      if (row.detail !== undefined) lines.push(detailLine(row.detail, row.depth));
    }
  }
  return lines;
}

/** A terminal dialog cannot grow past the screen; the list keeps a fixed window. */
const DETAILS_WINDOW = 14;

function linesOfGroup(group: BreakdownGroup, open: boolean): number {
  if (!open || group.empty) return 1;
  let lines = 1;
  for (const row of group.rows) lines += row.detail === undefined ? 1 : 2;
  return lines;
}

/**
 * The window of lines to draw, always the same height so the dialog never
 * overflows: it follows the selected group, and an ellipsis says the list
 * continues above or below.
 */
export function detailsWindow(
  groups: readonly BreakdownGroup[],
  expanded: ReadonlySet<GroupId>,
  selected: GroupId | undefined,
  height: number = DETAILS_WINDOW,
): readonly string[] {
  const lines = detailsLines(groups, expanded, selected);
  if (lines.length <= height) return lines;
  let top = 0;
  let offset = 0;
  for (const group of groups) {
    if (group.id === (selected ?? groups.find((entry) => !entry.empty)?.id)) {
      top = offset;
      break;
    }
    offset += linesOfGroup(group, expanded.has(group.id));
  }
  const start = Math.min(Math.max(0, top - Math.floor(height / 2)), lines.length - height);
  const window = lines.slice(start, start + height);
  if (start > 0) window[0] = "  …";
  if (start + height < lines.length) window[height - 1] = "  …";
  return window;
}
