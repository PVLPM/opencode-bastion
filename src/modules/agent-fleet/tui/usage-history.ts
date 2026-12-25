import type {
  MessageListInput,
  SessionMessageInfo,
  SessionMessagesResponse,
} from "@opencode/client/promise";

import { slimMessage } from "../model/transcript";

/** The page size the host's own store asks for when it reads a whole session. */
const PAGE = 200;

/**
 * The usage of each session's whole transcript. The TUI store keeps only its newest message page
 * and gives a plugin no way to load the older ones, so a price made from it alone counts the end
 * of a long session and nothing before it.
 */
export interface UsageHistory {
  /** The loaded messages with the older usage before them; the loaded copy of an id wins. */
  merge(sessionID: string, loaded: readonly SessionMessageInfo[]): readonly SessionMessageInfo[];
  /** Pages back to the start, or to what an earlier walk already holds; repeats share a walk. */
  load(sessionID: string): Promise<void>;
}

/** Only a settled turn or compaction has final usage; an open one is the store's to report. */
function settled(message: SessionMessageInfo): boolean {
  if (message.type === "assistant") return message.time.completed !== undefined;
  return message.type === "compaction" && message.status !== "running";
}

/** What pricing reads of one message: its model, cost and tokens, and no content. */
function usageOnly(message: SessionMessageInfo): SessionMessageInfo {
  const slim = slimMessage(message);
  return slim.type === "assistant" ? { ...slim, content: [] } : slim;
}

export function createUsageHistory(
  list: (input: MessageListInput) => Promise<SessionMessagesResponse>,
  log: (message: string, cause: unknown) => void,
): UsageHistory {
  /** Oldest first, per session. */
  const held = new Map<string, readonly SessionMessageInfo[]>();
  const pending = new Map<string, Promise<void>>();

  async function walk(sessionID: string): Promise<void> {
    const known = held.get(sessionID) ?? [];
    const ids = new Set(known.map((message) => message.id));
    const newer: SessionMessageInfo[] = [];
    let cursor: string | undefined;
    do {
      const page = await list(
        cursor === undefined
          ? { sessionID, limit: PAGE, order: "desc" }
          : { sessionID, limit: PAGE, cursor },
      );
      cursor = page.cursor.next ?? undefined;
      for (const message of page.data) {
        if (ids.has(message.id)) {
          cursor = undefined;
          break;
        }
        if (settled(message)) newer.push(usageOnly(message));
      }
    } while (cursor !== undefined);
    // Kept only once the walk is whole: a half walk would end the next one at its gap.
    held.set(sessionID, [...known, ...newer.reverse()]);
  }

  return {
    merge(sessionID, loaded) {
      const older = held.get(sessionID);
      if (older === undefined) return loaded;
      const ids = new Set(loaded.map((message) => message.id));
      return [...older.filter((message) => !ids.has(message.id)), ...loaded];
    },
    load(sessionID) {
      const running = pending.get(sessionID);
      if (running !== undefined) return running;
      const request = walk(sessionID)
        .catch((cause) => log("[bastion] TUI usage history failed", cause))
        .finally(() => pending.delete(sessionID));
      pending.set(sessionID, request);
      return request;
    },
  };
}
