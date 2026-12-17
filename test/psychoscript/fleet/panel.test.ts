import { afterEach, describe, expect, it } from "vitest";

import {
  MINUTE,
  T0,
  USAGE,
  cardOf,
  mount,
  ofKind,
  texts,
  type FleetHost,
  type HostSession,
  type HostTurn,
} from "./panel-host";

// One contract per case, read from the tree the real panel drew. Every host service is a fake and
// the clock is a fake `task`, so nothing here waits on a real second.

const MODEL_FIELDS = { providerId: "anthropic", modelId: "claude" } as const;

function root(overrides: Partial<HostSession> = {}): HostSession {
  return {
    id: "ses_root",
    serverId: "local",
    title: "Ship the parser",
    agent: "build",
    status: "idle",
    busy: false,
    created: T0,
    updated: T0,
    ...MODEL_FIELDS,
    ...overrides,
  };
}

function child(id: string, overrides: Partial<HostSession> = {}): HostSession {
  return root({
    id,
    parentId: "ses_root",
    title: "Fix the parser (@fixer subagent)",
    agent: "fixer",
    ...overrides,
  });
}

const PROMPT: HostTurn = {
  messageId: "msg_user",
  role: "user",
  text: "Fix the parser\nand keep the tests",
  timestamp: T0,
  completed: true,
};

/** A prompt whose reply finished: the only success evidence a session record keeps. */
const ANSWERED: readonly HostTurn[] = [
  PROMPT,
  {
    messageId: "msg_reply",
    role: "assistant",
    text: "Fixed",
    timestamp: T0 + 10_000,
    completed: true,
  },
];

/** A prompt whose reply has not finished: a live lane block while the member runs. */
const IN_FLIGHT: readonly HostTurn[] = [
  PROMPT,
  {
    messageId: "msg_reply",
    role: "assistant",
    text: "Working on it",
    timestamp: T0 + 10_000,
    completed: false,
  },
];

let running: FleetHost | undefined;

afterEach(() => {
  running?.tasks.remove();
  running = undefined;
});

function start(routed: HostSession | null, listed: readonly HostSession[]): FleetHost {
  const host = mount({ routed, listed });
  running = host;
  return host;
}

/** The status mark of one member's card, by the key it is always given. */
function markOf(drawn: ReturnType<FleetHost["render"]>, id: string) {
  const card = cardOf(drawn, id);
  return ofKind(card ?? null, "box").find((box) => box.props.key === "mark");
}

describe("the Agent Fleet panel", () => {
  it("says there is no session when the window routes none", () => {
    const host = start(null, []);

    const drawn = host.render();

    expect(texts(drawn)).toEqual(["No session."]);
    expect(host.panel.id).toBe("fleet");
    expect(host.panel.title).toBe("Agent Fleet");
  });

  // The `session.panel` row registers the panel's one placement, with the command's keybind. A
  // panel launcher would offer the same panel again in the + menu and the New tab view.
  it("offers the panel through its menu row and not through a launcher of its own", () => {
    const host = start(root(), [root()]);

    expect(host.panel.launcher).toBe(false);
  });

  it("draws a finished member with its duration, its model and its lane", () => {
    const host = start(root(), [root()]);
    host.turns("ses_root", ANSWERED);

    const drawn = host.render();
    const rows = texts(drawn);

    expect(rows).toContain("1 agent");
    expect(rows).toContain("Ship the parser");
    // Ten seconds from its creation to its last reply, and the same span on the lane axis.
    expect(rows).toContain("10s");
    expect(rows).toContain("Claude");
    expect(rows).toContain("Anthropic");
    // One lane, its name at the strip's start and the prompt that opened the block.
    expect(rows).toContain("Lanes");
    expect(rows).toContain("Build");
    expect(rows).toContain("Fix the parser");
    expect(markOf(drawn, "ses_root")?.props.label).toBe("Done");
    expect(ofKind(drawn, "icon").map((icon) => icon.name)).toEqual(["check-small"]);
  });

  it("calls an idle member with no finished reply unknown, not done", () => {
    const host = start(root(), [root()]);

    const drawn = host.render();

    expect(markOf(drawn, "ses_root")?.props.label).toBe("Unknown");
    // Unknown is a hollow ring, never a check and never a word pill.
    expect(ofKind(drawn, "icon")).toEqual([]);
    expect(ofKind(drawn, "pill")).toEqual([]);
  });

  it("counts a running member's elapsed time up as the clock advances", () => {
    const host = start(root(), [
      root({ busy: true, status: "busy" }),
      child("ses_child", { busy: true, status: "busy" }),
    ]);
    host.at(T0 + 90_000);

    const before = texts(host.render());
    expect(before).toContain("1m 30s");
    expect(before).toContain("Starting…");

    // The clock's second: the same family, a later `now`, so the duration ticks.
    host.at(T0 + 105_000);
    expect(texts(host.render())).toContain("1m 45s");
  });

  it("draws no usage, cost or context the host does not report", () => {
    const host = start(root(), [root(), child("ses_child")]);

    const drawn = host.render();

    // A member with no usage and no cost shows neither, and nothing invents a zero.
    expect(ofKind(drawn, "metric")).toEqual([]);
    expect(ofKind(drawn, "progressCircle")).toEqual([]);
    expect(texts(drawn)).not.toContain("+0");
    expect(texts(drawn)).not.toContain("−0");
    // The model and provider are known, so they are still drawn.
    expect(texts(drawn)).toContain("Anthropic");
    expect(texts(drawn)).toContain("Claude");
  });

  it("labels the token figures as the last step's, with the cost beside them", () => {
    const host = start(root({ usage: USAGE, cost: 0.42 }), [root({ usage: USAGE, cost: 0.42 })]);
    host.turns("ses_root", ANSWERED);

    const drawn = host.render();

    // 100 + 20 + 5 + 1000 + 50 tokens, once in the header and once on the card, with the cost
    // beside each.
    expect(ofKind(drawn, "metric").map((metric) => metric.props.text)).toEqual([
      "1.2k tok",
      "$0.42",
      "1.2k tok",
      "$0.42",
    ]);
    expect(texts(drawn)).toContain("last step");
    const header = ofKind(drawn, "frame").find((frame) => frame.props.key === "head");
    const tokens = ofKind(header ?? null, "metric")[0];
    expect(tokens?.props.help).toBe(
      "Known family total for its last step: 1.2k tok. Not a session total.",
    );
    // The cost states its scope too: this half reports the host's number and never prices a step.
    expect(ofKind(header ?? null, "metric")[1]?.props.help).toBe(
      "Reported for the session and its subagents: $0.42",
    );
    // Each card's own figure says the same thing about its scope, not just the header's.
    const card = cardOf(drawn, "ses_root");
    expect(ofKind(card ?? null, "metric")[0]?.props.help).toBe(
      "Last step: 1.2k tok. Not a session total.",
    );
    // The ring's name carries the share and the two numbers it came from.
    expect(ofKind(drawn, "progressCircle")[0]?.props.label).toBe(
      "Context 1%: 1.2k of 200.0k tokens, from the last step",
    );
  });

  it("drops the cost and the ring at the widths the frozen card drops them at", () => {
    const host = start(root({ usage: USAGE, cost: 0.42 }), [root({ usage: USAGE, cost: 0.42 })]);
    host.turns("ses_root", ANSWERED);

    const narrow = host.render({ width: 260 });

    expect(ofKind(narrow, "progressCircle")).toEqual([]);
    expect(ofKind(narrow, "metric").map((metric) => metric.props.text)).toEqual([
      "1.2k tok",
      "1.2k tok",
    ]);
    // The token figure stays: it is the one usage number the card always has room for.
    expect(texts(narrow)).toContain("last step");
  });

  it("names what a member waiting for permission waits for", () => {
    const host = start(root(), [root(), child("ses_child", { status: "waiting-permission" })]);

    const drawn = host.render();

    expect(texts(drawn)).toContain("Waiting for permission…");
    expect(markOf(drawn, "ses_child")?.props.label).toBe("Needs you: Waiting for permission");
    expect(ofKind(drawn, "pill").map((pill) => pill.props.text)).toEqual(["1 needs you"]);
    expect(ofKind(drawn, "pill")[0]?.props.tone).toBe("warning");
  });

  it("draws the last prompt line, the activity and the changed-file counts", () => {
    const host = start(root(), [
      root({ busy: true, status: "busy" }),
      child("ses_child", { busy: true, status: "busy" }),
    ]);
    host.turns("ses_child", ANSWERED);
    host.files([
      { path: "src/a.ts", status: "modified", added: 9, removed: 2 },
      { path: "src/b.ts", status: "modified", added: 3, removed: 1 },
    ]);

    const drawn = host.render();
    const rows = texts(drawn);

    // The prompt's first line only, the activity the member is in, and the two counters.
    expect(rows).toContain("Fix the parser");
    expect(rows).not.toContain("and keep the tests");
    expect(rows).toContain("Working…");
    expect(rows).toContain("+12");
    expect(rows).toContain("−3");
    // The file count the counters summarize is in that row's name, not invented as a third figure.
    const counted = ofKind(drawn, "row").find((row) => row.props.key === "files");
    expect(counted?.props.label).toBe("2 files changed: 12 lines added, 3 removed");
  });

  it("keeps one card per member and rebuilds only the row whose version changed", () => {
    const host = start(root(), [root(), child("ses_child")]);
    host.render();
    expect(host.ui.builds("ses_root")).toBe(1);
    expect(host.ui.builds("ses_child")).toBe(1);

    // An unrelated revision: the settings answer fires the shared redraw signal.
    host.fire();
    host.render();
    expect(host.ui.builds("ses_child")).toBe(1);

    // A status change is that row's own version, so its card and no other is built again.
    host.list([root(), child("ses_child", { busy: true, status: "busy" })]);
    host.render();
    expect(host.ui.builds("ses_child")).toBe(2);
    expect(host.ui.builds("ses_root")).toBe(1);
  });

  it("draws the lanes with one block per turn and the now line while work is live", () => {
    const host = start(root(), [root(), child("ses_child", { busy: true, status: "busy" })]);
    host.turns("ses_root", ANSWERED);
    host.turns("ses_child", IN_FLIGHT);
    host.at(T0 + 2 * MINUTE);

    const drawn = host.render();

    expect(texts(drawn)).toContain("Lanes");
    // One lane per session, the orchestrator first, each named at the strip's start.
    expect(texts(drawn)).toContain("Build");
    expect(texts(drawn)).toContain("Fixer");
    // The now line is drawn only while something is live.
    expect(ofKind(drawn, "box").find((box) => box.props.key === "now")?.props.fill).toBe("accent");
    // One closed block for the answered prompt and one open block for the run in flight.
    const placed = ofKind(drawn, "box").filter((box) => box.props.pin !== undefined);
    const blocks = placed.filter((box) => box.props.w !== 1);
    expect(blocks.length).toBe(2);
    // Each block's name carries who ran it, how it ended and the prompt it answered.
    expect(String(blocks[0]?.props.label)).toContain("Build · Done");
    expect(String(blocks[1]?.props.label)).toContain("Fixer · Running");
    // The geometry decides where a label fits: the answered block is too narrow here, the open one
    // has its lane to itself.
    expect(
      ofKind(drawn, "text")
        .filter((text) => text.props.key === "label")
        .map((text) => text.content),
    ).toEqual(["Fix the parser"]);
  });

  it("drops a live status the host can no longer confirm", () => {
    const host = start(root(), [root(), child("ses_child", { busy: true, status: "busy" })]);
    host.turns("ses_child", IN_FLIGHT);
    expect(markOf(host.render(), "ses_child")?.props.label).toBe("Running");
    expect(host.tasks.pending()).toBe(1);

    host.connected(false);
    const drawn = host.render();

    expect(markOf(drawn, "ses_child")?.props.label).toBe("Unknown");
    // Nothing is live any more, so the clock has nothing to advance.
    expect(host.tasks.pending()).toBe(0);
  });
});

describe("the Agent Fleet panel's clock", () => {
  it("arms one wake while a member is live and drops it once nothing is", () => {
    const host = start(root(), [root(), child("ses_child", { busy: true, status: "busy" })]);
    host.turns("ses_child", IN_FLIGHT);

    host.render();
    expect(host.tasks.pending()).toBe(1);

    // The second passing redraws, and that frame arms the second after it.
    host.tasks.run(1);
    host.render();
    expect(host.tasks.pending()).toBe(1);

    // The run finished: the same redraw now leaves no wake at all.
    host.list([root(), child("ses_child", { status: "idle" })]);
    host.render();
    expect(host.tasks.pending()).toBe(0);
  });

  // The beat only redraws; the frame the redraw builds is what arms the next second. A panel the
  // host stops drawing must not keep re-running the plugin's script surface once a second.
  it("arms nothing on a beat that no frame follows, and re-arms when the panel draws again", () => {
    const host = start(root(), [root(), child("ses_child", { busy: true, status: "busy" })]);
    host.turns("ses_child", IN_FLIGHT);
    host.render();
    expect(host.tasks.pending()).toBe(1);

    host.tasks.run(1);
    expect(host.tasks.pending()).toBe(0);

    // The redraw the beat fired builds the panel: this frame arms the next second, and the elapsed
    // time it draws has moved on by it.
    host.at(T0 + 1_000);
    expect(texts(host.render())).toContain("1s");
    expect(host.tasks.pending()).toBe(1);
  });

  it("leaves no wake once the panel's tab is closed, and none on dispose", () => {
    const host = start(root(), [root(), child("ses_child", { busy: true, status: "busy" })]);
    host.turns("ses_child", IN_FLIGHT);

    // A tab that is not the selected one draws nothing the clock would advance.
    host.render({ active: false });
    expect(host.tasks.pending()).toBe(0);

    host.render();
    expect(host.tasks.pending()).toBe(1);

    host.close();
    expect(host.tasks.pending()).toBe(0);

    host.render();
    expect(host.tasks.pending()).toBe(1);
    host.dispose();
    expect(host.tasks.pending()).toBe(0);
  });

  it("draws nothing and arms nothing while the module is off", () => {
    const host = mount({
      routed: root(),
      listed: [root(), child("ses_child", { busy: true, status: "busy" })],
    });
    running = host;
    host.turns("ses_child", IN_FLIGHT);

    host.settings.apply({ agentFleet: false, resourceMonitor: true });

    expect(host.panel.enabled()).toBe(false);
    expect(host.render()).toBeNull();
    expect(host.show()).toBeUndefined();
    expect(host.tasks.pending()).toBe(0);
  });
});

describe("opening an agent", () => {
  it("opens the member's session from a press anywhere on its card", () => {
    const host = start(root(), [root(), child("ses_child")]);
    host.render();

    const card = cardOf(host.ui.tree()[0] ?? null, "ses_child");
    expect(card?.props.role).toBe("button");
    expect(card?.props.label).toBe("Open Fixer, Fix the parser, Unknown");
    expect(host.opened()).toEqual([]);
    expect(card?.props.onPress).toBeTypeOf("function");

    // SAFETY: the assertion below is this test's own contract: a card's press is a handler.
    const press = card?.props.onPress as () => void;
    press();
    expect(host.opened()).toEqual(["ses_child"]);
  });

  // A focused card takes Enter, because `role: "button"` promises a keyboard path as well as a
  // pointer one; the card's `keys` is where the host learns which key to hand over.
  it("opens the member's session from the Enter key its card claims", () => {
    const host = start(root(), [root(), child("ses_child")]);
    host.render();

    const card = cardOf(host.ui.tree()[0] ?? null, "ses_child");
    expect(card?.props.keys).toEqual(["Enter"]);
    expect(card?.props.onKey).toBeTypeOf("function");

    // SAFETY: the assertion below is this test's own contract: a card's key handler is a handler.
    const key = card?.props.onKey as () => void;
    key();
    expect(host.opened()).toEqual(["ses_child"]);
  });
});

describe("a card's elevation", () => {
  it("raises a live card and leaves a finished one without a fill of its own", () => {
    const host = start(root(), [
      root(),
      child("ses_live", { busy: true, status: "busy" }),
      child("ses_finished"),
    ]);
    host.render();

    const drawn = host.ui.tree()[0] ?? null;
    expect(cardOf(drawn, "ses_live")?.props.fill).toBe("surface-1");
    const finished = cardOf(drawn, "ses_finished");
    expect(finished).toBeDefined();
    // Absent rather than an explicit `undefined`, which the contract's optional property does not
    // take: a card that is not raised carries the frame's own fill.
    expect(finished?.props).not.toHaveProperty("fill");
  });
});
