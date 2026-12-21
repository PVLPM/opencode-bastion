import { afterEach, describe, expect, it } from "vitest";

import {
  createStubHost,
  isJsonRecord,
  isJsonString,
  type Json,
  type StubHost,
  type StubSession,
} from "../stub-host";
import {
  T0,
  ZERO_TOKENS,
  cardOf,
  mountPanel,
  ofKind,
  seedCatalogs,
  seedSession,
  storeSession,
  texts,
  wireAssistant,
  wireInfo,
  wirePage,
  wireUser,
  type MountedPanel,
} from "./panel-harness";

// The Agent Fleet panel through its real mount: `createFleetData` -> `createFleetLive` ->
// started, priced once per mount, drawn from `live.fleet` only. Wire answers are seeded on the
// stub host; the fake task settles the adapter's passes by hand, so no case waits on a real
// second or a real frame.

const ROOT = "ses_root";
const CHILD_A = "ses_child_a";
const CHILD_B = "ses_child_b";
const GRANDCHILD = "ses_grandchild";

const USAGE: Json = {
  input: 100,
  output: 20,
  reasoning: 5,
  cache: { read: 1_000, write: 50 },
};

let running: MountedPanel | undefined;

afterEach(() => {
  running?.dispose();
  running = undefined;
});

interface StartOptions {
  readonly sessions: ReadonlyArray<StubSession>;
  readonly routed?: string;
  readonly prices?: Json;
  readonly holdStoreChanged?: boolean;
}

/** A stub host seeded with the catalogs, mounted with the real fleet module. */
function start(options: StartOptions, seed: (host: StubHost) => void): MountedPanel {
  const host = createStubHost({
    settings: { agentFleet: true, resourceMonitor: true },
    sessions: options.sessions,
    routed: options.routed ?? ROOT,
    now: T0,
    prices: options.prices,
    holdStoreChanged: options.holdStoreChanged === true,
  });
  seedCatalogs(host);
  seed(host);
  const mounted = mountPanel({ host });
  running = mounted;
  return mounted;
}

/** Draws, settles the passes the first draw armed (the transcript walk), then draws again. */
async function draw(mounted: MountedPanel, width = 560) {
  mounted.render({ width });
  await mounted.task.settle();
  return mounted.render({ width });
}

/** Starts the region's real height transition and leaves its frame wait pending. */
async function armHeightFrame(
  mounted: MountedPanel,
  node: ReturnType<MountedPanel["render"]>,
): Promise<void> {
  const region = ofKind(node, "frame").find((frame) => frame.props["key"] === "lanes");
  if (region === undefined) throw new Error("missing lanes region");
  // SAFETY: the region declares this key handler; the event is the same one the host routes.
  const key = region.props["onKey"] as unknown as (event: { key: string; keyName: string }) => void;
  key({ key: "lanes-height", keyName: "ArrowUp" });
  await mounted.task.flush();
  expect(mounted.task.pendingFrames()).toBe(1);
}

/** Seeds the family answers: the root's own record, its children, and each child's own children. */
function seedFamily(
  host: StubHost,
  root: Json,
  children: ReadonlyArray<Json>,
  grandchildren: ReadonlyArray<Json> = [],
): void {
  host.answer(`/api/session/${ROOT}`, root);
  host.answer(`/api/session?parentID=${ROOT}&limit=200`, wirePage(children));
  for (const child of children) {
    const id = isJsonRecord(child) && isJsonString(child["id"]) ? child["id"] : "";
    host.answer(`/api/session?parentID=${id}&limit=200`, wirePage(grandchildren));
  }
  host.answer(`/api/session?parentID=${GRANDCHILD}&limit=200`, wirePage([]));
}

/** A finished root: answered at T0+10s, its run recorded as succeeded at that same instant. */
function finishedRoot(overrides: Readonly<{ cost?: number; tokens?: Json }> = {}): Json {
  return wireInfo({
    id: ROOT,
    title: "Ship the parser",
    agent: "build",
    cost: overrides.cost ?? 0,
    tokens: overrides.tokens ?? ZERO_TOKENS,
    modelID: "claude",
    providerID: "anthropic",
    outcome: "succeeded",
    created: T0,
    idle: T0 + 10_000,
  });
}

function answeredTurns(cost: number, tokens: Json): ReadonlyArray<Json> {
  return [
    wireAssistant("msg_reply", T0 + 5_000, T0 + 10_000, { cost, tokens }),
    wireUser("msg_user", "Ship the parser", T0),
  ];
}

/** One finished root and child with catalog, cost and token details to reveal. */
function seedDetailsFamily(host: StubHost): void {
  seedFamily(host, finishedRoot(), [
    wireInfo({
      id: CHILD_A,
      parentID: ROOT,
      agent: "fixer",
      title: "Fix A (@fixer subagent)",
      cost: 0.42,
      tokens: USAGE,
      modelID: "claude",
      providerID: "anthropic",
      outcome: "succeeded",
      created: T0,
      idle: T0 + 5_000,
    }),
  ]);
  seedSession(host, ROOT, answeredTurns(0, ZERO_TOKENS));
  seedSession(host, CHILD_A, answeredTurns(0.42, USAGE));
}

describe("the Agent Fleet panel", () => {
  it("says there is no session when the window routes none", async () => {
    const mounted = start({ sessions: [] }, () => undefined);
    mounted.host.routeTo(undefined);

    const drawn = await draw(mounted);

    expect(texts(drawn)).toEqual(["No session."]);
    expect(mounted.panel.id).toBe("fleet");
    expect(mounted.panel.title).toBe("Agent Fleet");
    expect(mounted.panel.launcher).toBe(false);
  });

  it("draws a finished member with its duration, its model and its mark, and no lanes region yet", async () => {
    const mounted = start(
      { sessions: [storeSession({ id: ROOT, agent: "build", title: "Ship the parser" })] },
      (host) => {
        seedFamily(host, finishedRoot(), []);
        seedSession(host, ROOT, answeredTurns(0, ZERO_TOKENS));
      },
    );

    const drawn = await draw(mounted);
    const rows = texts(drawn);

    expect(rows).toContain("1 agent");
    expect(rows).toContain("Ship the parser");
    expect(rows).toContain("10s");
    expect(rows).toContain("Claude");
    // The badge carries the capitalized display name, the title its suffix-stripped session title.
    expect(ofKind(drawn, "badge").map((badge) => badge.props["text"])).toEqual(["Build"]);
    const mark = ofKind(cardOf(drawn, ROOT) ?? null, "box").find(
      (box) => box.props["key"] === "mark",
    );
    expect(mark?.props["label"]).toBe("Done");
    expect(ofKind(drawn, "icon").map((icon) => icon.name)).toContain("check-small");
    // The lanes seam is T5b's: even a family with blocks draws no lanes region here.
    expect(rows).not.toContain("Lanes");
  });

  it("cycles the needs-you button through waiting cards and drops the running chip at the header's narrow width", async () => {
    const mounted = start(
      {
        sessions: [
          storeSession({ id: ROOT, agent: "build", busy: true, status: "busy" }),
          storeSession({
            id: CHILD_A,
            parentId: ROOT,
            agent: "fixer",
            status: "waiting-permission",
          }),
          storeSession({ id: CHILD_B, parentId: ROOT, agent: "fixer", status: "waiting-question" }),
        ],
      },
      (host) => {
        seedFamily(host, wireInfo({ id: ROOT, agent: "build", created: T0 }), [
          wireInfo({
            id: CHILD_A,
            parentID: ROOT,
            agent: "fixer",
            title: "Fix A (@fixer subagent)",
            created: T0,
          }),
          wireInfo({
            id: CHILD_B,
            parentID: ROOT,
            agent: "fixer",
            title: "Fix B (@fixer subagent)",
            created: T0,
          }),
        ]);
        seedSession(host, ROOT, []);
        seedSession(host, CHILD_A, [], { permissions: [{ id: "per_1" }] });
        seedSession(host, CHILD_B, [], { forms: [{ id: "frm_1" }] });
      },
    );

    const drawn = await draw(mounted);
    const runningChip = ofKind(drawn, "pill").find((node) => node.props["key"] === "running");
    expect(runningChip?.props["text"]).toBe("1 running");
    // The title lost its native subagent suffix on the card.
    expect(texts(drawn)).toContain("Fix A");
    expect(texts(drawn)).not.toContain("Fix A (@fixer subagent)");

    const button = ofKind(drawn, "button").find((node) => node.props["key"] === "waiting");
    expect(button?.props["text"]).toBe("2 need you");
    expect(button?.props["label"]).toBe("Go to the next agent that needs you, 2 waiting");

    // SAFETY: the assertion below is this test's own contract: the button's press is a handler.
    const press = button?.props["onPress"] as () => void;
    press();
    expect(mounted.host.focusedKeys()).toEqual([CHILD_A]);
    press();
    expect(mounted.host.focusedKeys()).toEqual([CHILD_A, CHILD_B]);

    const narrow = await draw(mounted, 340);
    expect(ofKind(narrow, "pill").some((node) => node.props["key"] === "running")).toBe(false);
    expect(texts(narrow)).toContain("3 agents");
  });

  it("labels the token figures with their scope, rolls cost beside them, and drops at the frozen widths", async () => {
    const mounted = start({ sessions: [storeSession({ id: ROOT, agent: "build" })] }, (host) => {
      seedFamily(host, finishedRoot({ cost: 0.42, tokens: USAGE }), []);
      seedSession(host, ROOT, answeredTurns(0.42, USAGE));
    });

    const drawn = await draw(mounted);
    expect(ofKind(drawn, "metric").map((metric) => metric.props["text"])).toEqual([
      "1.2k tok",
      "$0.42",
      "1.2k tok",
      "$0.42",
    ]);
    const header = ofKind(drawn, "frame").find((frame) => frame.props["key"] === "head");
    expect(ofKind(header ?? null, "metric")[0]?.props["help"]).toBe(
      "Known family token total for loaded sessions",
    );
    const card = cardOf(drawn, ROOT);
    expect(ofKind(card ?? null, "metric")[0]?.props["help"]).toBe(
      "Total tokens this session has consumed, including reasoning and cache reads and writes",
    );
    expect(ofKind(drawn, "progressCircle")[0]?.props["label"]).toBe(
      "Context 1 percent: 1.2k of 200.0k tokens",
    );

    const at330 = await draw(mounted, 330);
    // Only the card's cost leaves at 330; the header's usage pair stays together.
    expect(ofKind(at330, "metric").map((metric) => metric.props["text"])).toEqual([
      "1.2k tok",
      "$0.42",
      "1.2k tok",
    ]);
    expect(ofKind(at330, "progressCircle")).toHaveLength(1);

    const at260 = await draw(mounted, 260);
    expect(ofKind(at260, "progressCircle")).toEqual([]);
  });

  it.each([
    { id: ROOT, content: 292, rings: 1 },
    { id: CHILD_A, content: 270, rings: 0 },
  ])("uses $id's own content width at pane 330", async ({ id, content, rings }) => {
    const mounted = start(
      {
        sessions: [
          storeSession({ id: ROOT, agent: "build" }),
          storeSession({ id: CHILD_A, parentId: ROOT, agent: "fixer" }),
        ],
      },
      (host) => {
        seedFamily(host, finishedRoot({ cost: 0.42, tokens: USAGE }), [
          wireInfo({
            id: CHILD_A,
            parentID: ROOT,
            agent: "fixer",
            title: "Fix A (@fixer subagent)",
            cost: 0.42,
            tokens: USAGE,
            modelID: "claude",
            providerID: "anthropic",
            outcome: "succeeded",
            created: T0,
            idle: T0 + 5_000,
          }),
        ]);
        const turns = (): ReadonlyArray<Json> => [
          wireAssistant("msg_reply", T0 + 5_000, T0 + 10_000, {
            cost: 0.42,
            tokens: USAGE,
            variant: "medium",
          }),
          wireUser("msg_user", "Ship the parser", T0),
        ];
        seedSession(host, ROOT, turns());
        seedSession(host, CHILD_A, turns());
        for (const sessionID of [ROOT, CHILD_A]) {
          host.answer(`/api/session/${sessionID}/diff?from=msg_user&to=msg_user`, {
            data: [{ file: "a.ts", additions: 12, deletions: 3 }],
          });
        }
      },
    );

    const drawn = await draw(mounted, 330);
    const card = cardOf(drawn, id);
    expect(ofKind(card ?? null, "metric").map((metric) => metric.props["key"])).not.toContain(
      "cost",
    );
    expect(ofKind(card ?? null, "row").some((row) => row.props["key"] === "files")).toBe(false);
    expect(ofKind(card ?? null, "badge")[0]?.props["maxW"]).toBe(Math.floor(content * 0.48));
    expect(
      ofKind(card ?? null, "text").find((text) => text.props["key"] === "effort")?.props["maxW"],
    ).toBe(21);
    expect(ofKind(card ?? null, "progressCircle")).toHaveLength(rings);
  });

  it.each([
    false,
    true,
  ])("latches the details through the store and reads the latch back by value (self Changed held: %s)", async (holdStoreChanged) => {
    const mounted = start(
      {
        holdStoreChanged,
        sessions: [
          storeSession({ id: ROOT, agent: "build" }),
          storeSession({ id: CHILD_A, parentId: ROOT, agent: "fixer" }),
        ],
      },
      seedDetailsFamily,
    );

    await draw(mounted);
    if (holdStoreChanged) {
      // Flush the mount's history writes; only the details writes below remain held.
      mounted.host.deliverStoreChanged();
      await mounted.task.settle();
    }
    const drawn = mounted.render();
    expect(texts(drawn)).not.toContain("Provider");

    const card = cardOf(drawn, CHILD_A);
    const toggle = ofKind(card ?? null, "iconButton").find(
      (node) => node.props["key"] === "details",
    );
    expect(toggle?.props["pressed"]).toBe(false);
    expect(toggle?.props["label"]).toBe("Show details for Fixer, Fix A");

    // SAFETY: the assertion below is this test's own contract: the chevron's press is a handler.
    const press = toggle?.props["onPress"] as () => void;
    press();
    const opened = mounted.render();
    expect(texts(opened)).toContain("Provider");
    expect(texts(opened)).toContain("Anthropic");
    expect(texts(opened)).toContain("Cache read");
    expect(texts(opened)).toContain("Total tokens");
    // The latch is read back from the store by value — never by awaiting a self-Changed.
    expect(mounted.host.store("fleet.details").Get()).toEqual({ [CHILD_A]: true });

    // SAFETY: as above, the same chevron, now pressed.
    const closePress = ofKind(cardOf(opened, CHILD_A) ?? null, "iconButton").find(
      (node) => node.props["key"] === "details",
    )?.props["onPress"] as () => void;
    closePress();
    const closed = mounted.render();
    expect(texts(closed)).not.toContain("Provider");
    expect(mounted.host.store("fleet.details").Get()).toEqual({ [CHILD_A]: false });
    // Contract 1.22's UiLayoutProps has no hidden/visible/display prop
    // (types/opencode/opencode.d.ts:905-976), so the revealed mount stays empty when closed.
    const detailsBox = ofKind(cardOf(closed, CHILD_A) ?? null, "box").find(
      (box) => box.props["key"] === "details",
    );
    expect(detailsBox?.props["h"]).toBe(0);
    expect(texts(detailsBox ?? null)).toEqual([]);
    if (holdStoreChanged) {
      const builds = mounted.panelBuilds();
      mounted.host.deliverStoreChanged();
      const settled = mounted.render();
      expect(texts(settled)).not.toContain("Provider");
      expect(mounted.host.store("fleet.details").Get()).toEqual({ [CHILD_A]: false });
      expect(mounted.panelBuilds()).toBe(builds);
    }
  });

  it("toggles details on Enter at the disclosure and opens on Enter at the card body", async () => {
    const mounted = start(
      {
        sessions: [
          storeSession({ id: ROOT, agent: "build" }),
          storeSession({ id: CHILD_A, parentId: ROOT, agent: "fixer" }),
        ],
      },
      seedDetailsFamily,
    );
    const drawn = await draw(mounted);
    const disclosure = ofKind(cardOf(drawn, CHILD_A) ?? null, "frame").find(
      (node) => node.props["key"] === "details-rotate",
    );
    expect(disclosure).toBeDefined();
    expect(disclosure?.props["keys"]).toEqual(["Enter"]);

    // SAFETY: the disclosure frame's declared Enter handler is the contract under test.
    const toggle = disclosure?.props["onKey"] as () => void;
    toggle();
    const opened = mounted.render();
    expect(mounted.host.store("fleet.details").Get()).toEqual({ [CHILD_A]: true });
    expect(mounted.host.openedTabs()).toEqual([]);
    expect(texts(opened)).toContain("Provider");

    // SAFETY: the card frame's declared Enter handler is the contract under test.
    const open = cardOf(opened, CHILD_A)?.props["onKey"] as () => void;
    open();
    expect(mounted.host.openedTabs()).toEqual([CHILD_A]);
  });

  it.each([
    false,
    true,
  ])("redraws another window's details write from the stored value (self Changed held: %s)", async (holdStoreChanged) => {
    const mounted = start(
      {
        holdStoreChanged,
        sessions: [
          storeSession({ id: ROOT, agent: "build" }),
          storeSession({ id: CHILD_A, parentId: ROOT, agent: "fixer" }),
        ],
      },
      seedDetailsFamily,
    );
    await draw(mounted);
    if (holdStoreChanged) {
      mounted.host.deliverStoreChanged();
      await mounted.task.settle();
    }
    mounted.render();

    mounted.host.store("fleet.details").Set({ [CHILD_A]: true });
    if (holdStoreChanged) {
      expect(texts(mounted.render())).not.toContain("Provider");
      mounted.host.deliverStoreChanged();
    }

    expect(texts(mounted.render())).toContain("Provider");
  });

  it("opens the member's session from a press anywhere on its card, and arms one clock wake while live", async () => {
    const mounted = start(
      {
        sessions: [
          storeSession({ id: ROOT, agent: "build" }),
          storeSession({ id: CHILD_A, parentId: ROOT, agent: "fixer", busy: true, status: "busy" }),
        ],
      },
      (host) => {
        seedFamily(host, finishedRoot(), [
          wireInfo({
            id: CHILD_A,
            parentID: ROOT,
            agent: "fixer",
            title: "Fix A (@fixer subagent)",
            created: T0,
          }),
        ]);
        seedSession(host, ROOT, answeredTurns(0, ZERO_TOKENS));
        seedSession(host, CHILD_A, [
          wireAssistant("msg_work", T0 + 1_000, undefined),
          wireUser("msg_prompt", "Fix the parser", T0),
        ]);
      },
    );

    const drawn = await draw(mounted);
    expect(texts(drawn)).toContain("Working…");
    expect(mounted.task.pendingDelays()).toBe(1);
    const rootBuilds = mounted.ui.builds(ROOT);
    const childBuilds = mounted.ui.builds(CHILD_A);

    const card = cardOf(drawn, CHILD_A);
    expect(card?.props["role"]).toBe("button");
    expect(card?.props["label"]).toBe("Open Fixer, Fix A, Running");
    // SAFETY: the assertion below is this test's own contract: a card's press is a handler.
    const press = card?.props["onPress"] as () => void;
    press();
    expect(mounted.host.openedTabs()).toEqual([CHILD_A]);

    // The clock's second: the beat redraws, that frame arms the next second, and the elapsed
    // time it draws has moved on by it.
    mounted.task.runDelays(1);
    expect(mounted.task.pendingDelays()).toBe(0);
    mounted.host.setNow(T0 + 90_000);
    expect(texts(mounted.render())).toContain("1m 30s");
    expect(mounted.task.pendingDelays()).toBe(1);
    expect(mounted.ui.builds(ROOT)).toBe(rootBuilds);
    expect(mounted.ui.builds(CHILD_A)).toBeGreaterThan(childBuilds);

    mounted.panel.onClose();
    expect(mounted.task.pendingDelays()).toBe(0);
  });

  it("drops a live status the host can no longer confirm", async () => {
    const mounted = start(
      {
        sessions: [
          storeSession({ id: ROOT, agent: "build" }),
          storeSession({ id: CHILD_A, parentId: ROOT, agent: "fixer", busy: true, status: "busy" }),
        ],
      },
      (host) => {
        seedFamily(host, finishedRoot(), [
          wireInfo({
            id: CHILD_A,
            parentID: ROOT,
            agent: "fixer",
            title: "Fix A (@fixer subagent)",
            created: T0,
          }),
        ]);
        seedSession(host, ROOT, answeredTurns(0, ZERO_TOKENS));
        seedSession(host, CHILD_A, [
          wireAssistant("msg_work", T0 + 1_000, undefined),
          wireUser("msg_prompt", "Fix the parser", T0),
        ]);
      },
    );

    await draw(mounted);
    expect(mounted.task.pendingDelays()).toBe(1);

    mounted.host.connected.fire(false);
    const drawn = await draw(mounted);
    const mark = ofKind(cardOf(drawn, CHILD_A) ?? null, "box").find(
      (box) => box.props["key"] === "mark",
    );
    expect(mark?.props["label"]).toBe("Unknown");
    expect(mounted.task.pendingDelays()).toBe(0);
  });
});

describe("the panel's prices wiring", () => {
  const FREE_TOKENS: Json = {
    input: 1_000_000,
    output: 0,
    reasoning: 0,
    cache: { read: 0, write: 0 },
  };

  /** Root and child priced by the host; only the grandchild below them needs an estimate. */
  function seedPricedFamily(host: StubHost): void {
    seedFamily(
      host,
      wireInfo({
        id: ROOT,
        agent: "build",
        modelID: "claude",
        providerID: "anthropic",
        created: T0,
      }),
      [
        wireInfo({
          id: CHILD_A,
          parentID: ROOT,
          agent: "fixer",
          modelID: "claude",
          providerID: "anthropic",
          created: T0,
        }),
      ],
      [
        wireInfo({
          id: GRANDCHILD,
          parentID: CHILD_A,
          agent: "fixer",
          tokens: FREE_TOKENS,
          modelID: "x",
          providerID: "descprov",
          created: T0,
        }),
      ],
    );
    seedSession(host, ROOT, []);
    seedSession(host, CHILD_A, []);
    seedSession(host, GRANDCHILD, [
      wireAssistant("msg_g", T0 + 1_000, T0 + 2_000, {
        tokens: FREE_TOKENS,
        modelID: "x",
        providerID: "descprov",
      }),
    ]);
  }

  function priceCalls(host: StubHost): ReadonlyArray<string[]> {
    const calls: string[][] = [];
    for (const call of host.rpcCalls()) {
      if (call.method !== "prices.table") continue;
      const providers = isJsonRecord(call.input) ? call.input["providers"] : undefined;
      if (Array.isArray(providers)) calls.push(providers.filter(isJsonString));
    }
    return calls;
  }

  it("asks for the descendant's provider, and a second mount asks again after the first mount's failure", async () => {
    const sessions = [
      storeSession({ id: ROOT, agent: "build" }),
      storeSession({ id: CHILD_A, parentId: ROOT, agent: "fixer" }),
      storeSession({ id: GRANDCHILD, parentId: CHILD_A, agent: "fixer" }),
    ];

    const first = start({ sessions }, seedPricedFamily);
    const firstDrawn = await draw(first);
    await first.task.settle();
    const firstCalls = priceCalls(first.host);
    expect(firstCalls.length).toBeGreaterThan(0);
    // The descendant's own provider is in the asked set, or the family total stays unknown.
    expect(firstCalls.flat()).toContain("descprov");
    expect(ofKind(firstDrawn, "metric").map((m) => m.props["text"])).not.toContain("~$3.00");
    first.dispose();
    running = undefined;

    const second = start(
      {
        sessions,
        prices: {
          anthropic: { models: { claude: { cost: { input: 3, output: 15 } } } },
          descprov: { models: { x: { cost: { input: 3, output: 15 } } } },
        },
      },
      seedPricedFamily,
    );
    await draw(second);
    await second.task.settle();
    const secondDrawn = await draw(second);
    expect(priceCalls(second.host).length).toBeGreaterThan(0);
    expect(ofKind(secondDrawn, "metric").map((m) => m.props["text"])).toContain("~$3.00");
  });

  it("mounts the root, child and Finished-group connections in the card tree", async () => {
    const mounted = start(
      {
        sessions: [
          storeSession({ id: ROOT, agent: "build", title: "Ship the parser" }),
          storeSession({ id: CHILD_A, parentId: ROOT, agent: "fixer" }),
        ],
      },
      seedDetailsFamily,
    );
    await draw(mounted);

    const node = mounted.render({ width: 560, height: 800 });
    const keys = ofKind(node, "box")
      .concat(ofKind(node, "canvas"))
      .map((child) => child.props["key"]);
    expect(keys).toEqual(
      expect.arrayContaining([
        "wire-node",
        "wire-elbow-ses_child_a",
        "wire-group-line",
        "finished-row",
      ]),
    );
  });

  it("leaves zero pending lane frames after a route removes the family", async () => {
    const mounted = start(
      {
        sessions: [
          storeSession({ id: ROOT, agent: "build", title: "Ship the parser" }),
          storeSession({ id: CHILD_A, parentId: ROOT, agent: "fixer" }),
        ],
      },
      seedDetailsFamily,
    );
    await draw(mounted);
    const node = mounted.render({ width: 560, height: 800 });
    await armHeightFrame(mounted, node);

    mounted.host.routeTo(undefined);
    const drawn = mounted.render({ width: 560, height: 800 });
    expect(texts(drawn)).toEqual(["No session."]);
    await mounted.task.runFrame(0);

    expect(mounted.task.pendingFrames()).toBe(0);
  });

  it("leaves zero pending lane frames when lanes disappear but the family remains", async () => {
    const sessions = [
      storeSession({ id: ROOT, agent: "build", title: "Ship the parser" }),
      storeSession({ id: CHILD_A, parentId: ROOT, agent: "fixer" }),
    ];
    const mounted = start({ sessions }, seedDetailsFamily);
    await draw(mounted);
    const node = mounted.render({ width: 560, height: 800 });
    seedSession(mounted.host, ROOT, []);
    seedSession(mounted.host, CHILD_A, []);
    for (const session of sessions) {
      mounted.host.setSession({ ...session, messagesVersion: 2 });
      mounted.host.change(session.id);
    }
    await mounted.task.settle();
    await armHeightFrame(mounted, node);

    const drawn = mounted.render({ width: 560, height: 800 });
    expect(texts(drawn)).not.toContain("Lanes");
    expect(texts(drawn)).toContain("Ship the parser");
    await mounted.task.runFrame(0);

    expect(mounted.task.pendingFrames()).toBe(0);
  });

  it("mounts lanes and wires zoom, resize announcements and reduced motion", async () => {
    const mounted = start(
      {
        sessions: [
          storeSession({ id: ROOT, agent: "build" }),
          storeSession({ id: CHILD_A, parentId: ROOT, agent: "fixer" }),
        ],
      },
      seedDetailsFamily,
    );
    await draw(mounted);
    const node = mounted.render({ width: 560, height: 800 });

    expect(
      ofKind(node, "segmented").some((segment) => segment.props["label"] === "Time scale"),
    ).toBe(true);
    const canvasKeys = ofKind(node, "canvas").map((canvas) => canvas.props["key"]);
    expect(canvasKeys).toEqual(
      expect.arrayContaining(["lanes-connectors-quiet", "lanes-connectors-accent"]),
    );
    const handle = ofKind(node, "box").find((box) => box.props["key"] === "lanes-height");
    expect(handle?.props["label"]).toBe("Agent Lanes height, 176 px (96–640)");

    const zoomIn = ofKind(node, "iconButton").find(
      (button) => button.props["key"] === "lanes-zoom-in",
    );
    const zoom = zoomIn?.props["onPress"] as unknown as () => void;
    zoom();
    expect(mounted.host.store("fleet.zoom").Get()).toBe(10);

    const region = ofKind(node, "frame").find((frame) => frame.props["key"] === "lanes");
    const key = region?.props["onKey"] as unknown as (event: {
      key: string;
      keyName: string;
    }) => void;
    key({ key: "lanes-height", keyName: "ArrowUp" });
    expect(mounted.host.announcements().map((entry) => entry.message)).toContain(
      "Agent Lanes height, 200 px",
    );

    mounted.setReducedMotion(true);
    await mounted.task.settle();
    expect(mounted.task.pendingFrames()).toBe(0);
  });
});
