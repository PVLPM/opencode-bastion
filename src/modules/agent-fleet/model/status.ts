import type {
  SessionInfo,
  SessionMessageAssistant,
  SessionMessageIdle,
  SessionMessageInfo,
  SessionStructuredError,
} from "@opencode/client/promise";

import { memoPastOverlay } from "./memo";
import type { AgentStatus, AgentView, ErrorKind } from "./types";

export type StatusInfo =
  | SessionInfo
  | {
      readonly outcome: SessionInfo["outcome"];
      readonly time: Readonly<{ idle: number | undefined }>;
    };

export interface StatusErrorEvidence {
  readonly at: number;
  readonly error: SessionStructuredError;
}

export interface StatusInput {
  running: boolean;
  permissions: number;
  forms: number;
  info: StatusInfo;
  messages: readonly SessionMessageInfo[];
  /** Record-only evidence; when present it supplies the execution boundary and current error. */
  currentError?: StatusErrorEvidence;
}

interface StatusResult {
  status: AgentStatus;
  detail: string | undefined;
  errorKind: ErrorKind | undefined;
}

type TerminalOutcome = SessionMessageIdle["outcome"];

interface TerminalEvidence {
  outcome: TerminalOutcome;
  error: SessionStructuredError | undefined;
}

/** The newest assistant turn in the transcript. */
export function latestAssistant(
  messages: readonly SessionMessageInfo[],
): SessionMessageAssistant | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.type === "assistant") return message;
  }
  return undefined;
}

/** The newest idle marker; an overlay never adds or removes one, so a merged list answers the read's. */
const latestIdle = memoPastOverlay(
  (messages: readonly SessionMessageInfo[]): SessionMessageIdle | undefined => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message?.type === "idle") return message;
    }
    return undefined;
  },
);

/**
 * Execution boundary is the latest assistant start, or the record error's timestamp when no
 * transcript is available. Queued user messages must not move the boundary or hide an error.
 */
function executionStart(input: StatusInput): number | undefined {
  if (input.currentError !== undefined) return input.currentError.at;
  const assistant = latestAssistant(input.messages);
  if (assistant === undefined || !Number.isFinite(assistant.time.created)) return undefined;
  return assistant.time.created;
}

/** Maps an SDK error type to a safe category; the raw message never reaches the UI. */
export function errorKindFor(error: SessionStructuredError): ErrorKind {
  const type = error.type.toLowerCase();
  const status = error.status;
  if (type.includes("abort") || type.includes("cancel") || type.includes("interrupt")) {
    return "aborted";
  }
  if (type.includes("auth") || status === 401 || status === 403) return "authentication";
  if (type.includes("context") || type.includes("overflow")) return "context limit";
  if (type.includes("output") || type.includes("length")) return "output limit";
  if (type.includes("rate") || status === 429) return "rate limit";
  if (type.includes("provider") || type.includes("api")) return "provider error";
  return "error";
}

function latestError(input: StatusInput): SessionStructuredError | undefined {
  if (input.currentError !== undefined) return input.currentError.error;
  return latestAssistant(input.messages)?.error;
}

/** The newest terminal evidence that belongs to the latest execution, if any. */
function terminalEvidence(input: StatusInput): TerminalEvidence | undefined {
  const start = executionStart(input);
  const idle = latestIdle(input.messages);
  const idleTime = idle?.time.created;
  const idleEligible =
    idle !== undefined && idleTime !== undefined && (start === undefined || idleTime >= start);
  const infoTime = input.info.time.idle;
  const infoEligible =
    input.info.outcome !== undefined &&
    (start === undefined || (infoTime !== undefined && infoTime >= start));

  if (idleEligible && idle !== undefined && idleTime !== undefined) {
    if (infoEligible && input.info.outcome !== undefined) {
      if (infoTime !== undefined && infoTime > idleTime) {
        return { outcome: input.info.outcome, error: undefined };
      }
    }
    return { outcome: idle.outcome, error: idle.error };
  }
  if (infoEligible && input.info.outcome !== undefined) {
    return { outcome: input.info.outcome, error: undefined };
  }
  return undefined;
}

function failed(error: SessionStructuredError | undefined): StatusResult {
  return {
    status: "failed",
    detail: undefined,
    errorKind: error === undefined ? undefined : errorKindFor(error),
  };
}

function idleStatus(input: StatusInput): StatusResult {
  const terminal = terminalEvidence(input);
  if (terminal?.outcome === "succeeded") {
    return { status: "done", detail: undefined, errorKind: undefined };
  }
  if (terminal?.outcome === "failed") {
    return failed(terminal.error ?? latestError(input));
  }
  if (terminal?.outcome === "interrupted") {
    return { status: "unknown", detail: "Interrupted", errorKind: undefined };
  }
  const error = latestError(input);
  if (error !== undefined) return failed(error);
  return { status: "unknown", detail: undefined, errorKind: undefined };
}

/**
 * A status a disconnected host can still vouch for: a live one (running or waiting) becomes
 * unknown, because stale activity must not be presented as current; a finished one stands.
 */
export function liveStatus(status: AgentStatus, connected: boolean): AgentStatus {
  if (connected) return status;
  return status === "running" || status === "waiting" ? "unknown" : status;
}

/**
 * Whether a member's time still runs: it waits, or it executes. One that only has background work
 * left ended its turn, so no clock runs for it.
 */
export function isTicking(agent: Pick<AgentView, "status" | "background">): boolean {
  return agent.status === "waiting" || (agent.status === "running" && !agent.background);
}

export function deriveStatus(input: StatusInput): StatusResult {
  if (input.forms > 0) {
    return { status: "waiting", detail: "Waiting for your answer", errorKind: undefined };
  }
  if (input.permissions > 0) {
    return { status: "waiting", detail: "Waiting for permission", errorKind: undefined };
  }
  if (!input.running) return idleStatus(input);

  const assistant = latestAssistant(input.messages);
  const retry =
    assistant !== undefined && assistant.time.completed === undefined ? assistant.retry : undefined;
  return {
    status: "running",
    detail: retry === undefined ? undefined : `Retrying (attempt ${retry.attempt})`,
    errorKind: undefined,
  };
}
