import type { Plugin } from "@opencode/plugin/tui";
import { createRoot } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createLineRefresh } from "../../../../src/modules/agent-fleet/data/line-refresh";
import type { FirstUserMessages } from "../../../../src/modules/agent-fleet/tui/first-user";
import {
  createUsageHistory,
  type UsageHistory,
} from "../../../../src/modules/agent-fleet/tui/usage-history";
import {
  createTuiFleetSource,
  type TuiFleetData,
} from "../../../../src/modules/agent-fleet/tui/source";
import { createFakeHost } from "../data/fake-host";
import {
  makeAgent,
  makeAssistant,
  makeIdle,
  makeModel,
  makeProvider,
  makeSession,
  makeTokens,
  makeUser,
} from "../fixtures";

const settle = async (): Promise<void> => {
  for (let tick = 0; tick < 5; tick += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
};

function loadedFirstUsers(fake: ReturnType<typeof createFakeHost>): FirstUserMessages {
  const first = (sessionID: string) =>
    fake.data.session.message.list(sessionID).find((message) => message.type === "user")?.id;
  return {
    get: first,
    waiting: () => false,
    resolve: (sessionID) => Promise.resolve(first(sessionID)),
  };
}

function mount(
  fake: ReturnType<typeof createFakeHost>,
  routed = "ses-root",
  firstUser = loadedFirstUsers(fake),
  usageHistory: UsageHistory = createUsageHistory(
    async () => ({ data: [], cursor: {} }),
    () => undefined,
  ),
) {
  return createRoot((dispose) => ({
    ...createTuiFleetSource(fake.data, () => routed, {
      lineRefresh: createLineRefresh((input) => fake.client.session.diff(input)),
      firstUser,
      usageHistory,
      fetchPrices: () => fake.host.fetchPrices(),
      log: () => undefined,
    }),
    dispose,
  }));
}

type DataCompatible = Plugin.Context["data"] extends TuiFleetData ? true : false;
const dataCompatible: DataCompatible = true;

afterEach(() => vi.useRealTimers());

describe("createTuiFleetSource", () => {
  it("accepts the host's TUI data slice without a cast", () => {
    expect(dataCompatible).toBe(true);
  });

  it("derives the routed family's fleet and lanes from the TUI store", async () => {
    const fake = createFakeHost({
      routed: "ses-root",
      agents: [makeAgent({ id: "orchestrator", name: "orchestrator" })],
      sessions: [
        {
          info: makeSession({ id: "ses-root", agent: "orchestrator" }),
          messages: [makeUser(10), makeAssistant({ created: 20, completed: 30 })],
        },
        {
          info: makeSession({ id: "ses-child", parentID: "ses-root", agent: "orchestrator" }),
          messages: [makeUser(40), makeAssistant({ created: 50 })],
        },
      ],
    });
    fake.setStatus("ses-child", "running");
    const source = mount(fake);
    try {
      await settle();
      expect(source.fleet()?.root.agent).toBe("Orchestrator");
      expect(source.fleet()?.active.map((agent) => agent.sessionID)).toStrictEqual(["ses-child"]);
      expect(source.lanes()?.lanes.map((lane) => lane.sessionID)).toStrictEqual([
        "ses-root",
        "ses-child",
      ]);
    } finally {
      source.dispose();
    }
  });

  it("keeps a root running while its background subagent does", async () => {
    const fake = createFakeHost({
      routed: "ses-root",
      sessions: [
        {
          info: makeSession({ id: "ses-root", created: 5, idle: 30 }),
          messages: [
            makeAssistant({ created: 20, completed: 29 }),
            makeIdle("succeeded", undefined, 30),
          ],
        },
        { info: makeSession({ id: "ses-child", parentID: "ses-root" }) },
      ],
    });
    fake.setStatus("ses-child", "running");
    fake.setJobs([{ id: "job-1", kind: "subagent", status: "running", sessionID: "ses-root" }]);
    const source = mount(fake);
    try {
      await settle();
      expect(source.fleet()?.root).toMatchObject({
        status: "running",
        background: true,
        activity: "Background subagent",
        endedAt: 30,
      });

      fake.setJobs([]);
      expect(source.fleet()?.root).toMatchObject({ status: "done", background: false });
    } finally {
      source.dispose();
    }
  });

  it("claims no family cost before the root sync resolves", async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fake = createFakeHost({
      routed: "ses-root",
      sessionGate: gate,
      sessions: [
        {
          info: makeSession({ id: "ses-root", agent: "orchestrator", cost: 1.5 }),
          messages: [makeUser(10), makeAssistant({ created: 20, completed: 30 })],
        },
      ],
    });
    const source = mount(fake);
    try {
      await settle();
      expect(source.fleet()?.totalCost).toBeUndefined();
      release();
      await vi.waitFor(() =>
        expect(source.fleet()?.totalCost).toStrictEqual({ usd: 1.5, estimated: false }),
      );
    } finally {
      source.dispose();
    }
  });

  it("runs the one-second clock only while a member is live", () => {
    vi.useFakeTimers();
    const running = createFakeHost({
      routed: "ses-root",
      sessions: [
        {
          info: makeSession({ id: "ses-root", agent: "orchestrator" }),
          messages: [makeUser(10), makeAssistant({ created: 20 })],
        },
      ],
    });
    running.setStatus("ses-root", "running");
    const source = mount(running);
    try {
      const before = source.now();
      vi.advanceTimersByTime(1_000);
      expect(source.now()).toBeGreaterThan(before);
    } finally {
      source.dispose();
    }

    const idle = createFakeHost({
      routed: "ses-root",
      sessions: [
        {
          info: makeSession({ id: "ses-root", agent: "orchestrator", idle: 30 }),
          messages: [makeUser(10), makeAssistant({ created: 20, completed: 30 })],
        },
      ],
    });
    const settled = mount(idle);
    try {
      const before = settled.now();
      vi.advanceTimersByTime(1_000);
      expect(settled.now()).toBe(before);
    } finally {
      settled.dispose();
    }
  });

  it("reports no session when the routed root is not loaded", () => {
    const source = mount(createFakeHost({ routed: "ses-missing" }));
    expect(source.fleet()).toBeUndefined();
    expect(source.lanes()).toBeUndefined();
    source.dispose();
  });

  it("prices a zero-cost family from the injected catalog", async () => {
    const tokens = makeTokens({ input: 1_000_000 });
    const fake = createFakeHost({
      routed: "ses-root",
      sessions: [
        {
          info: makeSession({ id: "ses-root", agent: "orchestrator", cost: 0, tokens }),
          messages: [makeUser(10), makeAssistant({ created: 20, completed: 30, tokens, cost: 0 })],
        },
      ],
      models: [makeModel({ cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }] })],
      providers: [makeProvider()],
      prices: () =>
        Promise.resolve({ anthropic: { models: { claude: { cost: { input: 10, output: 0 } } } } }),
    });
    const source = mount(fake);
    try {
      await vi.waitFor(() =>
        expect(source.fleet()?.totalCost).toStrictEqual({ usd: 10, estimated: true }),
      );
      expect(source.fleet()?.root.cost).toStrictEqual({ usd: 10, estimated: true });
      expect(fake.calls.priceFetches()).toBe(1);
    } finally {
      source.dispose();
    }
  });

  it("prices the usage older than the store's message page", async () => {
    const tokens = makeTokens({ input: 1_000_000 });
    const turn = (id: string, at: number) =>
      makeAssistant({ id, created: at, completed: at + 5, tokens, cost: 0 });
    const newest = turn("msg-new", 50);
    const fake = createFakeHost({
      routed: "ses-root",
      sessions: [
        {
          info: makeSession({
            id: "ses-root",
            agent: "orchestrator",
            cost: 0,
            tokens: makeTokens({ input: 3_000_000 }),
          }),
          messages: [newest],
        },
      ],
      models: [makeModel({ cost: [{ input: 10, output: 0, cache: { read: 0, write: 0 } }] })],
      providers: [makeProvider()],
    });
    const source = mount(
      fake,
      "ses-root",
      {
        get: () => "msg-user-10",
        waiting: () => false,
        resolve: () => Promise.resolve("msg-user-10"),
      },
      createUsageHistory(
        async () => ({
          data: [newest, turn("msg-b", 30), turn("msg-a", 20), makeUser(10)],
          cursor: {},
        }),
        () => undefined,
      ),
    );
    try {
      await vi.waitFor(() =>
        expect(source.fleet()?.root.cost).toStrictEqual({ usd: 30, estimated: true }),
      );
      expect(source.fleet()?.totalCost).toStrictEqual({ usd: 30, estimated: true });
    } finally {
      source.dispose();
    }
  });

  it("asks for the whole-session diff and refetches after a completed turn", async () => {
    const fake = createFakeHost({
      routed: "ses-root",
      sessions: [
        {
          info: makeSession({ id: "ses-root", agent: "orchestrator" }),
          messages: [
            makeUser(10),
            makeAssistant({ created: 20, completed: 30 }),
            makeUser(40),
            makeAssistant({ created: 50, completed: 60 }),
          ],
        },
      ],
      diff: () =>
        Promise.resolve([
          { file: "src/a.ts", patch: "", additions: 4, deletions: 1, status: "modified" },
          { file: "src/a.ts", patch: "", additions: 99, deletions: 99, status: "modified" },
          {
            file: "src/b.ts",
            patch: "",
            additions: 0,
            deletions: 0,
            status: "modified",
            more: true,
          },
        ]),
    });
    const source = mount(fake);
    try {
      await vi.waitFor(() =>
        expect(source.fleet()?.root.lines).toStrictEqual({
          added: 4,
          removed: 1,
          files: 1,
          truncated: true,
        }),
      );
      expect(fake.calls.diffRanges).toStrictEqual([
        { sessionID: "ses-root", from: "msg-user-10", to: "msg-user-40" },
      ]);

      fake.addMessage("ses-root", makeUser(70));
      await settle();
      expect(fake.calls.diffRanges).toHaveLength(1);

      fake.addMessage(
        "ses-root",
        makeAssistant({ id: "msg-assistant-70", created: 80, completed: 80 }),
      );
      await vi.waitFor(() =>
        expect(fake.calls.diffRanges.at(-1)).toStrictEqual({
          sessionID: "ses-root",
          from: "msg-user-10",
          to: "msg-user-70",
        }),
      );
    } finally {
      source.dispose();
    }
  });

  it("keeps the family complete when a member sync fails", async () => {
    const fake = createFakeHost({
      routed: "ses-root",
      failMessageSyncOnce: ["ses-root"],
      sessions: [
        {
          info: makeSession({ id: "ses-root", agent: "orchestrator", cost: 1.5 }),
          messages: [makeUser(10), makeAssistant({ created: 20, completed: 30 })],
        },
      ],
    });
    const source = mount(fake);
    try {
      await vi.waitFor(() =>
        expect(source.fleet()?.totalCost).toStrictEqual({ usd: 1.5, estimated: false }),
      );
      expect(fake.calls.messageSyncs.filter((id) => id === "ses-root")).toHaveLength(1);
    } finally {
      source.dispose();
    }
  });

  it("retries a failed root sync on the next store change", async () => {
    const fake = createFakeHost({
      routed: "ses-root",
      failSessionSyncOnce: ["ses-root"],
      sessions: [
        {
          info: makeSession({ id: "ses-root", agent: "orchestrator", cost: 1.5 }),
          messages: [makeUser(10), makeAssistant({ created: 20, completed: 30 })],
        },
      ],
    });
    const source = mount(fake);
    try {
      await settle();
      expect(source.fleet()?.totalCost).toBeUndefined();

      fake.addSession(makeSession({ id: "ses-child", parentID: "ses-root", cost: 0.5 }));
      await vi.waitFor(() =>
        expect(source.fleet()?.totalCost).toStrictEqual({ usd: 2, estimated: false }),
      );
    } finally {
      source.dispose();
    }
  });

  it("waits for the session's first prompt before asking for its diff", async () => {
    let resolveLookup: (id: string) => void = () => {};
    let resolvedID: string | undefined;
    let settled = false;
    const firstUser: FirstUserMessages = {
      get: () => resolvedID,
      waiting: () => !settled,
      resolve: () =>
        new Promise<string>((resolve) => {
          resolveLookup = (id) => {
            resolvedID = id;
            settled = true;
            resolve(id);
          };
        }),
    };
    const fake = createFakeHost({
      routed: "ses-root",
      sessions: [
        {
          info: makeSession({ id: "ses-root", agent: "orchestrator" }),
          messages: [makeUser(40), makeAssistant({ created: 50, completed: 60 })],
        },
      ],
      diff: () =>
        Promise.resolve([
          { file: "src/a.ts", patch: "", additions: 4, deletions: 1, status: "modified" },
        ]),
    });
    const source = mount(fake, "ses-root", firstUser);
    try {
      await settle();
      expect(fake.calls.diffRanges).toStrictEqual([]);
      expect(source.fleet()?.root.lines).toBeUndefined();

      resolveLookup("msg-user-10");
      await vi.waitFor(() =>
        expect(fake.calls.diffRanges).toStrictEqual([
          { sessionID: "ses-root", from: "msg-user-10", to: "msg-user-40" },
        ]),
      );
      expect(source.fleet()?.root.lines).toStrictEqual({
        added: 4,
        removed: 1,
        files: 1,
        truncated: false,
      });
    } finally {
      source.dispose();
    }
  });

  it("asks for no diff before a user message exists", async () => {
    const fake = createFakeHost({
      routed: "ses-root",
      sessions: [
        {
          info: makeSession({ id: "ses-root", agent: "orchestrator" }),
          messages: [makeAssistant({ created: 20, completed: 30 })],
        },
      ],
    });
    const source = mount(fake);
    try {
      await settle();
      expect(fake.calls.diffRanges).toStrictEqual([]);
      expect(source.fleet()?.root.lines).toBeUndefined();
    } finally {
      source.dispose();
    }
  });
});
