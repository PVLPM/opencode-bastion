import { describe, expect, it } from "vitest";

import type { AgentStatus, MemberData, Turn } from "./fixtures";
// SAFETY: the CommonJS module's exports are declared in fixtures.ts and checked here by behavior.
import { MINUTE, T0, USAGE, data, member, model, turn } from "./fixtures";

// One contract per `describe`. The model is pure, so every case is a plain data table: no host, no
// clock, no DOM.

function rootOf(overrides: Partial<MemberData> = {}): ReturnType<typeof model.buildFleet>["root"] {
  return model.buildFleet(data({ root: member(overrides) })).root;
}

const UNKNOWN = { status: "unknown", statusLabel: "Unknown" } as const;

/** A prompt and the reply that answered it. */
const PROMPT = turn({ messageID: "msg_1", timestamp: T0 });
const REPLY = turn({
  messageID: "msg_reply",
  role: "assistant",
  timestamp: T0 + MINUTE,
  completed: true,
});
const ANSWERED: readonly Turn[] = [PROMPT, REPLY];
const IDLE_FINISHED: Partial<MemberData> = { state: "idle", turns: ANSWERED };
/** The same run, but its reply never reported itself finished: an interrupted session. */
const IDLE_CUT_SHORT: Partial<MemberData> = {
  state: "idle",
  turns: [PROMPT, { ...REPLY, completed: false }],
};

const statuses: ReadonlyArray<
  readonly [
    string,
    Partial<MemberData>,
    { readonly status: AgentStatus; readonly statusLabel: string },
  ]
> = [
  ["a busy session", { state: "busy" }, { status: "running", statusLabel: "Running" }],
  [
    "busy with no detailed state",
    { state: undefined, busy: true },
    { status: "running", statusLabel: "Running" },
  ],
  [
    "a permission wait",
    { state: "waiting-permission" },
    { status: "waiting", statusLabel: "Needs you" },
  ],
  [
    "a question wait",
    { state: "waiting-question" },
    { status: "waiting", statusLabel: "Needs you" },
  ],
  // `SessionStatus.idle` proves no run is active and nothing is pending, not that one succeeded.
  ["an idle session with a finished reply", IDLE_FINISHED, { status: "done", statusLabel: "Done" }],
  ["an idle session that never answered", { state: "idle" }, UNKNOWN],
  ["an idle session whose reply never finished", IDLE_CUT_SHORT, UNKNOWN],
  ["a failed run", { state: "error" }, { status: "failed", statusLabel: "Failed" }],
  ["nothing known", { state: undefined }, UNKNOWN],
];

describe("the five statuses", () => {
  it.each(statuses)("reads %s", (_name, overrides, expected) => {
    const root = rootOf(overrides);
    expect({ status: root.status, statusLabel: root.statusLabel }).toEqual(expected);
  });

  const details: ReadonlyArray<readonly [Partial<MemberData>, string | undefined]> = [
    [{ state: "waiting-permission" }, "Waiting for permission"],
    [{ state: "waiting-question" }, "Waiting for your answer"],
    [{ state: "busy" }, undefined],
    [{ state: "idle" }, undefined],
  ];

  it.each(details)("gives %j the detail %s", (overrides, expected) => {
    expect(rootOf(overrides).statusDetail).toBe(expected);
  });

  const failures: ReadonlyArray<readonly [number | undefined, string | undefined]> = [
    [401, "authentication"],
    [403, "authentication"],
    [429, "rate limit"],
    // 413 is "payload too large": it does not prove a context overflow, and 1.21 keeps no error type.
    [413, "error"],
    [500, "provider error"],
    [400, "error"],
    [undefined, undefined],
  ];

  it.each(failures)("reads the failed run's HTTP %s as %s", (lastErrorStatus, expected) => {
    const root = rootOf({ state: "error", lastErrorStatus });
    expect(root.errorKind).toBe(expected);
    expect(root.statusLabel).toBe("Failed");
  });

  it("labels every status", () => {
    const labels = ["running", "waiting", "done", "failed", "unknown"].map((status) =>
      model.statusLabel(status as AgentStatus),
    );
    expect(labels).toEqual(["Running", "Needs you", "Done", "Failed", "Unknown"]);
  });
});

describe("usage", () => {
  it("sums the last step once and says which step it is", () => {
    const root = rootOf({ usage: USAGE, usageAt: T0 + MINUTE });
    expect(root.usage).toEqual({ ...USAGE, total: 1_175, scope: "last-step" });
  });

  it.each([
    ["a negative count", { ...USAGE, input: -1 }],
    ["a non-number count", { ...USAGE, output: Number.NaN }],
  ])("is absent for %s", (_name, usage) => {
    expect(rootOf({ usage, usageAt: T0 }).usage).toBeUndefined();
  });

  it("is absent when the host reported no usage", () => {
    expect(rootOf().usage).toBeUndefined();
  });

  it("measures context against the model's own limit", () => {
    const root = rootOf({ usage: USAGE, usageAt: T0 });
    expect(root.context).toEqual({ used: 1_175, limit: 200_000 });
  });

  it("leaves context absent when no model answered", () => {
    expect(rootOf({ usage: USAGE, model: undefined }).context).toBeUndefined();
  });

  it("sums every member's latest step, nested ones too, and says that is what it is", () => {
    const all = model.buildFleet(
      data({
        root: member({ usage: USAGE }),
        children: [member({ id: "ses_child", usage: USAGE })],
        descendants: [{ id: "ses_grandchild", cost: 0, usage: USAGE, estimate: undefined }],
        hasSubagents: true,
      }),
    );
    expect(all.latestStepTokens).toBe(3_525);
    expect(all.usageScope).toBe("last-step");
    expect("totalTokens" in all).toBe(false);

    for (const missing of [
      data({ root: member({ usage: USAGE }), children: [member({ id: "ses_child" })] }),
      data({
        root: member({ usage: USAGE }),
        descendants: [{ id: "ses_grandchild", cost: 0, usage: undefined, estimate: undefined }],
      }),
    ]) {
      expect(model.buildFleet(missing).latestStepTokens).toBeUndefined();
    }
  });
});

describe("cost", () => {
  it("shows the root's reported cost when the host reports it for the root alone", () => {
    expect(rootOf({ cost: 1.5 }).cost).toEqual({ usd: 1.5, estimated: false });
  });

  it("never lets an injected estimate outrank the member's own reported cost", () => {
    const root = rootOf({ cost: 1.5, estimate: { usd: 0.25, estimated: true } });
    expect(root.cost).toEqual({ usd: 1.5, estimated: false });
  });

  it("leaves the root's cost absent once subagents are inside that number", () => {
    const fleet = model.buildFleet(
      data({
        root: member({ cost: 1.5 }),
        children: [member({ id: "ses_child" })],
        hasSubagents: true,
      }),
    );
    expect(fleet.root.cost).toBeUndefined();
    expect(fleet.inactive[0]?.cost).toBeUndefined();
  });

  it("shows an injected price table's answer as the estimate it is, on any member", () => {
    const fleet = model.buildFleet(
      data({
        root: member({ cost: 1.5 }),
        children: [member({ id: "ses_child", estimate: { usd: 0.25, estimated: true } })],
        hasSubagents: true,
      }),
    );
    expect(fleet.inactive[0]?.cost).toEqual({ usd: 0.25, estimated: true });
  });

  it("shows no estimate where a reported family total stands beside it", () => {
    const fleet = model.buildFleet(
      data({
        root: member({ cost: 1.5, estimate: { usd: 0.25, estimated: true } }),
        children: [member({ id: "ses_child" })],
        hasSubagents: true,
        familyCost: { usd: 1.5, estimated: false },
      }),
    );
    expect(fleet.root.cost).toBeUndefined();
    expect(fleet.totalCost).toEqual({ usd: 1.5, estimated: false });
  });

  it("shows the root's own estimate where no reported total stands beside it", () => {
    const fleet = model.buildFleet(
      data({
        root: member({ estimate: { usd: 0.25, estimated: true } }),
        children: [member({ id: "ses_child" })],
        hasSubagents: true,
      }),
    );
    expect(fleet.root.cost).toEqual({ usd: 0.25, estimated: true });
  });

  it("takes the family total from the root's reported cost, subagents included", () => {
    const fleet = model.buildFleet(
      data({
        root: member({ cost: 2.5 }),
        children: [member({ id: "ses_child", cost: 1 })],
        hasSubagents: true,
        familyCost: { usd: 2.5, estimated: false },
      }),
    );
    expect(fleet.totalCost).toEqual({ usd: 2.5, estimated: false });
  });

  it("sums the members' estimates only when no reported total exists", () => {
    const fleet = model.buildFleet(
      data({
        root: member({ estimate: { usd: 0.25, estimated: true } }),
        children: [
          member({ id: "ses_a", estimate: { usd: 0.25, estimated: true } }),
          member({ id: "ses_b", estimate: { usd: 0.5, estimated: true } }),
        ],
        hasSubagents: true,
      }),
    );
    expect(fleet.totalCost).toEqual({ usd: 1, estimated: true });
  });

  it("counts every nested descendant in the estimate total", () => {
    const fleet = model.buildFleet(
      data({
        root: member({ estimate: { usd: 0.25, estimated: true } }),
        children: [member({ id: "ses_child", estimate: { usd: 0.5, estimated: true } })],
        descendants: [
          {
            id: "ses_grandchild",
            cost: 0,
            usage: undefined,
            estimate: { usd: 0.25, estimated: true },
          },
        ],
        hasSubagents: true,
      }),
    );
    expect(fleet.totalCost).toEqual({ usd: 1, estimated: true });
  });

  it("leaves the family total absent when a nested descendant cannot be priced", () => {
    const fleet = model.buildFleet(
      data({
        root: member({ estimate: { usd: 0.25, estimated: true } }),
        descendants: [{ id: "ses_grandchild", cost: 0, usage: undefined, estimate: undefined }],
        hasSubagents: true,
      }),
    );
    expect(fleet.totalCost).toBeUndefined();
  });

  it("leaves the family total absent when one member cannot be priced", () => {
    const fleet = model.buildFleet(
      data({
        children: [member({ id: "ses_a", estimate: { usd: 0.25, estimated: true } })],
        hasSubagents: true,
      }),
    );
    expect(fleet.totalCost).toBeUndefined();
  });
});

describe("the last prompt and the activity line", () => {
  it("shows the newest prompt, first line and all", () => {
    const root = rootOf({
      turns: [
        turn({ messageID: "msg_1", text: "first ask" }),
        turn({ messageID: "msg_2", text: "# Second ask\nmore detail", timestamp: T0 + MINUTE }),
      ],
    });
    expect(root.lastPrompt).toEqual({
      text: "# Second ask\nmore detail",
      line: "Second ask",
      at: T0 + MINUTE,
    });
  });

  it("keeps the frozen model's waiting and working wording", () => {
    const cases: ReadonlyArray<readonly [Partial<MemberData>, string | undefined]> = [
      [{ state: "waiting-permission" }, "Waiting for permission…"],
      [{ state: "waiting-question" }, "Waiting for your answer…"],
      // A prompt with no reply yet is a run that has recorded nothing, not work in progress.
      [{ state: "busy", turns: [turn()] }, "Starting…"],
      [
        {
          state: "busy",
          turns: [turn(), turn({ messageID: "msg_r", role: "assistant", completed: false })],
        },
        "Working…",
      ],
      [{ state: "busy" }, "Starting…"],
      [{ state: "idle", turns: [turn()] }, undefined],
      [{ state: "error" }, undefined],
      [{ state: undefined }, undefined],
    ];
    for (const [overrides, expected] of cases) {
      expect(rootOf(overrides).activityLine).toBe(expected);
    }
  });
});

describe("the last activity time", () => {
  it("is the newest turn's timestamp, not the record's last change", () => {
    const root = rootOf({
      updated: T0 + 10 * MINUTE,
      turns: [turn({ messageID: "msg_1", timestamp: T0 + MINUTE, role: "assistant" })],
    });
    expect(root.lastActivityAt).toBe(T0 + MINUTE);
  });

  it("falls back to the usage timestamp when no turn carries one", () => {
    expect(rootOf({ updated: T0 + 10 * MINUTE, usageAt: T0 + 2 * MINUTE }).lastActivityAt).toBe(
      T0 + 2 * MINUTE,
    );
  });

  it("is absent when neither a turn nor the usage reports a time", () => {
    expect(rootOf({ updated: T0 + 10 * MINUTE }).lastActivityAt).toBeUndefined();
  });

  it("ends an inactive member at its last activity and leaves a live one open", () => {
    const turns = [turn({ messageID: "msg_1", timestamp: T0 + MINUTE, role: "assistant" })];
    expect(rootOf({ state: "idle", turns }).endedAt).toBe(T0 + MINUTE);
    expect(rootOf({ state: "busy", turns }).endedAt).toBeUndefined();
  });
});

describe("the agent's name and title", () => {
  it.each([
    ["build", "Build"],
    ["general", "General"],
    // An absent id has no name: inventing "Agent" named an agent the host never reported.
    ["", undefined],
    [undefined, undefined],
  ])("names the id %j %j", (agentID, expected) => {
    expect(model.agentName(agentID)).toBe(expected);
  });

  it.each([
    ["Fix the parser", "Fix the parser"],
    ["Fix the parser (@fixer subagent)", "Fix the parser"],
    [undefined, undefined],
  ])("strips the subagent suffix from %j", (title, expected) => {
    expect(model.sessionTitle(title)).toBe(expected);
  });

  it("keeps the id beside the name", () => {
    expect(rootOf({ agentID: "explore" }).agentID).toBe("explore");
    expect(rootOf({ agentID: "explore" }).agentName).toBe("Explore");
  });
});

describe("the family's order", () => {
  const fleet = model.buildFleet(
    data({
      children: [
        member({ id: "ses_late", state: "busy", created: T0 + 5 * MINUTE }),
        member({ id: "ses_early", state: "busy", created: T0 + MINUTE }),
        member({
          id: "ses_old",
          state: "idle",
          turns: [turn({ role: "assistant", timestamp: T0 + MINUTE })],
        }),
        member({
          id: "ses_new",
          state: "idle",
          turns: [turn({ role: "assistant", timestamp: T0 + 3 * MINUTE })],
        }),
      ],
      hasSubagents: true,
    }),
  );

  it("sorts running and waiting members by start", () => {
    expect(fleet.active.map((agent) => agent.id)).toEqual(["ses_early", "ses_late"]);
  });

  it("sorts finished members by the most recent end", () => {
    expect(fleet.inactive.map((agent) => agent.id)).toEqual(["ses_new", "ses_old"]);
  });
});

describe("lane blocks", () => {
  it("draws one block per prompt and reply, starting at the prompt", () => {
    const fleet = model.buildFleet(
      data({
        root: member({
          state: "idle",
          turns: [
            turn({ messageID: "msg_1", text: "Do the thing", timestamp: T0 }),
            turn({
              messageID: "msg_2",
              role: "assistant",
              timestamp: T0 + MINUTE,
              completed: true,
            }),
          ],
        }),
      }),
    );
    const [lane] = fleet.lanes.lanes;
    expect(lane?.blocks).toEqual([
      {
        id: "ses_root:msg_1",
        start: T0,
        end: T0 + MINUTE,
        status: "done",
        label: "Do the thing",
        text: "Do the thing",
      },
    ]);
    expect(fleet.lanes.from).toBe(T0);
  });

  it("leaves the newest block open while the member is live", () => {
    const fleet = model.buildFleet(
      data({
        root: member({
          state: "busy",
          turns: [
            turn({ messageID: "msg_1", timestamp: T0 }),
            turn({
              messageID: "msg_2",
              role: "assistant",
              timestamp: T0 + MINUTE,
              completed: true,
            }),
            turn({ messageID: "msg_3", text: "next", timestamp: T0 + 2 * MINUTE }),
          ],
        }),
      }),
    );
    const blocks = fleet.lanes.lanes[0]?.blocks ?? [];
    expect(blocks.map((entry) => entry.status)).toEqual(["unknown", "running"]);
    expect(blocks[1]).toEqual({
      id: "ses_root:msg_3",
      start: T0 + 2 * MINUTE,
      end: undefined,
      status: "running",
      label: "next",
      text: "next",
    });
  });

  it("puts the orchestrator first and children after it", () => {
    const fleet = model.buildFleet(
      data({ children: [member({ id: "ses_child", agentID: "fixer" })], hasSubagents: true }),
    );
    expect(fleet.lanes.lanes.map((lane) => lane.sessionID)).toEqual(["ses_root", "ses_child"]);
    expect(fleet.lanes.lanes.map((lane) => lane.root)).toEqual([true, false]);
  });

  it("has no time origin without a block", () => {
    expect(model.buildFleet(data()).lanes.from).toBeUndefined();
  });
});

describe("the routed member", () => {
  it("marks the window's own session", () => {
    const fleet = model.buildFleet(
      data({ children: [member({ id: "ses_child" })], currentID: "ses_child", hasSubagents: true }),
    );
    expect(fleet.root.current).toBe(false);
    expect(fleet.inactive[0]?.current).toBe(true);
  });
});

describe("a member's own identity", () => {
  it("carries the host's version counters, so a memo can key on them", () => {
    const root = rootOf({ version: 4, messagesVersion: 2 });
    expect(root.version).toBe(4);
    expect(root.messagesVersion).toBe(2);
  });

  it("has no name to show when the host reported no agent", () => {
    const root = rootOf({ agentID: undefined });
    expect(root.agentName).toBeUndefined();
    expect(root.agentID).toBeUndefined();
  });
});

describe("the lane order", () => {
  // ses_a's block opens first but answers last; ordering by its first reply would swap the two.
  const ran = (id: string, promptAt: number, replyAt: number) =>
    member({
      id,
      turns: [
        turn({ messageID: `${id}_prompt`, timestamp: promptAt }),
        turn({
          messageID: `${id}_reply`,
          role: "assistant",
          timestamp: replyAt,
          completed: true,
        }),
      ],
    });

  it("places a lane by its first block's start, not by its first reply", () => {
    const fleet = model.buildFleet(
      data({
        children: [ran("ses_a", T0 + 1_000, T0 + 2_000), ran("ses_b", T0 + 1_500, T0 + 1_600)],
        hasSubagents: true,
      }),
    );
    expect(fleet.lanes.lanes.map((lane) => lane.sessionID)).toEqual(["ses_root", "ses_a", "ses_b"]);
  });

  it("sorts a lane that never ran after the ones that did", () => {
    const fleet = model.buildFleet(
      data({
        children: [member({ id: "ses_empty" }), ran("ses_ran", T0, T0 + MINUTE)],
        hasSubagents: true,
      }),
    );
    expect(fleet.lanes.lanes.map((lane) => lane.sessionID)).toEqual([
      "ses_root",
      "ses_ran",
      "ses_empty",
    ]);
  });

  it("breaks a tie between lanes without blocks by creation, then by id", () => {
    const fleet = model.buildFleet(
      data({
        children: [
          member({ id: "ses_z", created: T0 + MINUTE }),
          member({ id: "ses_y", created: T0 }),
          member({ id: "ses_a", created: T0 }),
        ],
        hasSubagents: true,
      }),
    );
    expect(fleet.lanes.lanes.map((lane) => lane.sessionID)).toEqual([
      "ses_root",
      "ses_a",
      "ses_y",
      "ses_z",
    ]);
  });
});

describe("a dropped host", () => {
  const runningTurns = [
    turn({ messageID: "msg_1", timestamp: T0 }),
    turn({ messageID: "msg_reply", role: "assistant", timestamp: T0 + MINUTE, completed: false }),
  ];
  const down = (root: MemberData, children: readonly MemberData[] = []) =>
    model.buildFleet(data({ root, children, hasSubagents: children.length > 0, connected: false }));

  it("stops claiming a live status and clears the live line", () => {
    const root = down(member({ state: "busy", turns: runningTurns })).root;
    expect(root.status).toBe("unknown");
    expect(root.statusLabel).toBe("Unknown");
    expect(root.statusDetail).toBeUndefined();
    expect(root.activityLine).toBeUndefined();
  });

  it("ends the run at the last observed reply instead of at the drop", () => {
    expect(down(member({ state: "busy", turns: runningTurns })).root.endedAt).toBe(T0 + MINUTE);
    // A prompt with no reply is no end at all: silence proves nothing.
    expect(down(member({ state: "busy", turns: [turn()] })).root.endedAt).toBeUndefined();
  });

  it("keeps the recorded numbers, the task and the timeline", () => {
    const root = down(
      member({
        state: "busy",
        usage: USAGE,
        cost: 2,
        estimate: { usd: 0.1, estimated: true },
        turns: runningTurns,
      }),
    ).root;
    expect(root.usage?.total).toBe(1_175);
    expect(root.cost).toEqual({ usd: 2, estimated: false });
    expect(root.lastPrompt).toEqual({ text: "Do the thing", line: "Do the thing", at: T0 });
  });

  it("keeps an estimate only where the host reported no cost", () => {
    const root = down(
      member({ state: "busy", estimate: { usd: 0.1, estimated: true }, turns: runningTurns }),
    ).root;
    expect(root.cost).toEqual({ usd: 0.1, estimated: true });
  });

  it("turns a wait into Unknown too", () => {
    const root = down(member({ state: "waiting-permission" })).root;
    expect(root.status).toBe("unknown");
    expect(root.statusDetail).toBeUndefined();
  });

  it("leaves a finished member's own evidence alone", () => {
    expect(down(member({ state: "idle", turns: ANSWERED })).root.status).toBe("done");
    expect(down(member({ state: "error", lastErrorStatus: 429 })).root.status).toBe("failed");
    expect(down(member({ state: "error", lastErrorStatus: 429 })).root.errorKind).toBe(
      "rate limit",
    );
  });

  it("closes a live lane block at the last observed reply, with no invented end", () => {
    const [block0] =
      down(member({ state: "busy", turns: runningTurns })).lanes.lanes[0]?.blocks ?? [];
    expect(block0).toEqual({
      id: "ses_root:msg_1",
      start: T0,
      end: T0 + MINUTE,
      status: "unknown",
      label: "Do the thing",
      text: "Do the thing",
    });
  });
});
