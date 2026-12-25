import { formatElapsed, formatMoney, formatTokenMetric } from "../model/format";
import { isTicking } from "../model/status";
import type { AgentStatus, AgentView, FleetView, LanesView } from "../model/types";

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
}

/** One styled row: the segments a terminal line is painted from, and their text. */
export interface TuiLine {
  readonly text: string;
  readonly segments: readonly TuiSegment[];
}

/**
 * What the TUI panel draws for one agent: the head row carries identity, status
 * and the numbers a Desktop card shows; the detail row carries the human
 * context and clips gracefully on a narrow panel.
 */
export interface TuiAgentRow {
  readonly head: TuiLine;
  readonly detail: TuiLine | undefined;
}

export interface TuiFleetView {
  readonly header: TuiLine;
  /** What `~` means, only while a `~` is on screen. */
  readonly costNote: TuiLine | undefined;
  readonly root: TuiAgentRow | undefined;
  readonly active: readonly TuiAgentRow[];
  readonly finishedHeader: TuiLine | undefined;
  readonly finished: readonly TuiAgentRow[];
  readonly lanesHeader: TuiLine | undefined;
  readonly lanes: readonly TuiLine[];
}

/** The 12-character `Orchestrator` plus two columns before its bar. */
const NAME_WIDTH = 14;
/** Agent column of a head row, wide enough for the longest built-in agent name. */
const AGENT_COLUMN = 12;
/** Status column of a head row: `Running` is the widest status word. */
const STATUS_COLUMN = 7;
/** Shortest bar that still shows a short execution and its gap. */
const TRACK_MIN = 8;

const STATUS_LABEL: Readonly<Record<AgentStatus, string>> = {
  running: "Running",
  waiting: "Waiting",
  failed: "Failed",
  done: "Done",
  unknown: "Unknown",
};

function segment(text: string, tone: TuiTone, bold = false): TuiSegment[] {
  return text === "" ? [] : [{ text, tone, bold }];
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
  const total = parts.reduce((length, part) => length + part.text.length, 0);
  if (total <= width) return [...parts];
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

function headRow(agent: AgentView, now: number, width: number): TuiLine {
  const elapsed = formatElapsed(agent.startedAt, agent.endedAt, now, isTicking(agent));
  const name = clip(agent.agent, AGENT_COLUMN).padEnd(AGENT_COLUMN, " ");
  const status = STATUS_LABEL[agent.status].padEnd(STATUS_COLUMN, " ");
  const metrics: string[] = [];
  if (elapsed !== undefined) metrics.push(elapsed);
  if (agent.tokens !== undefined) metrics.push(formatTokenMetric(agent.tokens.total));
  if (agent.cost !== undefined) metrics.push(formatMoney(agent.cost));
  if (agent.lines !== undefined) {
    const partial = agent.lines.truncated ? " partial" : "";
    metrics.push(`+${agent.lines.added} −${agent.lines.removed}${partial}`);
  }
  const parts: TuiSegment[] = [...segment(name, "text", true), ...segment(status, agent.status)];
  for (const metric of metrics) {
    parts.push(...segment("  ", "faint"), ...segment(metric, "muted"));
  }
  return line([parts], width);
}

function modelPart(agent: AgentView): string | undefined {
  if (agent.model === undefined) return undefined;
  const effort = agent.effort;
  if (effort === undefined || effort === "") return agent.model.name;
  return `${agent.model.name} ${effort.charAt(0).toUpperCase()}${effort.slice(1)}`;
}

function detailRow(agent: AgentView, width: number): TuiLine | undefined {
  const values: string[] = [];
  if (agent.current) values.push("current");
  // The orchestrator's title is usually the opening of its prompt; the prompt
  // says more, so the title only fills the gap when there is no task.
  const title =
    agent.title !== undefined && agent.task?.startsWith(agent.title) === true
      ? undefined
      : agent.title;
  for (const value of [
    title,
    agent.task,
    statePart(agent),
    agent.activity,
    modelPart(agent),
    contextPart(agent),
    // The same model name can come from several providers; last, so a narrow panel cuts it first.
    agent.model?.providerName,
  ]) {
    if (value === undefined || value === "" || values.includes(value)) continue;
    values.push(value);
  }
  if (values.length === 0) return undefined;
  const parts = values.flatMap((value, index) => [
    ...(index === 0 ? [] : separator()),
    ...segment(
      value,
      index === 0 && agent.current ? "text" : "muted",
      index === 0 && agent.current,
    ),
  ]);
  return line(parts, width);
}

function agentRow(agent: AgentView, now: number, width: number): TuiAgentRow {
  return { head: headRow(agent, now, width), detail: detailRow(agent, width) };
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
      costNote: undefined,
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
  if (fleet.totalCost !== undefined)
    head.push(separator(), segment(formatMoney(fleet.totalCost), "muted"));
  const estimated =
    fleet.totalCost?.estimated === true || members.some((agent) => agent.cost?.estimated === true);
  const lanesRows = lanes === undefined ? [] : laneRows(lanes, now, width);
  return {
    header: line(head, width),
    costNote: estimated
      ? line([segment("~ API-price equivalent, not a bill", "faint")], width)
      : undefined,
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
