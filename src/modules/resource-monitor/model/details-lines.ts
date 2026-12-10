import type { BreakdownGroup } from "./breakdown";
import type { GroupId } from "./types";

/** Fixed columns, so every number lands under the one above it. */
const MARK = 2;
const CHEVRON = 2;
const CPU = 7;
const GAP = 1;
const MEMORY = 10;
const FIXED = MARK + CHEVRON + CPU + GAP + MEMORY;
const MIN_LABEL = 16;
const MAX_WIDTH = 96;

/** The width the dialog uses when it has no terminal to read. */
export const DETAILS_WIDTH = FIXED + 52;
export const DETAILS_MIN_WIDTH = FIXED + MIN_LABEL;

export const DETAILS_HINTS = "↑/↓ select · space expand/collapse · a all groups";

/** A wider terminal widens the label column; the numbers keep their columns. */
export function detailsWidth(terminal: number): number {
  return Math.max(DETAILS_MIN_WIDTH, Math.min(MAX_WIDTH, terminal - 8));
}

function fit(text: string, width: number): string {
  if (text.length <= width) return text;
  return `${text.slice(0, Math.max(0, width - 1))}…`;
}

function cell(text: string, width: number): string {
  return fit(text, width).padEnd(width);
}

/** A cut keeps the ` · pid N` that tells two same-named rows apart. */
function labelCell(label: string, width: number): string {
  if (label.length <= width) return label.padEnd(width);
  const pid = label.lastIndexOf(" · pid ");
  const suffix = pid < 0 ? "" : label.slice(pid);
  const room = width - suffix.length - 1;
  if (room < 1) return cell(label, width);
  return `${label.slice(0, room)}…${suffix}`.padEnd(width);
}

function right(text: string, width: number): string {
  return fit(text, width).padStart(width);
}

/**
 * The disclosure doubles as the selection marker: one glyph, in the chevron's
 * place, so a selected group never reads as two marks side by side.
 */
export function groupLine(
  group: BreakdownGroup,
  selected: boolean,
  expanded: boolean,
  width: number = DETAILS_WIDTH,
): string {
  const chevron = selected ? "›" : group.empty ? " " : expanded ? "▾" : "▸";
  return `  ${chevron} ${labelCell(group.label, width - FIXED)}${right(group.cpu, CPU)} ${right(group.memory, MEMORY)}`;
}

export function rowLine(
  label: string,
  cpu: string,
  memory: string,
  depth: number,
  selected = false,
  width: number = DETAILS_WIDTH,
): string {
  const indent = Math.min(depth, 6) * 2;
  const mark = selected ? "› " : "  ";
  const prefix = `${mark}${" ".repeat(CHEVRON + indent)}`;
  return `${prefix}${labelCell(label, width - FIXED - indent)}${right(cpu, CPU)} ${right(memory, MEMORY)}`;
}

function detailLine(detail: string, depth: number, width: number): string {
  const indent = MARK + CHEVRON + Math.min(depth, 6) * 2;
  return `${" ".repeat(indent + 2)}${fit(detail, width - indent - 2)}`;
}

/** The five groups as fixed-width lines; an expanded group adds its own rows. */
export function detailsLines(
  groups: readonly BreakdownGroup[],
  expanded: ReadonlySet<GroupId>,
  selected: GroupId | undefined,
  width: number = DETAILS_WIDTH,
): readonly string[] {
  const lines: string[] = [];
  for (const group of groups) {
    const open = expanded.has(group.id);
    lines.push(groupLine(group, group.id === selected, open, width));
    if (!open || group.empty) continue;
    for (const row of group.rows) {
      lines.push(rowLine(row.label, row.cpu, row.memory, row.depth, false, width));
      if (row.detail !== undefined) lines.push(detailLine(row.detail, row.depth, width));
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
  width: number = DETAILS_WIDTH,
): readonly string[] {
  const lines = detailsLines(groups, expanded, selected, width);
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
