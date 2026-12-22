import type { FileDiffInfo, SessionMessageInfo } from "@opencode/client/promise";

import { memoPastOverlay } from "./memo";
import type { LineStats } from "./types";

/** The user-message ids the host's session.diff accepts as a range. */
export interface LineRange {
  readonly from: string;
  readonly to: string;
  /** The completed time of the turn that closed the range; the dedupe key's clock. */
  readonly at: number;
}

/**
 * The first and newest user messages of the session's completed turns. The host
 * diffs a range only between user messages, so a prompt whose turn has not
 * completed is not the range's end yet. `first` overrides the oldest loaded
 * prompt when the store holds only a page of history.
 */
function rangeOf(messages: readonly SessionMessageInfo[], first?: string): LineRange | undefined {
  let from = first;
  let to: string | undefined;
  let at: number | undefined;
  let prompt: string | undefined;
  for (const message of messages) {
    if (message.type === "user") {
      from ??= message.id;
      prompt = message.id;
    }
    if (message.type !== "assistant") continue;
    const completed = message.time.completed;
    if (completed === undefined || !Number.isFinite(completed)) continue;
    at = completed;
    if (prompt !== undefined) to = prompt;
  }
  if (from === undefined || to === undefined || at === undefined) return undefined;
  return { from, to, at };
}

/** The range of a whole frozen list, remembered: an overlay cannot move a completed turn. */
const wholeRange = memoPastOverlay(rangeOf);

/**
 * The first and newest user messages of the session's completed turns, with
 * `first` overriding the oldest loaded prompt when the window holds a page of
 * history. Only the whole-list read is remembered; a caller naming `first` reads
 * its own range.
 */
export function latestLineRange(
  messages: readonly SessionMessageInfo[],
  first?: string,
): LineRange | undefined {
  return first === undefined ? wholeRange(messages) : rangeOf(messages, first);
}

export function sumLines(files: readonly FileDiffInfo[]): LineStats {
  const real = new Map<string, FileDiffInfo>();
  let truncated = false;
  for (const file of files) {
    if (file.more === true) {
      truncated = true;
      continue;
    }
    // A repeated path is one file; the sentinel above is not a file at all.
    if (real.has(file.file)) continue;
    real.set(file.file, file);
  }
  let added = 0;
  let removed = 0;
  for (const file of real.values()) {
    added += file.additions;
    removed += file.deletions;
  }
  return { added, removed, files: real.size, truncated };
}
