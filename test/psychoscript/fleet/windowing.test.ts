import { afterEach, describe, expect, it } from "vitest";

import { createStubHost, type StubHost } from "../stub-host";
import {
  T0,
  fleetModule,
  mountPanel,
  ofKind,
  recordingUi,
  seedCatalogs,
  seedSession,
  storeSession,
  texts,
  wireInfo,
  wirePage,
  wireUser,
  type MountedPanel,
} from "./panel-harness";

// The Agent Fleet panel with a family far larger than its window: the card list is a virtual
// list, so it builds the rows in view and nothing else, and a row whose own version did not move
// keeps its node.

const ROOT = "ses_root";
const CHILDREN = Array.from({ length: 70 }, (_, index) => `ses_child_${index}`);
/** The children the mounted panel is seeded with: enough rows for one to be off screen. */
const SHOWN = CHILDREN.slice(0, 6);

let running: MountedPanel | undefined;

afterEach(() => {
  running?.dispose();
  running = undefined;
});

/** The row list the panel would make of a family: root, active, the group, finished. */
function rowsOf(
  family: Readonly<{
    root: Readonly<{ sessionID: string }>;
    active: ReadonlyArray<Readonly<{ sessionID: string }>>;
    inactive: ReadonlyArray<Readonly<{ sessionID: string }>>;
  }>,
  versions: ReadonlyMap<string, string> = new Map(),
) {
  return fleetModule.cardRows(family, {
    versions,
    beams: [],
    beamProgress: () => undefined,
    beamOpacity: () => undefined,
    detailsOpen: () => false,
    detailsProgress: () => 0,
    detailsRotate: () => 0,
    rowVersion: () => "0.00:1.000:1.000",
    markPhase: 0,
    openable: () => true,
    reducedMotion: false,
  }).items;
}

describe("the card row list", () => {
  it.each([
    { details: "open", open: true, progress: 1, expanded: true },
    { details: "closing", open: false, progress: 0.4, expanded: true },
    { details: "closed", open: false, progress: 0, expanded: false },
  ])("counts $details details as expanded: $expanded", ({ open, progress, expanded }) => {
    const rows = fleetModule.cardRows(
      { root: { sessionID: ROOT }, active: [{ sessionID: "ses_live" }], inactive: [] },
      {
        versions: new Map(),
        beams: [],
        beamProgress: () => undefined,
        beamOpacity: () => undefined,
        detailsOpen: () => open,
        detailsProgress: () => progress,
        detailsRotate: () => 0,
        rowVersion: () => "",
        markPhase: 0,
        openable: () => true,
        reducedMotion: false,
      },
    );
    expect(rows.expanded).toBe(expanded);
  });

  it("lists the root, the active children, the finished group and the finished children", () => {
    const rows = rowsOf({
      root: { sessionID: ROOT },
      active: [{ sessionID: "ses_live" }],
      inactive: CHILDREN.map((id) => ({ sessionID: id })),
    });
    expect(rows).toHaveLength(1 + 1 + 1 + CHILDREN.length);
    expect(rows[0]?.key).toBe("root");
    expect(rows[1]?.key).toBe("ses_live");
    expect(rows[2]?.key).toBe("finished");
    expect(rows[2]?.group).toBe(true);
    expect(rows[3]?.key).toBe(CHILDREN[0]);
    expect(rows[rows.length - 1]?.key).toBe(CHILDREN[CHILDREN.length - 1]);
  });

  it("moves the root's row version when the first subagent arrives", () => {
    const alone = rowsOf({ root: { sessionID: ROOT }, active: [], inactive: [] });
    const running = rowsOf({
      root: { sessionID: ROOT },
      active: [{ sessionID: "ses_live" }],
      inactive: [],
    });
    const finished = rowsOf({
      root: { sessionID: ROOT },
      active: [],
      inactive: [{ sessionID: "ses_done" }],
    });
    expect(running[0]?.version).not.toBe(alone[0]?.version);
    // A finished-only subagent still counts: the dot stays once anything delegated.
    expect(finished[0]?.version).not.toBe(alone[0]?.version);
  });

  it("moves only the changed card's row version in a seventy-member family", () => {
    const family = {
      root: { sessionID: ROOT },
      active: [{ sessionID: "ses_live" }],
      inactive: CHILDREN.map((id) => ({ sessionID: id })),
    };
    const versions = new Map(CHILDREN.map((id) => [id, "same"]));
    const before = rowsOf(family, versions);
    versions.set(CHILDREN[3] ?? "", "changed");
    const after = rowsOf(family, versions);
    expect(after).toHaveLength(before.length);
    const moved = after.filter((row, index) => row.version !== before[index]?.version);
    expect(moved.map((row) => row.key)).toEqual([CHILDREN[3]]);
  });
});

describe("the virtual list's window", () => {
  it("builds only the rows in view, again only the rows whose version changed", () => {
    const recorded = recordingUi();
    const ids = Array.from({ length: 70 }, (_, index) => `row_${index}`);
    const versions = ids.map((id) => `${id}:1`);
    const list = (
      scrollToIndex?: number,
      onVisibleRows?: (event: { first: number; last: number }) => void,
    ) => {
      /** The virtual list's props, as the panel hands them over. */
      const props = {
        count: ids.length,
        estimatedRowHeight: 73,
        version: "family",
        rowVersions: versions,
        rowKey: (index: number) => ids[index] ?? String(index),
        renderRow: (index: number) => recorded.ui.text(ids[index] ?? "", {}, {}),
      };
      if (scrollToIndex !== undefined) {
        Object.assign(props, { scrollToIndex });
      }
      if (onVisibleRows !== undefined) {
        Object.assign(props, { onVisibleRows });
      }
      return recorded.ui.virtualList(props);
    };
    const drawn = list();
    expect(drawn.children.length).toBeGreaterThan(0);
    expect(drawn.children.length).toBeLessThan(ids.length);
    expect(recorded.rowBuilds("row_1")).toBe(1);
    // A row that never entered the window was never built.
    expect(recorded.rowBuilds("row_69")).toBe(0);

    versions[1] = "row_1:2";
    list();
    expect(recorded.rowBuilds("row_1")).toBe(2);
    expect(recorded.rowBuilds("row_2")).toBe(1);

    // Scrolling to a far row moves the window there and reports it as visible.
    const seen: Array<{ first: number; last: number }> = [];
    const scrolled = list(61, (event) => seen.push(event));
    expect(scrolled.children.length).toBeGreaterThan(0);
    expect(seen[seen.length - 1]?.first).toBe(61);
    expect(recorded.rowBuilds("row_61")).toBe(1);
  });
});

describe("the settled panel", () => {
  it("does not rebuild a finished family when the clock moves", async () => {
    const mounted = start();
    mounted.render({ width: 560 });
    await mounted.task.settle();
    mounted.render({ width: 560 });
    const builds = mounted.panelBuilds();
    // Every member is finished, so the panel's own clock is off; the host's clock moving must
    // not reach the panel either.
    mounted.host.setNow(T0 + 60_000);
    mounted.render({ width: 560 });
    expect(mounted.panelBuilds()).toBe(builds);
  });

  it("takes the clock again when a live change arrives after a quiet spell", async () => {
    const child = SHOWN[0];
    if (child === undefined) throw new Error("the fixture has no child");
    const mounted = start({ startedAt: T0 });
    mounted.render({ width: 560 });
    await mounted.task.settle();
    mounted.render({ width: 560 });
    // Ten quiet minutes: the host's clock moves while nothing draws.
    mounted.host.setNow(T0 + 10 * 60_000);
    // The child starts running, reported before any clock beat.
    mounted.host.setSession(
      storeSession({ id: child, parentId: ROOT, agent: "fixer", busy: true, status: "busy" }),
    );
    mounted.host.change(child);
    await mounted.task.settle();
    const tree = mounted.render({ width: 560 });
    // The first frame after the change reads the current time: the child started at T0.
    expect(texts(tree)).toContain("10m 00s");
  });
});

/**
 * The root's own record, its children's list and each child's empty list, as the server answers.
 * `waiting` names the one child with a pending permission; it is created last so it sorts last.
 * `startedAt` gives every child one user turn at that instant, so a live card has an elapsed time.
 */
function seedFamily(host: StubHost, waiting: string | undefined, startedAt?: number): void {
  host.answer(`/api/session/${ROOT}`, { data: wireInfo({ id: ROOT, agent: "build" }) });
  host.answer(
    `/api/session?parentID=${ROOT}&limit=200`,
    wirePage(
      SHOWN.map((id) =>
        wireInfo({ id, parentID: ROOT, agent: "fixer", created: id === waiting ? T0 + 1_000 : T0 }),
      ),
    ),
  );
  for (const id of SHOWN) {
    host.answer(`/api/session?parentID=${id}&limit=200`, wirePage([]));
    seedSession(
      host,
      id,
      startedAt === undefined ? [] : [wireUser(`msg_${id}`, "Work", startedAt)],
      id === waiting ? { permissions: [{ id: `per_${id}`, sessionID: id }] } : undefined,
    );
  }
  seedSession(host, ROOT, []);
}

/**
 * A six-child family mounted on the stub host: eight rows, one more than the default window
 * shows. `busy` and `waiting` name the live children; `rowWindow` narrows the stub's list.
 */
function start(
  options: Readonly<{
    busy?: string;
    waiting?: string;
    rowWindow?: number;
    startedAt?: number;
  }> = {},
) {
  /** One stored session, busy when it is the live or waiting child. */
  const stored = (id: string) => {
    const live = id === options.busy || id === options.waiting;
    const values = { id, parentId: ROOT, agent: "fixer", busy: live };
    return storeSession(live ? { ...values, status: "busy" } : values);
  };
  const sessions = [storeSession({ id: ROOT, agent: "build" }), ...SHOWN.map(stored)];
  const host = createStubHost({
    settings: { agentFleet: true, resourceMonitor: true },
    sessions,
    routed: ROOT,
    now: T0,
  });
  seedCatalogs(host);
  seedFamily(host, options.waiting, options.startedAt);
  const mounted = mountPanel(
    options.rowWindow === undefined ? { host } : { host, rowWindow: options.rowWindow },
  );
  running = mounted;
  return mounted;
}

describe("the panel's card window", () => {
  it("builds only the rows in view", async () => {
    const mounted = start();
    mounted.render({ width: 560 });
    await mounted.task.settle();
    const tree = mounted.render({ width: 560 });
    const list = ofKind(tree, "virtualList")[0];
    expect(list).toBeDefined();
    // Root, the finished group and five children: eight rows, and the window shows seven.
    expect(list?.children.length).toBe(7);
    expect(mounted.ui.rowBuilds(SHOWN[5] ?? "")).toBe(0);
  });

  it("scrolls an off-screen waiting row into view before focusing it", async () => {
    const waiting = SHOWN[5];
    const runningChild = SHOWN[0];
    if (waiting === undefined || runningChild === undefined) {
      throw new Error("the fixture has no waiting child");
    }
    // Two rows of window: the root and the running child fill it, so the waiting card is below.
    const mounted = start({ busy: runningChild, waiting, rowWindow: 73 });
    mounted.render({ width: 560 });
    await mounted.task.settle();
    const first = mounted.render({ width: 560 });
    expect(mounted.ui.rowBuilds(waiting)).toBe(0);
    const button = ofKind(first, "frame").find((node) => node.props["key"] === "waiting");
    expect(button).toBeDefined();
    // SAFETY: the button declares this press handler, which takes no arguments.
    const press = button?.props["onPress"] as () => void;
    press();
    const tree = mounted.render({ width: 560 });
    expect(ofKind(tree, "virtualList")[0]?.props["scrollToIndex"]).toBe(2);
    // The row was built when the window moved to it, and the focus followed it.
    expect(mounted.ui.rowBuilds(waiting)).toBe(1);
    expect(mounted.host.focusedKeys()).toContain(`card-row-${waiting}`);
  });
});
