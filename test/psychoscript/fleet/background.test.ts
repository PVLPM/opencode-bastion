import { afterEach, describe, expect, it } from "vitest";

import { createStubHost, type Json } from "../stub-host";
import {
  cardOf,
  mountPanel,
  type MountedPanel,
  seedCatalogs,
  seedSession,
  storeSession,
  T0,
  texts,
  wireAssistant,
  wireInfo,
  wirePage,
  wireUser,
} from "./panel-harness";

const ROOT = "ses_root";
const CHILD = "ses_child";
const JOBS = `/api/experimental/job?sessionID=${ROOT}&descendants=true&status=running`;

/** A root and one child whose turns both ended 4s in, with the child's shell still running. */
async function mountEnded(jobs: Json): Promise<MountedPanel> {
  const host = createStubHost({
    settings: { agentFleet: true, resourceMonitor: false },
    sessions: [
      storeSession({ id: ROOT, agent: "build" }),
      storeSession({ id: CHILD, parentId: ROOT, agent: "fixer" }),
    ],
    routed: ROOT,
  });
  const idle = T0 + 4_000;
  const child = wireInfo({ id: CHILD, parentID: ROOT, idle });
  host.answer(`/api/session/${ROOT}`, { data: wireInfo({ id: ROOT, idle }) });
  host.answer(`/api/session?parentID=${ROOT}&limit=200`, wirePage([child]));
  host.answer(`/api/session?parentID=${CHILD}&limit=200`, wirePage([]));
  seedCatalogs(host);
  for (const id of [ROOT, CHILD]) {
    seedSession(host, id, [
      { id: `idle-${id}`, type: "idle", outcome: "succeeded", time: { created: T0 + 4_000 } },
      wireAssistant(`asst-${id}`, T0 + 1_000, T0 + 3_000),
      wireUser(`user-${id}`, "Start the dev server", T0),
    ]);
  }
  host.answer(JOBS, jobs);
  const mounted = mountPanel({ host });
  await mounted.task.settle();
  mounted.render();
  await mounted.task.settle();
  return mounted;
}

const shell: Json = {
  data: [
    {
      id: "job-1",
      kind: "shell",
      status: "running",
      sessionID: CHILD,
      command: "pnpm dev --secret",
      title: "secret title",
    },
  ],
};

describe("a background shell after the turn ended", () => {
  let mounted: MountedPanel | undefined;
  afterEach(() => mounted?.dispose());

  it("shows the card running among the active ones, without a clock", async () => {
    mounted = await mountEnded(shell);
    const tree = mounted.render();
    const words = texts(tree);

    expect(words).toContain("1 running");
    expect(words).toContain("Background shell");
    expect(words).not.toContain("Finished");
    expect(words.join(" ")).not.toContain("secret");
    expect(texts(cardOf(tree, CHILD) ?? null)).toContain("Background shell");
    expect(mounted.task.pendingDelaysOf(1)).toBe(0);
  });

  it("is finished again once the job event says so", async () => {
    mounted = await mountEnded(shell);
    mounted.host.answer(JOBS, { data: [] });
    mounted.host.emit("experimental.job.updated", {
      info: { id: "job-1", kind: "shell", status: "completed", sessionID: CHILD },
    });
    await mounted.task.settle();

    const words = texts(mounted.render());
    expect(words).toContain("Finished");
    expect(words).not.toContain("Background shell");
  });

  it("draws the pill running while the panel never rendered", async () => {
    mounted = await mountEnded(shell);
    const shown = mounted.pill.show({ sessionId: ROOT });
    expect(shown?.label).toBe("2 agents · 1 running");
  });
});
