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
  host.answer(`/api/session/${ROOT}`, { data: root });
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

  it("moves the focus through the waiting cards' rows, the root's included", async () => {
    const mounted = start(
      {
        sessions: [
          storeSession({ id: ROOT, agent: "build", busy: true }),
          storeSession({ id: CHILD_A, parentId: ROOT, agent: "fixer", busy: true }),
        ],
      },
      (host) => {
        seedFamily(host, wireInfo({ id: ROOT, agent: "build" }), [
          wireInfo({ id: CHILD_A, parentID: ROOT, agent: "fixer" }),
        ]);
        for (const id of [ROOT, CHILD_A]) {
          const permissions = [{ id: `per_${id}`, sessionID: id }];
          seedSession(host, id, [wireUser(`msg_${id}`, "Ship it", T0)], { permissions });
        }
      },
    );
    const button = ofKind(await draw(mounted), "frame").find(
      (node) => node.props["key"] === "waiting",
    );
    // SAFETY: the button declares this press handler, which takes no arguments.
    const press = button?.props["onPress"] as () => void;
    press();
    press();
    press();
    // `ui.each` keys the cards, so the host finds the rows around them and not a session's id.
    const rows = ["card-row-root", `card-row-${CHILD_A}`];
    expect(mounted.host.focusedKeys()).toEqual([...rows, rows[0]]);
    const keys = ofKind(mounted.render(), "box").map((node) => node.props["key"]);
    expect(keys).toEqual(expect.arrayContaining(rows));
  });

  it("draws the model's name when its catalog lands after the first frame", async () => {
    const mounted = start(
      {
        sessions: [
          storeSession({ id: ROOT, agent: "build" }),
          storeSession({ id: CHILD_A, parentId: ROOT, agent: "fixer" }),
        ],
      },
      seedDetailsFamily,
    );
    const { host } = mounted;
    host.holdResources(true);
    await draw(mounted);
    expect(texts(mounted.render())).toContain("claude");

    // The host redraws the window when the answer lands, and nothing else changes with it.
    host.holdResources(false);
    expect(texts(mounted.render())).toContain("Claude");
    const settled = host.resourceReads().length;
    const builds = mounted.panelBuilds();
    mounted.render();
    expect(host.resourceReads().length).toBe(settled);
    expect(mounted.panelBuilds()).toBe(builds);

    // A refresh keeps the name while its answer is on the way.
    host.holdResources(true);
    host.emit("model.updated");
    expect(texts(mounted.render())).toContain("Claude");
  });

  it("carries the active time scale's hint on the scale control", async () => {
    const mounted = start(
      {
        sessions: [
          storeSession({ id: ROOT, agent: "build" }),
          storeSession({ id: CHILD_A, parentId: ROOT, agent: "fixer" }),
        ],
      },
      seedDetailsFamily,
    );
    const scaleControl = (node: ReturnType<MountedPanel["render"]>) =>
      ofKind(node, "segmented").find((control) => control.props["key"] === "lanes-scale");
    expect(scaleControl(await draw(mounted))?.props["help"]).toBe(
      "True time scale; scroll for earlier work",
    );
    // SAFETY: the control's declared change handler is the contract under test.
    const change = scaleControl(mounted.render())?.props["onChange"] as (event: {
      value: string;
    }) => void;
    change({ value: "fit" });
    expect(scaleControl(mounted.render())?.props["help"]).toBe(
      "Whole session; older time is compressed",
    );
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

  it("asks for the compaction agent's provider when its catalog lands after the walk", async () => {
    const sessions = [storeSession({ id: ROOT, agent: "build" })];
    const agents = "/api/agent?location[directory]=%2Fwork";
    const mounted = start({ sessions }, (host) => {
      host.holdResources(true);
      seedFamily(
        host,
        wireInfo({ id: ROOT, agent: "build", tokens: FREE_TOKENS, created: T0 }),
        [],
        [],
      );
      seedSession(host, ROOT, [
        {
          id: "msg_compaction",
          type: "compaction",
          time: { created: T0 },
          status: "failed",
          reason: "auto",
          error: { type: "error", message: "" },
          tokens: FREE_TOKENS,
        },
      ]);
    });
    await draw(mounted);
    await mounted.task.settle();
    expect(priceCalls(mounted.host).flat()).not.toContain("compprov");
    mounted.host.answer(agents, {
      data: [{ id: "compaction", name: "Compaction", model: { id: "m", providerID: "compprov" } }],
    });
    mounted.host.holdResources(false);
    await draw(mounted);
    await mounted.task.settle();
    await draw(mounted);
    expect(priceCalls(mounted.host).flat()).toContain("compprov");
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
});
