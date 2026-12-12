import type { MessageListInput, SessionMessagesResponse } from "@opencode/client/promise";

/**
 * The session's first user message, asked once per session. The TUI store keeps
 * only its newest message page, so the oldest loaded prompt is not the start of
 * the session; a diff anchored there would be partial.
 */
export interface FirstUserMessages {
  /** The first user message id once the host answered, else undefined. */
  get(sessionID: string): string | undefined;
  /** True until the one host query settles, including a "no user message" answer. */
  waiting(sessionID: string): boolean;
  /** Asks once per session; repeats share the in-flight query. */
  resolve(sessionID: string): Promise<string | undefined>;
}

export function createFirstUserMessages(
  list: (input: MessageListInput) => Promise<SessionMessagesResponse>,
  log: (message: string, cause: unknown) => void,
): FirstUserMessages {
  const ids = new Map<string, string | undefined>();
  const pending = new Map<string, Promise<string | undefined>>();
  return {
    get: (sessionID) => ids.get(sessionID),
    waiting: (sessionID) => !ids.has(sessionID),
    resolve(sessionID) {
      if (ids.has(sessionID)) return Promise.resolve(ids.get(sessionID));
      const running = pending.get(sessionID);
      if (running !== undefined) return running;
      const request = Promise.resolve()
        .then(() => list({ sessionID, limit: 1, order: "asc", type: "user" }))
        .then(
          (response) => {
            const id = response.data[0]?.id;
            ids.set(sessionID, id);
            pending.delete(sessionID);
            return id;
          },
          (cause) => {
            pending.delete(sessionID);
            log("[bastion] TUI first user message failed", cause);
            return undefined;
          },
        );
      pending.set(sessionID, request);
      return request;
    },
  };
}
