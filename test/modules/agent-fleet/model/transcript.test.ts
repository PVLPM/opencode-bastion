import type { AgentInfo, SessionMessageInfo, TokenUsageInfo } from "@opencode/client/promise";
import { describe, expect, it } from "vitest";

import {
  type FleetReadData,
  buildFleetRead,
  buildLanesRead,
} from "../../../../src/modules/agent-fleet/data/read";
import { slimMessage, thinMessages } from "../../../../src/modules/agent-fleet/model/transcript";
import {
  EMPTY_LEDGER,
  usageRecords,
  withLedger,
} from "../../../../src/modules/agent-fleet/model/pricing";
import {
  makeAgent,
  makeAssistant,
  makeCompactionFailed,
  makeCompactionCompleted,
  makeCompactionRunning,
  makeError,
  makeIdle,
  makeModel,
  makeProvider,
  makeSession,
  makeSynthetic,
  makeTokens,
  makeTool,
  makeUser,
} from "../fixtures";

// The history entry holds what the model reads of each message and nothing else. These tests
// prove both halves of that: the views the model derives are unchanged, and the heavy payload a
// real transcript carries (tool output, reasoning, response text, provider error text) is gone.

const ROOT = "ses-root";
const CHILD = "ses-child";

const BIG = "synthetic payload ".repeat(50);

function tokens(input: number): TokenUsageInfo {
  return makeTokens({ input, output: 5, reasoning: 2, cacheRead: 3, cacheWrite: 1 });
}

/** One family's raw transcripts: a root with a busy transcript and one child. */
function family(): ReadonlyMap<string, readonly SessionMessageInfo[]> {
  const root: SessionMessageInfo[] = [
    makeUser(10, "Port the view @src/a.ts", { displayText: "Port the view" }),
    makeSynthetic({ created: 15, text: BIG }),
    makeAssistant({
      id: "msg-root-1",
      created: 20,
      completed: 30,
      tokens: tokens(100),
      cost: 0,
      content: [
        makeTool({
          id: "call-1",
          name: "subagent",
          status: "completed",
          input: { agent: "designer", description: "Draw it" },
          metadata: { sessionID: CHILD },
          text: BIG,
        }),
        makeTool({ id: "call-2", name: "read", status: "completed", input: { filePath: "a" } }),
      ],
    }),
    makeCompactionCompleted({ created: 35, tokens: tokens(7), cost: 0.5 }),
    makeIdle("succeeded", undefined, 40),
    makeAssistant({
      id: "msg-root-2",
      created: 50,
      tokens: tokens(20),
      error: makeError(BIG, "rate", 429),
      retry: { attempt: 2, at: 55, error: makeError(BIG, "rate", 429) },
      content: [
        { type: "text", text: BIG },
        { type: "reasoning", text: BIG, time: { created: 51, completed: 52 } },
        makeTool({
          id: "call-3",
          name: "shell",
          status: "running",
          input: {
            command: "pnpm test",
            description: "Run the tests",
            filePath: "src/a.ts",
            url: "https://example.com/page",
            name: "the-skill",
            agent: "build",
            subagent_type: "explore",
          },
          metadata: { sessionID: CHILD, other: BIG },
        }),
        makeTool({ id: "call-4", name: "webfetch", status: "streaming", text: BIG }),
      ],
    }),
  ];
  const child: SessionMessageInfo[] = [
    makeUser(60, "Do the part"),
    makeAssistant({
      id: "msg-child-1",
      created: 70,
      completed: 80,
      tokens: tokens(30),
      cost: 0.25,
      content: [
        makeTool({ id: "call-5", name: "read", status: "error", text: BIG }),
        { type: "text", text: BIG },
      ],
    }),
    makeCompactionRunning(85),
    makeIdle("failed", makeError(BIG, "boom", 500), 90),
  ];
  return new Map([
    [ROOT, root],
    [CHILD, child],
  ]);
}

/** One read adapter over a family's transcripts, every catalog at one folder. */
function readData(transcripts: ReadonlyMap<string, readonly SessionMessageInfo[]>): FleetReadData {
  const sessions = new Map([
    [ROOT, makeSession({ id: ROOT, title: "Root", agent: "build", created: 1 })],
    [
      CHILD,
      makeSession({ id: CHILD, parentID: ROOT, title: "Child", agent: "explore", created: 2 }),
    ],
  ]);
  return {
    session: {
      get: (id) => sessions.get(id),
      root: () => ROOT,
      family: () => [ROOT, CHILD],
      cost: (id) => sessions.get(id)?.cost ?? 0,
      status: (id) => (id === ROOT ? "running" : "idle"),
      message: { list: (id) => transcripts.get(id) ?? [] },
      permission: { list: () => [] },
      form: { list: () => [] },
    },
    location: {
      agent: {
        list: () => [
          makeAgent({ id: "build", name: "Build" }),
          makeAgent({ id: "explore", name: "Explore" }),
        ],
      },
      model: {
        list: () => [makeModel({ id: "claude", providerID: "anthropic", contextLimit: 100_000 })],
      },
      provider: { list: () => [makeProvider({ id: "anthropic", name: "Anthropic" })] },
    },
  };
}

const prices = {
  anthropic: {
    models: {
      claude: { cost: { input: 3, output: 15 } },
      switched: { cost: { input: 7, output: 15 } },
    },
  },
};

function views(transcripts: ReadonlyMap<string, readonly SessionMessageInfo[]>) {
  const data = readData(transcripts);
  const root = data.session.get(ROOT);
  const child = data.session.get(CHILD);
  if (root === undefined || child === undefined) throw new Error("the fixture lost a session");
  const fleet = buildFleetRead({
    data,
    root,
    children: [child],
    descendants: [],
    currentID: ROOT,
    connected: true,
    complete: true,
    lines: () => undefined,
    prices,
  });
  const lanes = buildLanesRead({ data, root, children: [child] }, fleet);
  return { fleet, lanes };
}

describe("slimMessage", () => {
  it("derives the same fleet and lanes as the whole messages do", () => {
    const whole = family();
    const slimmed = new Map(
      [...whole].map(([id, list]) => [id, list.map((message) => slimMessage(message))]),
    );

    expect(views(slimmed)).toEqual(views(whole));
  });

  it("keeps no tool output, reasoning, response or provider error text", () => {
    const slimmed = [...family().values()].flat().map((message) => slimMessage(message));
    const kept = JSON.stringify(slimmed);
    expect(kept).not.toContain("synthetic payload");
    // Nothing is dropped either: every id and type survives, so the paging still anchors.
    const whole = [...family().values()].flat();
    expect(slimmed.map((message) => [message.id, message.type])).toEqual(
      whole.map((message) => [message.id, message.type]),
    );
  });

  it("keeps the prompt a user message shows, attachments already folded in", () => {
    const slimmed = slimMessage(
      makeUser(10, "Port the view @src/a.ts", { displayText: "Port the view" }),
    );
    expect(slimmed).toStrictEqual({
      id: "msg-user-10",
      type: "user",
      time: { created: 10 },
      text: "Port the view",
    });
  });

  it("keeps an open message's parts in order and a completed message's last one", () => {
    const open = slimMessage(
      makeAssistant({
        id: "msg-open",
        created: 1,
        content: [
          { type: "text", text: BIG },
          { type: "reasoning", text: BIG, time: { created: 2, completed: 3 } },
          makeTool({ id: "tool-a", name: "read", text: BIG }),
        ],
      }),
    );
    if (open.type !== "assistant") throw new Error("the fixture is not an assistant");
    expect(open.content.map((part) => (part.type === "tool" ? part.id : part.type))).toEqual([
      "text",
      "reasoning",
      "tool-a",
    ]);

    const done = slimMessage(
      makeAssistant({
        id: "msg-done",
        created: 1,
        completed: 2,
        content: [
          makeTool({ id: "tool-b", name: "read" }),
          makeTool({ id: "tool-c", name: "subagent", metadata: { sessionID: CHILD } }),
          { type: "text", text: BIG },
        ],
      }),
    );
    if (done.type !== "assistant") throw new Error("the fixture is not an assistant");
    // The subagent call draws the handoff, the last part words the activity line: the plain
    // tool in between is read by nothing once the message is complete.
    expect(done.content.map((part) => (part.type === "tool" ? part.id : part.type))).toEqual([
      "tool-c",
      "text",
    ]);
  });

  it("keeps a completed tool state's own fields but not its content", () => {
    const raw = makeTool({
      id: "tool-d",
      name: "read",
      status: "completed",
      input: { filePath: "src/a.ts", query: BIG },
      metadata: { sessionID: CHILD, other: BIG },
      text: BIG,
    });
    const slimmed = slimMessage(
      makeAssistant({ id: "msg-done", created: 1, completed: 2, content: [raw] }),
    );
    if (slimmed.type !== "assistant") throw new Error("the fixture is not an assistant");
    const part = slimmed.content[0];
    if (part === undefined || part.type !== "tool") throw new Error("the tool was dropped");
    expect(part.state.status).toBe("completed");
    if (part.state.status !== "completed") throw new Error("the state was widened");
    // A settled part keeps no command words (only a running one is worded) and no content.
    expect(part.state.input).toEqual({});
    expect(part.state.metadata).toEqual({ sessionID: CHILD });
    expect(part.state.content).toHaveLength(1);
    expect(JSON.stringify(part.state)).not.toContain("synthetic payload");
  });
});

/** One long synthetic session: a prompt, many completed turns with usage, and an idle. */
function longSession(length: number, id: string): SessionMessageInfo[] {
  const list: SessionMessageInfo[] = [makeUser(1, `task ${id}`)];
  for (let index = 1; index < length - 1; index += 1) {
    list.push(
      makeAssistant({
        id: `${id}-a${index}`,
        created: index * 10,
        completed: index * 10 + 5,
        tokens: tokens(index),
        cost: index % 3 === 0 ? 0 : 0.01,
        content: [makeTool({ id: `${id}-t${index}`, name: "read", status: "completed" })],
      }),
    );
  }
  list.push(makeIdle("succeeded", undefined, length * 10));
  return list;
}

/** One list as the walk holds it: thinned, frozen, carrying its ledger. */
function heldThinned(
  messages: readonly SessionMessageInfo[],
  pageSize: number,
): readonly SessionMessageInfo[] {
  let held: readonly SessionMessageInfo[] = Object.freeze([]);
  let dropped: readonly string[] = Object.freeze([]);
  let ledger = EMPTY_LEDGER;
  // The walk reads newest first and prepends what it gathers; thinning runs at every write.
  for (let end = messages.length; end > 0; end -= pageSize) {
    const page = messages.slice(Math.max(0, end - pageSize), end);
    held = page.concat(held);
    const thinned = thinMessages(held, dropped, ledger, pageSize);
    dropped = thinned.dropped;
    ledger = thinned.ledger;
    held = Object.freeze(withLedger(thinned.kept, ledger));
  }
  return held;
}

/** One session's read adapter over one transcript. */
function singleSession(transcript: readonly SessionMessageInfo[]): FleetReadData {
  const info = makeSession({ id: ROOT, title: "Root", agent: "build", created: 1 });
  return {
    session: {
      get: (id) => (id === ROOT ? info : undefined),
      root: () => ROOT,
      family: () => [ROOT],
      cost: () => info.cost,
      status: () => "idle",
      message: { list: () => transcript },
      permission: { list: () => [] },
      form: { list: () => [] },
    },
    location: {
      agent: { list: () => [makeAgent({ id: "build", name: "Build" })] },
      model: { list: () => [makeModel({ id: "claude", providerID: "anthropic" })] },
      provider: { list: () => [makeProvider({ id: "anthropic", name: "Anthropic" })] },
    },
  };
}

/** The two views one transcript derives, through its own read adapter. */
function derived(transcript: readonly SessionMessageInfo[]) {
  const data = singleSession(transcript);
  const root = data.session.get(ROOT);
  if (root === undefined) throw new Error("the fixture lost its session");
  const fleet = buildFleetRead({
    data,
    root,
    children: [],
    descendants: [],
    currentID: ROOT,
    connected: true,
    complete: true,
    lines: () => undefined,
    prices,
  });
  const lanes = buildLanesRead({ data, root, children: [] }, fleet);
  return { fleet, lanes };
}

describe("thinMessages", () => {
  it("prices a modelless compaction the same, whatever was dropped or paged", () => {
    const turns = (from: number, model: string) =>
      Array.from({ length: 6 }, (_, at) =>
        makeAssistant({
          id: `${model}-${from}-${at}`,
          created: from + at,
          completed: from + at,
          cost: 0,
          tokens: tokens(1),
          model: { id: model, providerID: "anthropic" },
        }),
      );
    const messages = [
      makeUser(1),
      ...turns(10, "claude"),
      makeCompactionFailed({ id: "first", created: 20, tokens: tokens(9) }),
      ...turns(30, "switched"),
      makeCompactionFailed({ id: "second", created: 40, tokens: tokens(9) }),
      ...turns(50, "claude"),
    ];
    const modelsOf = (list: readonly SessionMessageInfo[]) =>
      usageRecords(list)
        .filter((record) => record.aggregated)
        .map((record) => record.earlier?.id);
    const whole = derived(messages).fleet.root.cost;
    expect(whole).toBeDefined();
    for (let pageSize = 1; pageSize <= messages.length; pageSize += 1) {
      const held = heldThinned(messages, pageSize);
      expect(modelsOf(held), `page ${pageSize}`).toEqual(["claude", "switched"]);
      // The ledger's records follow the list's, so only the float summation order differs.
      expect(derived(held).fleet.root.cost?.usd, `page ${pageSize}`).toBeCloseTo(
        whole?.usd ?? 0,
        12,
      );
    }
  });

  it("derives the same fleet and lanes for every page split", () => {
    const messages = [
      ...longSession(40, "root"),
      makeUser(500, "second"),
      makeAssistant({ id: "open", created: 510, content: [{ type: "text", text: BIG }] }),
    ];
    const whole = derived(messages);
    for (let pageSize = 1; pageSize <= messages.length; pageSize += 1) {
      expect(derived(heldThinned(messages, pageSize)), `page ${pageSize}`).toEqual(whole);
    }
  });

  it("keeps a bounded number of message objects as a transcript grows", () => {
    const retained = (length: number) =>
      heldThinned(longSession(length, `ses${length}`), 50).length;
    const short = retained(250);
    const long = retained(2_500);
    // The tail, the stretch ends and the readers' messages: never one per transcript message.
    expect(long).toBeLessThan(100);
    expect(long).toBeLessThanOrEqual(short + 4);
  });

  it("counts a dropped message's usage once, in its price", () => {
    const messages = longSession(200, "priced");
    const whole = buildFleetRead({
      data: singleSession(messages),
      root: makeSession({ id: ROOT, created: 1 }),
      children: [],
      descendants: [],
      currentID: ROOT,
      connected: true,
      complete: true,
      lines: () => undefined,
      prices,
    });
    const thinned = heldThinned(messages, 50);
    const after = buildFleetRead({
      data: singleSession(thinned),
      root: makeSession({ id: ROOT, created: 1 }),
      children: [],
      descendants: [],
      currentID: ROOT,
      connected: true,
      complete: true,
      lines: () => undefined,
      prices,
    });
    expect(after.totalCost).toEqual(whole.totalCost);
    // The same records, in the same set: the ledger's follow the list's, so only the order differs,
    // and no reader depends on it (they sum or test the set).
    const sorted = (list: ReturnType<typeof usageRecords>) =>
      [...list].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    expect(sorted(usageRecords(thinned))).toEqual(sorted(usageRecords(messages)));
  });
});

describe("agent naming", () => {
  const build = makeAgent({ id: "build", name: "build" });
  const plan = makeAgent({ id: "plan", name: "plan" });
  const catalog = [build, plan];

  function named(options: {
    agent?: string;
    messages?: readonly SessionMessageInfo[];
    agents?: AgentInfo[];
  }) {
    const info =
      options.agent === undefined
        ? makeSession({ id: ROOT })
        : makeSession({ id: ROOT, agent: options.agent });
    const data: FleetReadData = {
      session: {
        get: (id) => (id === ROOT ? info : undefined),
        root: () => ROOT,
        family: () => [ROOT],
        cost: () => info.cost,
        status: () => "running",
        message: { list: () => options.messages ?? [] },
        permission: { list: () => [] },
        form: { list: () => [] },
      },
      location: {
        agent: { list: () => options.agents ?? catalog },
        model: { list: () => [] },
        provider: { list: () => [] },
      },
    };
    const fleet = buildFleetRead({
      data,
      root: info,
      children: [],
      descendants: [],
      currentID: ROOT,
      connected: true,
      complete: true,
      lines: () => undefined,
      prices: undefined,
    });
    const lanes = buildLanesRead({ data, root: info, children: [] }, fleet);
    return {
      fleet: fleet.root.agent,
      lanes: lanes.lanes.find((lane) => lane.root)?.agent,
    };
  }

  it.each([
    [
      "the session's chosen agent",
      {
        agent: "build",
        messages: [makeAssistant({ agent: "plan" })],
        agents: [plan, build],
      },
      "Build",
    ],
    [
      "the latest assistant message's agent",
      {
        agent: "",
        messages: [
          makeAssistant({ id: "m1", agent: "build" }),
          makeAssistant({ id: "m2", agent: "plan" }),
        ],
      },
      "Plan",
    ],
    [
      "an uncatalogued agent id, capitalized",
      { messages: [makeAssistant({ agent: "custom" })], agents: [] },
      "Custom",
    ],
    ["the catalog's first default agent", { messages: [], agents: [plan, build] }, "Plan"],
    [
      "an all-mode first default agent",
      { messages: [], agents: [makeAgent({ id: "build", name: "build", mode: "all" }), plan] },
      "Build",
    ],
    [
      "the neutral word for a hidden first entry",
      {
        messages: [],
        agents: [makeAgent({ id: "hidden", name: "hidden", hidden: true }), build],
      },
      "Agent",
    ],
    [
      "the neutral word for a subagent first entry",
      {
        messages: [],
        agents: [makeAgent({ id: "explore", name: "explore", mode: "subagent" }), build],
      },
      "Agent",
    ],
    ["the neutral word when no agent is named or loaded", { messages: [], agents: [] }, "Agent"],
    [
      "the neutral word when the session names an empty agent and none is loaded",
      { agent: "", messages: [makeAssistant({ agent: "" })], agents: [] },
      "Agent",
    ],
  ] as ReadonlyArray<
    readonly [string, Parameters<typeof named>[0], string]
  >)("names %s", (_name, options, expected) => {
    expect(named(options)).toEqual({ fleet: expected, lanes: expected });
  });
});
