import type {
  AgentInfo,
  ModelRef,
  SessionInfo,
  SessionMessageInfo,
} from "@opencode/client/promise";
import { describe, expect, it } from "vitest";

import { buildFleetRead, type FleetReadData } from "../../../../src/modules/agent-fleet/data/read";
import type { PriceTable } from "../../../../src/modules/agent-fleet/model/pricing";
import {
  makeAgent,
  makeAssistant,
  makeCompactionCompleted,
  makeCompactionFailed,
  makeSession,
  makeTokens,
  makeUser,
} from "../fixtures";

// A compaction record that names no model is priced by the host's own rule
// (compaction.ts `selectModel`). Every route costs a different amount per million input
// tokens, so the total says which model priced the record.

const PRICES: PriceTable = {
  p: {
    models: {
      agent: { cost: { input: 1, output: 0 } },
      earlier: { cost: { input: 2, output: 0 } },
      session: { cost: { input: 4, output: 0 } },
      own: { cost: { input: 8, output: 0 } },
    },
  },
};

const ref = (id: string): ModelRef => ({ id, providerID: "p" });
const tokens = makeTokens({ input: 1_000_000 });
const failed = makeCompactionFailed({ tokens });
const turn = (id: string, model: string) =>
  makeAssistant({ id, model: ref(model), completed: 1, cost: 0, tokens: makeTokens() });
const compactionAgent = (model: string) => makeAgent({ id: "compaction", model: ref(model) });

interface Scenario {
  readonly agents?: AgentInfo[];
  readonly messages: readonly SessionMessageInfo[];
  readonly session?: string;
}

function build(scenario: Scenario, child?: Scenario) {
  const scenarios = new Map([["ses-root", scenario]]);
  if (child !== undefined) scenarios.set("ses-child", child);
  const info = (id: string): SessionInfo => {
    const held = scenarios.get(id);
    const values = { id, tokens, location: { directory: "C:\\project" } };
    return held?.session === undefined
      ? makeSession(values)
      : makeSession({ ...values, model: ref(held.session) });
  };
  const data: FleetReadData = {
    session: {
      get: info,
      root: () => "ses-root",
      family: () => [...scenarios.keys()],
      cost: () => 0,
      status: () => "idle",
      message: { list: (id) => scenarios.get(id)?.messages ?? [] },
      permission: { list: () => [] },
      form: { list: () => [] },
    },
    location: {
      agent: { list: () => scenario.agents ?? [] },
      model: { list: () => [] },
      provider: { list: () => [] },
    },
  };
  return buildFleetRead({
    data,
    root: info("ses-root"),
    children: child === undefined ? [] : [info("ses-child")],
    descendants: [],
    currentID: "ses-root",
    connected: true,
    complete: true,
    lines: () => undefined,
    prices: PRICES,
  });
}

describe("a compaction record that names no model", () => {
  it.each<Scenario & { readonly name: string; readonly usd: number | undefined }>([
    {
      name: "takes the compaction agent's model first",
      agents: [compactionAgent("agent")],
      messages: [turn("a", "earlier"), failed],
      session: "session",
      usd: 1,
    },
    {
      name: "takes the nearest earlier assistant's model when the agent names none",
      agents: [makeAgent({ id: "compaction" }), makeAgent({ id: "build", model: ref("agent") })],
      messages: [turn("a", "own"), turn("b", "earlier"), makeUser(2), failed, turn("c", "own")],
      session: "session",
      usd: 2,
    },
    {
      name: "takes the session's model when no assistant precedes it",
      messages: [failed, turn("a", "earlier")],
      session: "session",
      usd: 4,
    },
    { name: "stays unknown when no step applies", messages: [failed], usd: undefined },
    {
      name: "stays unknown when the model is unlisted, without falling to a later step",
      agents: [compactionAgent("missing")],
      messages: [turn("a", "earlier"), failed],
      session: "session",
      usd: undefined,
    },
    {
      name: "keeps a positive reported cost",
      agents: [compactionAgent("agent")],
      messages: [makeCompactionFailed({ tokens, cost: 0.25 })],
      usd: 0.25,
    },
    {
      name: "keeps a record's own model",
      agents: [compactionAgent("agent")],
      messages: [makeCompactionCompleted({ tokens, model: ref("own") })],
      usd: 8,
    },
    {
      name: "prices a completed record without a model by the same rule",
      messages: [turn("a", "earlier"), makeCompactionCompleted({ tokens })],
      usd: 2,
    },
  ])("$name", (scenario) => {
    const cost = build(scenario).root.cost;
    expect(cost?.usd).toBe(scenario.usd);
    if (scenario.usd !== undefined)
      expect(cost?.estimated).toBe(scenario.name !== "keeps a positive reported cost");
  });

  it("restores the family total when a child's compaction can be priced", () => {
    const fleet = build(
      { messages: [makeCompactionCompleted({ tokens, model: ref("own") })] },
      { messages: [turn("a", "earlier"), failed] },
    );
    expect(fleet.totalCost).toStrictEqual({ usd: 10, estimated: true });
  });

  it("prices again when only the catalog or the session's model changes", () => {
    const messages = Object.freeze([failed]);
    expect(build({ messages }).root.cost).toBeUndefined();
    expect(build({ messages, session: "session" }).root.cost?.usd).toBe(4);
    expect(build({ messages, agents: [compactionAgent("agent")] }).root.cost?.usd).toBe(1);
  });
});
