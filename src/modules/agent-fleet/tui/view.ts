import { formatElapsed, formatMoney, formatTokenMetric } from "../model/format";
import type { AgentView, FleetView, LanesView } from "../model/types";

/**
 * What the TUI panel draws for one agent: the head row carries identity, status
 * and the numbers a Desktop card shows; the detail row carries the human
 * context and clips gracefully on a narrow panel.
 */
export interface TuiAgentRow {
  readonly head: string;
  readonly detail: string | undefined;
}

export interface TuiFleetView {
  readonly header: string;
  readonly root: TuiAgentRow | undefined;
  readonly active: readonly TuiAgentRow[];
  readonly finished: readonly TuiAgentRow[];
  readonly lanes: readonly string[];
}

/** The 12-character `Orchestrator` plus two columns before its bar. */
const NAME_WIDTH = 14;
/** Shortest bar that still shows a short execution and its gap. */
const TRACK_MIN = 8;

export function clip(text: string, width: number): string {
  if (width <= 0) return "";
  if (text.length <= width) return text;
  return `${text.slice(0, Math.max(0, width - 1))}…`;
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

function headRow(agent: AgentView, now: number, width: number): string {
  const live = agent.status === "running" || agent.status === "waiting";
  const elapsed = formatElapsed(agent.startedAt, agent.endedAt, now, live);
  const parts = [agent.agent, agent.status];
  if (elapsed !== undefined) parts.push(elapsed);
  if (agent.tokens !== undefined) parts.push(formatTokenMetric(agent.tokens.total));
  if (agent.cost !== undefined) parts.push(formatMoney(agent.cost));
  if (agent.lines !== undefined) {
    const partial = agent.lines.truncated ? " partial" : "";
    parts.push(`+${agent.lines.added} −${agent.lines.removed}${partial}`);
  }
  return clip(parts.join("  "), width);
}

function modelPart(agent: AgentView): string | undefined {
  if (agent.model === undefined) return undefined;
  const effort = agent.effort;
  if (effort === undefined || effort === "") return agent.model.name;
  return `${agent.model.name} ${effort.charAt(0).toUpperCase()}${effort.slice(1)}`;
}

function detailRow(agent: AgentView, width: number): string | undefined {
  const parts: string[] = [];
  if (agent.current) parts.push("current");
  for (const value of [
    agent.title,
    agent.task,
    statePart(agent),
    agent.activity,
    modelPart(agent),
    contextPart(agent),
  ]) {
    if (value === undefined || value === "" || parts.includes(value)) continue;
    parts.push(value);
  }
  return parts.length === 0 ? undefined : clip(parts.join(" · "), width);
}

export function laneRows(view: LanesView, now: number, width: number): string[] {
  const from = view.from;
  if (from === undefined) return [];
  let to = from;
  for (const lane of view.lanes) {
    for (const block of lane.blocks) to = Math.max(to, block.end ?? now);
  }
  const span = Math.max(1, to - from);
  const track = Math.max(TRACK_MIN, width - NAME_WIDTH);
  return view.lanes.map((lane) => {
    const cells = Array.from({ length: track }, () => " ");
    for (const block of lane.blocks) {
      const start = Math.floor(((block.start - from) / span) * track);
      const end = Math.max(start + 1, Math.ceil((((block.end ?? now) - from) / span) * track));
      cells.fill("█", Math.max(0, start), Math.min(track, end));
    }
    return clip(`${clip(lane.agent, NAME_WIDTH).padEnd(NAME_WIDTH, " ")}${cells.join("")}`, width);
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
    return { header: "No session.", root: undefined, active: [], finished: [], lanes: [] };
  }
  const members = [fleet.root, ...fleet.active, ...fleet.inactive];
  let running = 0;
  let waiting = 0;
  for (const agent of members) {
    if (agent.status === "running") running += 1;
    if (agent.status === "waiting") waiting += 1;
  }
  const head = [`${members.length} ${members.length === 1 ? "agent" : "agents"}`];
  if (running > 0) head.push(`${running} running`);
  if (waiting > 0) head.push(`${waiting} waiting`);
  if (fleet.totalTokens !== undefined) head.push(formatTokenMetric(fleet.totalTokens));
  if (fleet.totalCost !== undefined) head.push(formatMoney(fleet.totalCost));
  return {
    header: clip(head.join(" · "), width),
    root: { head: headRow(fleet.root, now, width), detail: detailRow(fleet.root, width) },
    active: fleet.active.map((agent) => ({
      head: headRow(agent, now, width),
      detail: detailRow(agent, width),
    })),
    finished: fleet.inactive.map((agent) => ({
      head: headRow(agent, now, width),
      detail: detailRow(agent, width),
    })),
    lanes: lanes === undefined ? [] : laneRows(lanes, now, width),
  };
}
