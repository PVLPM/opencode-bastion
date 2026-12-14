import type { BreakdownGroup, BreakdownRow } from "./breakdown";
import { splitPid } from "./format";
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
/** The deepest level a rail draws; a deeper chain would eat the label column. */
const MAX_LEVELS = 6;

/** The width the dialog uses when it has no terminal to read. */
export const DETAILS_WIDTH = FIXED + 52;
export const DETAILS_MIN_WIDTH = FIXED + MIN_LABEL;

export const DETAILS_HINTS = "↑/↓ select · space expand/collapse · a all groups";

/** A row of the dialog: a group header, or a row inside an expanded group. */
export interface Selection {
  readonly group: GroupId;
  readonly row?: number;
}

function sameSelection(left: Selection, right: Selection): boolean {
  return left.group === right.group && left.row === right.row;
}

/**
 * Every line a reader can select: each group that has rows, then the rows of
 * the ones that are open. An empty group has nothing to select.
 */
export function stops(
  groups: readonly BreakdownGroup[],
  expanded: ReadonlySet<GroupId>,
): readonly Selection[] {
  const out: Selection[] = [];
  for (const group of groups) {
    if (group.empty) continue;
    out.push({ group: group.id });
    if (!expanded.has(group.id)) continue;
    for (let index = 0; index < group.rows.length; index += 1) {
      out.push({ group: group.id, row: index });
    }
  }
  return out;
}

/** The stop one step away, clamped at either end of the list. */
export function stepSelection(
  list: readonly Selection[],
  current: Selection | undefined,
  step: number,
): Selection | undefined {
  if (list.length === 0) return undefined;
  const at = current === undefined ? -1 : list.findIndex((stop) => sameSelection(stop, current));
  const next = Math.min(list.length - 1, Math.max(0, at < 0 ? 0 : at + step));
  return list[next];
}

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
  const suffix = splitPid(label)[1] ?? "";
  const room = width - suffix.length - 1;
  if (room < 1) return cell(label, width);
  return `${label.slice(0, room)}…${suffix}`.padEnd(width);
}

function right(text: string, width: number): string {
  return fit(text, width).padStart(width);
}

/**
 * The selection sits in the mark column, as on a row, so the disclosure keeps
 * saying whether the group is open even while it is selected.
 */
export function groupLine(
  group: BreakdownGroup,
  selected: boolean,
  expanded: boolean,
  width: number = DETAILS_WIDTH,
): string {
  const mark = selected ? "› " : "  ";
  const chevron = group.empty ? " " : expanded ? "▾" : "▸";
  return `${mark}${chevron} ${labelCell(group.label, width - FIXED)}${right(group.cpu, CPU)} ${right(group.memory, MEMORY)}`;
}

export function rowLine(
  row: BreakdownRow,
  selected = false,
  width: number = DETAILS_WIDTH,
): string {
  const indent = Math.min(row.depth, MAX_LEVELS) * 2;
  const mark = selected ? "› " : "  ";
  const prefix = `${mark}${" ".repeat(CHEVRON + indent)}`;
  const label = labelCell(row.label, width - FIXED - indent);
  const numbers = row.remote
    ? right("remote", CPU + GAP + MEMORY)
    : `${right(row.cpu, CPU)} ${right(row.memory, MEMORY)}`;
  return `${prefix}${label}${numbers}`;
}

function detailLine(detail: string, depth: number, width: number): string {
  const indent = MARK + CHEVRON + Math.min(depth, MAX_LEVELS) * 2;
  return `${" ".repeat(indent + 2)}${fit(detail, width - indent - 2)}`;
}

/** The groups as fixed-width lines; an expanded group adds its own rows. */
export function detailsLines(
  groups: readonly BreakdownGroup[],
  expanded: ReadonlySet<GroupId>,
  selected: Selection | undefined,
  width: number = DETAILS_WIDTH,
): readonly string[] {
  const lines: string[] = [];
  for (const group of groups) {
    const open = expanded.has(group.id);
    const groupMarked =
      selected !== undefined && selected.group === group.id && selected.row === undefined;
    lines.push(groupLine(group, groupMarked, open, width));
    if (!open || group.empty) continue;
    group.rows.forEach((row, index) => {
      const marked =
        selected !== undefined && selected.group === group.id && selected.row === index;
      lines.push(rowLine(row, marked, width));
      if (row.detail !== undefined) lines.push(detailLine(row.detail, row.depth, width));
    });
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

/** The line a selection sits on; a row also carries the lines of those above it. */
function lineOf(
  groups: readonly BreakdownGroup[],
  expanded: ReadonlySet<GroupId>,
  selected: Selection | undefined,
): number {
  let line = 0;
  for (const group of groups) {
    if (selected !== undefined && group.id === selected.group) {
      if (selected.row === undefined) return line;
      for (let index = 0; index < selected.row; index += 1) {
        const row = group.rows[index];
        line += row?.detail === undefined ? 1 : 2;
      }
      return line + 1;
    }
    line += linesOfGroup(group, expanded.has(group.id));
  }
  return 0;
}

/**
 * The window of lines to draw, always the same height so the dialog never
 * overflows: it follows the selection, group or row, and an ellipsis says the
 * list continues above or below.
 */
export function detailsWindow(
  groups: readonly BreakdownGroup[],
  expanded: ReadonlySet<GroupId>,
  selected: Selection | undefined,
  height: number = DETAILS_WINDOW,
  width: number = DETAILS_WIDTH,
): readonly string[] {
  const lines = detailsLines(groups, expanded, selected, width);
  if (lines.length <= height) return lines;
  const target = selected ?? stops(groups, expanded)[0];
  const top = target === undefined ? 0 : lineOf(groups, expanded, target);
  const start = Math.min(Math.max(0, top - Math.floor(height / 2)), lines.length - height);
  const window = lines.slice(start, start + height);
  if (start > 0) window[0] = "  …";
  if (start + height < lines.length) window[height - 1] = "  …";
  return window;
}
