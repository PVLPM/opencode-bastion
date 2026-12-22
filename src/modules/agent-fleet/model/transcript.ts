import type {
  JsonValue,
  SessionMessageAssistant,
  SessionMessageAssistantTool,
  SessionMessageCompaction,
  SessionMessageIdle,
  SessionMessageInfo,
  SessionStructuredError,
  SessionMessageUser,
} from "@opencode/client/promise";

import { type UsageLedger, type UsageRecord, usageRow } from "./pricing";
import { promptText } from "./prompt";

// The window's history entry holds what the model reads of each message, and nothing else: a page
// arrives with whole transcripts in it (tool outputs, reasoning, response text, raw errors) and the
// plugin VM's heap is small. `slim` constructs each message anew by its type; it never spreads the
// answer, so a field this file does not name cannot ride along. Every message is kept, emptied if
// need be: the ids anchor the paging, and the walk compares them page by page.

/** A tool state's input keys the activity line words, for a part that is still running. */
const RUNNING_INPUT = [
  "agent",
  "subagent_type",
  "description",
  "filePath",
  "command",
  "url",
  "name",
];

/**
 * A settled part's input keys: delegation reads the agent and the description off a call that
 * has left streaming, and no activity is worded for a part that is no longer running.
 */
const SETTLED_INPUT = ["agent", "subagent_type", "description"];

/**
 * The string values of `keys` in one tool input. Anything but a real string is dropped: every
 * reader takes its values through `jsonText`, which answers undefined for them anyway.
 *
 * @param {{ readonly [key: string]: JsonValue } | undefined} input
 * @param {readonly string[]} keys
 */
function inputOf(
  input: { readonly [key: string]: JsonValue } | undefined,
  keys: readonly string[],
) {
  const kept = {};
  if (input === undefined) return kept;
  for (const key of keys) {
    const value = input[key];
    if (Object.prototype.toString.call(value) !== "[object String]") continue;
    Object.assign(kept, { [key]: String(value) });
  }
  return kept;
}

/**
 * Only the metadata the model reads: the child a subagent call resolved to.
 *
 * @param {{ readonly [key: string]: JsonValue } | undefined} metadata
 */
function metadataOf(metadata: { readonly [key: string]: JsonValue } | undefined) {
  const sessionID = metadata?.["sessionID"];
  if (Object.prototype.toString.call(sessionID) !== "[object String]") return {};
  return { sessionID: String(sessionID) };
}

/**
 * A safe error: the fields the status and error-kind derivation reads, with the provider's own
 * message dropped (AGENTS.md: never render a raw provider error).
 *
 * @param {SessionStructuredError} error
 * @returns {SessionStructuredError}
 */
function errorOf(error: SessionStructuredError): SessionStructuredError {
  return error.status === undefined
    ? { type: error.type, message: "" }
    : { type: error.type, status: error.status, message: "" };
}

/**
 * One assistant content part, read by the activity line, the delegation scan and the live layer:
 * a text or reasoning part is its type and time with no text; a tool keeps its id and name, the
 * states' status, the words its input is classified by, and the child its metadata names.
 *
 * @param {SessionMessageAssistant["content"][number]} part
 * @param {boolean} running whether the part may still be running, so its command words matter
 * @returns {SessionMessageAssistant["content"][number]}
 */
function partOf(
  part: SessionMessageAssistant["content"][number],
  running: boolean,
): SessionMessageAssistant["content"][number] {
  if (part.type === "text") return { type: "text", text: "" };
  if (part.type === "reasoning") {
    return part.time === undefined
      ? { type: "reasoning", text: "" }
      : {
          type: "reasoning",
          text: "",
          time:
            part.time.completed === undefined
              ? { created: part.time.created }
              : { created: part.time.created, completed: part.time.completed },
        };
  }
  const time =
    part.time.ran === undefined
      ? { created: part.time.created }
      : { created: part.time.created, ran: part.time.ran };
  return {
    id: part.id,
    type: "tool",
    name: part.name,
    time,
    state: stateOf(part.state, running),
  };
}

/**
 * One tool state, with no content and no error message. A completed state must carry the
 * contract's non-empty content tuple, so it carries one empty text: the smallest value that says
 * nothing.
 *
 * @param {SessionMessageAssistantTool["state"]} state
 * @param {boolean} running
 * @returns {SessionMessageAssistantTool["state"]}
 */
function stateOf(
  state: SessionMessageAssistantTool["state"],
  running: boolean,
): SessionMessageAssistantTool["state"] {
  const keys = running ? RUNNING_INPUT : SETTLED_INPUT;
  switch (state.status) {
    case "streaming":
      return { status: "streaming", input: "" };
    case "running":
      return {
        status: "running",
        input: inputOf(state.input, keys),
        metadata: metadataOf(state.metadata),
      };
    case "completed":
      return {
        status: "completed",
        input: inputOf(state.input, keys),
        content: [{ type: "text", text: "" }],
        metadata: metadataOf(state.metadata),
      };
    case "error":
      return {
        status: "error",
        input: inputOf(state.input, keys),
        error: errorOf(state.error),
        metadata: metadataOf(state.metadata),
      };
  }
}

/**
 * One assistant message's content: a completed message keeps only what can still be read of it —
 * the subagent calls that draw handoffs and beams, and the last part the activity line words. An
 * open message keeps every part: the live layer numbers its text and reasoning parts by their
 * order and matches its tools by id, so dropping one would move the others.
 *
 * @param {SessionMessageAssistant} message
 * @returns {SessionMessageAssistant["content"]}
 */
function contentOf(message: SessionMessageAssistant): SessionMessageAssistant["content"] {
  const last = message.content.length - 1;
  const open = message.time.completed === undefined;
  const kept: SessionMessageAssistant["content"] = [];
  for (let index = 0; index <= last; index += 1) {
    const part = message.content[index];
    if (part === undefined) continue;
    if (open) {
      kept.push(partOf(part, true));
      continue;
    }
    if (part.type === "tool" && part.name === "subagent") {
      kept.push(partOf(part, false));
      continue;
    }
    if (index === last) kept.push(partOf(part, false));
  }
  return kept;
}

/**
 * One assistant message: the fields the status, activity, usage and price derivations read, and
 * the two error records without their provider text.
 *
 * @param {SessionMessageAssistant} message
 * @returns {SessionMessageAssistant}
 */
function assistantOf(message: SessionMessageAssistant): SessionMessageAssistant {
  const slim: SessionMessageAssistant = {
    id: message.id,
    type: "assistant",
    time:
      message.time.completed === undefined
        ? { created: message.time.created }
        : { created: message.time.created, completed: message.time.completed },
    agent: message.agent,
    model: message.model,
    content: contentOf(message),
  };
  if (message.cost !== undefined) slim.cost = message.cost;
  if (message.tokens !== undefined) slim.tokens = message.tokens;
  if (message.error !== undefined) slim.error = errorOf(message.error);
  if (message.retry !== undefined) {
    slim.retry = {
      attempt: message.retry.attempt,
      at: message.retry.at,
      error: errorOf(message.retry.error),
    };
  }
  return slim;
}

/**
 * One compaction message: its status, the usage it reports, and no summary.
 *
 * @param {SessionMessageCompaction} message
 * @returns {SessionMessageCompaction}
 */
function compactionOf(message: SessionMessageCompaction): SessionMessageCompaction {
  if (message.status === "running") {
    return {
      id: message.id,
      type: "compaction",
      time: message.time,
      status: "running",
      reason: message.reason,
      summary: "",
    };
  }
  if (message.status === "failed") {
    const failed: SessionMessageCompaction = {
      id: message.id,
      type: "compaction",
      time: message.time,
      status: "failed",
      reason: message.reason,
      error: errorOf(message.error),
    };
    if (message.cost !== undefined) failed.cost = message.cost;
    if (message.tokens !== undefined) failed.tokens = message.tokens;
    return failed;
  }
  const completed: SessionMessageCompaction = {
    id: message.id,
    type: "compaction",
    time: message.time,
    status: "completed",
    reason: message.reason,
    summary: "",
  };
  if (message.model !== undefined) completed.model = message.model;
  if (message.cost !== undefined) completed.cost = message.cost;
  if (message.tokens !== undefined) completed.tokens = message.tokens;
  return completed;
}

/**
 * One user message: its prompt as the model shows it, with the attachments it was typed with
 * already folded in (`promptText`), so nothing of them is kept.
 *
 * @param {SessionMessageUser} message
 * @returns {SessionMessageUser}
 */
function userOf(message: SessionMessageUser): SessionMessageUser {
  return {
    id: message.id,
    type: "user",
    time: message.time,
    text: promptText(message) ?? "",
  };
}

/**
 * One idle marker: its outcome and a safe error, which is what closes a lane block and settles a
 * status.
 *
 * @param {SessionMessageIdle} message
 * @returns {SessionMessageIdle}
 */
function idleOf(message: SessionMessageIdle): SessionMessageIdle {
  if (message.error === undefined) {
    return {
      id: message.id,
      type: "idle",
      time: message.time,
      outcome: message.outcome,
    };
  }
  return {
    id: message.id,
    type: "idle",
    time: message.time,
    outcome: message.outcome,
    error: errorOf(message.error),
  };
}

/**
 * One message as the history entry keeps it. Every message is answered, and every field the
 * derivations read survives; everything else is dropped, so a page's bulk never reaches the
 * shared store.
 *
 * @param {SessionMessageInfo} message
 * @returns {SessionMessageInfo}
 */
export function slimMessage(message: SessionMessageInfo): SessionMessageInfo {
  switch (message.type) {
    case "user":
      return userOf(message);
    case "assistant":
      return assistantOf(message);
    case "idle":
      return idleOf(message);
    case "compaction":
      return compactionOf(message);
    case "synthetic":
      return {
        id: message.id,
        type: "synthetic",
        time: message.time,
        text: "",
      };
    case "system":
      return { id: message.id, type: "system", time: message.time, text: "" };
    case "shell":
      return {
        id: message.id,
        type: "shell",
        time: message.time,
        shellID: "",
        command: "",
        status: message.status,
      };
    case "skill":
      return {
        id: message.id,
        type: "skill",
        time: message.time,
        skill: "",
        name: "",
        text: "",
      };
    case "agent-switched":
      return {
        id: message.id,
        type: "agent-switched",
        time: message.time,
        agent: "",
      };
    case "model-switched":
      return {
        id: message.id,
        type: "model-switched",
        time: message.time,
        model: { id: "", providerID: "" },
      };
    case "location-switched":
      return {
        id: message.id,
        type: "location-switched",
        time: message.time,
        location: { directory: "" },
      };
  }
}

/**
 * A history list after thinning: the messages still held, the ids it dropped (the paging
 * filter), and the usage ledger of what those ids carried.
 */
export interface Thinned {
  readonly kept: SessionMessageInfo[];
  readonly dropped: string[];
  readonly ledger: UsageLedger;
}

/**
 * The assistants near the end of a list that a reader can still reach, whatever the
 * stretch rule: the newest assistant (activity, status, model, the open block's end), the
 * newest completed one (the diff range's clock), and the newest one carrying tokens
 * (context usage walks back to it).
 */
function tailKeepers(messages: readonly SessionMessageInfo[]): Set<string> {
  const keep = new Set<string>();
  let needAssistant = true;
  let needCompleted = true;
  let needTokens = true;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (!needAssistant && !needCompleted && !needTokens) break;
    const message = messages[index];
    if (message?.type !== "assistant") continue;
    if (needAssistant) {
      keep.add(message.id);
      needAssistant = false;
    }
    if (needCompleted && message.time.completed !== undefined) {
      keep.add(message.id);
      needCompleted = false;
    }
    if (needTokens && message.tokens !== undefined) {
      keep.add(message.id);
      needTokens = false;
    }
  }
  return keep;
}

/**
 * One ledger with `rows` appended to its columns, the models table grown by the routes they
 * name. Only the numbers of a record are kept: the returned ledger has no object per row.
 */
function ledgerWith(prior: UsageLedger, rows: readonly UsageRecord[]): UsageLedger {
  if (rows.length === 0) return prior;
  const models = [...prior.models];
  const routes = new Map<string, number>();
  for (let at = 0; at < models.length; at += 1) {
    const model = models[at];
    if (model !== undefined) routes.set(model.providerID + "\n" + model.id, at);
  }
  const model = [...prior.model];
  const cost = [...prior.cost];
  const input = [...prior.input];
  const output = [...prior.output];
  const reasoning = [...prior.reasoning];
  const cacheRead = [...prior.cacheRead];
  const cacheWrite = [...prior.cacheWrite];
  const aggregated = [...prior.aggregated];
  for (const row of rows) {
    let at = -1;
    if (row.model !== undefined) {
      const key = row.model.providerID + "\n" + row.model.id;
      const known = routes.get(key);
      if (known === undefined) {
        at = models.length;
        models.push(row.model);
        routes.set(key, at);
      } else {
        at = known;
      }
    }
    model.push(at);
    // NaN is the one number no reported cost can be: it marks a record that reports none.
    cost.push(row.cost ?? Number.NaN);
    input.push(row.tokens.input);
    output.push(row.tokens.output);
    reasoning.push(row.tokens.reasoning);
    cacheRead.push(row.tokens.cache.read);
    cacheWrite.push(row.tokens.cache.write);
    aggregated.push(row.aggregated ? 1 : 0);
  }
  return {
    models: Object.freeze(models),
    model: Object.freeze(model),
    cost: Object.freeze(cost),
    input: Object.freeze(input),
    output: Object.freeze(output),
    reasoning: Object.freeze(reasoning),
    cacheRead: Object.freeze(cacheRead),
    cacheWrite: Object.freeze(cacheWrite),
    aggregated: Object.freeze(aggregated),
  };
}

/**
 * A merged history with its redundant assistants dropped: inside each stretch of assistant
 * messages, a completed one with finite times, no error or retry, no subagent part and a
 * completed successor is dropped, unless it is the stretch's first or last, sits in the newest
 * `protectedCount` messages (the head page is re-read and replaces copies), or is one a reader
 * still reaches. Its usage moves to the ledger, its id to `dropped`, so the paging filter still
 * knows it and the cost is still counted.
 *
 * @param messages the whole list, oldest first
 * @param dropped the ids dropped before this pass
 * @param ledger the usage dropped before this pass
 * @param protectedCount how many of the newest messages are never dropped
 * @returns the kept messages, every dropped id, and the ledger of their usage
 */
export function thinMessages(
  messages: readonly SessionMessageInfo[],
  dropped: readonly string[],
  ledger: UsageLedger,
  protectedCount: number,
): Thinned {
  const keep = tailKeepers(messages);
  const protectedFrom = Math.max(0, messages.length - protectedCount);
  const kept: SessionMessageInfo[] = [];
  const nextDropped = [...dropped];
  const rows: UsageRecord[] = [];
  let index = 0;
  while (index < messages.length) {
    const message = messages[index];
    if (message === undefined) {
      index += 1;
      continue;
    }
    if (message.type !== "assistant") {
      kept.push(message);
      index += 1;
      continue;
    }
    let end = index;
    while (end < messages.length && messages[end]?.type === "assistant") end += 1;
    for (let at = index; at < end; at += 1) {
      const held = messages[at];
      if (held === undefined || held.type !== "assistant") continue;
      const next = messages[at + 1];
      const droppable =
        at > index &&
        at < end - 1 &&
        at < protectedFrom &&
        held.time.completed !== undefined &&
        Number.isFinite(held.time.created) &&
        Number.isFinite(held.time.completed) &&
        held.error === undefined &&
        held.retry === undefined &&
        !held.content.some((part) => part.type === "tool" && part.name === "subagent") &&
        next !== undefined &&
        next.type === "assistant" &&
        next.time.completed !== undefined &&
        !keep.has(held.id);
      if (!droppable) {
        kept.push(held);
        continue;
      }
      nextDropped.push(held.id);
      const row = usageRow(held);
      if (row !== undefined) rows.push(row);
    }
    index = end;
  }
  return { kept, dropped: nextDropped, ledger: ledgerWith(ledger, rows) };
}
