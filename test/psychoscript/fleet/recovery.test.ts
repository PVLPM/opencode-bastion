import { afterEach, describe, expect, it } from "vitest";

import { createStubHost, type StubHost } from "../stub-host";
import {
  T0,
  mountPanel,
  ofKind,
  seedCatalogs,
  seedSession,
  storeSession,
  texts,
  wireInfo,
  wirePage,
  wireAssistant,
  wireUser,
  type MountedPanel,
} from "./panel-harness";

// The panel's own boundaries: a frame that throws costs the region it drew in, never the
// host's whole plugin half, and the retry comes back by itself with a bounded back-off.

const ROOT = "ses_root";
const CHILD = "ses_child";
const OTHER = "ses_other";

let running: MountedPanel | undefined;

afterEach(() => {
  running?.dispose();
  running = undefined;
});

/**
 * Root plus two children with the catalogs the family read asks for. `busy` answers the running
 * child's flag, so a test can make one read of the family throw.
 */
function host(busy: () => boolean = () => true): StubHost {
  const child = storeSession({ id: CHILD, parentId: ROOT, agent: "fixer", status: "busy" });
  Object.defineProperty(child, "busy", { get: busy });
  const created = createStubHost({
    settings: { agentFleet: true, resourceMonitor: true },
    sessions: [
      storeSession({ id: ROOT, agent: "build" }),
      child,
      storeSession({ id: OTHER, parentId: ROOT, agent: "fixer" }),
    ],
    routed: ROOT,
    now: T0,
  });
  seedCatalogs(created);
  created.answer(`/api/session/${ROOT}`, { data: wireInfo({ id: ROOT, agent: "build" }) });
  created.answer(
    `/api/session?parentID=${ROOT}&limit=200`,
    wirePage([
      wireInfo({ id: CHILD, parentID: ROOT, agent: "fixer", created: T0 }),
      wireInfo({ id: OTHER, parentID: ROOT, agent: "fixer", created: T0 + 1 }),
    ]),
  );
  for (const id of [CHILD, OTHER]) {
    created.answer(`/api/session?parentID=${id}&limit=200`, wirePage([]));
    seedSession(
      created,
      id,
      id === CHILD
        ? [wireAssistant("msg_child_a", T0 + 1, undefined), wireUser("msg_child", "Work", T0)]
        : [],
    );
  }
  seedSession(created, ROOT, []);
  return created;
}

/**
 * A panel whose first build of `fail` throws, as the host does when a version or a node passes a
 * limit, and whose later frames draw normally.
 */
function start(fail: string): MountedPanel {
  const mounted = mountPanel({ host: host(), failMemoOnce: [fail] });
  running = mounted;
  return mounted;
}

describe("the fleet panel's recovery boundary", () => {
  it("keeps the cards when Lanes fails, logs once, and redraws it after the back-off", async () => {
    const mounted = start("lanes-track");
    mounted.render({ width: 560 });
    await mounted.task.settle();
    const failed = mounted.render({ width: 560 });
    // The panel itself drew: its header and the card list are there, only Lanes is missing.
    expect(texts(failed)).toContain("3 agents");
    expect(texts(failed)).toContain("Finished");
    expect(mounted.ui.tree().length).toBeGreaterThan(0);
    expect(mounted.host.errors()).toHaveLength(1);
    // One second later the retry runs; the next frame draws the lanes again.
    mounted.task.runDelays(1);
    const recovered = mounted.render({ width: 560 });
    expect(texts(recovered)).toContain("3 agents");
    expect(ofKind(recovered, "canvas").length).toBeGreaterThan(0);
    expect(mounted.host.errors()).toHaveLength(1);
  });

  it("shows a quiet placeholder instead of dying, and comes back after the back-off", async () => {
    const mounted = start("fleet-panel");
    mounted.render({ width: 560 });
    await mounted.task.settle();
    const failed = mounted.render({ width: 560 });
    expect(texts(failed)).toEqual(["Agent Fleet could not draw this frame. Retrying…"]);
    expect(mounted.host.errors()).toHaveLength(1);
    // No user action: the scheduled retry fires the redraw, and the next frame draws again.
    mounted.task.runDelays(1);
    const recovered = mounted.render({ width: 560 });
    expect(texts(recovered)).toContain("3 agents");
    expect(mounted.host.errors()).toHaveLength(1);
  });

  it("reads the family again on the retry when the read itself failed", async () => {
    let failing = false;
    const mounted = mountPanel({
      host: host(() => {
        if (failing) throw new Error("read failed");
        return true;
      }),
    });
    running = mounted;
    mounted.render({ width: 560 });
    await mounted.task.settle();
    failing = true;
    const failed = mounted.render({ width: 560 });
    expect(texts(failed)).toEqual(["Agent Fleet could not draw this frame. Retrying…"]);
    failing = false;
    mounted.task.runDelays(1);
    expect(texts(mounted.render({ width: 560 }))).toContain("3 agents");
  });
});
