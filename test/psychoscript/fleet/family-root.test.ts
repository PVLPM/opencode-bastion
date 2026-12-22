import { afterEach, describe, expect, it } from "vitest";

import { createStubHost, type StubHost, type StubSession } from "../stub-host";
import {
  T0,
  cardOf,
  mountPanel,
  seedCatalogs,
  seedSession,
  storeSession,
  wireInfo,
  wirePage,
  type MountedPanel,
} from "./panel-harness";

// The routed family's root through the real mount: the panel, the composer pill and the live layer
// share the adapter's one resolved root. The stub host answers `Sessions.Get` only for what the
// window has loaded (the routed session and opened tabs), as the real host does, so a routed child
// whose parent is no longer loaded is exactly the case this file pins.

const ROOT = "ses_root";
const CHILD_A = "ses_child_a";
const CHILD_B = "ses_child_b";
const CHILD_C = "ses_child_c";
const CHILD_D = "ses_child_d";
const OTHER = "ses_other";
const OTHER_CHILD = "ses_other_child";
const CHILDREN = [CHILD_A, CHILD_B, CHILD_C, CHILD_D];

let running: MountedPanel | undefined;

afterEach(() => {
  running?.dispose();
  running = undefined;
});

function session(id: string, parentId: string | undefined): StubSession {
  return parentId === undefined
    ? storeSession({ id, agent: "build" })
    : storeSession({ id, parentId, agent: "fixer" });
}

/** One family's records and transcripts: the root, its four children, and nothing below them. */
function seedFamily(host: StubHost, root: string, children: ReadonlyArray<string>): void {
  host.answer(`/api/session/${root}`, {
    data: wireInfo({ id: root, title: "Root", agent: "build" }),
  });
  host.answer(
    `/api/session?parentID=${root}&limit=200`,
    wirePage(children.map((id) => wireInfo({ id, parentID: root, agent: "fixer" }))),
  );
  for (const id of children) host.answer(`/api/session?parentID=${id}&limit=200`, wirePage([]));
  for (const id of [root, ...children]) {
    seedSession(host, id, []);
    // The inbox version a member the store no longer loads reads from its own newest page.
    host.answer(`/api/session/${id}/message?limit=1&order=desc`, wirePage([]));
  }
}

interface MountOptions {
  readonly sessions: ReadonlyArray<StubSession>;
  readonly routed?: string;
  readonly loadedOnly?: boolean;
}

/** The real fleet module on a stub host whose `Get` only answers what the window has loaded. */
function mount(options: MountOptions): MountedPanel {
  const host = createStubHost({
    settings: { agentFleet: true, resourceMonitor: true },
    sessions: options.sessions,
    routed: options.routed ?? ROOT,
    loadedOnly: options.loadedOnly ?? true,
    now: T0,
  });
  seedCatalogs(host);
  seedFamily(host, ROOT, CHILDREN);
  const mounted = mountPanel({ host });
  running = mounted;
  return mounted;
}

async function draw(mounted: MountedPanel) {
  mounted.render();
  await mounted.task.settle();
  return mounted.render();
}

function cardCount(node: ReturnType<MountedPanel["render"]>): number {
  return [...CHILDREN, ROOT].filter((id) => cardOf(node, id) !== undefined).length;
}

function transcriptRequests(host: StubHost, ids: ReadonlyArray<string>): ReadonlyArray<string> {
  return host
    .requests()
    .filter((path) => ids.some((id) => path === `/api/session/${id}/message?limit=50&order=desc`));
}

describe("the routed family's root", () => {
  it("keeps the held family when a child opens, and returns to the root without re-paging", async () => {
    const sessions = [session(ROOT, undefined), ...CHILDREN.map((id) => session(id, ROOT))];
    const mounted = mount({ sessions });
    const first = await draw(mounted);

    expect(cardCount(first)).toBe(5);
    expect(mounted.pill.show({ sessionId: ROOT })?.label).toBe("5 agents");
    const asked = transcriptRequests(mounted.host, [ROOT, ...CHILDREN]);
    const rootEntry = mounted.host.store(`fleet.history.v1.local|${ROOT}`).Version();
    const childEntry = mounted.host.store(`fleet.history.v1.local|${CHILD_A}`).Version();

    // The card opens the child: only the current id moves, though the store no longer loads the
    // parent. The held family already knows its members.
    mounted.host.routeTo(CHILD_A);
    const child = await draw(mounted);
    expect(cardCount(child)).toBe(5);
    expect(mounted.pill.show({ sessionId: CHILD_A })?.label).toBe("5 agents");
    expect(transcriptRequests(mounted.host, [ROOT, ...CHILDREN])).toEqual(asked);
    expect(mounted.host.store(`fleet.history.v1.local|${ROOT}`).Version()).toBe(rootEntry);
    expect(mounted.host.store(`fleet.history.v1.local|${CHILD_A}`).Version()).toBe(childEntry);

    // Back to the root: the same family, the same held entries.
    mounted.host.routeTo(ROOT);
    const back = await draw(mounted);
    expect(cardCount(back)).toBe(5);
    expect(mounted.pill.show({ sessionId: ROOT })?.label).toBe("5 agents");
    expect(transcriptRequests(mounted.host, [ROOT, ...CHILDREN])).toEqual(asked);
    expect(mounted.host.store(`fleet.history.v1.local|${ROOT}`).Version()).toBe(rootEntry);
    expect(mounted.host.store(`fleet.history.v1.local|${CHILD_A}`).Version()).toBe(childEntry);
  });

  it("keeps the family when a child opens before the family's own read has answered", async () => {
    const mounted = mount({
      sessions: [session(ROOT, undefined), ...CHILDREN.map((id) => session(id, ROOT))],
      loadedOnly: false,
    });
    const reads = () =>
      mounted.host.requests().filter((path) => path === `/api/session?parentID=${ROOT}&limit=200`);

    mounted.render();
    mounted.host.routeTo(CHILD_A);
    expect(cardCount(await draw(mounted))).toBe(5);
    expect(reads()).toHaveLength(1);
  });

  it("resolves a cold start on a child from the server before showing any family", async () => {
    const sessions = [session(ROOT, undefined), ...CHILDREN.map((id) => session(id, ROOT))];
    const mounted = mount({ sessions, routed: CHILD_A });
    mounted.host.holdNextRequest(`/api/session/${ROOT}`);
    mounted.render();
    await mounted.task.flush();

    // The store could not walk past the child, so the get route is naming the parent. Until it
    // answers, the child is not offered as a family of one.
    expect(mounted.host.requests()).toContain(`/api/session/${ROOT}`);
    expect(cardOf(mounted.render(), CHILD_A)).toBeUndefined();
    expect(mounted.pill.show({ sessionId: CHILD_A })).toBeUndefined();

    mounted.host.answerRequest();
    await mounted.task.settle();
    const drawn = mounted.render();
    expect(cardCount(drawn)).toBe(5);
    expect(mounted.pill.show({ sessionId: CHILD_A })?.label).toBe("5 agents");
  });

  it("resolves a cold start on a grandchild up the whole chain", async () => {
    const GRANDCHILD = "ses_grandchild";
    const sessions = [
      session(ROOT, undefined),
      ...CHILDREN.map((id) => session(id, ROOT)),
      session(GRANDCHILD, CHILD_A),
    ];
    const mounted = mount({ sessions, routed: GRANDCHILD });
    // The chain above the routed session answers one session at a time.
    mounted.host.answer(`/api/session/${CHILD_A}`, {
      data: wireInfo({ id: CHILD_A, parentID: ROOT }),
    });
    mounted.host.answer(`/api/session/${GRANDCHILD}/message?limit=50&order=desc`, wirePage([]));
    const drawn = await draw(mounted);

    expect(mounted.host.requests()).toContain(`/api/session/${CHILD_A}`);
    expect(mounted.host.requests()).toContain(`/api/session/${ROOT}`);
    expect(cardCount(drawn)).toBe(5);
    expect(mounted.pill.show({ sessionId: GRANDCHILD })?.label).toBe("5 agents");
  });

  it("falls back to the furthest known ancestor when the parent read fails", async () => {
    const sessions = [session(ROOT, undefined), ...CHILDREN.map((id) => session(id, ROOT))];
    const mounted = mount({ sessions, routed: CHILD_A });
    // The child itself is loaded, so the fallback family can be read once the parent is refused.
    mounted.host.answer(`/api/session/${CHILD_A}`, {
      data: wireInfo({ id: CHILD_A, parentID: ROOT }),
    });
    mounted.host.refuse(`/api/session/${ROOT}`);
    const drawn = await draw(mounted);

    // It asked, was refused, and kept the child as the truthful furthest ancestor: the pill
    // names that family of one, neutral because nothing is known about its state.
    expect(mounted.host.requests()).toContain(`/api/session/${ROOT}`);
    expect(cardOf(drawn, CHILD_A)).toBeDefined();
    expect(cardOf(drawn, ROOT)).toBeUndefined();
    expect(mounted.pill.show({ sessionId: CHILD_A })?.label).toBe("1 agent");
  });

  it("drops the answer of a parent read the route overtook", async () => {
    const sessions = [
      session(ROOT, undefined),
      ...CHILDREN.map((id) => session(id, ROOT)),
      session(OTHER, undefined),
      session(OTHER_CHILD, OTHER),
    ];
    const mounted = mount({ sessions, routed: CHILD_A });
    mounted.host.answer(`/api/session?parentID=${OTHER}&limit=200`, {
      data: [wireInfo({ id: OTHER_CHILD, parentID: OTHER })],
      cursor: { previous: null, next: null },
    });
    mounted.host.answer(`/api/session/${OTHER}`, { data: wireInfo({ id: OTHER }) });
    mounted.host.answer(`/api/session?parentID=${OTHER_CHILD}&limit=200`, wirePage([]));
    seedSession(mounted.host, OTHER, []);
    seedSession(mounted.host, OTHER_CHILD, []);

    mounted.host.holdNextRequest(`/api/session/${ROOT}`);
    mounted.render();
    await mounted.task.flush();
    expect(mounted.host.requests()).toContain(`/api/session/${ROOT}`);

    // Another route wins while the parent read is parked; its late answer must not root the panel.
    mounted.host.routeTo(OTHER);
    await mounted.task.flush();
    mounted.host.answerRequest();
    await mounted.task.settle();
    const drawn = mounted.render();

    expect(cardOf(drawn, ROOT)).toBeUndefined();
    expect(cardOf(drawn, OTHER)).toBeDefined();
    expect(mounted.pill.show({ sessionId: OTHER })?.label).toBe("2 agents");
  });
});
