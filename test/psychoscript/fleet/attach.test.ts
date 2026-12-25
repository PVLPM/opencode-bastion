import { createRequire } from "node:module";

import { describe, expect, it } from "vitest";

import { createStubHost, type Json, type StubHost, type StubSession } from "../stub-host";

// The composer pill's contribution: what it shows for each state of the routed family, when it
// shows nothing, and where a press goes — all from records, with no message page read. The
// pill's line itself is the bundle's and is pinned by the model tests; these read what the
// contribution hands the host.

const require = createRequire(import.meta.url);

interface SessionRecord {
  readonly status?: string | undefined;
  readonly busy: boolean;
  readonly created?: number | undefined;
  readonly updated?: number | undefined;
}

interface AttachOptions {
  readonly enabled: () => boolean;
  readonly panelId: string;
  readonly root: () => string | null;
  readonly background: () => ReadonlyMap<string, string>;
  readonly jobsChanged: Readonly<{ Version: () => number }>;
  readonly requests: (sessionID: string) => number;
  readonly requestsChanged: { readonly Version: () => number };
}

interface AttachModule {
  readonly attachPill: (ctx: StubHost["ctx"], options: AttachOptions) => void;
  readonly attachMenuItem: (ctx: StubHost["ctx"], options: MenuOptions) => void;
  readonly statusOf: (
    session: SessionRecord,
    outcome: "succeeded" | "failed" | "interrupted" | undefined,
    idleAt?: number | undefined,
    connected?: boolean,
  ) => string;
}

interface MenuOptions {
  readonly id: string;
  readonly panelId: string;
  readonly keybind: string;
}

// SAFETY: gui/lib/fleet/attach.js is plain CommonJS, so a runtime require is the only loader; the
// declared shape repeats its `module.exports`, and these tests check it by behavior.
const attach = require("../../../gui/lib/fleet/attach.js") as AttachModule;

const ROOT = "ses_root";
const CHILD_A = "ses_a";
const CHILD_B = "ses_b";

function session(
  values: Readonly<{
    id: string;
    parentId?: string;
    status?: string;
    busy?: boolean;
    updated?: number;
  }>,
): StubSession {
  return {
    id: values.id,
    parentId: values.parentId,
    serverId: "local",
    directory: "/work",
    busy: values.busy ?? false,
    status: values.status,
    updated: values.updated,
    messagesVersion: 1,
  };
}

function outcomeInfo(id: string, outcome?: string, idle = 1_000): Json {
  const info = {
    id,
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 0, updated: 0, idle },
    location: { directory: "/work" },
  };
  return outcome === undefined ? info : { ...info, outcome };
}

interface Shown {
  readonly label: string;
  readonly icon: string;
  readonly tone?: string;
  readonly title?: string;
}

interface Harness {
  readonly host: StubHost;
  readonly show: (sessionId: string) => Shown | undefined;
  readonly run: (sessionId: string) => void;
}

function setup(options: {
  readonly sessions: ReadonlyArray<StubSession>;
  readonly routed: string;
  readonly enabled?: boolean;
  readonly rootOutcome?: string;
  readonly children?: ReadonlyArray<Json>;
  readonly root?: () => string | null;
  /** The members the adapter's job list names. */
  readonly background?: () => ReadonlyMap<string, string>;
  readonly jobsChanged?: ReturnType<StubHost["ctx"]["CreateSignal"]>;
  /** Each member's own waiting requests, as the adapter's lists count them. */
  readonly requests?: (sessionID: string) => number;
}): Harness {
  const host = createStubHost({
    settings: { agentFleet: true, resourceMonitor: true },
    sessions: options.sessions,
    routed: options.routed,
  });
  host.answer(`/api/session/${ROOT}`, { data: outcomeInfo(ROOT, options.rootOutcome) });
  host.answer(`/api/session?parentID=${ROOT}&limit=200`, {
    data: options.children ?? [],
    cursor: { previous: null, next: null },
  });
  attach.attachPill(host.ctx, {
    enabled: () => options.enabled ?? true,
    panelId: "fleet",
    // The family root the adapter resolves; these cases all sit in the one family.
    root: options.root ?? (() => ROOT),
    background: options.background ?? (() => new Map()),
    jobsChanged: options.jobsChanged ?? host.ctx.CreateSignal(),
    requests: options.requests ?? (() => 0),
    requestsChanged: host.ctx.CreateSignal(),
  });
  const pill = host.pill();
  if (pill?.show === undefined || pill.run === undefined)
    throw new Error("the pill contribution was not registered");
  const showSpec = pill.show;
  const runSpec = pill.run;
  return {
    host,
    show: (sessionId) => {
      // SAFETY: the stub recorded the module's own spec; its answer is the pill view it described.
      const shown = showSpec({ sessionId, directory: "/work" }) as Shown | null | undefined;
      return shown ?? undefined;
    },
    run: (sessionId) => {
      runSpec({ sessionId, directory: "/work" });
    },
  };
}

describe("the pill's record-level status", () => {
  const cases: ReadonlyArray<
    readonly [string, SessionRecord, "succeeded" | "failed" | "interrupted" | undefined, string]
  > = [
    ["waiting on a question", { status: "waiting-question", busy: false }, undefined, "waiting"],
    [
      "waiting on a permission",
      { status: "waiting-permission", busy: false },
      undefined,
      "waiting",
    ],
    ["a failed run", { status: "error", busy: false }, undefined, "failed"],
    ["busy by its flag alone", { status: undefined, busy: true }, undefined, "running"],
    ["busy by its detailed state", { status: "busy", busy: false }, undefined, "running"],
    ["running over a terminal outcome", { status: "busy", busy: true }, "failed", "running"],
    ["an idle run that failed", { status: "idle", busy: false }, "failed", "failed"],
    ["an idle run that succeeded", { status: "idle", busy: false }, "succeeded", "done"],
    [
      "a stale succeeded outcome over an error state",
      { status: "error", busy: false },
      "succeeded",
      "failed",
    ],
    [
      "a stale interrupted outcome over an error state",
      { status: "error", busy: false },
      "interrupted",
      "failed",
    ],
    ["an idle run that was interrupted", { status: "idle", busy: false }, "interrupted", "unknown"],
    ["an idle run with no outcome yet", { status: "idle", busy: false }, undefined, "unknown"],
  ];

  for (const [name, record, outcome, expected] of cases) {
    it(`reads ${name} as ${expected}`, () => {
      expect(attach.statusOf(record, outcome)).toBe(expected);
    });
  }

  it("uses an eligible outcome when the detailed status is absent", () => {
    expect(attach.statusOf({ busy: false }, "succeeded", 100)).toBe("done");
  });

  it("keeps a current error over a stale outcome", () => {
    expect(attach.statusOf({ status: "error", busy: false, updated: 200 }, "succeeded", 100)).toBe(
      "failed",
    );
  });

  it("lets a newer outcome supersede an older error", () => {
    expect(attach.statusOf({ status: "error", busy: false, updated: 100 }, "succeeded", 200)).toBe(
      "done",
    );
  });

  it("keeps an untimestamped current error over a cached outcome", () => {
    expect(attach.statusOf({ status: "error", busy: false }, "succeeded", 100)).toBe("failed");
  });

  it("keeps a current error that has only a created time over a later outcome", () => {
    expect(attach.statusOf({ status: "error", busy: false, created: 100 }, "succeeded", 200)).toBe(
      "failed",
    );
  });

  it("reads a live status as unknown while the host is disconnected, and a finished one unchanged", () => {
    expect(attach.statusOf({ status: "busy", busy: true }, undefined, undefined, false)).toBe(
      "unknown",
    );
    expect(
      attach.statusOf({ status: "waiting-permission", busy: false }, undefined, undefined, false),
    ).toBe("unknown");
    expect(attach.statusOf({ status: "idle", busy: false }, "succeeded", 100, false)).toBe("done");
  });
});

describe("the pill contribution", () => {
  it("shows the main agent alone before it delegates, and reads no message page doing it", () => {
    const { host, show } = setup({
      sessions: [session({ id: ROOT, status: "busy", busy: true })],
      routed: ROOT,
    });

    expect(show(ROOT)).toStrictEqual({
      label: "1 agent · 1 running",
      icon: "sessions-stack",
      title: "Agent Status",
    });
    expect(host.requests().filter((path) => path.includes("/message"))).toEqual([]);
    expect(
      host
        .resourceReads()
        .map((read) => read.path)
        .filter((path) => path.includes("/message")),
    ).toEqual([]);
  });

  it("reads a brand-new session's unknown status as a neutral count", () => {
    const { show } = setup({
      sessions: [session({ id: ROOT, status: "idle" })],
      routed: ROOT,
    });

    expect(show(ROOT)).toStrictEqual({
      label: "1 agent",
      icon: "sessions-stack",
      title: "Agent Status",
    });
  });

  it("shows nothing above another session's composer, while the module is off, or in a narrow window", () => {
    const sessions = [
      session({ id: ROOT, status: "busy", busy: true }),
      session({ id: CHILD_A, parentId: ROOT, status: "busy", busy: true }),
    ];
    const children = [outcomeInfo(CHILD_A)];

    const routedOnly = setup({ sessions, routed: ROOT, children });
    expect(routedOnly.show(CHILD_A)).toBeUndefined();
    expect(routedOnly.show(ROOT)).toStrictEqual({
      label: "2 agents · 2 running",
      icon: "sessions-stack",
      title: "Agent Status",
    });

    const off = setup({ sessions, routed: ROOT, children, enabled: false });
    expect(off.show(ROOT)).toBeUndefined();

    const narrow = setup({ sessions, routed: ROOT, children });
    narrow.host.setNarrow(true);
    expect(narrow.show(ROOT)).toBeUndefined();
  });

  it("reads a family again when the route returns to it", () => {
    const { host, show } = setup({
      sessions: [
        session({ id: ROOT }),
        session({ id: CHILD_A, parentId: ROOT }),
        session({ id: "ses_other" }),
      ],
      routed: ROOT,
      children: [outcomeInfo(CHILD_A)],
    });
    const versions = () => new Set(host.resourceReads().map((read) => read.version));

    show(ROOT);
    const before = versions().size;
    host.routeTo("ses_other");
    host.routeTo(ROOT);
    show(ROOT);
    expect(versions().size).toBe(before + 1);
  });

  it("lets the most actionable state win: waiting, then failed, then running", () => {
    const waiting = setup({
      sessions: [
        session({ id: ROOT, status: "busy", busy: true }),
        session({ id: CHILD_A, parentId: ROOT, status: "waiting-permission" }),
        session({ id: CHILD_B, parentId: ROOT, status: "error" }),
      ],
      routed: ROOT,
      children: [outcomeInfo(CHILD_A), outcomeInfo(CHILD_B)],
    });
    expect(waiting.show(ROOT)).toStrictEqual({
      label: "3 agents · 1 needs you",
      icon: "circle-exclamation",
      tone: "warning",
      title: "Agent Status",
    });
    expect(waiting.host.pill()?.id).toBe("agent-status");

    const failed = setup({
      sessions: [
        session({ id: ROOT, status: "idle" }),
        session({ id: CHILD_A, parentId: ROOT, status: "error" }),
      ],
      routed: ROOT,
      rootOutcome: "succeeded",
      children: [outcomeInfo(CHILD_A)],
    });
    expect(failed.show(ROOT)?.label).toBe("2 agents · 1 failed");
  });

  it.each([
    ["a child's request, not the root the host marks with it", [CHILD_A], "2 agents · 1 needs you"],
    ["the root's own request as well", [CHILD_A, ROOT], "2 agents · 2 need you"],
    ["the host's own word when no member holds the request", [], "2 agents · 2 need you"],
  ] as const)("counts %s", (_name, owners, label) => {
    const { show } = setup({
      sessions: [
        session({ id: ROOT, status: "waiting-permission", busy: true }),
        session({ id: CHILD_A, parentId: ROOT, status: "waiting-permission", busy: true }),
      ],
      routed: ROOT,
      children: [outcomeInfo(CHILD_A)],
      requests: (id) => (owners.some((owner) => owner === id) ? 1 : 0),
    });

    expect(show(ROOT)?.label).toBe(label);
  });

  it("reads no request list of a family nobody waits in", () => {
    const asked: string[] = [];
    const { show } = setup({
      sessions: [
        session({ id: ROOT, status: "busy", busy: true }),
        session({ id: CHILD_A, parentId: ROOT, status: "idle" }),
      ],
      routed: ROOT,
      requests: (id) => {
        asked.push(id);
        return 0;
      },
    });

    show(ROOT);
    expect(asked).toEqual([]);
  });

  it("reads a finished family as done from the family list's outcome, the root counted", () => {
    const { show } = setup({
      sessions: [
        session({ id: ROOT, status: "idle" }),
        session({ id: CHILD_A, parentId: ROOT, status: "idle" }),
      ],
      routed: ROOT,
      rootOutcome: "succeeded",
      children: [outcomeInfo(CHILD_A, "succeeded")],
    });

    expect(show(ROOT)).toStrictEqual({
      label: "2 agents",
      icon: "check-small",
      tone: "success",
      title: "Agent Status",
    });
  });

  it("re-reads the family only when a session in it changes", () => {
    const { host, show } = setup({
      sessions: [
        session({ id: ROOT, status: "busy", busy: true }),
        session({ id: CHILD_A, parentId: ROOT, status: "busy", busy: true }),
        session({ id: "ses_other", status: "busy", busy: true }),
      ],
      routed: ROOT,
      children: [outcomeInfo(CHILD_A)],
    });

    expect(show(ROOT)?.label).toBe("2 agents · 2 running");
    const reads = () => host.resourceReads().length;
    const baseline = reads();

    host.change("ses_other");
    show(ROOT);
    expect(reads()).toBe(baseline);

    host.change(CHILD_A);
    show(ROOT);
    expect(reads()).toBeGreaterThan(baseline);
  });

  it("re-reads a lone root's family when the root starts or stops", () => {
    const { host, show } = setup({
      sessions: [session({ id: ROOT, status: "idle" })],
      routed: ROOT,
    });

    expect(show(ROOT)?.label).toBe("1 agent");
    const baseline = host.resourceReads().length;

    host.change(ROOT);
    show(ROOT);
    expect(host.resourceReads().length).toBeGreaterThan(baseline);
  });

  it("stops presenting a live family while disconnected, and repaints on reconnect", () => {
    const { host, show } = setup({
      sessions: [
        session({ id: ROOT, status: "busy", busy: true }),
        session({ id: CHILD_A, parentId: ROOT, status: "busy", busy: true }),
      ],
      routed: ROOT,
      children: [outcomeInfo(CHILD_A)],
    });

    expect(show(ROOT)?.label).toBe("2 agents · 2 running");
    host.connected.fire(false);
    expect(show(ROOT)?.label).toBe("2 agents");
    host.connected.fire(true);
    expect(show(ROOT)?.label).toBe("2 agents · 2 running");
  });

  it("still shows the routed child's family when the window routes a child", () => {
    const { show } = setup({
      sessions: [
        session({ id: ROOT, status: "idle" }),
        session({ id: CHILD_A, parentId: ROOT, status: "busy", busy: true }),
      ],
      routed: CHILD_A,
      children: [outcomeInfo(CHILD_A)],
    });

    expect(show(CHILD_A)?.label).toBe("2 agents · 1 running");
    expect(show(ROOT)).toBeUndefined();
  });
});

describe("the pill with background jobs", () => {
  const family = [
    session({ id: ROOT, status: "idle" }),
    session({ id: CHILD_A, parentId: ROOT, status: "idle" }),
    session({ id: CHILD_B, parentId: ROOT, status: "waiting-question" }),
  ];
  const children = [outcomeInfo(CHILD_A, "succeeded")];
  const work = (...ids: string[]) => new Map(ids.map((id) => [id, "Background shell"]));

  const cases: ReadonlyArray<readonly [string, ReadonlyMap<string, string>, string]> = [
    ["a finished child's job", work(CHILD_A), "3 agents · 1 needs you"],
    ["no jobs", work(), "3 agents · 1 needs you"],
  ];

  for (const [name, background, label] of cases) {
    it(`keeps waiting first with ${name}`, () => {
      const { show } = setup({
        sessions: family,
        routed: ROOT,
        children,
        background: () => background,
      });
      expect(show(ROOT)?.label).toBe(label);
    });
  }

  it("counts a finished root and child as running while their jobs run", () => {
    let background = work(ROOT, CHILD_A);
    const { show } = setup({
      sessions: family.slice(0, 2),
      routed: ROOT,
      rootOutcome: "succeeded",
      children,
      background: () => background,
    });
    expect(show(ROOT)?.label).toBe("2 agents · 2 running");

    background = work();
    expect(show(ROOT)).toMatchObject({ label: "2 agents", icon: "check-small" });
  });
});

describe("the menu contribution", () => {
  it("opens the panel for the routed session, not the menu row's session", () => {
    const host = createStubHost({
      settings: { agentFleet: true, resourceMonitor: true },
      sessions: [
        session({ id: ROOT, status: "idle" }),
        session({ id: CHILD_A, parentId: ROOT, status: "busy", busy: true }),
      ],
      routed: ROOT,
    });
    attach.attachMenuItem(host.ctx, {
      id: "open-fleet",
      panelId: "fleet",
      keybind: "mod+shift+a",
    });

    const item = host.menuItem();
    expect(item?.id).toBe("open-fleet");
    // The row names the child, but 0.2.2's openFleet reveals the routed session's panel.
    item?.run?.(CHILD_A);
    expect(host.openedPanels()).toEqual([{ panelId: "fleet", sessionId: undefined }]);
  });
});
