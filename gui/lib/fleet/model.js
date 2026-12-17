// Agent Fleet's view model for the Rune half: the routed session's family, derived from what
// `collect.js` gathered. Pure — it takes plain data and returns the panel's values, so it needs no
// host service, no clock and no DOM.
//
// This is a port of the frozen GUI's `src/modules/agent-fleet/model/{fleet,status,prompt,lanes}.ts`
// onto contract 1.21's data, which is not the same data. Each departure is stated where it is made;
// the five that shape the panel:
// - `Session.usage` is the last step's token counts, not a running total, so the numbers say so
//   (`usage.scope`, and the family's `usageScope`). 1.21 keeps no cumulative count anywhere, so the
//   family field is `latestStepTokens`: the sum of those steps, named for what it is.
// - No per-agent cost exists: `Session.cost` is USD for the session *and its subagents*. A member
//   shows its cost only when that number is its own (the root of a family without subagents) or an
//   injected price table priced it, and a reported number always outranks an estimate; an estimate
//   never stands beside a reported family total, where it would read as that member's share.
// - `SessionStatus.idle` means no active run and no pending prompt or failure, not success. The
//   newest reply having finished is the only outcome evidence 1.21 keeps, so an idle session
//   without it is Unknown (DESIGN.md:207).
// - There is no agent catalog, only an agent id, so the display name is the id with its first
//   letter capitalized ("build" → "Build"), and `agentID` stays alongside it. No name is invented
//   when the id is absent.
// - Activity lines and lane blocks come from `Timeline.Turns`, which holds no tool parts and no
//   retry flag: the ticker keeps its waiting and working wording, and a lane block is one
//   prompt→reply turn pair.

/**
 * @typedef {"running" | "waiting" | "done" | "failed" | "unknown"} AgentStatus
 * @typedef {"aborted" | "authentication" | "context limit" | "output limit" | "rate limit"
 *   | "provider error" | "error"} ErrorKind
 * @typedef {Readonly<{ usd: number, estimated: boolean }>} Money
 * @typedef {Readonly<{ input: number, output: number, reasoning: number, cacheRead: number,
 *   cacheWrite: number }>} TokenCounts
 * @typedef {Readonly<{ input: number, output: number, reasoning: number, cacheRead: number,
 *   cacheWrite: number, total: number, scope: "last-step" }>} TokenStats
 * @typedef {Readonly<{ providerID: string, modelID: string, providerName: string | undefined,
 *   name: string | undefined, contextLimit: number | undefined }>} ModelInfo
 * @typedef {Readonly<{ messageID: string, role: string, text: string, timestamp: number,
 *   completed: boolean }>} Turn
 * @typedef {Readonly<{ path: string, status: string, added: number, removed: number }>} FileChange
 * @typedef {Readonly<{ files: readonly FileChange[], added: number, removed: number }>} ChangedFiles
 * @typedef {"idle" | "busy" | "waiting-permission" | "waiting-question" | "error"} SessionState
 * @typedef {Readonly<{ id: string, title: string | undefined, agentID: string | undefined,
 *   state: SessionState | undefined, busy: boolean, lastErrorStatus: number | undefined,
 *   cost: number | undefined, usage: TokenCounts | undefined, usageAt: number | undefined,
 *   created: number | undefined, updated: number | undefined, version: number | undefined,
 *   messagesVersion: number | undefined, providerID: string | undefined,
 *   modelID: string | undefined, variant: string | undefined, model: ModelInfo | undefined,
 *   turns: readonly Turn[], changedFiles: ChangedFiles | undefined,
 *   estimate: Money | undefined }>} MemberData
 * @typedef {Readonly<{ id: string, cost: number | undefined, usage: TokenCounts | undefined,
 *   estimate: Money | undefined }>} DescendantData
 * @typedef {Readonly<{ root: MemberData, children: readonly MemberData[],
 *   descendants: readonly DescendantData[], currentID: string, hasSubagents: boolean,
 *   familyCost: Money | undefined, connected: boolean }>} FleetData
 * @typedef {Readonly<{ text: string, line: string | undefined, at: number | undefined }>} Prompt
 * @typedef {Readonly<{ id: string, start: number, end: number | undefined,
 *   status: AgentStatus, label: string | undefined, text: string | undefined }>} LaneBlock
 * @typedef {Readonly<{ sessionID: string, agent: string | undefined, title: string | undefined,
 *   root: boolean, blocks: readonly LaneBlock[] }>} Lane
 * @typedef {Readonly<{ id: string, childID: string, at: number, blockID: string | undefined,
 *   kind: "delegate" | "followup" }>} Handoff
 * @typedef {Readonly<{ lanes: readonly Lane[], handoffs: readonly Handoff[],
 *   from: number | undefined }>} LanesView
 * @typedef {Readonly<{ id: string, agentID: string | undefined,
 *   agentName: string | undefined, title: string | undefined, model: ModelInfo | undefined,
 *   effort: string | undefined, status: AgentStatus, statusLabel: string,
 *   statusDetail: string | undefined, errorKind: ErrorKind | undefined,
 *   activityLine: string | undefined, lastPrompt: Prompt | undefined,
 *   lastActivityAt: number | undefined, startedAt: number | undefined,
 *   endedAt: number | undefined, usage: TokenStats | undefined, cost: Money | undefined,
 *   context: Readonly<{ used: number, limit: number }> | undefined,
 *   changedFiles: ChangedFiles | undefined, version: number | undefined,
 *   messagesVersion: number | undefined, current: boolean }>} Member
 * @typedef {Readonly<{ root: Member, active: readonly Member[], inactive: readonly Member[],
 *   totalCost: Money | undefined, latestStepTokens: number | undefined, usageScope: "last-step",
 *   lanes: LanesView }>} FleetView
 */

/** The five labels the composer pill and the card share; same words as the frozen `gui/status.ts`. */
const STATUS_LABELS = Object.freeze({
  running: "Running",
  waiting: "Needs you",
  done: "Done",
  failed: "Failed",
  unknown: "Unknown",
});

/** The desktop stores child titles as `<description> (@<agent> subagent)`. */
const SUBAGENT_SUFFIX = /\s+\(@[^)]+ subagent\)$/u;

/**
 * The first non-empty line, trimmed; undefined when the text has none. Prompts are markdown, so a
 * heading or quote marker is syntax, not task text.
 *
 * @param {string | undefined} text
 * @returns {string | undefined}
 */
function firstLine(text) {
  if (text === undefined) return undefined;
  for (const line of text.split(/\r?\n/u)) {
    const trimmed = line.trim().replace(/^(?:#{1,6}|>)\s+/u, "");
    if (trimmed !== "") return trimmed;
  }
  return undefined;
}

/**
 * @param {AgentStatus} status
 * @returns {string}
 */
function statusLabel(status) {
  return STATUS_LABELS[status];
}

/**
 * The host's HTTP status for the last failed run is all that survives into 1.21: the structured
 * error type the frozen model branched on is not in the session record. Only what one status proves
 * is claimed, in the frozen model's same safe categories; `aborted` and `output limit` need the
 * error's own type, which 1.21 does not keep, so they are never guessed at.
 *
 * @param {number | undefined} lastErrorStatus
 * @returns {ErrorKind | undefined}
 */
function errorKindFor(lastErrorStatus) {
  if (lastErrorStatus === undefined) return undefined;
  if (lastErrorStatus === 401 || lastErrorStatus === 403) return "authentication";
  if (lastErrorStatus === 429) return "rate limit";
  if (lastErrorStatus >= 500 && lastErrorStatus < 600) return "provider error";
  return "error";
}

/**
 * The newest reply in the transcript: the turn that carries the run's outcome.
 *
 * @param {readonly Turn[]} turns
 * @returns {Turn | undefined}
 */
function newestReply(turns) {
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index];
    if (turn?.role === "assistant") return turn;
  }
  return undefined;
}

/**
 * `busy` is the documented "a turn is running" flag and decides only when the detailed state is
 * absent. `idle` is not a success: `SessionStatus.idle` says only that no run is active and nothing
 * is pending, so every interrupted, crashed or never-run session would otherwise claim Done. The
 * newest reply having finished is the outcome evidence 1.21 keeps, and without it the outcome is
 * unknown (DESIGN.md:207).
 *
 * @param {MemberData} member
 * @returns {Readonly<{ status: AgentStatus, detail: string | undefined,
 *   errorKind: ErrorKind | undefined }>}
 */
function deriveStatus(member) {
  const state = member.state;
  if (state === "waiting-permission") {
    return { status: "waiting", detail: "Waiting for permission", errorKind: undefined };
  }
  if (state === "waiting-question") {
    return { status: "waiting", detail: "Waiting for your answer", errorKind: undefined };
  }
  if (state === "error") {
    return { status: "failed", detail: undefined, errorKind: errorKindFor(member.lastErrorStatus) };
  }
  if (state === "idle") {
    const finished = newestReply(member.turns)?.completed === true;
    return { status: finished ? "done" : "unknown", detail: undefined, errorKind: undefined };
  }
  if (state === "busy" || member.busy) {
    return { status: "running", detail: undefined, errorKind: undefined };
  }
  return { status: "unknown", detail: undefined, errorKind: undefined };
}

/**
 * The ticker's one line. A turn summary carries no parts and no retry flag, so the frozen model's
 * tool text, "Retrying request…", "Thinking…" and "Writing response…" cannot be claimed from it;
 * what it does prove is whether the run has recorded a reply yet.
 *
 * @param {AgentStatus} status
 * @param {string | undefined} detail
 * @param {readonly Turn[]} turns
 * @returns {string | undefined}
 */
function activityLine(status, detail, turns) {
  if (status === "waiting") return detail === undefined ? undefined : `${detail}…`;
  if (status !== "running") return undefined;
  return newestReply(turns) === undefined ? "Starting…" : "Working…";
}

/**
 * @param {TokenCounts | undefined} usage
 * @returns {TokenStats | undefined}
 */
function tokenStats(usage) {
  if (usage === undefined) return undefined;
  const components = [
    usage.input,
    usage.output,
    usage.reasoning,
    usage.cacheRead,
    usage.cacheWrite,
  ];
  if (components.some((value) => !Number.isFinite(value) || value < 0)) return undefined;
  let total = 0;
  for (const value of components) total += value;
  if (!Number.isFinite(total)) return undefined;
  return { ...usage, total, scope: "last-step" };
}

/**
 * The newest prompt the transcript kept, with the message's own timestamp.
 *
 * @param {readonly Turn[]} turns
 * @returns {Prompt | undefined}
 */
function latestPrompt(turns) {
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index];
    if (turn?.role !== "user") continue;
    const text = turn.text.trim();
    if (text === "") continue;
    const at = Number.isFinite(turn.timestamp) && turn.timestamp > 0 ? turn.timestamp : undefined;
    return { text, line: firstLine(text), at };
  }
  return undefined;
}

/**
 * `updated` changes whenever any field of the record does, so it is not activity; a turn's own
 * timestamp is, and the usage timestamp proves a step ran when no turn carries one.
 *
 * @param {MemberData} member
 * @returns {number | undefined}
 */
function lastActivityAt(member) {
  for (let index = member.turns.length - 1; index >= 0; index -= 1) {
    const time = member.turns[index]?.timestamp;
    if (time !== undefined && Number.isFinite(time) && time > 0) return time;
  }
  return member.usageAt;
}

/**
 * @param {string | undefined} title
 * @returns {string | undefined}
 */
function sessionTitle(title) {
  if (title === undefined) return undefined;
  const stripped = title.replace(SUBAGENT_SUFFIX, "");
  return stripped === "" ? undefined : stripped;
}

/**
 * There is no agent catalog in 1.21, so the id is the name: its first letter capitalized, the rest
 * as the host wrote it. An absent id has no name; inventing one would name an agent the host never
 * reported.
 *
 * @param {string | undefined} agentID
 * @returns {string | undefined}
 */
function agentName(agentID) {
  if (agentID === undefined || agentID === "") return undefined;
  return agentID.charAt(0).toUpperCase() + agentID.slice(1);
}

/**
 * A member's cost is its own only when the reported number covers nothing else. The root of a
 * family with subagents reports their cost too, and no service splits it, so the split stays
 * absent; an injected price table's estimate is this member's alone and says it is an estimate.
 * A reported number always outranks an estimate for the member it reports on, and an estimate never
 * stands beside a reported family total, where it would read as that member's share of the sum.
 *
 * @param {FleetData} data
 * @param {MemberData} member
 * @param {boolean} root
 * @returns {Money | undefined}
 */
function memberCost(data, member, root) {
  const reported = member.cost;
  const own = root && !data.hasSubagents;
  if (own && reported !== undefined && Number.isFinite(reported) && reported >= 0) {
    return { usd: reported, estimated: false };
  }
  if (root && data.familyCost !== undefined) return undefined;
  return member.estimate;
}

/**
 * The last reply we observed, never inferred from silence: a dropped host has no end to invent.
 *
 * @param {readonly Turn[]} turns
 * @param {number | undefined} startedAt
 * @returns {number | undefined}
 */
function lastObservedReplyAt(turns, startedAt) {
  const at = newestReply(turns)?.timestamp;
  if (at === undefined || !Number.isFinite(at) || at <= 0) return undefined;
  if (startedAt !== undefined && at < startedAt) return undefined;
  return at;
}

/**
 * A disconnected host cannot confirm a live state (DESIGN.md:209), so Running and Needs you fall
 * back to Unknown; the recorded cost, tokens, task and timeline stay visible.
 *
 * @param {FleetData} data
 * @param {MemberData} member
 * @param {boolean} root
 * @returns {Member}
 */
function buildMember(data, member, root) {
  const derived = deriveStatus(member);
  const disconnected =
    data.connected === false && (derived.status === "running" || derived.status === "waiting");
  const status = disconnected ? "unknown" : derived.status;
  const usage = tokenStats(member.usage);
  const live = status === "running" || status === "waiting";
  const activityAt = lastActivityAt(member);
  const limit = member.model?.contextLimit;
  const pricedContext =
    usage !== undefined && limit !== undefined && Number.isFinite(limit) && limit > 0
      ? { used: usage.total, limit }
      : undefined;
  return {
    id: member.id,
    agentID: member.agentID,
    agentName: agentName(member.agentID),
    title: sessionTitle(member.title),
    model: member.model,
    effort: member.variant,
    status,
    statusLabel: statusLabel(status),
    statusDetail: disconnected ? undefined : derived.detail,
    errorKind: disconnected ? undefined : derived.errorKind,
    activityLine: disconnected ? undefined : activityLine(status, derived.detail, member.turns),
    lastPrompt: latestPrompt(member.turns),
    lastActivityAt: activityAt,
    startedAt: member.created,
    // A live member has no end yet; an inactive one ended when it last did something, and a member
    // whose run was cut off by a dropped host ends at its last observed reply.
    endedAt: disconnected
      ? lastObservedReplyAt(member.turns, member.created)
      : live
        ? undefined
        : activityAt,
    usage,
    cost: memberCost(data, member, root),
    context: pricedContext,
    changedFiles: member.changedFiles,
    version: member.version,
    messagesVersion: member.messagesVersion,
    current: member.id === data.currentID,
  };
}

/**
 * @param {Member} a
 * @param {Member} b
 * @returns {number}
 */
function byStartedAt(a, b) {
  return (a.startedAt ?? 0) - (b.startedAt ?? 0);
}

/**
 * @param {Member} a
 * @param {Member} b
 * @returns {number}
 */
function byEndedAt(a, b) {
  if (a.endedAt === b.endedAt) return 0;
  if (a.endedAt === undefined) return 1;
  if (b.endedAt === undefined) return -1;
  return b.endedAt - a.endedAt;
}

/**
 * One block per prompt→reply turn pair. The pair's prompt starts it, because that is when the run
 * began and a turn carries no tool parts to place it later; a reply that has not finished leaves the
 * block open while the member is live, and every block but the newest of an inactive member carries
 * no outcome because 1.21 keeps none per run.
 *
 * @param {MemberData} member
 * @param {AgentStatus} status
 * @returns {LaneBlock[]}
 */
function turnBlocks(member, status) {
  /** @type {LaneBlock[]} */
  const blocks = [];
  const live = status === "running" || status === "waiting";
  let prompt;
  for (const turn of member.turns) {
    const at = Number.isFinite(turn.timestamp) && turn.timestamp > 0 ? turn.timestamp : undefined;
    if (turn.role === "user") {
      prompt = { messageID: turn.messageID, text: turn.text, line: firstLine(turn.text), at };
      continue;
    }
    if (turn.role !== "assistant" || at === undefined) continue;
    const start = prompt?.at ?? at;
    const finished = turn.completed || !live;
    blocks.push({
      id: `${member.id}:${prompt?.messageID ?? turn.messageID}`,
      start,
      end: finished ? Math.max(at, start) : undefined,
      status: finished ? "unknown" : status,
      label: prompt?.line,
      text: prompt?.text,
    });
    prompt = undefined;
  }
  // A prompt with no reply is an open block only while the member is live; otherwise the finish is
  // unknown and no end is invented.
  if (prompt !== undefined && live && prompt.at !== undefined) {
    blocks.push({
      id: `${member.id}:${prompt.messageID}`,
      start: prompt.at,
      end: undefined,
      status,
      label: prompt.line,
      text: prompt.text,
    });
  }
  // The newest block of an inactive member alone carries the member's own outcome: a block is
  // frozen in shape once built, so it is replaced rather than edited.
  const newest = blocks.at(-1);
  if (!live && newest !== undefined) blocks[blocks.length - 1] = { ...newest, status };
  return blocks;
}

/**
 * The frozen `compareChildren`: a lane is placed by where its first block starts, which is its first
 * run, not by where some later reply landed. A lane with no block sorts last, then by creation, then
 * by id.
 *
 * @param {Readonly<{ id: string, created: number | undefined, lane: Lane }>} a
 * @param {Readonly<{ id: string, created: number | undefined, lane: Lane }>} b
 * @returns {number}
 */
function compareLanes(a, b) {
  const aStart = a.lane.blocks[0]?.start;
  const bStart = b.lane.blocks[0]?.start;
  if (aStart !== bStart) {
    if (aStart === undefined) return 1;
    if (bStart === undefined) return -1;
    return aStart - bStart;
  }
  if (aStart === undefined) {
    const created = (a.created ?? 0) - (b.created ?? 0);
    if (created !== 0) return created;
  }
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

/**
 * @param {MemberData} member
 * @param {boolean} root
 * @param {AgentStatus} status
 * @returns {Lane}
 */
function buildLane(member, root, status) {
  return {
    sessionID: member.id,
    agent: agentName(member.agentID),
    title: sessionTitle(member.title),
    root,
    blocks: turnBlocks(member, status),
  };
}

/**
 * Orchestrator first, then children by their first block's start; never reordered by status.
 * Handoffs stay empty: a parent→child call lives in the root transcript's subagent tool part, which
 * turns do not carry.
 *
 * @param {FleetData} data
 * @param {AgentStatus} rootStatus
 * @param {ReadonlyMap<string, AgentStatus>} childStatuses
 * @returns {LanesView}
 */
function buildLanes(data, rootStatus, childStatuses) {
  const lanes = [buildLane(data.root, true, rootStatus)];
  const drafts = data.children.map((child) => ({
    id: child.id,
    created: child.created,
    lane: buildLane(child, false, childStatuses.get(child.id) ?? "unknown"),
  }));
  for (const draft of drafts.toSorted(compareLanes)) lanes.push(draft.lane);
  let from;
  for (const lane of lanes) {
    const start = lane.blocks[0]?.start;
    if (start !== undefined && (from === undefined || start < from)) from = start;
  }
  return { lanes, handoffs: [], from };
}

/**
 * Every member the totals cover: the root, the cards' children, and every nested descendant, which
 * the host's cumulative numbers include even though no card shows one.
 *
 * @param {FleetData} data
 * @returns {readonly (MemberData | DescendantData)[]}
 */
function familyMembers(data) {
  return [data.root, ...data.children, ...data.descendants];
}

/**
 * The family total is the reported cost of the root, which the host already sums over subagents at
 * every depth. Only when that number does not exist does the sum of every member's estimate stand
 * in, and then it is labelled an estimate.
 *
 * @param {FleetData} data
 * @returns {Money | undefined}
 */
function familyTotalCost(data) {
  const reported = data.familyCost;
  if (reported !== undefined) return reported;
  let usd = 0;
  for (const member of familyMembers(data)) {
    if (member.estimate === undefined) return undefined;
    usd += member.estimate.usd;
  }
  return { usd, estimated: true };
}

/**
 * The sum of every member's latest step, over the same members. It is not a session total and is
 * named for what it is: 1.21 keeps no cumulative token count, so adding last steps is all that is
 * available. Absent if any member's usage is invalid.
 *
 * @param {FleetData} data
 * @returns {number | undefined}
 */
function latestStepTokens(data) {
  let total = 0;
  for (const member of familyMembers(data)) {
    const usage = tokenStats(member.usage);
    if (usage === undefined) return undefined;
    total += usage.total;
  }
  return Number.isFinite(total) ? total : undefined;
}

/**
 * @param {FleetData} data
 * @returns {FleetView}
 */
function buildFleet(data) {
  const root = buildMember(data, data.root, true);
  const children = data.children.map((member) => buildMember(data, member, false));
  const active = children
    .filter((member) => member.status === "running" || member.status === "waiting")
    .toSorted(byStartedAt);
  const inactive = children
    .filter((member) => member.status !== "running" && member.status !== "waiting")
    .toSorted(byEndedAt);
  const childStatuses = new Map();
  for (const member of children) childStatuses.set(member.id, member.status);
  return {
    root,
    active,
    inactive,
    totalCost: familyTotalCost(data),
    latestStepTokens: latestStepTokens(data),
    usageScope: "last-step",
    lanes: buildLanes(data, root.status, childStatuses),
  };
}

module.exports = {
  agentName,
  buildFleet,
  errorKindFor,
  sessionTitle,
  statusLabel,
};
