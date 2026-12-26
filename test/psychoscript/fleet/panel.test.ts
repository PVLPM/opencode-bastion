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

/** One finished root and child with token details to reveal, and no message in either transcript. */
function seedUnreadDetailsFamily(host: StubHost): void {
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
  seedSession(host, ROOT, []);
  seedSession(host, CHILD_A, []);
}

/** One finished root and child with catalog, cost and token details to reveal. */
function seedDetailsFamily(host: StubHost): void {
  seedUnreadDetailsFamily(host);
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
    const toggle = ofKind(card ?? null, "frame").find(
      (node) => node.props["key"] === "details-toggle",
    );
    expect(toggle?.props["role"]).toBe("button");
    expect(toggle?.props["pressed"]).toBeUndefined();
    expect(toggle?.props["expanded"]).toBeUndefined();
    expect(toggle?.props["label"]).toBe("Show details for Fixer, Fix A");

    // SAFETY: the assertion below is this test's own contract: the chevron's press is a handler.
    const press = toggle?.props["onPress"] as () => void;
    press();
    // The latch is read back from the store by value — never by awaiting a self-Changed.
    expect(mounted.host.store("fleet.details").Get()).toEqual({ [CHILD_A]: true });
    await mounted.task.settle();
    const opened = mounted.render();
    expect(texts(opened)).toContain("Provider");
    expect(texts(opened)).toContain("Anthropic");
    expect(texts(opened)).toContain("Cache read");
    expect(texts(opened)).toContain("Total tokens");

    // SAFETY: as above, the same chevron, now shown open.
    const closeToggle = ofKind(cardOf(opened, CHILD_A) ?? null, "frame").find(
      (node) => node.props["key"] === "details-toggle",
    );
    expect(closeToggle?.props["label"]).toBe("Hide details for Fixer, Fix A");
    const closePress = closeToggle?.props["onPress"] as () => void;
    closePress();
    expect(mounted.host.store("fleet.details").Get()).toEqual({ [CHILD_A]: false });
    await mounted.task.settle();
    const closed = mounted.render();
    expect(texts(closed)).not.toContain("Provider");
    // A closed mount keeps zero height and takes back the card's 1pt gap; both it and the host
    // clip its contents, so no text is built inside it.
    const detailsBox = ofKind(cardOf(closed, CHILD_A) ?? null, "frame").find(
      (frame) => frame.props["key"] === "details",
    );
    expect(detailsBox?.props["h"]).toBe(0);
    expect(detailsBox?.props["mt"]).toBe(-1);
    expect(detailsBox?.props["clip"]).toBe(true);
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

  it.each([
    { family: "with lanes", seed: seedDetailsFamily },
    // Agent Lanes hides on every frame of such a family; the cards' own motion must outlive that.
    { family: "with no transcript yet", seed: seedUnreadDetailsFamily },
  ])("eases details height, fade and chevron on the frame loop, reversible midway ($family)", async ({
    seed,
  }) => {
    const mounted = start(
      {
        sessions: [
          storeSession({ id: ROOT, agent: "build" }),
          storeSession({ id: CHILD_A, parentId: ROOT, agent: "fixer" }),
        ],
      },
      seed,
    );
    await draw(mounted);
    const detailsOf = (node: ReturnType<MountedPanel["render"]>) =>
      ofKind(cardOf(node, CHILD_A) ?? null, "frame").find(
        (frame) => frame.props["key"] === "details",
      );
    const bodyOf = (node: ReturnType<MountedPanel["render"]>) =>
      ofKind(detailsOf(node) ?? null, "frame").find(
        (frame) => frame.props["key"] === "details-body",
      );
    const chevronOf = (node: ReturnType<MountedPanel["render"]>) =>
      ofKind(
        ofKind(cardOf(node, CHILD_A) ?? null, "frame").find(
          (frame) => frame.props["key"] === "details-toggle",
        ) ?? null,
        "box",
      ).find((box) => box.props["key"] === "details-rotate");
    const pressOf = (node: ReturnType<MountedPanel["render"]>) =>
      ofKind(cardOf(node, CHILD_A) ?? null, "frame").find(
        (frame) => frame.props["key"] === "details-toggle",
      )?.props["onPress"] as () => void;

    // Nothing is built for a card never opened.
    expect(texts(mounted.render())).not.toContain("Provider");

    // Open: the click's own frame is still at zero; the loop then carries height and fade.
    pressOf(mounted.render())();
    const clicked = mounted.render();
    expect(texts(clicked)).not.toContain("Provider");
    expect(chevronOf(clicked)?.props["rotate"]).toBe(0);
    await mounted.task.flush();
    expect(mounted.task.pendingFrames()).toBe(1);
    const t0 = mounted.host.now();
    mounted.host.setNow(t0 + 30);
    await mounted.task.runFrame(0.03);
    expect(mounted.task.pendingFrames()).toBe(1);
    const opening = mounted.render();
    const opened = bodyOf(opening)?.props["opacity"] as number;
    expect(opened).toBeGreaterThan(0.2);
    expect(opened).toBeLessThan(0.8);
    expect(detailsOf(opening)?.props["clip"]).toBe(true);
    expect(detailsOf(opening)?.props["maxH"]).toEqual(expect.any(Number));
    expect(chevronOf(opening)?.props["rotate"]).toBeGreaterThan(0);
    expect(chevronOf(opening)?.props["rotate"]).toBeLessThan(180);
    expect(texts(opening)).toContain("Provider");

    // Reversing midway turns back from where it is, over the close duration.
    mounted.host.setNow(t0 + 40);
    await mounted.task.runFrame(0.01);
    const beforeReverse = bodyOf(mounted.render())?.props["opacity"] as number;
    pressOf(mounted.render())();
    const reversed = mounted.render();
    expect(bodyOf(reversed)?.props["opacity"]).toBeCloseTo(beforeReverse, 5);
    await mounted.task.flush();
    mounted.host.setNow(t0 + 70);
    await mounted.task.runFrame(0.03);
    const closing = mounted.render();
    const closingOpacity = bodyOf(closing)?.props["opacity"] as number;
    expect(closingOpacity).toBeGreaterThan(0);
    expect(closingOpacity).toBeLessThan(beforeReverse);
    expect(detailsOf(closing)?.props["maxH"]).toEqual(expect.any(Number));

    // Past the close duration the mount is collapsed again and the loop has stopped.
    mounted.host.setNow(t0 + 400);
    await mounted.task.runFrame(0.33);
    expect(mounted.task.pendingFrames()).toBe(0);
    const shut = mounted.render();
    expect(detailsOf(shut)?.props["h"]).toBe(0);
    expect(detailsOf(shut)?.props["maxH"]).toBeUndefined();
    expect(texts(shut)).not.toContain("Provider");
    expect(mounted.host.store("fleet.details").Get()).toEqual({ [CHILD_A]: false });

    // Reopening to rest drops the cap so the frame measures its content, and the chevron lands
    // at 180 degrees.
    pressOf(shut)();
    await mounted.task.settle();
    const rested = mounted.render();
    expect(detailsOf(rested)?.props["maxH"]).toBeUndefined();
    expect(bodyOf(rested)?.props["opacity"]).toBe(1);
    expect(texts(rested)).toContain("Provider");
  });

  it("opens and closes details instantly under reduced motion", async () => {
    const host = createStubHost({
      settings: { agentFleet: true, resourceMonitor: true },
      sessions: [
        storeSession({ id: ROOT, agent: "build" }),
        storeSession({ id: CHILD_A, parentId: ROOT, agent: "fixer" }),
      ],
      routed: ROOT,
      now: T0,
    });
    seedCatalogs(host);
    seedDetailsFamily(host);
    const mounted = mountPanel({ host, reducedMotion: true });
    running = mounted;
    await draw(mounted);
    const toggle = () =>
      ofKind(cardOf(mounted.render(), CHILD_A) ?? null, "frame").find(
        (frame) => frame.props["key"] === "details-toggle",
      );
    const press = () => {
      const control = toggle();
      // SAFETY: the disclosure frame declares onPress; that handler is the contract under test.
      const handler = control?.props["onPress"] as () => void;
      handler();
    };
    press();
    await mounted.task.flush();
    expect(mounted.task.pendingFrames()).toBe(0);
    const opened = mounted.render();
    const block = ofKind(cardOf(opened, CHILD_A) ?? null, "frame").find(
      (frame) => frame.props["key"] === "details",
    );
    expect(block?.props["maxH"]).toBeUndefined();
    expect(texts(opened)).toContain("Provider");
    const chevron = ofKind(cardOf(opened, CHILD_A) ?? null, "box").find(
      (box) => box.props["key"] === "details-rotate",
    );
    expect(chevron?.props["rotate"]).toBe(180);

    press();
    await mounted.task.flush();
    expect(mounted.task.pendingFrames()).toBe(0);
    const closed = mounted.render();
    const shut = ofKind(cardOf(closed, CHILD_A) ?? null, "frame").find(
      (frame) => frame.props["key"] === "details",
    );
    expect(shut?.props["h"]).toBe(0);
    expect(texts(closed)).not.toContain("Provider");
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
      (node) => node.props["key"] === "details-toggle",
    );
    expect(disclosure).toBeDefined();
    expect(disclosure?.props["keys"]).toEqual(["Enter", "Space"]);

    // SAFETY: the disclosure frame's declared Enter handler is the contract under test.
    const toggle = disclosure?.props["onKey"] as () => void;
    toggle();
    // The toggle's own frame starts from closed; the frame loop then carries it open.
    expect(texts(mounted.render())).not.toContain("Provider");
    await mounted.task.settle();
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
    expect(mounted.task.pendingDelaysOf(1)).toBe(1);

    mounted.host.connected.fire(false);
    const drawn = await draw(mounted);
    const mark = ofKind(cardOf(drawn, CHILD_A) ?? null, "box").find(
      (box) => box.props["key"] === "mark",
    );
    expect(mark?.props["label"]).toBe("Unknown");
    expect(mounted.task.pendingDelays()).toBe(0);
  });
});

describe("the panel's rolling figures", () => {
  it.each([
    { reducedMotion: false, rolls: true },
    { reducedMotion: true, rolls: false },
  ])("rolls a new token total (reduced motion: $reducedMotion)", async ({
    rolls,
    reducedMotion,
  }) => {
    const host = createStubHost({
      settings: { agentFleet: true, resourceMonitor: true },
      sessions: [storeSession({ id: ROOT }), storeSession({ id: CHILD_A, parentId: ROOT })],
      routed: ROOT,
      now: T0,
    });
    seedCatalogs(host);
    seedDetailsFamily(host);
    const mounted = mountPanel({ host, reducedMotion });
    running = mounted;
    await draw(mounted);
    host.emit("session.usage.updated", {
      sessionID: CHILD_A,
      cost: 0.42,
      tokens: { input: 900, output: 20, reasoning: 5, cache: { read: 1_000, write: 50 } },
    });
    await mounted.task.flush();
    const tree = mounted.render({ width: 560 });
    const reels = ofKind(tree, "col").filter((node) => node.props["key"] === "reel");
    expect(reels.length > 0).toBe(rolls);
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
    expect(ofKind(firstDrawn, "row").map((row) => row.props["label"])).not.toContain("~$3.00");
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
    expect(ofKind(secondDrawn, "row").map((row) => row.props["label"])).toContain("~$3.00");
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

describe("the rail while cards move", () => {
  const CHILD_B = "ses_child_b";
  const child = (id: string, busy: boolean): StubSession => {
    const values = { id, parentId: ROOT, agent: "fixer", busy };
    return storeSession(busy ? { ...values, status: "busy" } : values);
  };

  // The held rail is laid out for collapsed cards. With the root's card open it would start inside
  // that card and be painted across it; below an open child it would end too high.
  it.each([
    { open: undefined, held: true, name: "holds the rail while every card is collapsed" },
    { open: ROOT, held: false, name: "leaves each row its own rail while the root is open" },
    { open: CHILD_A, held: false, name: "leaves each row its own rail below an open card" },
  ])("$name", async ({ open, held }) => {
    const mounted = start(
      {
        sessions: [
          storeSession({ id: ROOT, agent: "build" }),
          child(CHILD_A, true),
          child(CHILD_B, true),
        ],
      },
      (host) => {
        seedFamily(
          host,
          finishedRoot(),
          [CHILD_A, CHILD_B].map((id, index) =>
            wireInfo({ id, parentID: ROOT, agent: "fixer", created: T0 + index }),
          ),
        );
        for (const id of [ROOT, CHILD_A, CHILD_B]) seedSession(host, id, []);
      },
    );
    await draw(mounted);
    if (open !== undefined) {
      const toggle = ofKind(cardOf(mounted.render(), open) ?? null, "frame").find(
        (node) => node.props["key"] === "details-toggle",
      );
      // SAFETY: the chevron declares this press handler, which takes no arguments.
      const press = toggle?.props["onPress"] as () => void;
      press();
      await mounted.task.settle();
    }
    mounted.render();

    // The first child finishes, so both rows change places.
    mounted.host.setSession(child(CHILD_A, false));
    mounted.host.change(CHILD_A);
    await mounted.task.settle();
    const drawn = mounted.render();

    const keys = ofKind(drawn, "canvas").map((node) => node.props["key"]);
    expect(keys.includes("wire-held-live")).toBe(held);
    expect(keys.includes(`wire-spine-top-line-${CHILD_B}`)).toBe(!held);
  });
});
