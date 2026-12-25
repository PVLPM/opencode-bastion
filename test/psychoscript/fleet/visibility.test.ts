import { afterEach, describe, expect, it } from "vitest";

import { createStubHost } from "../stub-host";
import {
  T0,
  mountPanel,
  seedCatalogs,
  seedSession,
  storeSession,
  wireInfo,
  wirePage,
  type MountedPanel,
} from "./panel-harness";

// Carry-over 4: a hidden window still receives its live events one by one, but the view must not
// rebuild while hidden — and must rebuild exactly once when the window shows again. The panel's
// memo build count is the rebuild measure: `changed` firings move the data version, and only the
// visibility latch decides whether the memo's version moves with it.

const ROOT = "ses_root";
const CHILD = "ses_child";

let running: MountedPanel | undefined;

afterEach(() => {
  running?.dispose();
  running = undefined;
});

describe("the panel while its window is hidden", () => {
  it("rebuilds nothing for live changes while hidden, and once on show", async () => {
    const host = createStubHost({
      settings: { agentFleet: true, resourceMonitor: true },
      sessions: [
        storeSession({ id: ROOT, agent: "build" }),
        storeSession({ id: CHILD, parentId: ROOT, agent: "fixer", busy: true, status: "busy" }),
      ],
      routed: ROOT,
      now: T0,
    });
    seedCatalogs(host);
    host.answer(`/api/session/${ROOT}`, {
      data: wireInfo({ id: ROOT, agent: "build", created: T0 }),
    });
    host.answer(
      `/api/session?parentID=${ROOT}&limit=200`,
      wirePage([wireInfo({ id: CHILD, parentID: ROOT, agent: "fixer", created: T0 })]),
    );
    host.answer(`/api/session?parentID=${CHILD}&limit=200`, wirePage([]));
    seedSession(host, ROOT, []);
    seedSession(host, CHILD, []);

    const mounted = mountPanel({ host });
    running = mounted;

    mounted.render();
    await mounted.task.settle();
    mounted.render();
    const baseline = mounted.panelBuilds();
    const baselineNodes = mounted.ui.nodeBuilds();
    const baselineReads = host.resourceReads().length;
    expect(baseline).toBeGreaterThan(0);

    // The window hides: the clock stops with it.
    host.show(false);
    expect(mounted.task.pendingDelays()).toBe(0);

    // Live deliveries keep arriving, one change at a time, as a streaming turn sends them. Each
    // announced request makes any out-of-memo model build observable as fresh inbox reads.
    for (let index = 0; index < 3; index += 1) {
      host.setSession({
        ...storeSession({ id: CHILD, parentId: ROOT, agent: "fixer", busy: true, status: "busy" }),
        messagesVersion: index + 2,
      });
      host.change(CHILD);
      host.emit("permission.asked", { sessionID: CHILD });
      await mounted.task.settle();
      mounted.render();
    }
    expect(mounted.panelBuilds()).toBe(baseline);
    expect(mounted.ui.nodeBuilds()).toBe(baselineNodes);
    expect(host.resourceReads().length).toBe(baselineReads);

    // Showing the window again rebuilds exactly once, however many changes arrived while hidden.
    host.show(true);
    mounted.render();
    expect(mounted.panelBuilds()).toBe(baseline + 1);
    const shownNodes = mounted.ui.nodeBuilds();
    const shownReads = host.resourceReads().length;
    expect(shownNodes).toBeGreaterThan(baselineNodes);
    expect(shownReads).toBeGreaterThan(baselineReads);
    mounted.render();
    expect(mounted.panelBuilds()).toBe(baseline + 1);
    expect(mounted.ui.nodeBuilds()).toBe(shownNodes);
    expect(host.resourceReads().length).toBe(shownReads);
  });
});
