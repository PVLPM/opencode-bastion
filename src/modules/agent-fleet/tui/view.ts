import { formatElapsed, formatMoney, formatTokenMetric } from "../model/format";
import { isTicking } from "../model/status";
import type { AgentStatus, AgentView, FleetView, LanesView, Money } from "../model/types";

/**
 * The host theme tones the panel uses. Status tones mirror the Desktop status
 * colors: running carries the accent, waiting the warning tone, failed the
 * danger tone, done and unknown stay quiet.
 */
export type TuiTone =
  | "text"
  | "muted"
  | "faint"
  | "running"
  | "waiting"
  | "failed"
  | "done"
  | "unknown";

interface TuiSegment {
  readonly text: string;
  readonly tone: TuiTone;
  readonly bold: boolean;
  /** Set on a cost shown with `~`, which the panel explains on hover. */
  readonly estimated?: true;
}

/** One styled row: the segments a terminal line is painted from, and their text. */
export interface TuiLine {
  readonly text: string;
  readonly segments: readonly TuiSegment[];
}

/** A row with a trailing edge: `left` gives way first, so `right` keeps its numbers. */
export interface TuiRow {
  readonly left: TuiLine;
  readonly right: TuiLine;
}

/**
 * One agent, in the Desktop card's three rows: who it is and how long it ran,
 * what it does, and which model does it at what usage. A row with nothing to
 * say is absent.
 */
export interface TuiAgentRow {
  readonly head: TuiRow;
  readonly work: TuiRow | undefined;
  readonly meta: TuiRow | undefined;
}

export interface TuiFleetView {
  readonly header: TuiLine;
  readonly root: TuiAgentRow | undefined;
  readonly active: readonly TuiAgentRow[];
  readonly finishedHeader: TuiLine | undefined;
  readonly finished: readonly TuiAgentRow[];
  readonly lanesHeader: TuiLine | undefined;
  readonly lanes: readonly TuiLine[];
}

/** The 12-character `Orchestrator` plus two columns before its bar. */
const NAME_WIDTH = 14;
/** Columns kept free between a row's two sides. */
export const SIDE_GAP = 2;
/** Shortest bar that still shows a short execution and its gap. */
const TRACK_MIN = 8;

/** One mark per status, told apart by its form as well as its tone. */
const STATUS_MARK: Readonly<Record<AgentStatus, string>> = {
  running: "●",
  waiting: "◆",
  failed: "✗",
  done: "✓",
  unknown: "○",
};

function segment(text: string, tone: TuiTone, bold = false): TuiSegment[] {
  return text === "" ? [] : [{ text, tone, bold }];
}

function costSegment(cost: Money): TuiSegment[] {
  const parts = segment(formatMoney(cost), "muted");
  return cost.estimated ? parts.map((part) => ({ ...part, estimated: true })) : parts;
}

function separator(): TuiSegment[] {
  return segment(" · ", "faint");
}

export function clip(text: string, width: number): string {
  if (width <= 0) return "";
  if (text.length <= width) return text;
  return `${text.slice(0, Math.max(0, width - 1))}…`;
}

/** Keeps the leading width of a run of segments and marks a cut with an ellipsis. */
function clipSegments(parts: readonly TuiSegment[], width: number): TuiSegment[] {
  if (width <= 0) return [];
  if (lengthOf(parts) <= width) return [...parts];
  const limit = width - 1;
  const kept: TuiSegment[] = [];
  let used = 0;
  for (const part of parts) {
    const room = limit - used;
    if (room <= 0) break;
    if (part.text.length <= room) {
      kept.push(part);
      used += part.text.length;
    } else {
      kept.push({ ...part, text: part.text.slice(0, room) });
      used = limit;
      break;
    }
  }
  kept.push({ text: "…", tone: "faint", bold: false });
  return kept;
}

function line(parts: readonly (TuiSegment | TuiSegment[])[], width: number): TuiLine {
  const flat = parts.flat().filter((part) => part.text !== "");
  const segments = clipSegments(flat, width);
  return { text: segments.map((part) => part.text).join(""), segments };
}

/** A failed agent's safe category, or why a live one waits; never raw errors. */
function statePart(agent: AgentView): string | undefined {
  return agent.statusDetail ?? agent.errorKind;
}

function contextPart(agent: AgentView): string | undefined {
  const context = agent.context;
  if (context === undefined) return undefined;
  return `${Math.round((context.used / context.limit) * 100)}% ctx`;
}

type Parts = readonly TuiSegment[];

/** Joins the parts that have something to show with `gap` between them. */
function joined(parts: readonly Parts[], gap: Parts): TuiSegment[] {
  return parts
    .filter((part) => part.length > 0)
    .flatMap((part, index) => (index === 0 ? part : [...gap, ...part]));
}

const lengthOf = (parts: Parts): number =>
  parts.reduce((length, part) => length + part.text.length, 0);

/** The columns left of a trailing side. */
function leftRoom(right: Parts, width: number): number {
  return right.length === 0 ? width : width - lengthOf(right) - SIDE_GAP;
}

function sidedRow(left: Parts, right: Parts, width: number): TuiRow {
  return { left: line(left, leftRoom(right, width)), right: line(right, width) };
}

/** A row that is absent when neither side has something to show. */
function optionalRow(left: Parts, right: Parts, width: number): TuiRow | undefined {
  return left.length === 0 && right.length === 0 ? undefined : sidedRow(left, right, width);
}

function headRow(agent: AgentView, now: number, width: number): TuiRow {
  const elapsed = formatElapsed(agent.startedAt, agent.endedAt, now, isTicking(agent));
  const left = joined(
    [segment(agent.agent, "text", true), segment(agent.title ?? "", "muted")],
    segment("  ", "faint"),
  );
  const right = joined(
    [segment(elapsed ?? "", "muted"), segment(STATUS_MARK[agent.status], agent.status)],
    segment(" ", "faint"),
  );
  return sidedRow(left, right, width);
}

function modelPart(agent: AgentView): string | undefined {
  if (agent.model === undefined) return undefined;
  const effort = agent.effort;
  if (effort === undefined || effort === "") return agent.model.name;
  return `${agent.model.name} ${effort.charAt(0).toUpperCase()}${effort.slice(1)}`;
}

/** The changed-line counts; a session that changed nothing shows none, as on Desktop. */
function changedLines(agent: AgentView): TuiSegment[] {
  const lines = agent.lines;
  if (lines === undefined || (lines.added === 0 && lines.removed === 0)) return [];
  return segment(`+${lines.added} −${lines.removed}${lines.truncated ? " partial" : ""}`, "muted");
}

/** The routed-session mark, the prompt and the current action, then the changed lines. */
function workRow(agent: AgentView, width: number): TuiRow | undefined {
  const right = changedLines(agent);
  const state = statePart(agent);
  // A waiting agent's activity is its reason again with an ellipsis; say it once.
  const activity = agent.status === "waiting" ? undefined : agent.activity;
  const mark = agent.current ? segment("current", "text", true) : [];
  const action = joined(
    [segment(state ?? "", agent.status), segment(activity ?? "", "muted")],
    separator(),
  );
  // A long prompt gives way to the action, but never below half the row.
  const room = leftRoom(right, width);
  const taken = lengthOf(joined([mark, action], separator())) + lengthOf(separator());
  const task = clip(agent.task ?? "", Math.max(Math.floor(room / 2), room - taken));
  return optionalRow(joined([mark, segment(task, "muted"), action], separator()), right, width);
}

/** The provider and model, then the tokens, cost and context use. */
function metaRow(agent: AgentView, width: number): TuiRow | undefined {
  const tokens = agent.tokens === undefined ? "" : formatTokenMetric(agent.tokens.total);
  const right = joined(
    [
      segment(tokens, "muted"),
      agent.cost === undefined ? [] : costSegment(agent.cost),
      segment(contextPart(agent) ?? "", "muted"),
    ],
    segment("  ", "faint"),
  );
  const model = segment(modelPart(agent) ?? "", "muted");
  const named = joined([segment(agent.model?.providerName ?? "", "muted"), model], separator());
  // On a narrow panel the model name matters more than its provider.
  const left = lengthOf(named) <= leftRoom(right, width) ? named : model;
  return optionalRow(left, right, width);
}

function agentRow(agent: AgentView, now: number, width: number): TuiAgentRow {
  return {
    head: headRow(agent, now, width),
    work: workRow(agent, width),
    meta: metaRow(agent, width),
  };
}

/**
 * One lane: the agent name in the fixed label column and a bar per execution,
 * painted in that execution's status tone.
 */
export function laneRows(view: LanesView, now: number, width: number): TuiLine[] {
  const from = view.from;
  if (from === undefined) return [];
  let to = from;
  for (const lane of view.lanes) {
    for (const block of lane.blocks) to = Math.max(to, block.end ?? now);
  }
  const span = Math.max(1, to - from);
  const track = Math.max(TRACK_MIN, width - NAME_WIDTH);
  return view.lanes.map((lane) => {
    // One cell per column, then runs of equal tone: a rounded gap can make two
    // bars meet, and a bar must never spill into the next cell's row width.
    const cells: TuiSegment[] = Array.from({ length: track }, () => ({
      text: " ",
      tone: "faint" as const,
      bold: false,
    }));
    for (const block of lane.blocks) {
      const start = Math.max(0, Math.min(track, Math.floor(((block.start - from) / span) * track)));
      const end = Math.max(
        start + 1,
        Math.min(track, Math.ceil((((block.end ?? now) - from) / span) * track)),
      );
      for (let column = start; column < end; column += 1) {
        cells[column] = { text: "█", tone: block.status, bold: false };
      }
    }
    const runs: TuiSegment[] = [];
    for (const cell of cells) {
      const last = runs.at(-1);
      if (last !== undefined && last.tone === cell.tone) {
        runs[runs.length - 1] = { ...last, text: last.text + cell.text };
      } else {
        runs.push(cell);
      }
    }
    return line(
      [
        segment(
          clip(lane.agent, NAME_WIDTH).padEnd(NAME_WIDTH, " "),
          lane.root ? "text" : "muted",
          lane.root,
        ),
        ...runs,
      ],
      width,
    );
  });
}

/** One flat view for the panel: family header, the three agent groups, the lanes. */
export function tuiFleetView(
  fleet: FleetView | undefined,
  lanes: LanesView | undefined,
  now: number,
  width: number,
): TuiFleetView {
  if (fleet === undefined) {
    return {
      header: line([segment("No session.", "muted")], width),
      root: undefined,
      active: [],
      finishedHeader: undefined,
      finished: [],
      lanesHeader: undefined,
      lanes: [],
    };
  }
  const members = [fleet.root, ...fleet.active, ...fleet.inactive];
  let running = 0;
  let waiting = 0;
  for (const agent of members) {
    if (agent.status === "running") running += 1;
    if (agent.status === "waiting") waiting += 1;
  }
  const head: (TuiSegment | TuiSegment[])[] = [
    segment(`${members.length} ${members.length === 1 ? "agent" : "agents"}`, "text", true),
  ];
  if (running > 0) head.push(separator(), segment(`${running} running`, "running"));
  if (waiting > 0) head.push(separator(), segment(`${waiting} waiting`, "waiting"));
  if (fleet.totalTokens !== undefined) {
    head.push(separator(), segment(formatTokenMetric(fleet.totalTokens), "muted"));
  }
  if (fleet.totalCost !== undefined) head.push(separator(), costSegment(fleet.totalCost));
  const lanesRows = lanes === undefined ? [] : laneRows(lanes, now, width);
  return {
    header: line(head, width),
    root: agentRow(fleet.root, now, width),
    active: fleet.active.map((agent) => agentRow(agent, now, width)),
    finishedHeader:
      fleet.inactive.length === 0
        ? undefined
        : line([segment(`Finished (${fleet.inactive.length})`, "muted", true)], width),
    finished: fleet.inactive.map((agent) => agentRow(agent, now, width)),
    lanesHeader:
      lanesRows.length === 0 ? undefined : line([segment("Lanes", "muted", true)], width),
    lanes: lanesRows,
  };
}
