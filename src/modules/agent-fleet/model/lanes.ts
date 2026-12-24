import type {
  SessionInfo,
  SessionMessageAssistant,
  SessionMessageIdle,
  SessionMessageInfo,
} from "@opencode/client/promise";

import { firstLine } from "./activity";
import { delegationCalls } from "./delegations";
import { memoPastOverlay } from "./memo";
import { promptText } from "./prompt";
import type { AgentStatus, Handoff, Lane, LaneBlock, LanesView } from "./types";

export interface LaneSession {
  readonly info: SessionInfo;
  readonly running: boolean;
  /** True when the existing status derivation says the session waits for the user. */
  readonly waiting: boolean;
  readonly messages: readonly SessionMessageInfo[];
}

export interface LanesInput {
  readonly root: LaneSession;
  readonly children: readonly LaneSession[];
  agentName(info: SessionInfo, messages: readonly SessionMessageInfo[]): string;
  title(info: SessionInfo): string | undefined;
}

interface DraftBlock {
  readonly id: string;
  readonly start: number;
  end: number | undefined;
  status: AgentStatus;
  label: string | undefined;
  text: string | undefined;
}

interface HandoffDraft {
  readonly id: string;
  readonly childID: string;
  readonly at: number;
  readonly description: string | undefined;
}

interface ChildLane {
  readonly session: LaneSession;
  readonly blocks: readonly DraftBlock[];
}

function outcomeStatus(outcome: SessionMessageIdle["outcome"]): AgentStatus {
  if (outcome === "succeeded") return "done";
  if (outcome === "failed") return "failed";
  return "unknown";
}

interface PromptDraft {
  readonly id: string;
  readonly text: string | undefined;
  readonly at: number;
}

/** Only a real user prompt carries text; synthetic internal messages label nothing. */
function promptOf(message: SessionMessageInfo): PromptDraft | undefined {
  if (message.type !== "user") return undefined;
  return { id: message.id, text: promptText(message), at: message.time.created };
}

interface TriggerDraft {
  readonly id: string;
  readonly at: number;
}

/** A message that can open a run: a real prompt or an internal synthetic injection. */
function triggerOf(message: SessionMessageInfo): TriggerDraft | undefined {
  if (message.type !== "user" && message.type !== "synthetic") return undefined;
  return { id: message.id, at: message.time.created };
}

/**
 * The boundary message that started the run, after the last idle. An idle marker
 * is a hard boundary, so an older prompt never labels a new block. A synthetic
 * injection opens the block but keeps the earliest real prompt text found in the
 * run, so it can never replace what the user asked for.
 */
function promptBefore(
  messages: readonly SessionMessageInfo[],
  index: number,
): PromptDraft | undefined {
  let prompt: PromptDraft | undefined;
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const message = messages[cursor];
    if (message === undefined) continue;
    if (message.type === "idle") break;
    const trigger = triggerOf(message);
    if (trigger === undefined) continue;
    prompt = { ...trigger, text: promptOf(message)?.text ?? prompt?.text };
  }
  return prompt;
}

/**
 * The message scan of one session: it reads types, times and outcomes, never content, so an
 * overlay cannot change it.
 */
interface ScannedBlocks {
  /** The blocks the scan closed, oldest first. */
  readonly blocks: DraftBlock[];
  /** The block still open at the end, if the scan left one. */
  readonly open: DraftBlock | undefined;
  /** The last assistant the open block carried, for its end once the run is over. */
  readonly lastAssistant: SessionMessageAssistant | undefined;
  /** The prompt that would open a block at the end, for a run with no assistant yet. */
  readonly tail: PromptDraft | undefined;
}

/**
 * One block per execution: the first finite assistant after an idle marker opens
 * it, the next idle closes it. Later assistants and tool calls stay in the block.
 */
function scanBlocks(
  messages: readonly SessionMessageInfo[],
  promptAt: ((index: number) => PromptDraft | undefined) | undefined,
): ScannedBlocks {
  const blocks: DraftBlock[] = [];
  let open: DraftBlock | undefined;
  let lastAssistant: SessionMessageAssistant | undefined;

  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (message === undefined) continue;
    if (message.type === "assistant") {
      if (!Number.isFinite(message.time.created)) continue;
      if (open === undefined) {
        const prompt = promptAt?.(index);
        open = {
          // The session's id is prefixed when the lane is finished, so the scan stays a
          // function of the list alone.
          id: prompt?.id ?? message.id,
          start: message.time.created,
          end: undefined,
          status: "unknown",
          label: firstLine(prompt?.text),
          text: prompt?.text,
        };
        blocks.push(open);
      }
      lastAssistant = message;
      continue;
    }
    if (message.type !== "idle" || open === undefined) continue;
    const end = message.time.created;
    if (!Number.isFinite(end)) continue;
    // Message order is the boundary even when timestamps disagree; the outcome
    // cannot be trusted when the idle claims to precede the block it closed.
    const early = end < open.start;
    open.end = early ? open.start : end;
    open.status = early ? "unknown" : outcomeStatus(message.outcome);
    open = undefined;
    lastAssistant = undefined;
  }

  const tail = open === undefined ? promptAt?.(messages.length) : undefined;
  return { blocks, open, lastAssistant, tail };
}

/** One session's scan, remembered per frozen list: the overlay never touches what it reads. */
const rootScans = memoPastOverlay((messages: readonly SessionMessageInfo[]) =>
  scanBlocks(messages, (index) => promptBefore(messages, index)),
);
const childScans = memoPastOverlay((messages: readonly SessionMessageInfo[]) =>
  scanBlocks(messages, undefined),
);

/**
 * The scan's blocks with the live run applied: a run still going keeps its block open and
 * waiting or running, and a run that ended closes it at its last turn. The blocks are copies,
 * because the handoff pass labels child blocks in place and the scan's answer is remembered.
 */
function finishBlocks(scanned: ScannedBlocks, session: LaneSession): DraftBlock[] {
  const named = (block: DraftBlock): DraftBlock => ({
    ...block,
    id: `${session.info.id}:${block.id}`,
  });
  const blocks = scanned.blocks.map(named);
  const open = scanned.open;
  if (open === undefined && session.running) {
    const prompt = scanned.tail;
    if (prompt !== undefined && Number.isFinite(prompt.at)) {
      blocks.push({
        id: `${session.info.id}:${prompt.id}`,
        start: prompt.at,
        end: undefined,
        status: session.waiting ? "waiting" : "running",
        label: firstLine(prompt.text),
        text: prompt.text,
      });
    }
    return blocks;
  }
  if (open === undefined) return blocks;
  const last = blocks.length - 1;
  if (session.running) {
    blocks[last] = { ...named(open), status: session.waiting ? "waiting" : "running" };
    return blocks;
  }
  if (scanned.lastAssistant !== undefined) {
    const completed = scanned.lastAssistant.time.completed;
    const end =
      completed !== undefined && Number.isFinite(completed)
        ? completed
        : scanned.lastAssistant.time.created;
    blocks[last] = { ...named(open), end: Math.max(end, open.start), status: "unknown" };
  }
  return blocks;
}

/** Confirmed root→child calls; only a resolved child session id counts. */
function handoffDrafts(root: LaneSession, childIDs: ReadonlySet<string>): HandoffDraft[] {
  const drafts: HandoffDraft[] = [];
  for (const call of delegationCalls(root.messages)) {
    if (call.at === undefined || !childIDs.has(call.childID)) continue;
    drafts.push({
      id: call.toolID,
      childID: call.childID,
      at: call.at,
      description: call.description,
    });
  }
  return drafts.toSorted((a, b) => a.at - b.at);
}

function placeHandoffs(
  drafts: readonly HandoffDraft[],
  blocksByChild: ReadonlyMap<string, readonly DraftBlock[]>,
): Handoff[] {
  const seen = new Set<string>();
  const labelledBlocks = new Set<string>();
  const handoffs: Handoff[] = [];
  for (const draft of drafts) {
    const kind = seen.has(draft.childID) ? "followup" : "delegate";
    seen.add(draft.childID);
    const blocks = blocksByChild.get(draft.childID) ?? [];
    const block =
      blocks.find(
        (candidate) =>
          candidate.start <= draft.at && (candidate.end === undefined || draft.at < candidate.end),
      ) ?? blocks.find((candidate) => candidate.start >= draft.at);
    if (block !== undefined && !labelledBlocks.has(block.id)) {
      labelledBlocks.add(block.id);
      block.label = draft.description;
      block.text = draft.description;
    }
    handoffs.push({
      id: draft.id,
      childID: draft.childID,
      at: draft.at,
      blockID: block?.id,
      kind,
    });
  }
  return handoffs;
}

function byID(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** Running lanes first by first start, then lanes without blocks by creation. */
function compareChildren(a: ChildLane, b: ChildLane): number {
  const aStart = a.blocks[0]?.start;
  const bStart = b.blocks[0]?.start;
  if (aStart !== bStart) {
    if (aStart === undefined) return 1;
    if (bStart === undefined) return -1;
    return aStart - bStart;
  }
  if (aStart === undefined) {
    const byCreated = a.session.info.time.created - b.session.info.time.created;
    if (byCreated !== 0) return byCreated;
  }
  return byID(a.session.info.id, b.session.info.id);
}

function laneView(
  input: LanesInput,
  session: LaneSession,
  root: boolean,
  blocks: readonly LaneBlock[],
): Lane {
  return {
    sessionID: session.info.id,
    agent: input.agentName(session.info, session.messages),
    title: input.title(session.info),
    root,
    blocks,
  };
}

export function deriveLanes(input: LanesInput): LanesView {
  const rootBlocks = finishBlocks(rootScans(input.root.messages), input.root);
  const childLanes = input.children.map((session) => ({
    session,
    blocks: finishBlocks(childScans(session.messages), session),
  }));
  const blocksByChild = new Map<string, readonly DraftBlock[]>();
  for (const child of childLanes) blocksByChild.set(child.session.info.id, child.blocks);

  const handoffs = placeHandoffs(
    handoffDrafts(input.root, new Set(blocksByChild.keys())),
    blocksByChild,
  );

  const lanes: Lane[] = [laneView(input, input.root, true, rootBlocks)];
  for (const child of childLanes.toSorted(compareChildren)) {
    lanes.push(laneView(input, child.session, false, child.blocks));
  }

  let from: number | undefined;
  for (const lane of lanes) {
    const start = lane.blocks[0]?.start;
    if (start !== undefined && (from === undefined || start < from)) from = start;
  }
  return { lanes, handoffs, from };
}
