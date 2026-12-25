import type { SessionMessageAssistantTool } from "@opencode/client/promise";

/**
 * `ToolState`'s forward-only order: `streaming < running < completed | error`, and a
 * settled part never moves again (`session-message.ts:137-172`). The order belongs
 * to the transcript, so it is stated once, here: the window's live projection
 * weighs an overlay part against the read's copy by this same table.
 */
export const TOOL_STATE_RANK: Readonly<
  Record<SessionMessageAssistantTool["state"]["status"], number>
> = Object.freeze({ streaming: 0, running: 1, completed: 2, error: 2 });
