import { describe, expect, it } from "vitest";

import type {
  DiffService,
  FleetServices,
  HostDiffSummary,
  HostFile,
  HostSession,
  HostTurn,
  PriceSpec,
  TimelineService,
  Turn,
} from "./fixtures";
import { MINUTE, T0, USAGE, collect } from "./fixtures";

// One contract per `describe`. Every host service is a fake, so the collector is exercised as the
// window half uses it: given services, it returns one snapshot and nothing else happens.

function session(overrides: Partial<HostSession> = {}): HostSession {
  return {
    id: "ses_root",
    serverId: "local",
    title: "Root session",
    agent: "build",
    busy: false,
    cost: 0,
    created: T0,
    updated: T0,
    status: "idle",
    providerId: "anthropic",
    modelId: "claude",
    ...overrides,
  };
}

const HOST_USER: HostTurn = {
  id: "turn_1",
  messageId: "msg_user",
  role: "user",
  text: "Fix the parser",
  timestamp: T0,
  steps: 0,
  completed: true,
};
const HOST_REPLY: HostTurn = {
  id: "turn_2",
  messageId: "msg_reply",
  role: "assistant",
  text: "Done",
  timestamp: T0 + MINUTE,
  steps: 2,
  completed: true,
};
const HOST_TURNS: readonly HostTurn[] = [HOST_USER, HOST_REPLY];

const TURNS_USER: Turn = {
  messageID: "msg_user",
  role: "user",
  text: "Fix the parser",
  timestamp: T0,
  completed: true,
};
const TURNS_REPLY: Turn = {
  messageID: "msg_reply",
  role: "assistant",
  text: "Done",
  timestamp: T0 + MINUTE,
  completed: true,
};
const TURNS: readonly Turn[] = [TURNS_USER, TURNS_REPLY];

interface DiffCalls {
  readonly summaries: string[];
  readonly files: string[];
}

/** A `Diff` fake that records which session each read named, and nothing else. */
function diffService(
  summary: HostDiffSummary,
  files: readonly HostFile[],
  calls: DiffCalls,
): DiffService {
  return {
    Summary: (sessionId) => {
      calls.summaries.push(sessionId);
      return summary;
    },
    Files: (sessionId) => {
      calls.files.push(sessionId);
      return files;
    },
  };
}

function diffCalls(): DiffCalls {
  return { summaries: [], files: [] };
}

/** The timeline service every turn-shaped case needs. */
function timeline(turns: TimelineService["Turns"]): TimelineService {
  return { Turns: turns };
}

function services(
  listed: readonly HostSession[],
  routed: HostSession | null | undefined,
  extra: Partial<FleetServices> = {},
): FleetServices {
  return { Sessions: { Routed: () => routed, List: () => listed }, ...extra };
}

describe("the family", () => {
  const listed = [
    session(),
    session({ id: "ses_a", parentId: "ses_root", agent: "fixer", title: "Fix the parser" }),
    session({ id: "ses_b", parentId: "ses_root", agent: "reviewer" }),
    // A grandchild is no card: the panel shows the root and its direct subagents.
    session({ id: "ses_grandchild", parentId: "ses_a" }),
    // An unrelated session of another window.
    session({ id: "ses_other", agent: "general", title: "Something else" }),
  ];

  it("gathers the routed session and its direct subagents only", () => {
    const data = collect.collectFleet(services(listed, session()));
    expect(data?.root.id).toBe("ses_root");
    expect(data?.children.map((child) => child.id)).toEqual(["ses_a", "ses_b"]);
    expect(data?.hasSubagents).toBe(true);
    expect(data?.currentID).toBe("ses_root");
  });

  it("keeps the whole fleet while a subagent is the routed session", () => {
    const data = collect.collectFleet(
      services(listed, session({ id: "ses_a", parentId: "ses_root", agent: "fixer" })),
    );
    expect(data?.root.id).toBe("ses_root");
    expect(data?.children.map((child) => child.id)).toEqual(["ses_a", "ses_b"]);
    expect(data?.currentID).toBe("ses_a");
  });

  it("takes the routed session as the root when the list does not hold its parent", () => {
    const data = collect.collectFleet(
      services([], session({ id: "ses_lost", parentId: "ses_gone", agent: "fixer" })),
    );
    expect(data?.root.id).toBe("ses_lost");
    expect(data?.children).toEqual([]);
  });

  it("keeps a family on one server", () => {
    const data = collect.collectFleet(
      services(
        [
          session(),
          session({ id: "ses_a", parentId: "ses_root" }),
          session({ id: "ses_b", parentId: "ses_root", serverId: "remote" }),
        ],
        session(),
      ),
    );
    expect(data?.children.map((child) => child.id)).toEqual(["ses_a"]);
  });

  it("lists a family without subagents as a root alone", () => {
    const data = collect.collectFleet(services([session()], session()));
    expect(data?.children).toEqual([]);
    expect(data?.hasSubagents).toBe(false);
  });

  it("gathers nested descendants for the totals only", () => {
    const data = collect.collectFleet(services(listed, session()));
    expect(data?.children.map((child) => child.id)).toEqual(["ses_a", "ses_b"]);
    expect(data?.descendants.map((child) => child.id)).toEqual(["ses_grandchild"]);
    // Not a card: only the numbers the totals need, and never a second read of the transcript.
    expect(data?.descendants[0]).toEqual({
      id: "ses_grandchild",
      cost: 0,
      usage: undefined,
      estimate: undefined,
    });
  });

  it("reaches a great-grandchild, a repeated session and its own ancestors once each", () => {
    const nested = [
      session(),
      session({ id: "ses_a", parentId: "ses_root" }),
      session({ id: "ses_a", parentId: "ses_root" }),
      session({ id: "ses_grandchild", parentId: "ses_a" }),
      session({ id: "ses_great", parentId: "ses_grandchild" }),
    ];
    const data = collect.collectFleet(services(nested, session()));
    expect(data?.children.map((child) => child.id)).toEqual(["ses_a"]);
    expect(data?.descendants.map((child) => child.id)).toEqual(["ses_grandchild", "ses_great"]);
  });

  it("shows nothing when the window routes no session", () => {
    expect(collect.collectFleet(services(listed, null))).toBeUndefined();
    expect(collect.collectFleet(services(listed, undefined))).toBeUndefined();
  });

  it("shows nothing while the Agent Fleet module is off", () => {
    let asked = 0;
    const off = {
      Sessions: {
        Routed: () => {
          asked += 1;
          return session();
        },
        List: () => listed,
      },
      settings: { agentFleet: false },
    };
    expect(collect.collectFleet(off)).toBeUndefined();
    expect(asked).toBe(0);
  });
});

describe("the session's facts", () => {
  it("carries the status, the last step's usage and the times", () => {
    const routed = session({ status: "waiting-permission", usage: USAGE });
    expect(collect.collectFleet(services([routed], routed))?.root).toMatchObject({
      id: "ses_root",
      state: "waiting-permission",
      usage: USAGE,
      usageAt: undefined,
      created: T0,
      updated: T0,
    });
  });

  it("keeps usageCreated as the time of the step the usage came from", () => {
    const routed = session({ usage: USAGE, usageCreated: T0 + MINUTE });
    expect(collect.collectFleet(services([routed], routed))?.root.usageAt).toBe(T0 + MINUTE);
  });

  it("drops a state the contract does not name", () => {
    const routed = session({ status: "thinking" });
    expect(collect.collectFleet(services([routed], routed))?.root.state).toBeUndefined();
  });

  it("prefers the model that produced the last step over the session's model", () => {
    const routed = session({ usageProviderId: "openai", usageModelId: "gpt" });
    const data = collect.collectFleet(
      services([routed], routed, {
        Models: {
          Get: (_providerID, modelID) => ({
            providerName: "OpenAI",
            modelName: modelID === "gpt" ? "GPT" : "?",
            contextLimit: 128_000,
          }),
        },
      }),
    );
    expect(data?.root.providerID).toBe("openai");
    expect(data?.root.model).toEqual({
      providerID: "openai",
      modelID: "gpt",
      providerName: "OpenAI",
      name: "GPT",
      contextLimit: 128_000,
    });
  });

  it("names a member from the catalog, and leaves unlisted names absent", () => {
    const data = collect.collectFleet(
      services([session()], session(), {
        Models: { Get: () => ({ providerName: null, modelName: null, contextLimit: 0 }) },
      }),
    );
    expect(data?.root.model).toEqual({
      providerID: "anthropic",
      modelID: "claude",
      providerName: undefined,
      name: undefined,
      contextLimit: undefined,
    });
  });

  it("has no model at all without a catalog service", () => {
    expect(collect.collectFleet(services([], session()))?.root.model).toBeUndefined();
  });

  it("reports the family's cost as the root session reports it, subagents included", () => {
    const data = collect.collectFleet(services([], session({ cost: 2.5 })));
    expect(data?.familyCost).toEqual({ usd: 2.5, estimated: false });
    expect(data?.root.cost).toBe(2.5);
  });

  it("has no family cost when the host reports none", () => {
    const data = collect.collectFleet(services([], session({ cost: Number.NaN })));
    expect(data?.familyCost).toBeUndefined();
    expect(data?.root.cost).toBeUndefined();
  });

  it("carries the host's version counters, so the renderer can key a memo", () => {
    const routed = session({ version: 7, messagesVersion: 3 });
    const root = collect.collectFleet(services([routed], routed))?.root;
    expect(root?.version).toBe(7);
    expect(root?.messagesVersion).toBe(3);
  });

  it("does not invent a version the host did not report", () => {
    const routed = session();
    const root = collect.collectFleet(services([routed], routed))?.root;
    expect(root?.version).toBeUndefined();
    expect(root?.messagesVersion).toBeUndefined();
  });
});

describe("the turns", () => {
  it("normalizes the host's turns and drops what it cannot place", () => {
    const data = collect.collectFleet(
      services([], session(), {
        Timeline: timeline(() => [
          ...HOST_TURNS,
          { ...HOST_REPLY, messageId: "msg_bad", timestamp: 0 },
          { messageId: "msg_no_role", text: "no role" },
          null,
          "text",
        ]),
      }),
    );
    expect(data?.root.turns).toEqual([
      ...TURNS,
      { messageID: "msg_bad", role: "assistant", text: "Done", timestamp: 0, completed: true },
    ]);
  });

  it("reads no turns without a timeline service", () => {
    expect(collect.collectFleet(services([], session()))?.root.turns).toEqual([]);
  });

  it("asks the timeline for each member's own transcript", () => {
    const asked: string[] = [];
    collect.collectFleet(
      services([session(), session({ id: "ses_child", parentId: "ses_root" })], session(), {
        Timeline: timeline((sessionID) => {
          asked.push(sessionID);
          return HOST_TURNS;
        }),
      }),
    );
    expect(asked).toEqual(["ses_root", "ses_child"]);
  });
});

describe("changed files", () => {
  // The session's own diff: the summary says the read stands, the file list carries the paths and
  // their lines, and both name the session, never a turn.
  const FILES: readonly HostFile[] = [
    { path: "src/a.ts", status: "modified", added: 4, removed: 2 },
    { path: "src/b.ts", status: "added", added: 9, removed: 0 },
  ];
  const READY: HostDiffSummary = {
    sessionId: "ses_root",
    status: "ready",
    source: "git",
    files: 2,
    added: 13,
    removed: 2,
    dirty: true,
  };

  it("reads the session's cumulative diff and counts its file list once", () => {
    const asked = diffCalls();
    const data = collect.collectFleet(
      services([], session(), {
        Timeline: timeline(() => HOST_TURNS),
        Diff: diffService(READY, FILES, asked),
      }),
    );
    expect(asked).toEqual({ summaries: ["ses_root"], files: ["ses_root"] });
    expect(data?.root.changedFiles).toEqual({
      files: [
        { path: "src/a.ts", status: "modified", added: 4, removed: 2 },
        { path: "src/b.ts", status: "added", added: 9, removed: 0 },
      ],
      added: 13,
      removed: 2,
    });
  });

  it("reads one diff per member, however many turns it answered", () => {
    const asked = diffCalls();
    collect.collectFleet(
      services([], session(), {
        // Two completed prompts: a `turn` document would have reported only the newest.
        Timeline: timeline(() => [
          ...HOST_TURNS,
          { ...HOST_USER, messageId: "msg_second", timestamp: T0 + 2 * MINUTE },
          { ...HOST_REPLY, messageId: "msg_second_reply", timestamp: T0 + 3 * MINUTE },
        ]),
        Diff: diffService(READY, FILES, asked),
      }),
    );
    expect(asked).toEqual({ summaries: ["ses_root"], files: ["ses_root"] });
  });

  it("reads the diff of a session whose reply has not finished", () => {
    const asked = diffCalls();
    const data = collect.collectFleet(
      services([], session(), {
        Timeline: timeline(() => [HOST_USER]),
        Diff: diffService(READY, FILES, asked),
      }),
    );
    expect(asked.summaries).toEqual(["ses_root"]);
    expect(data?.root.changedFiles?.files).toHaveLength(2);
  });

  it("is absent while the diff is not ready, and asks for no file list", () => {
    const asked = diffCalls();
    const data = collect.collectFleet(
      services([], session(), {
        Timeline: timeline(() => HOST_TURNS),
        Diff: diffService({ ...READY, status: "loading" }, FILES, asked),
      }),
    );
    expect(data?.root.changedFiles).toBeUndefined();
    expect(asked.files).toEqual([]);
  });

  it.each([
    ["no-vcs", "a folder outside version control"],
    ["error", "a failed read"],
  ])("is absent for %s: %s", (status) => {
    const data = collect.collectFleet(
      services([], session(), {
        Timeline: timeline(() => HOST_TURNS),
        Diff: diffService({ ...READY, status }, FILES, diffCalls()),
      }),
    );
    expect(data?.root.changedFiles).toBeUndefined();
  });

  it("is absent for a workspace that changed nothing", () => {
    const data = collect.collectFleet(
      services([], session(), {
        Timeline: timeline(() => HOST_TURNS),
        Diff: diffService({ ...READY, files: 0, added: 0, removed: 0 }, [], diffCalls()),
      }),
    );
    expect(data?.root.changedFiles).toBeUndefined();
  });

  it("is absent without a diff service", () => {
    const data = collect.collectFleet(
      services([], session(), { Timeline: timeline(() => HOST_TURNS) }),
    );
    expect(data?.root.changedFiles).toBeUndefined();
  });

  it("drops a file entry the contract cannot describe", () => {
    const data = collect.collectFleet(
      services([], session(), {
        Timeline: timeline(() => HOST_TURNS),
        Diff: diffService(
          READY,
          [{ path: "src/a.ts" }, { status: "added", added: 2 }],
          diffCalls(),
        ),
      }),
    );
    expect(data?.root.changedFiles).toBeUndefined();
  });
});

describe("the injected price table", () => {
  it("prices each member's last step and labels the answer an estimate", () => {
    const asked: PriceSpec[] = [];
    const routed = session({ usage: USAGE, usageCreated: T0 });
    const data = collect.collectFleet(
      services([routed], routed, {
        price: (spec) => {
          asked.push(spec);
          return 0.42;
        },
      }),
    );
    expect(asked).toEqual([{ providerID: "anthropic", modelID: "claude", usage: USAGE }]);
    expect(data?.root.estimate).toEqual({ usd: 0.42, estimated: true });
  });

  it("invents nothing without a price table", () => {
    const routed = session({ usage: USAGE });
    expect(collect.collectFleet(services([routed], routed))?.root.estimate).toBeUndefined();
  });
});

describe("the connection", () => {
  it("passes the window's connection state through to the model", () => {
    const data = collect.collectFleet(services([], session(), { connected: false }));
    expect(data?.connected).toBe(false);
  });

  it("assumes a live host when the window half reports nothing", () => {
    expect(collect.collectFleet(services([], session()))?.connected).toBe(true);
  });
});

describe("a host object this module cannot read", () => {
  it("accepts a native wrapper that reports its own class", () => {
    // A wrapper whose `Object.prototype.toString` tag is not "[object Object]": the shape that used
    // to make the guard fail closed and blank the whole panel.
    const wrapper = { id: "ses_wrapped", title: "Wrapped", [Symbol.toStringTag]: "Session" };
    const data = collect.collectFleet(services([wrapper], wrapper));
    expect(data?.root.id).toBe("ses_wrapped");
    expect(data?.root.title).toBe("Wrapped");
    expect(data?.currentID).toBe("ses_wrapped");
  });

  it("returns an explicit empty fleet instead of nothing", () => {
    const data = collect.collectFleet(services([], { title: "no id at all" }));
    expect(data).toEqual({
      root: expect.objectContaining({ id: "", title: undefined }),
      children: [],
      descendants: [],
      currentID: "",
      hasSubagents: false,
      familyCost: undefined,
      connected: true,
    });
  });

  it("builds the family when the list service answers nothing", () => {
    const data = collect.collectFleet({ Sessions: { Routed: () => session(), List: () => null } });
    expect(data?.root.id).toBe("ses_root");
    expect(data?.children).toEqual([]);
  });
});
