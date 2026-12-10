import { describe, expect, it } from "vitest";

import { clip, laneRows, tuiFleetView } from "../../../../src/modules/agent-fleet/tui/view";
import { runningChild, testFleet, testRoot } from "../ui/fixtures";
import { at, familyLanes } from "../ui/lane-fixtures";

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
    expect(view.header).toContain("2 agents");
    expect(view.header).toContain("2 running");
    expect(view.header).toContain("12.0k tok");
    expect(view.header).toContain("$1.20");
    expect(view.root?.head).toContain("Orchestrator");
    expect(view.root?.head).toContain("running");
    expect(view.root?.head).toContain("20s");
    expect(view.active[0]?.head).toContain("Fixer");
    expect(view.active[0]?.head).toContain("10s");
    expect(view.active[0]?.detail).toContain("Fix the test");
    expect(view.active[0]?.detail).toContain("Opus 5.5");
    expect(view.finished).toStrictEqual([]);
    expect(view.lanes).toStrictEqual([]);
  });

  it("carries the model, tokens, cost, context and changed lines when known", () => {
    const fleet = testFleet(
      testRoot({
        tokens: {
          input: 900,
          output: 100,
          reasoning: 0,
          cacheRead: 0,
          cacheWrite: 0,
          total: 1_000,
        },
        cost: { usd: 0.42, estimated: false },
        context: { used: 1_000, limit: 2_000 },
        lines: { added: 12, removed: 3, files: 2, truncated: false },
      }),
      [],
    );
    const view = tuiFleetView(fleet, undefined, at(0), 200);
    expect(view.root?.head).toContain("1.0k tok");
    expect(view.root?.head).toContain("$0.42");
    expect(view.root?.head).toContain("+12 −3");
    expect(view.root?.detail).toContain("50% ctx");
  });

  it("shows the model's effort and marks the routed session", () => {
    const fleet = testFleet(testRoot({ current: true, effort: "medium" }), [
      runningChild({ effort: "low" }),
    ]);
    const view = tuiFleetView(fleet, undefined, at(0), 200);
    expect(view.root?.detail).toContain("Opus 5.5 Medium");
    expect(view.root?.detail).toContain("current");
    expect(view.active[0]?.detail).toContain("Opus 5.5 Low");
    expect(view.active[0]?.detail).not.toContain("current");
  });

  it("labels a truncated diff as partial", () => {
    const fleet = testFleet(
      testRoot({ lines: { added: 4, removed: 1, files: 1, truncated: true } }),
      [],
    );
    expect(tuiFleetView(fleet, undefined, at(0), 200).root?.head).toContain("+4 −1 partial");
  });

  it("reports no session without a fleet", () => {
    expect(tuiFleetView(undefined, undefined, at(0), 80).header).toBe("No session.");
  });
});

describe("laneRows", () => {
  it("draws one bar per lane with filled cells only inside the blocks", () => {
    const rows = laneRows(familyLanes(), at(50), 36);
    expect(rows).toHaveLength(3);
    expect(rows[0]?.slice(14)).toMatch(/^█+ +█+/u);
    expect(rows.every((row) => row.length === 36)).toBe(true);
  });

  it("clips a lane row to a narrow panel width", () => {
    const rows = laneRows(familyLanes(), at(50), 16);
    expect(rows).toHaveLength(3);
    expect(rows.every((row) => row.length <= 16)).toBe(true);
  });

  it("draws nothing before the first execution", () => {
    expect(laneRows({ lanes: [], handoffs: [], from: undefined }, at(0), 40)).toStrictEqual([]);
  });
});
