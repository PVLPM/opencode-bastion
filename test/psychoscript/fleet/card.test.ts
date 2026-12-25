import { createRequire } from "node:module";

import { describe, expect, it } from "vitest";

import type { AgentView } from "../../../src/modules/agent-fleet/model/types";
import { ofKind, recordingUi, texts, type Node, type UiSurface } from "./panel-harness";
// The card's narrow drops and its conditional separator are pure width/word decisions, proved
// here apart from any panel: what `dropsAt` says at each frozen threshold, what `workOf` says
// about the separator, and — through one built card — that the decisions reach the nodes.

const require = createRequire(import.meta.url);

interface ClockI18n {
  readonly Date: (ms: number, style: string) => string;
  readonly Number: (value: number) => string;
}

interface CardAt {
  readonly now: number;
  readonly dark: boolean;
  readonly content: number;
  readonly openable: boolean;
  readonly open: (sessionID: string) => void;
  readonly i18n: ClockI18n | undefined;
  readonly detailsOpen: boolean;
  readonly detailsRevealed: boolean;
  readonly detailsProgress: number;
  readonly detailsRotate: number;
  readonly markPhase: number;
  readonly markInk: string;
  readonly toggleDetails: (sessionID: string) => void;
  readonly ticker?: Slide | undefined;
}

/** The ticker's slide offsets, as the content tracker reports them. */
interface Slide {
  readonly leaving: string;
  readonly inY: number;
  readonly inOpacity: number;
  readonly outY: number;
  readonly outOpacity: number;
}

/** The fields these tests read from one canvas op; the contract's CanvasOp carries more. */
interface MarkOp {
  readonly kind: string;
  readonly rect?: ReadonlyArray<number>;
  readonly radius?: number;
  readonly fill?: string;
}

interface CardModule {
  readonly dropsAt: (width: number) => Readonly<{
    cost: boolean;
    diff: boolean;
    ring: boolean;
    badgeShare: number;
    effortShrunk: boolean;
  }>;
  readonly workOf: (agent: AgentView) => Readonly<{
    task: string | undefined;
    activity: string | undefined;
    separator: boolean;
  }>;
  readonly buildCard: (ui: UiSurface, agent: AgentView, at: CardAt) => Node;
}

// SAFETY: gui/lib/fleet/card.js is plain CommonJS, so a runtime require is the only loader; the
// declared shape repeats its `module.exports`, and these tests check it by behavior.
const card = require("../../../gui/lib/fleet/card.js") as CardModule;

function agent(overrides: Partial<AgentView> = {}): AgentView {
  return {
    sessionID: "ses_child",
    agent: "Fixer",
    title: "Fix the parser",
    model: {
      providerID: "anthropic",
      modelID: "claude",
      providerName: "Anthropic",
      name: "Claude",
    },
    effort: "medium",
    status: "running",
    statusDetail: undefined,
    background: false,
    activity: "Working…",
    task: "Fix the parser",
    taskText: "Fix the parser\nand keep the tests",
    startedAt: 1_000,
    endedAt: 11_000,
    tokens: {
      input: 100,
      output: 20,
      reasoning: 5,
      cacheRead: 1_000,
      cacheWrite: 50,
      total: 1_175,
    },
    cost: { usd: 0.42, estimated: false },
    context: { used: 62_400, limit: 200_000 },
    lines: { added: 12, removed: 3, files: 2, truncated: false },
    errorKind: undefined,
    current: false,
    ...overrides,
  };
}

describe("the card's drops", () => {
  const cases: ReadonlyArray<
    readonly [number, Readonly<{ cost: boolean; diff: boolean; ring: boolean }>]
  > = [
    [331, { cost: true, diff: true, ring: true }],
    [330, { cost: false, diff: true, ring: true }],
    [301, { cost: false, diff: true, ring: true }],
    [300, { cost: false, diff: false, ring: true }],
    [281, { cost: false, diff: false, ring: true }],
    [280, { cost: false, diff: false, ring: false }],
  ];

  for (const [width, expected] of cases) {
    it(`at ${width}pt keeps cost=${expected.cost} diff=${expected.diff} ring=${expected.ring}`, () => {
      const drops = card.dropsAt(width);
      expect({ cost: drops.cost, diff: drops.diff, ring: drops.ring }).toEqual(expected);
    });
  }
});

describe("the work row's separator", () => {
  it("appears only when task and activity both exist", () => {
    expect(card.workOf(agent()).separator).toBe(true);
    expect(card.workOf(agent({ task: undefined })).separator).toBe(false);
    expect(card.workOf(agent({ status: "done", activity: undefined })).separator).toBe(false);
    expect(
      card.workOf(agent({ task: undefined, status: "done", activity: undefined })).separator,
    ).toBe(false);
  });

  it("words a waiting agent's activity from its statusDetail verbatim", () => {
    const work = card.workOf(
      agent({ status: "waiting", statusDetail: "Waiting for permission", activity: "Working…" }),
    );
    expect(work.activity).toBe("Waiting for permission");
  });
});

describe("one built card", () => {
  function build(
    content: number,
    overrides: Partial<AgentView> = {},
    dark = false,
    details: Readonly<{
      open: boolean;
      revealed: boolean;
      progress?: number;
      rotate?: number;
    }> = { open: false, revealed: false },
    mark: Readonly<{ phase?: number; ink?: string }> = {},
    ticker?: Slide,
  ): Node {
    const ui = recordingUi();
    return card.buildCard(ui.ui, agent(overrides), {
      now: 11_000,
      dark,
      content,
      openable: true,
      open: () => undefined,
      i18n: undefined,
      detailsOpen: details.open,
      detailsRevealed: details.revealed,
      detailsProgress: details.progress ?? (details.open ? 1 : 0),
      detailsRotate: details.rotate ?? (details.open ? 180 : 0),
      markPhase: mark.phase ?? 0,
      markInk: mark.ink ?? (dark ? "#dbdbdbff" : "#808080ff"),
      toggleDetails: () => undefined,
      ticker,
    });
  }

  /** One running mark's draw operations, as the contract's CanvasOp list. */
  function markOps(drawn: Node): ReadonlyArray<MarkOp> {
    const glyph = ofKind(drawn, "canvas").find((node) => node.props["key"] === "running");
    const ops = glyph?.props["shapes"];
    if (!Array.isArray(ops)) throw new Error("the running mark draws nothing");
    // SAFETY: a canvas's shapes prop is the CanvasOp list the card built; MarkOp declares only the
    // fields these tests read, and each one is asserted where it is used.
    return ops as unknown as ReadonlyArray<MarkOp>;
  }

  it.each([
    { kind: "root", current: true },
    { kind: "child", current: false },
  ])("fills its row with w full for a $kind card", ({ current }) => {
    const drawn = build(560, { current });
    expect(drawn.props["w"]).toBe("full");
  });

  it("keeps zero-used context in details while hiding its ring", () => {
    const drawn = build(560, { context: { used: 0, limit: 200_000 } }, false, {
      open: true,
      revealed: true,
    });
    expect(ofKind(drawn, "progressCircle")).toEqual([]);
    expect(texts(drawn)).toContain("0% · 0 of 200.0k");
  });

  it("draws the running Soft Radar as one 14px canvas of 25 rounded-square dots", () => {
    const drawn = build(560, { status: "running" });
    const glyphs = ofKind(drawn, "canvas").filter((node) => node.props["key"] === "running");
    expect(glyphs).toHaveLength(1);
    const glyph = glyphs[0];
    expect(glyph?.props["w"]).toBe(14);
    expect(glyph?.props["h"]).toBe(14);
    expect(glyph?.props["viewBox"]).toEqual([16, 16]);
    const ops = markOps(drawn);
    expect(ops).toHaveLength(25);
    const places = new Set<string>();
    for (const op of ops) {
      expect(op.kind).toBe("rect");
      expect(op.radius).toBe(0.48);
      const rect = op.rect ?? [];
      expect(rect.slice(2)).toEqual([2, 2]);
      places.add(`${rect[0]},${rect[1]}`);
      expect(String(op.fill).startsWith("#808080")).toBe(true);
    }
    expect(places.size).toBe(25);
    // The 5x5 grid sits on the reference 16pt square: 1, 4, 7, 10, 13 on both axes.
    expect([...places].sort()).toEqual(
      [1, 4, 7, 10, 13].flatMap((y) => [1, 4, 7, 10, 13].map((x) => `${x},${y}`)).sort(),
    );
    // No radar icons remain on the card.
    expect(
      ofKind(drawn, "icon").some((node) => node.name?.startsWith("opencode-bastion:radar")),
    ).toBe(false);
  });

  it("lights the head at 12 o'clock at phase 0 and moves it a half turn at 0.5", () => {
    const at = (x: number, y: number) => (op: MarkOp) => op.rect?.[0] === x && op.rect?.[1] === y;
    const top = markOps(
      build(560, { status: "running" }, false, { open: false, revealed: false }, { phase: 0 }),
    ).find(at(7, 1));
    const bottomAtStart = markOps(
      build(560, { status: "running" }, false, { open: false, revealed: false }, { phase: 0 }),
    ).find(at(7, 13));
    expect(top?.fill).toBe("#808080ff");
    expect(String(bottomAtStart?.fill)).not.toBe("#808080ff");

    const half = { open: false, revealed: false };
    const shifted = build(560, { status: "running" }, false, half, { phase: 0.5 });
    const ops = markOps(shifted);
    const bottom = ops.find(at(7, 13));
    const topAtHalf = ops.find(at(7, 1));
    expect(bottom?.fill).toBe("#808080ff");
    expect(String(topAtHalf?.fill)).not.toBe("#808080ff");

    // The steady centre dot stays at the reference's 0.64 in every phase: 0.64 * 255 -> 163.
    const centre = ops.find(at(7, 7));
    expect(centre?.fill).toBe("#808080a3");
  });

  it.each([
    { status: "waiting" as const, tone: "status-warning" },
    { status: "failed" as const, tone: "status-danger" },
  ])("draws $status as a 7px dot, not an icon", ({ status, tone }) => {
    const drawn = build(560, { status });
    const mark = ofKind(drawn, "box").find((node) => node.props["key"] === "mark");
    const dot = ofKind(mark ?? null, "box").find(
      (node) => node.props["key"] === status && node.props["w"] !== undefined,
    );
    expect(dot).toBeDefined();
    expect(dot?.props["w"]).toBe(7);
    expect(dot?.props["h"]).toBe(7);
    expect(dot?.props["fill"]).toBe(tone);
    expect(ofKind(mark ?? null, "icon")).toEqual([]);
  });

  it.each([
    { status: "done" as const, kind: "icon", property: "color" },
    { status: "unknown" as const, kind: "box", property: "border" },
  ])("uses the secondary icon token for $status", ({ status, kind, property }) => {
    const drawn = build(560, { status });
    const glyph = ofKind(drawn, kind).find(
      (node) => node.props["key"] === status && node.props[property] !== undefined,
    );
    expect(glyph?.props[property]).toBe("icon-weak");
  });

  it.each([
    { dark: false, ink: "#808080ff" },
    { dark: true, ink: "#dbdbdbff" },
  ])("fills the running mark with the resolved ink (dark: $dark)", ({ dark, ink }) => {
    const drawn = build(560, { status: "running" }, dark);
    const ops = markOps(drawn);
    expect(ops).toHaveLength(25);
    for (const op of ops) {
      expect(String(op.fill).slice(0, 7)).toBe(ink.slice(0, 7));
    }
  });

  it("settles a changed status from the reference scale and timing", () => {
    const drawn = build(560);
    const settled = ofKind(drawn, "box").find((node) => node.props["key"] === "running");
    expect(settled?.props["enter"]).toBe("fade scale:0.6 spring:0.26");
  });

  it("lays the leaving words over the entering ones inside the clipped fixed row", () => {
    const still = build(560);
    const ticker = ofKind(still, "box").find((node) => node.props["key"] === "ticker");
    expect(ticker?.props["clip"]).toBe(true);
    expect(ticker?.props["h"]).toBe(18);
    expect(ticker?.children).toHaveLength(1);

    const slide = { leaving: "Running Shell", inY: 6, inOpacity: 0.5, outY: -8, outOpacity: 0.25 };
    const drawn = build(560, {}, false, { open: false, revealed: false }, {}, slide);
    const lines = ofKind(drawn, "frame").filter((node) =>
      ["leaving", "current"].includes(String(node.props["key"])),
    );
    expect(lines.map((line) => [texts(line), line.props["offset"], line.props["opacity"]])).toEqual(
      [
        [["Running Shell"], { x: 0, y: -8 }, 0.25],
        [["Working…"], { x: 0, y: 6 }, 0.5],
      ],
    );
  });

  it("draws the details control as a 24px hover-only frame button, its state in the label", () => {
    const drawn = build(560, {}, false, { open: false, revealed: true });
    const control = ofKind(drawn, "frame").find((node) => node.props["key"] === "details-toggle");
    expect(control).toBeDefined();
    expect(control?.props["role"]).toBe("button");
    expect(control?.props["label"]).toBe("Show details for Fixer, Fix the parser");
    expect(control?.props["w"]).toBe(24);
    expect(control?.props["h"]).toBe(24);
    expect(control?.props["ml"]).toBe(-2);
    expect(control?.props["radius"]).toBe(5);
    expect(control?.props["center"]).toBe(true);
    expect(control?.props["focusable"]).toBe(true);
    expect(control?.props["cursor"]).toBe("pointer");
    expect(control?.props["hover"]).toBe("surface-hover");
    expect(control?.props["hoverTransition"]).toBe(0.12);
    // A frame has no expanded prop and never paints the icon button's pressed square.
    expect(control?.props["pressed"]).toBeUndefined();
    expect(control?.props["expanded"]).toBeUndefined();
    expect(control?.props["keys"]).toEqual(["Enter", "Space"]);
    expect(ofKind(drawn, "iconButton")).toEqual([]);

    const chevron = ofKind(control ?? null, "box").find(
      (node) => node.props["key"] === "details-rotate",
    );
    expect(chevron?.props["w"]).toBe(14);
    expect(chevron?.props["h"]).toBe(14);
    expect(chevron?.props["rotate"]).toBe(0);
    const icon = ofKind(chevron ?? null, "icon")[0];
    expect(icon?.name).toBe("chevron-down");
    expect(icon?.props["size"]).toBe(14);
    expect(icon?.props["color"]).toBe("icon-weak");
  });

  it("carries the frame loop's chevron angle and the open label", () => {
    const drawn = build(560, {}, false, { open: true, revealed: true, rotate: 91 });
    const control = ofKind(drawn, "frame").find((node) => node.props["key"] === "details-toggle");
    expect(control?.props["label"]).toBe("Hide details for Fixer, Fix the parser");
    const chevron = ofKind(control ?? null, "box").find(
      (node) => node.props["key"] === "details-rotate",
    );
    expect(chevron?.props["rotate"]).toBe(91);
  });

  it("draws the details control's press and key as the one toggle, never the session", () => {
    const toggles: string[] = [];
    const ui = recordingUi();
    const drawn = card.buildCard(ui.ui, agent(), {
      now: 11_000,
      dark: false,
      content: 560,
      openable: true,
      open: () => {
        throw new Error("the disclosure must not open the session");
      },
      i18n: undefined,
      detailsOpen: false,
      detailsRevealed: true,
      detailsProgress: 0,
      detailsRotate: 0,
      markPhase: 0,
      markInk: "#808080ff",
      toggleDetails: (sessionID) => toggles.push(sessionID),
    });
    const control = ofKind(drawn, "frame").find((node) => node.props["key"] === "details-toggle");
    // SAFETY: the frame declares both handlers; the events are the ones the host routes.
    const press = control?.props["onPress"] as () => void;
    // SAFETY: as above, the key handler takes no arguments in the panel's own usage.
    const key = control?.props["onKey"] as () => void;
    press();
    key();
    expect(toggles).toEqual(["ses_child", "ses_child"]);
  });

  it("mounts the details after the first open, and a closed mount adds no gap", () => {
    const never = build(560);
    expect(ofKind(never, "frame").some((node) => node.props["key"] === "details")).toBe(false);

    // Revealed but closed: the mount stays so the collapse can ease, with the card's 1 pt gap
    // taken back so the row measures as the collapsed card the wire's fixed metrics assume.
    const closed = build(560, {}, false, { open: false, revealed: true });
    const mount = ofKind(closed, "frame").find((node) => node.props["key"] === "details");
    expect(mount?.props["h"]).toBe(0);
    expect(mount?.props["mt"]).toBe(-1);
    expect(mount?.props["clip"]).toBe(true);
    expect(texts(mount ?? null)).toEqual([]);

    const open = build(560, {}, false, { open: true, revealed: true });
    const shown = ofKind(open, "frame").find((node) => node.props["key"] === "details");
    expect(shown?.props["h"]).toBeUndefined();
    expect(shown?.props["maxH"]).toBeUndefined();
    expect(texts(shown ?? null)).toContain("Agent");
  });

  it("clips and fades the details with the frame loop's progress, then measures its content", () => {
    const half = build(560, {}, false, { open: true, revealed: true, progress: 0.5 });
    const block = ofKind(half, "frame").find((node) => node.props["key"] === "details");
    const body = ofKind(block ?? null, "frame").find(
      (node) => node.props["key"] === "details-body",
    );
    expect(block?.props["clip"]).toBe(true);
    expect(block?.props["mt"]).toBeCloseTo(1.5);
    expect(block?.props["mb"]).toBeCloseTo(1);
    expect(body?.props["opacity"]).toBe(0.5);
    const full = build(560, {}, false, { open: true, revealed: true, progress: 1 });
    const rested = ofKind(full, "frame").find((node) => node.props["key"] === "details");
    const restedBody = ofKind(rested ?? null, "frame").find(
      (node) => node.props["key"] === "details-body",
    );
    expect(rested?.props["maxH"]).toBeUndefined();
    expect(restedBody?.props["opacity"]).toBe(1);
  });

  it("estimates an open block's height from its rows and keeps one line of slack", () => {
    // Only the Agent row is present, one group: 13pt of frame chrome + one 15pt line + 15pt slack.
    const bare = build(
      560,
      {
        status: "done",
        title: undefined,
        task: undefined,
        taskText: undefined,
        activity: undefined,
        model: undefined,
        effort: undefined,
        cost: undefined,
        startedAt: undefined,
        endedAt: undefined,
        tokens: undefined,
        context: undefined,
        lines: undefined,
      },
      false,
      { open: true, revealed: true, progress: 0.5 },
    );
    const block = ofKind(bare, "frame").find((node) => node.props["key"] === "details");
    expect(block?.props["maxH"]).toBeCloseTo(0.5 * (13 + 15 + 15));

    // A wrapped value adds one line per newline paragraph, so the second task line counts.
    const wrapped = build(
      560,
      {
        status: "done",
        title: undefined,
        activity: undefined,
        model: undefined,
        effort: undefined,
        cost: undefined,
        startedAt: undefined,
        endedAt: undefined,
        tokens: undefined,
        context: undefined,
        lines: undefined,
      },
      false,
      { open: true, revealed: true, progress: 0.5 },
    );
    const wrappedBlock = ofKind(wrapped, "frame").find((node) => node.props["key"] === "details");
    // 13pt chrome, two rows plus one wrapped line (45pt), the 2pt group gap and 15pt slack.
    expect(wrappedBlock?.props["maxH"]).toBeCloseTo(0.5 * (13 + 45 + 2 + 15));
  });
});
