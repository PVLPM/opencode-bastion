import { createRequire } from "node:module";

import { describe, expect, it } from "vitest";

import type { AgentView } from "../../../src/modules/agent-fleet/model/types";
import { TEST_NOW, runningChild } from "../../modules/agent-fleet/ui/fixtures";

// gui/lib/fleet-view/view.js is plain CommonJS, as the host loads it. memberVersion is the card
// list's per-member memo version: it must name every field the card's subtree reads, because the
// host keeps the old card when it does not move. These tests are the no-stale-drawing contract.

const require = createRequire(import.meta.url);

type Version = string | number | boolean | null | undefined | readonly Version[];

const view = require("../../../gui/lib/fleet-view/view.js") as {
  readonly memberVersion: (
    agent: AgentView,
    now: number,
    dark: boolean,
    width: number,
    detailsOpen: boolean,
    detailsRevealed: boolean,
  ) => Version;
};

const AGENT = runningChild({
  task: "Fix the failing test",
  taskText: "Fix the failing test\nand its fixture",
  tokens: { input: 10, output: 2, reasoning: 1, cacheRead: 3, cacheWrite: 4, total: 20 },
  cost: { usd: 0.25, estimated: true },
  context: { used: 1000, limit: 200_000 },
  lines: { added: 4, removed: 1, files: 2, truncated: false },
  effort: "medium",
  errorKind: undefined,
  endedAt: TEST_NOW - 5_000,
});

const MODEL = AGENT.model ?? { providerID: "", providerName: "", modelID: "", name: "" };
const TOKENS = AGENT.tokens ?? {
  input: 0,
  output: 0,
  reasoning: 0,
  cacheRead: 0,
  cacheWrite: 0,
  total: 0,
};
const COST = AGENT.cost ?? { usd: 0, estimated: false };
const CONTEXT = AGENT.context ?? { used: 0, limit: 1 };
const LINES = AGENT.lines ?? { added: 0, removed: 0, files: 0, truncated: false };

const NOW = TEST_NOW;
const WIDTH = 560;

function versionOf(agent: AgentView, detailsOpen = false, detailsRevealed = false): Version {
  return view.memberVersion(agent, NOW, true, WIDTH, detailsOpen, detailsRevealed);
}

describe("a member's memo version", () => {
  it("is equal for the same agent and moves for every field a card draws", () => {
    const base = versionOf(AGENT);
    expect(versionOf(AGENT)).toEqual(base);
    /** One changed value per field the card's subtree reads. */
    const changes: ReadonlyArray<readonly [string, AgentView]> = [
      ["sessionID", { ...AGENT, sessionID: "ses_child_b" }],
      ["agent", { ...AGENT, agent: "Reviewer" }],
      ["title", { ...AGENT, title: "Another title" }],
      ["model.providerID", { ...AGENT, model: { ...MODEL, providerID: "openai", modelID: "gpt" } }],
      ["model.modelID", { ...AGENT, model: { ...MODEL, modelID: "gpt" } }],
      ["model.providerName", { ...AGENT, model: { ...MODEL, providerName: "OpenAI" } }],
      ["model.name", { ...AGENT, model: { ...MODEL, name: "GPT" } }],
      ["effort", { ...AGENT, effort: "high" }],
      ["status", { ...AGENT, status: "waiting" }],
      ["background", { ...AGENT, background: true }],
      ["statusDetail", { ...AGENT, statusDetail: "Waiting for permission" }],
      ["activity", { ...AGENT, activity: "Editing another file" }],
      ["task", { ...AGENT, task: "Another task" }],
      ["startedAt", { ...AGENT, startedAt: TEST_NOW - 1 }],
      ["endedAt", { ...AGENT, endedAt: TEST_NOW - 2 }],
      ["tokens.input", { ...AGENT, tokens: { ...TOKENS, input: 11 } }],
      ["tokens.output", { ...AGENT, tokens: { ...TOKENS, output: 3 } }],
      ["tokens.reasoning", { ...AGENT, tokens: { ...TOKENS, reasoning: 2 } }],
      ["tokens.cacheRead", { ...AGENT, tokens: { ...TOKENS, cacheRead: 4 } }],
      ["tokens.cacheWrite", { ...AGENT, tokens: { ...TOKENS, cacheWrite: 5 } }],
      ["tokens.total", { ...AGENT, tokens: { ...TOKENS, total: 21 } }],
      ["cost.usd", { ...AGENT, cost: { ...COST, usd: 0.5 } }],
      ["cost.estimated", { ...AGENT, cost: { usd: 0.25, estimated: false } }],
      ["context.used", { ...AGENT, context: { ...CONTEXT, used: 1001 } }],
      ["context.limit", { ...AGENT, context: { ...CONTEXT, limit: 100_000 } }],
      ["lines.added", { ...AGENT, lines: { ...LINES, added: 5 } }],
      ["lines.removed", { ...AGENT, lines: { ...LINES, removed: 2 } }],
      ["lines.files", { ...AGENT, lines: { ...LINES, files: 3 } }],
      ["lines.truncated", { ...AGENT, lines: { ...LINES, truncated: true } }],
      ["errorKind", { ...AGENT, errorKind: "provider error" }],
      ["current", { ...AGENT, current: true }],
      ["title absent", { ...AGENT, title: undefined }],
      ["model absent", { ...AGENT, model: undefined }],
      ["tokens absent", { ...AGENT, tokens: undefined }],
      ["cost absent", { ...AGENT, cost: undefined }],
      ["context absent", { ...AGENT, context: undefined }],
      ["lines absent", { ...AGENT, lines: undefined }],
    ];
    for (const [name, changed] of changes) {
      expect(versionOf(changed), name).not.toEqual(base);
    }
    // The test's own completeness: a new AgentView field the fixture carries must be named here
    // (or by the special rule below), so a card that starts reading it cannot go stale silently.
    expect(new Set(Object.keys(AGENT))).toEqual(
      new Set([
        "sessionID",
        "agent",
        "title",
        "model",
        "effort",
        "status",
        "background",
        "statusDetail",
        "activity",
        "task",
        "taskText",
        "startedAt",
        "endedAt",
        "tokens",
        "cost",
        "context",
        "lines",
        "errorKind",
        "current",
      ]),
    );
  });

  it("names the full task text only while the details block that draws it is open", () => {
    const other = { ...AGENT, taskText: "A different prompt entirely" };
    // Closed (even once revealed): the details block draws nothing, so the text cannot matter.
    expect(versionOf(other, false, true)).toEqual(versionOf(AGENT, false, true));
    // Open: it is drawn, so it must move the version.
    expect(versionOf(other, true, true)).not.toEqual(versionOf(AGENT, true, true));
    // The open state itself and the revealed latch are versions too.
    expect(versionOf(AGENT, true, false)).not.toEqual(versionOf(AGENT, false, false));
    expect(versionOf(AGENT, false, true)).not.toEqual(versionOf(AGENT, false, false));
  });

  it("advances with the clock only while the member is live", () => {
    const live = { ...AGENT, status: "running" as const, endedAt: undefined };
    const done = { ...AGENT, status: "done" as const, endedAt: TEST_NOW };
    const at = (agent: AgentView, now: number): Version =>
      view.memberVersion(agent, now, true, WIDTH, false, false);
    expect(at(live, NOW + 5_000)).not.toEqual(at(live, NOW));
    expect(at(done, NOW + 5_000)).toEqual(at(done, NOW));
  });
});
