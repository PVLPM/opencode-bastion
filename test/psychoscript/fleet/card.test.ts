import { createRequire } from "node:module";

import { describe, expect, it } from "vitest";

import type { AgentView } from "../../../src/modules/agent-fleet/model/types";
import { cardOf, ofKind, recordingUi, texts, type Node, type UiSurface } from "./panel-harness";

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
  readonly toggleDetails: (sessionID: string) => void;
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

  it("caps the badge and shrinks the effort at 300, without dropping either", () => {
    expect(card.dropsAt(301).badgeShare).toBe(0.62);
    expect(card.dropsAt(300).badgeShare).toBe(0.48);
    expect(card.dropsAt(301).effortShrunk).toBe(false);
    expect(card.dropsAt(300).effortShrunk).toBe(true);
  });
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
    details: Readonly<{ open: boolean; revealed: boolean }> = { open: false, revealed: false },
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
      toggleDetails: () => undefined,
    });
  }

  it("keeps the duration at every width while cost, diff and ring leave in order", () => {
    const wide = build(560);
    expect(ofKind(wide, "metric").map((m) => m.props["key"])).toContain("cost");
    expect(ofKind(wide, "row").some((row) => row.props["key"] === "files")).toBe(true);
    expect(ofKind(wide, "progressCircle")).toHaveLength(1);
    expect(texts(wide)).toContain("10s");

    const at330 = build(330);
    expect(ofKind(at330, "metric").map((m) => m.props["key"])).not.toContain("cost");
    expect(ofKind(at330, "row").some((row) => row.props["key"] === "files")).toBe(true);
    expect(texts(at330)).toContain("10s");

    const at300 = build(300);
    expect(ofKind(at300, "row").some((row) => row.props["key"] === "files")).toBe(false);
    const badge = ofKind(at300, "badge")[0];
    expect(badge?.props["maxW"]).toBe(Math.floor(300 * 0.48));
    expect(texts(at300)).toContain("10s");

    const at280 = build(280);
    expect(ofKind(at280, "progressCircle")).toEqual([]);
    expect(texts(at280)).toContain("10s");
  });

  it("uses the warning token for high context usage", () => {
    const drawn = build(560, { context: { used: 170_000, limit: 200_000 } });
    expect(ofKind(drawn, "progressCircle")[0]?.props["progress"]).toBe("status-warning");
  });

  it("keeps zero-used context in details while hiding its ring", () => {
    const drawn = build(560, { context: { used: 0, limit: 200_000 } }, false, {
      open: true,
      revealed: true,
    });
    expect(ofKind(drawn, "progressCircle")).toEqual([]);
    expect(texts(drawn)).toContain("0% · 0 of 200.0k");
  });

  it("marks the routed card with an inset border and selected state", () => {
    const drawn = build(560, { current: true });
    const frame = cardOf(drawn, "ses_child");
    expect(frame?.props["selected"]).toBe(true);
    expect(frame?.props["border"]).toBe("border-focus");
    expect(frame?.props).not.toHaveProperty("outline");
  });

  it("draws the running Soft Radar at its reference size", () => {
    const drawn = build(560);
    const radar = ofKind(drawn, "icon").find((node) => node.name === "radar");
    expect(radar?.props["size"]).toBe(14);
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
    { dark: false, color: "icon-weak" },
    { dark: true, color: "icon-base" },
  ])("uses $color for the radar when dark is $dark", ({ dark, color }) => {
    const drawn = build(560, { status: "running" }, dark);
    const radar = ofKind(drawn, "icon").find((node) => node.name === "radar");
    expect(radar?.props["color"]).toBe(color);
  });

  it("settles a changed status from the reference scale and timing", () => {
    const drawn = build(560);
    const settled = ofKind(drawn, "box").find((node) => node.props["key"] === "running");
    expect(settled?.props["enter"]).toBe("fade scale:0.6 spring:0.26");
  });

  it("times the activity ticker's enter and exit inside its clipped fixed row", () => {
    const drawn = build(560);
    const ticker = ofKind(drawn, "box").find((node) => node.props["key"] === "ticker");
    expect(ticker?.props["clip"]).toBe(true);
    expect(ticker?.props["h"]).toBe(18);
    const line = ofKind(drawn, "box").find((node) => node.props["key"] === "Working…");
    expect(line?.props["enter"]).toBe("slide-up fade spring:0.22");
    expect(line?.props["exit"]).toBe("slide-up fade spring:0.18");
  });

  it("rotates the disclosure chevron while pressed and expanded report the same state", () => {
    const closed = build(560);
    const closedButton = ofKind(closed, "iconButton").find(
      (node) => node.props["key"] === "details",
    );
    const closedRotate = ofKind(closed, "frame").find(
      (node) => node.props["key"] === "details-rotate",
    );
    expect(closedButton?.props["icon"]).toBe("chevron-down");
    expect(closedButton?.props["pressed"]).toBe(false);
    expect(closedButton?.props["expanded"]).toBe(false);
    expect(closedRotate?.props["rotate"]).toBe(0);

    const open = build(560, {}, false, { open: true, revealed: true });
    const openButton = ofKind(open, "iconButton").find((node) => node.props["key"] === "details");
    const openRotate = ofKind(open, "frame").find((node) => node.props["key"] === "details-rotate");
    expect(openButton?.props["icon"]).toBe("chevron-down");
    expect(openButton?.props["pressed"]).toBe(true);
    expect(openButton?.props["expanded"]).toBe(true);
    expect(openButton?.props["label"]).toBe("Hide details for Fixer, Fix the parser");
    expect(openRotate?.props["rotate"]).toBe(180);
  });

  it("mounts the details after the first open, and a closed mount adds no gap", () => {
    const never = build(560);
    expect(ofKind(never, "box").some((node) => node.props["key"] === "details")).toBe(false);

    // Revealed but closed: the mount stays so the exit can fade, with the card's 1 pt gap taken
    // back so the row measures as the collapsed card the wire's fixed metrics assume.
    const closed = build(560, {}, false, { open: false, revealed: true });
    const mount = ofKind(closed, "box").find((node) => node.props["key"] === "details");
    expect(mount?.props["h"]).toBe(0);
    expect(mount?.props["mt"]).toBe(-1);

    const open = build(560, {}, false, { open: true, revealed: true });
    expect(ofKind(open, "box").some((node) => node.props["key"] === "details")).toBe(false);
    expect(texts(open)).toContain("Agent");
  });

  it("draws no metric the model does not carry", () => {
    const ui = recordingUi();
    const bare = card.buildCard(
      ui.ui,
      agent({ cost: undefined, tokens: undefined, context: undefined, lines: undefined }),
      {
        now: 11_000,
        dark: false,
        content: 520,
        openable: true,
        open: () => undefined,
        i18n: undefined,
        detailsOpen: false,
        detailsRevealed: false,
        toggleDetails: () => undefined,
      },
    );
    expect(ofKind(bare, "metric")).toEqual([]);
    expect(ofKind(bare, "progressCircle")).toEqual([]);
    expect(texts(bare)).not.toContain("+0");
  });
});
