import { createRequire } from "node:module";

import { describe, expect, it } from "vitest";

import { recordingUi, texts, type Node, type UiSurface } from "./panel-harness";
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
  readonly tipHeightForRows: (rows: number) => number;
  readonly tipPlacement: (
    block: Readonly<{ left: number; top: number; width: number; height: number }>,
    region: Readonly<{ width: number; height: number }>,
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

describe("the tip's placement", () => {
  it("sits above the block when there is room, offset by the plot's scroll", () => {
    const placed = tip.tipPlacement(
      { left: 100, top: 100, width: 50, height: 20 },
      { width: 800, height: 300 },
      62,
      30,
    );
    expect(placed).toEqual({ left: 70, top: 38, above: true, w: 340, h: 62 });
  });

  it("sits below the block when above has no room", () => {
    const placed = tip.tipPlacement({ left: 100, top: 20, width: 50, height: 20 }, REGION, 62, 0);
    expect(placed.above).toBe(false);
    expect(placed.top).toBe(40);
  });

  it("clamps inside the region at both horizontal edges", () => {
    expect(
      tip.tipPlacement({ left: 1_000, top: 100, width: 50, height: 20 }, REGION, 62, 0).left,
    ).toBe(60);
    expect(
      tip.tipPlacement({ left: 10, top: 100, width: 50, height: 20 }, REGION, 62, 100).left,
    ).toBe(0);
  });

  it("clamps inside the region at the bottom edge", () => {
    const placed = tip.tipPlacement(
      { left: 0, top: 50, width: 50, height: 20 },
      { width: 400, height: 120 },
      62,
      0,
    );
    expect(placed.above).toBe(false);
    expect(placed.top).toBe(58);
  });

  it("heights its rows as padding plus one line each", () => {
    expect(tip.tipHeightForRows(0)).toBe(8);
    expect(tip.tipHeightForRows(3)).toBe(62);
    expect(tip.TIP_WIDTH).toBe(340);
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

  it("entering the tip itself cancels the grace", () => {
    const { ticks, ctrl } = controller();
    ctrl.enter(placementAt(10, 100));
    ctrl.leave();
    ctrl.enterTip();
    expect(ticks.pending()).toBe(0);
    ticks.run();
    expect(ctrl.state().open).toBe(true);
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

describe("the tip node", () => {
  it("is a named region pin with structured rows and no key handler of its own", () => {
    const ui = recordingUi();
    const placed = placementAt(10, 100);
    const node = tip.tipNode(ui.ui, placed, [{ label: "Task", value: "fix it" }], {
      scrolls: false,
      onHover: () => undefined,
    });
    expect(node.props["role"]).toBe("region");
    expect(node.props["label"]).toBe("Execution details");
    expect(node.props["pin"]).toEqual({ left: 10, top: 38 });
    expect(node.props["w"]).toBe(340);
    expect(node.props["focusable"]).toBe(false);
    expect(node.props["keys"]).toBeUndefined();
    expect(texts(node)).toEqual(["Task", "fix it"]);
  });
});
