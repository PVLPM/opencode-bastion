import { describe, expect, it } from "vitest";

import { clip, laneRows, tuiFleetView } from "../../../../src/modules/agent-fleet/tui/view";
import { runningChild, testFleet, testRoot, waitingChild } from "../ui/fixtures";
import { at, familyLanes, lane } from "../ui/lane-fixtures";

/** The tone of the first segment whose text contains `needle`. */
function toneOf(line: { segments: readonly { text: string; tone: string }[] }, needle: string) {
  return line.segments.find((segment) => segment.text.includes(needle))?.tone;
}

function sides(row: { left: { text: string }; right: { text: string } } | undefined) {
  return [row?.left.text, row?.right.text];
}

const USAGE = {
  tokens: { input: 900, output: 100, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1_000 },
  cost: { usd: 0.42, estimated: false },
  context: { used: 1_000, limit: 2_000 },
  lines: { added: 12, removed: 3, files: 2, truncated: false },
};

describe("clip", () => {
  it("leaves text that fits and ellipsizes the rest to the width", () => {
    expect(clip("Fixer", 8)).toBe("Fixer");
    expect(clip("Orchestrator", 8)).toBe("Orchest…");
    expect(clip("anything", 0)).toBe("");
  });
});

describe("tuiFleetView", () => {
  it("summarizes the family and lists the three groups in order", () => {
    const fleet = testFleet(
      testRoot({ startedAt: at(-20) }),
      [runningChild({ task: "Fix the test", startedAt: at(-10) })],
      12_000,
    );
    const view = tuiFleetView(fleet, undefined, at(0), 120);
    expect(view.header.text).toContain("2 agents");
    expect(view.header.text).toContain("2 running");
    expect(view.header.text).toContain("12.0k tok");
    expect(view.header.text).toContain("$1.20");
    expect(view.header.segments[0]?.bold).toBe(true);
    expect(sides(view.root?.head)).toStrictEqual(["Orchestrator  Ship the pricing page", "20s ●"]);
    expect(sides(view.active[0]?.head)).toStrictEqual(["Fixer  Fix the failing test", "10s ●"]);
    expect(sides(view.active[0]?.work)).toStrictEqual(["Fix the test · Editing cart.test.ts", ""]);
    expect(sides(view.active[0]?.meta)).toStrictEqual(["Anthropic · Opus 5.5", ""]);
    expect(view.finishedHeader).toBeUndefined();
    expect(view.finished).toStrictEqual([]);
    expect(view.lanesHeader).toBeUndefined();
    expect(view.lanes).toStrictEqual([]);
  });

  it.each([
    ["running", "●"],
    ["waiting", "◆"],
    ["failed", "✗"],
    ["done", "✓"],
    ["unknown", "○"],
  ] as const)("ends the first row with a %s mark in that status's tone", (status, mark) => {
    const head = tuiFleetView(testFleet(testRoot({ status }), []), undefined, at(0), 120).root
      ?.head;
    expect(head?.right.segments.at(-1)).toMatchObject({ text: mark, tone: status });
  });

  it("carries the changed lines, then the tokens, cost and context at the trailing edge", () => {
    const view = tuiFleetView(testFleet(testRoot(USAGE), []), undefined, at(0), 200);
    expect(view.root?.work?.right.text).toBe("+12 −3");
    expect(view.root?.meta?.right.text).toBe("1.0k tok  $0.42  50% ctx");
  });

  it("gives way on the left before the usage on a narrow panel, provider first", () => {
    const meta = (width: number) =>
      tuiFleetView(testFleet(testRoot(USAGE), []), undefined, at(0), width).root?.meta;
    const usage = "1.0k tok  $0.42  50% ctx";
    expect(sides(meta(46))).toStrictEqual(["Anthropic · Opus 5.5", usage]);
    expect(sides(meta(40))).toStrictEqual(["Opus 5.5", usage]);
    expect(sides(meta(31))).toStrictEqual(["Opus…", usage]);
  });

  it("shortens a long prompt so the current action stays visible", () => {
    const root = testRoot({ current: true, task: "Ship the pricing page. ".repeat(10) });
    const work = tuiFleetView(testFleet(root, []), undefined, at(0), 80).root?.work;
    expect(work?.left.text).toMatch(/^current · Ship the .*… · Delegating to Fixer$/u);
    expect(work?.left.text).toHaveLength(80);
  });

  it("says why an agent waits once, in the waiting tone", () => {
    const child = waitingChild({ activity: "Waiting for permission" });
    const view = tuiFleetView(testFleet(testRoot(), [child]), undefined, at(0), 120);
    expect(view.active[0]?.work?.left.text).toBe("Waiting for permission");
    expect(toneOf(view.active[0]?.work?.left ?? { segments: [] }, "Waiting")).toBe("waiting");
  });

  it("leaves out a row with nothing to show", () => {
    const root = testRoot({
      status: "done",
      activity: undefined,
      model: undefined,
      lines: { added: 0, removed: 0, files: 0, truncated: false },
    });
    const view = tuiFleetView(testFleet(root, []), undefined, at(0), 120);
    expect(view.root?.work).toBeUndefined();
    expect(view.root?.meta).toBeUndefined();
  });

  it("shows the model's effort and marks the routed session", () => {
    const fleet = testFleet(testRoot({ current: true, effort: "medium" }), [
      runningChild({ effort: "low" }),
    ]);
    const view = tuiFleetView(fleet, undefined, at(0), 200);
    expect(view.root?.meta?.left.text).toBe("Anthropic · Opus 5.5 Medium");
    expect(view.root?.work?.left.text).toBe("current · Delegating to Fixer");
    expect(toneOf(view.root?.work?.left ?? { segments: [] }, "current")).toBe("text");
    expect(view.active[0]?.meta?.left.text).toBe("Anthropic · Opus 5.5 Low");
    expect(view.active[0]?.work?.left.text).not.toContain("current");
  });

  it.each([
    ["an estimated cost", { usd: 8.48, estimated: true }, ["~$8.48"]],
    ["a recorded cost", { usd: 8.48, estimated: false }, []],
    ["no cost", undefined, []],
  ])("marks only a `~` cost for its hover tip: %s", (_name, cost, marked) => {
    const root = testRoot({ ...USAGE, cost });
    const view = tuiFleetView(testFleet(root, []), undefined, at(0), 200);
    const hinted = view.root?.meta?.right.segments.filter((segment) => segment.estimated);
    expect(hinted?.map((segment) => segment.text)).toStrictEqual(marked);
  });

  it("labels a truncated diff as partial", () => {
    const fleet = testFleet(
      testRoot({ lines: { added: 4, removed: 1, files: 1, truncated: true } }),
      [],
    );
    expect(tuiFleetView(fleet, undefined, at(0), 200).root?.work?.right.text).toBe("+4 −1 partial");
  });

  it("reports no session without a fleet", () => {
    const view = tuiFleetView(undefined, undefined, at(0), 80);
    expect(view.header.text).toBe("No session.");
    expect(view.header.segments[0]?.tone).toBe("muted");
  });
});

describe("laneRows", () => {
  it("draws one bar per lane with filled cells only inside the blocks", () => {
    const rows = laneRows(familyLanes(), at(50), 36);
    expect(rows).toHaveLength(3);
    expect(rows[0]?.text.slice(14)).toMatch(/^█+ +█+/u);
    expect(rows.every((row) => row.text.length === 36)).toBe(true);
  });

  it("colors each bar by its block's status and keeps the names aligned", () => {
    const rows = laneRows(familyLanes(), at(50), 36);
    expect(rows[0]?.text.startsWith("Orchestrator  ")).toBe(true);
    expect(
      tuiFleetView(testFleet(testRoot(), []), familyLanes(), at(50), 36).lanesHeader?.text,
    ).toBe("Lanes");
    expect(rows[1]?.text.startsWith("Fixer".padEnd(14))).toBe(true);
    expect(rows[0]?.segments[0]?.tone).toBe("text");
    expect(rows[0]?.segments[0]?.bold).toBe(true);
    expect(rows[1]?.segments[0]?.tone).toBe("muted");
    const bars = (row: { segments: readonly { text: string; tone: string }[] }) =>
      row.segments.filter((segment) => segment.text.includes("█")).map((segment) => segment.tone);
    expect(bars(rows[1] ?? { segments: [] })).toEqual(["done", "running"]);
    expect(bars(rows[2] ?? { segments: [] })).toEqual(["failed"]);
  });

  it("keeps a rounded gap from overflowing the row", () => {
    const view = familyLanes();
    const tight = {
      ...view,
      lanes: [
        lane("ses_tight", "Tight", [
          [0, 1.001],
          [1.002, 2],
        ]),
      ],
    };
    const row = laneRows(tight, at(2), 36)[0];
    expect(row?.text).not.toContain("…");
    expect(row?.text.length).toBe(36);
  });

  it("clips a lane row to a narrow panel width", () => {
    const rows = laneRows(familyLanes(), at(50), 16);
    expect(rows).toHaveLength(3);
    expect(rows.every((row) => row.text.length <= 16)).toBe(true);
  });

  it("draws nothing before the first execution", () => {
    expect(laneRows({ lanes: [], handoffs: [], from: undefined }, at(0), 40)).toStrictEqual([]);
  });
});
