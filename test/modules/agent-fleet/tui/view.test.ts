import { describe, expect, it } from "vitest";

import { clip, laneRows, tuiFleetView } from "../../../../src/modules/agent-fleet/tui/view";
import { runningChild, testFleet, testRoot, waitingChild } from "../ui/fixtures";
import { at, familyLanes, lane } from "../ui/lane-fixtures";

/** The tone of the first segment whose text contains `needle`. */
function toneOf(line: { segments: readonly { text: string; tone: string }[] }, needle: string) {
  return line.segments.find((segment) => segment.text.includes(needle))?.tone;
}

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
    expect(view.root?.head.text).toContain("Orchestrator");
    expect(view.root?.head.text).toContain("Running");
    expect(view.root?.head.text).toContain("20s");
    expect(view.active[0]?.head.text).toContain("Fixer");
    expect(view.active[0]?.head.text).toContain("10s");
    expect(view.active[0]?.detail?.text).toContain("Fix the test");
    expect(view.active[0]?.detail?.text).toContain("Opus 5.5");
    expect(view.finishedHeader).toBeUndefined();
    expect(view.finished).toStrictEqual([]);
    expect(view.lanesHeader).toBeUndefined();
    expect(view.lanes).toStrictEqual([]);
  });

  it("aligns the agent and status columns and colors the status by its state", () => {
    const fleet = testFleet(testRoot({ status: "done", endedAt: at(-2) }), [
      runningChild({ agent: "Fixer" }),
      waitingChild({ agent: "Fixer" }),
      runningChild({ sessionID: "ses_done", agent: "Oracle", status: "done", endedAt: at(-1) }),
    ]);
    const view = tuiFleetView(fleet, undefined, at(0), 120);
    const running = view.active[0]?.head;
    const waiting = view.active[1]?.head;
    expect(running?.text.startsWith("Fixer".padEnd(12))).toBe(true);
    expect(waiting?.text.startsWith("Fixer".padEnd(12))).toBe(true);
    expect(toneOf(running ?? { segments: [] }, "Running")).toBe("running");
    expect(toneOf(waiting ?? { segments: [] }, "Waiting")).toBe("waiting");
    expect(toneOf(view.root?.head ?? { segments: [] }, "Done")).toBe("done");
    expect(view.finishedHeader?.text).toBe("Finished (1)");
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
    expect(view.root?.head.text).toContain("50% ctx  1.0k tok");
    expect(view.root?.head.text).toContain("$0.42");
    expect(view.root?.head.text).toContain("+12 −3");
    expect(view.root?.detail?.text).not.toContain("ctx");
  });

  it("keeps a gap between the longest agent name and its status", () => {
    const view = tuiFleetView(testFleet(testRoot({ status: "done" }), []), undefined, at(0), 200);
    expect(view.root?.head.text).toMatch(/^Orchestrator {2}Done/u);
  });

  it("shows the model's effort and marks the routed session", () => {
    const fleet = testFleet(testRoot({ current: true, effort: "medium" }), [
      runningChild({ effort: "low" }),
    ]);
    const view = tuiFleetView(fleet, undefined, at(0), 200);
    expect(view.root?.detail?.text).toContain("Opus 5.5 Medium");
    expect(view.root?.detail?.text).toContain("current");
    expect(toneOf(view.root?.detail ?? { segments: [] }, "current")).toBe("text");
    expect(view.active[0]?.detail?.text).toContain("Opus 5.5 Low");
    expect(view.active[0]?.detail?.text).not.toContain("current");
  });

  it("names the provider right before the model", () => {
    const fleet = testFleet(testRoot({ effort: "medium" }), []);
    const provider = fleet.root.model?.providerName ?? "";
    expect(provider).not.toBe("");
    expect(tuiFleetView(fleet, undefined, at(0), 200).root?.detail?.text).toContain(
      `${provider} · Opus 5.5 Medium`,
    );
  });

  it.each([
    ["an estimated cost", { usd: 8.48, estimated: true }, ["~$8.48"]],
    ["a recorded cost", { usd: 8.48, estimated: false }, []],
    ["no cost", undefined, []],
  ])("marks only a `~` cost for its hover tip: %s", (_name, cost, marked) => {
    const view = tuiFleetView(testFleet(testRoot({ cost }), []), undefined, at(0), 200);
    const hinted = view.root?.head.segments.filter((segment) => segment.estimated);
    expect(hinted?.map((segment) => segment.text)).toStrictEqual(marked);
  });

  it("does not repeat a title the task already opens with", () => {
    const fleet = testFleet(
      testRoot({
        title: "Ship the pricing page",
        task: "Ship the pricing page.",
        taskText: "Ship the pricing page.",
      }),
      [],
    );
    const detail = tuiFleetView(fleet, undefined, at(0), 200).root?.detail?.text;
    expect(detail).toContain("Ship the pricing page.");
    expect(detail?.match(/Ship the pricing page/gu)).toHaveLength(1);
  });

  it("labels a truncated diff as partial", () => {
    const fleet = testFleet(
      testRoot({ lines: { added: 4, removed: 1, files: 1, truncated: true } }),
      [],
    );
    expect(tuiFleetView(fleet, undefined, at(0), 200).root?.head.text).toContain("+4 −1 partial");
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
