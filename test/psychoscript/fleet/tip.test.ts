import { createRequire } from "node:module";

import { describe, expect, it } from "vitest";

import { recordingUi, type Node, type UiSurface } from "./panel-harness";
import type { BlockBox, LaneBox } from "../../../src/modules/agent-fleet/model/lane-geometry";

// The lanes tip's placement arithmetic and its one 250 ms leave grace, proved on synthetic block
// geometry with a fake scheduler — the live anchoring from real blocks is T5b's run.

const require = createRequire(import.meta.url);

interface Placement {
  readonly left: number;
  readonly top: number;
  readonly above: boolean;
  readonly w: number;
  readonly h: number;
}

interface TipRow {
  readonly label: string;
  readonly value: string;
}

interface TipNodeAt {
  readonly scrolls: boolean;
  readonly onHover: (entered: boolean) => void;
}

interface TipModule {
  readonly TIP_WIDTH: number;
  readonly GRACE_SECONDS: number;
  readonly tipHeightForRows: (rows: readonly TipRow[]) => number;
  readonly tipScrolls: (rows: readonly TipRow[]) => boolean;
  readonly tipPlacement: (
    block: Readonly<{ left: number; top: number; width: number; height: number }>,
    region: Readonly<{
      width: number;
      height: number;
      labelRight?: number;
      axisBottom?: number;
    }>,
    tipHeight: number,
    scrollX: number,
  ) => Placement;
  readonly createTipController: (deps: {
    readonly after: (seconds: number, run: () => void) => number;
    readonly stop: (handle: number) => void;
    readonly onChange: () => void;
  }) => {
    readonly enter: (placement: Placement) => boolean;
    readonly leave: () => void;
    readonly enterTip: () => void;
    readonly focus: (placement: Placement) => boolean;
    readonly releaseFocus: () => void;
    readonly place: (placement: Placement) => void;
    readonly close: () => void;
    readonly state: () => Readonly<{
      open: boolean;
      placement: Placement | undefined;
      owner: "hover" | "focus" | undefined;
    }>;
  };
  readonly tipNode: (
    ui: UiSurface,
    placement: Placement,
    lines: readonly TipRow[],
    at: TipNodeAt,
  ) => Node;
}

// SAFETY: gui/lib/fleet/tip.js is plain CommonJS, so a runtime require is the only loader; the
// declared shape repeats its `module.exports`, and these tests check it by behavior.
const tip = require("../../../gui/lib/fleet/tip.js") as TipModule;
// SAFETY: the panel's pure view module is CommonJS; these tests exercise its real row builder.
const viewModel = require("../../../gui/lib/fleet-view/view.js") as {
  readonly blockTip: (lane: LaneBox, block: BlockBox, i18n: undefined) => readonly TipRow[];
};

interface Scheduler {
  readonly after: (seconds: number, run: () => void) => number;
  readonly stop: (handle: number) => void;
  readonly pending: () => number;
  readonly seconds: () => ReadonlyArray<number>;
  readonly run: () => void;
}

function scheduler(): Scheduler {
  const live = new Map<number, { readonly seconds: number; readonly run: () => void }>();
  let next = 1;
  return {
    after: (seconds, run) => {
      const id = next;
      next += 1;
      live.set(id, { seconds, run });
      return id;
    },
    stop: (handle) => {
      live.delete(handle);
    },
    pending: () => live.size,
    seconds: () => [...live.values()].map((wake) => wake.seconds),
    run: () => {
      const due = [...live.entries()];
      live.clear();
      for (const [, wake] of due) wake.run();
    },
  };
}

const REGION = { width: 400, height: 300 } as const;

function placementAt(left: number, top: number): Placement {
  return tip.tipPlacement({ left, top, width: 50, height: 20 }, REGION, 62, 0);
}

describe("the tip's content", () => {
  const start = new Date(2026, 0, 2, 3, 4, 5).getTime();
  const block: BlockBox = {
    id: "block-a",
    x: 0,
    width: 80,
    start,
    end: start + 65_000,
    status: "done",
    label: "Short label",
    text: "Full prompt",
    labelWidth: 80,
    live: false,
  };
  const root: LaneBox = {
    sessionID: "ses_root",
    agent: "Orchestrator",
    title: undefined,
    root: true,
    blocks: [block],
  };

  it("builds prompt, status, start-with-seconds and duration rows with shared formatters", () => {
    expect(viewModel.blockTip(root, block, undefined)).toEqual([
      { label: "Prompt", value: "Full prompt" },
      { label: "Status", value: "Done" },
      { label: "Started", value: "03:04:05" },
      { label: "Duration", value: "1m 05s" },
    ]);
  });

  it("uses Task off the root and falls back through label, title, then Not recorded", () => {
    const child = { ...root, root: false, title: "Lane title" };
    expect(
      viewModel.blockTip(child, { ...block, text: undefined, label: "Short label" }, undefined)[0],
    ).toEqual({ label: "Task", value: "Short label" });
    expect(
      viewModel.blockTip(child, { ...block, text: undefined, label: undefined }, undefined)[0],
    ).toEqual({ label: "Task", value: "Lane title" });
    expect(
      viewModel.blockTip(
        { ...child, title: undefined },
        { ...block, text: undefined, label: undefined },
        undefined,
      )[0],
    ).toEqual({ label: "Task", value: "Not recorded" });
  });
});

describe("the tip's grace", () => {
  function controller() {
    const ticks = scheduler();
    let changes = 0;
    const ctrl = tip.createTipController({
      ...ticks,
      onChange: () => {
        changes += 1;
      },
    });
    return { ticks, ctrl, changes: () => changes };
  }

  it("closes 250 ms after the pointer leaves, and re-entering cancels", () => {
    const { ticks, ctrl } = controller();
    ctrl.enter(placementAt(10, 100));
    expect(ctrl.state().open).toBe(true);

    ctrl.leave();
    expect(ticks.seconds()).toEqual([0.25]);
    ctrl.enter(placementAt(20, 100));
    expect(ticks.pending()).toBe(0);
    ticks.run();
    expect(ctrl.state().open).toBe(true);

    ctrl.leave();
    ticks.run();
    expect(ctrl.state().open).toBe(false);
    expect(ctrl.state().placement).toBeUndefined();
  });

  it("focus beats hover: hover neither steals nor starts the timer while focus owns it", () => {
    const { ticks, ctrl } = controller();
    const focused = placementAt(10, 100);
    expect(ctrl.focus(focused)).toBe(true);
    expect(ctrl.enter(placementAt(200, 100))).toBe(false);
    expect(ctrl.state().placement).toEqual(focused);
    expect(ctrl.state().owner).toBe("focus");

    ctrl.leave();
    expect(ticks.pending()).toBe(0);
    ticks.run();
    expect(ctrl.state().open).toBe(true);

    ctrl.releaseFocus();
    expect(ctrl.state().open).toBe(false);
  });

  it("collapsing closes at once, with no timer left armed", () => {
    const { ticks, ctrl } = controller();
    ctrl.enter(placementAt(10, 100));
    ctrl.leave();
    expect(ticks.pending()).toBe(1);

    ctrl.close();
    expect(ctrl.state().open).toBe(false);
    expect(ticks.pending()).toBe(0);
    ticks.run();
    expect(ctrl.state().open).toBe(false);
  });
});

describe("the tip's node", () => {
  function findKey(node: Node | null, key: string): Node | undefined {
    if (node === null) return undefined;
    if (node.props["key"] === key) return node;
    for (const child of node.children) {
      const found = findKey(child, key);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  const PLACEMENT: Placement = { left: 10, top: 20, above: true, w: 300, h: 120 };
  const ROWS: readonly TipRow[] = [
    { label: "Task", value: "Short task" },
    { label: "Status", value: "Done" },
  ];

  it("pins at its placement and gives the task row the rule and the scroll", () => {
    const recorded = recordingUi();
    let hovered: boolean | undefined;
    const node = tip.tipNode(recorded.ui, PLACEMENT, ROWS, {
      scrolls: true,
      onHover: (entered) => {
        hovered = entered;
      },
    });

    expect(node.props).toMatchObject({
      key: "tip",
      role: "region",
      label: "Execution details",
      pin: { left: 10, top: 20 },
      w: 300,
      h: 120,
    });
    // Only a frame carries a border, so the separated first row is one, laid out as a row.
    expect(findKey(node, "tip-row-0")?.props).toMatchObject({
      direction: "row",
      pb: 7,
      mb: 4,
      border: "border-weak",
      borderSides: [0, 0, 1, 0],
    });
    expect(findKey(node, "tip-row-1")?.props).not.toHaveProperty("border");
    expect(findKey(node, "tip-value-scroll-0")?.props).toMatchObject({
      scrollY: true,
      focusable: true,
    });
    expect(findKey(node, "tip-label-0")?.content).toBe("Task");
    expect(findKey(node, "tip-value-0")?.content).toBe("Short task");

    // SAFETY: the tip frame declares this hover handler; the event is the one the host sends.
    const onHover = node.props["onHover"] as unknown as (event: { entered: boolean }) => void;
    onHover({ entered: true });
    expect(hovered).toBe(true);
  });

  it("leaves a short task unscrollable and unfocusable", () => {
    const recorded = recordingUi();
    const node = tip.tipNode(recorded.ui, PLACEMENT, ROWS, {
      scrolls: false,
      onHover: () => {},
    });
    expect(findKey(node, "tip-value-scroll-0")?.props).toMatchObject({
      scrollY: false,
      focusable: false,
    });
  });
});
