import { createRequire } from "node:module";

import { describe, expect, it } from "vitest";

import {
  type BlockBox,
  type LaneBox,
  handoffPath,
} from "../../../src/modules/agent-fleet/model/lane-geometry";
import type { LanesView } from "../../../src/modules/agent-fleet/model/types";
import { checkMemoVersion } from "../stub-host";
import { T0, recordingUi, texts, type Node, type UiSurface } from "./panel-harness";

const require = createRequire(import.meta.url);

type I18n = Readonly<{
  Date: (ms: number, style: string) => string;
  Number: (value: number) => string;
}>;
interface StoreValue<T> {
  readonly Get: () => T;
  readonly Set: (value: T) => void;
  readonly Version: () => number;
  readonly Changed: {
    readonly Connect: (callback: (value: T | null) => void) => { readonly Disconnect: () => void };
  };
}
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

interface Tip {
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
}
interface Motion {
  readonly start: (key: string, curve: string, duration: number, delay?: number) => boolean;
  readonly move: (
    key: string,
    curve: string,
    duration: number,
    from: number,
    to: number,
  ) => boolean;
  readonly progress: (key: string) => number;
  readonly value: (key: string, target: number) => number;
  readonly cancel: (key: string) => void;
  readonly setLanesVisible: (visible: boolean) => void;
  readonly sync: () => void;
  readonly serial: () => number;
  readonly dispose: () => void;
}
interface RegionDeps {
  readonly state: StoreValue<Readonly<{ open: boolean; height: number }>>;
  readonly zoom: StoreValue<number>;
  readonly announce: (message: string, politeness?: string) => void;
  readonly focus: (key: string) => void;
  readonly invalidate: () => void;
  readonly motion: Motion;
  readonly tip: Tip;
  readonly tipText: (lane: LaneBox, block: BlockBox, i18n: I18n | undefined) => readonly TipRow[];
}
interface View {
  readonly dark: boolean;
  readonly reducedMotion: boolean;
  readonly Memo: (
    key: string,
    version: string | number | boolean | null | undefined,
    build: () => Node | null | undefined,
  ) => Node | null;
}
interface Region {
  readonly mount: (
    ui: UiSurface,
    view: View,
    lanes: LanesView,
    now: number,
    width: number,
    height: number,
    active: boolean,
    i18n: I18n | undefined,
  ) => Node | undefined;
  readonly isOpen: () => boolean;
  readonly dispose: () => void;
}

interface LanesModule {
  readonly MIN_LANES_HEIGHT: number;
  readonly DEFAULT_LANES_HEIGHT: number;
  readonly LANE_KEY_STEP: number;
  readonly LANES_RESERVED: number;
  readonly LANE_LABEL_WIDTH: number;
  readonly LANE_AXIS_HEIGHT: number;
  readonly LANE_BLOCK_HEIGHT: number;
  readonly LANE_BLOCK_INSET: number;
  readonly LANE_BLOCK_RADIUS: number;
  readonly LANE_HANDLE_HEIGHT: number;
  readonly LANE_BAR_HEIGHT: number;
  readonly heightBounds: (panelHeight: number) => Readonly<{ min: number; max: number }>;
  readonly clampHeight: (value: number, panelHeight: number) => number;
  readonly keyboardHeight: (
    key: string,
    current: number,
    panelHeight: number,
  ) => number | undefined;
  readonly heightLabel: (height: number, panelHeight: number) => string;
  readonly scrollState: (
    current: number,
    maxX: number,
    dx: number,
  ) => Readonly<{ x: number; pinned: boolean }>;
  readonly followOffset: (pinned: boolean, scale: string, current: number, maxX: number) => number;
  readonly scrollLimits: (
    contentWidth: number,
    contentHeight: number,
    viewportWidth: number,
    viewportHeight: number,
  ) => Readonly<{ maxX: number; maxY: number }>;
  readonly regionViewport: (panelWidth: number) => number;
  readonly scaleForKey: (key: string, current: string) => string | undefined;
  readonly laneMetrics: (
    index: number,
  ) => Readonly<{ laneTop: number; blockTop: number; centerY: number }>;
  readonly segmentHitsWindow: (
    a: readonly number[],
    b: readonly number[],
    win: Readonly<{ left: number; right: number; top: number; bottom: number }>,
  ) => boolean;
  readonly connectorInWindow: (
    d: string,
    win: Readonly<{ left: number; right: number; top: number; bottom: number }>,
  ) => boolean;
  readonly blockText: (lane: LaneBox, block: BlockBox) => string | undefined;
  readonly blockAccessibleLabel: (lane: LaneBox, block: BlockBox) => string;
  readonly blockTone: (status: BlockBox["status"]) => Readonly<{
    fill: string;
    border: string;
    text: string;
  }>;
  readonly createLanesRegion: (deps: RegionDeps) => Region;
}

// SAFETY: the Psychoscript view is CommonJS; this is the surface the tests exercise.
const lanesModule = require("../../../gui/lib/fleet/lanes.js") as LanesModule;

const BLOCK: BlockBox = {
  id: "block-a",
  x: 20,
  width: 80,
  start: 1_000,
  end: 5_000,
  status: "done",
  label: "Fix the parser",
  text: "Fix the parser\nand its tests",
  labelWidth: 80,
  live: false,
};
const LANE: LaneBox = {
  sessionID: "ses_child",
  agent: "Fixer",
  title: "Parser work",
  root: false,
  blocks: [BLOCK],
};

describe("lane measurements and height state", () => {
  it("clamps at 96 and max(96, panel minus 160), rounding", () => {
    expect(lanesModule.heightBounds(800)).toEqual({ min: 96, max: 640 });
    expect(lanesModule.heightBounds(100)).toEqual({ min: 96, max: 96 });
    expect(lanesModule.clampHeight(20, 800)).toBe(96);
    expect(lanesModule.clampHeight(999, 800)).toBe(640);
    expect(lanesModule.clampHeight(176.4, 800)).toBe(176);
  });

  it("maps resize keys and announces the value and bounds in the handle label", () => {
    expect(lanesModule.keyboardHeight("ArrowUp", 176, 800)).toBe(200);
    expect(lanesModule.keyboardHeight("ArrowDown", 176, 800)).toBe(152);
    expect(lanesModule.keyboardHeight("Home", 176, 800)).toBe(96);
    expect(lanesModule.keyboardHeight("End", 176, 800)).toBe(640);
    expect(lanesModule.keyboardHeight("Enter", 176, 800)).toBeUndefined();
    expect(lanesModule.heightLabel(176, 800)).toBe("Agent Lanes height, 176 px (96–640)");
  });
});

describe("lane scrolling and controls", () => {
  it("moves the mirror by deltas and pins only at the maximum", () => {
    expect(lanesModule.scrollState(0, 200, 100)).toEqual({ x: 100, pinned: false });
    expect(lanesModule.scrollState(0, 200, 196)).toEqual({ x: 196, pinned: true });
    expect(lanesModule.scrollState(200, 200, -20)).toEqual({ x: 180, pinned: false });
    expect(lanesModule.scrollState(0, 200, 500)).toEqual({ x: 200, pinned: true });
    expect(lanesModule.scrollState(100, 200, -500)).toEqual({ x: 0, pinned: false });
    // No overflow at all (Fit) is always pinned.
    expect(lanesModule.scrollState(0, 0, -10)).toEqual({ x: 0, pinned: true });
  });

  it("gives the track the whole panel minus the label column", () => {
    expect(lanesModule.regionViewport(780)).toBe(688);
    expect(lanesModule.regionViewport(320)).toBe(228);
    expect(lanesModule.regionViewport(10)).toBe(1);
  });

  it("re-pins only in Detail and computes both scroll limits", () => {
    expect(lanesModule.followOffset(true, "detail", 20, 200)).toBe(200);
    expect(lanesModule.followOffset(false, "detail", 20, 200)).toBe(20);
    expect(lanesModule.followOffset(true, "fit", 20, 200)).toBe(20);
    expect(lanesModule.scrollLimits(500, 300, 444, 176)).toEqual({ maxX: 56, maxY: 124 });
    expect(lanesModule.scrollLimits(200, 100, 444, 176)).toEqual({ maxX: 0, maxY: 0 });
  });
});

describe("lane block contracts", () => {
  it("uses the execution label, lane title fallback and safe accessible name", () => {
    expect(lanesModule.blockText(LANE, BLOCK)).toBe("Fix the parser");
    expect(lanesModule.blockAccessibleLabel(LANE, BLOCK)).toBe("Fixer: Fix the parser, Done");
    expect(lanesModule.blockText(LANE, { ...BLOCK, label: undefined })).toBe("Parser work");
    expect(lanesModule.blockAccessibleLabel(LANE, { ...BLOCK, label: undefined })).toBe(
      "Fixer: Parser work, Done",
    );
    expect(
      lanesModule.blockAccessibleLabel(
        { ...LANE, title: undefined },
        { ...BLOCK, label: undefined },
      ),
    ).toBe("Fixer: Execution, Done");
  });
});

// The region mounted for real: the recording `ui` validates every node against the
// vendored contract, and the wheel, key, press and hover handlers are the ones the
// host would call. Nothing here renders a picture; it checks the tree that draws one.

const PANEL_WIDTH = 400;
const PANEL_HEIGHT = 400;
const REGION_HEIGHT = 96;
const ZOOM = 5;

const LANES_VIEW: LanesView = {
  from: T0,
  handoffs: [
    {
      id: "handoff-1",
      childID: "ses_child",
      at: T0 + 20_000,
      blockID: "child-running",
      kind: "delegate",
    },
  ],
  lanes: [
    {
      sessionID: "ses_root",
      agent: "Orchestrator",
      title: "Root work",
      root: true,
      blocks: [
        {
          id: "root-done",
          start: T0,
          end: T0 + 10_000,
          status: "done",
          label: "Plan",
          text: "Plan the work",
        },
        {
          id: "root-running",
          start: T0 + 30_000,
          end: undefined,
          status: "running",
          label: "Work",
          text: "Work",
        },
      ],
    },
    {
      sessionID: "ses_child",
      agent: "Fixer",
      title: "Child work",
      root: false,
      blocks: [
        {
          id: "child-done",
          start: T0 + 5_000,
          end: T0 + 15_000,
          status: "done",
          label: "Fix",
          text: "Fix it",
        },
        {
          id: "child-waiting",
          start: T0 + 16_000,
          end: T0 + 18_000,
          status: "waiting",
          label: "Ask",
          text: "Ask",
        },
        {
          id: "child-failed",
          start: T0 + 19_000,
          end: T0 + 21_000,
          status: "failed",
          label: "Break",
          text: "Break",
        },
        {
          id: "child-unknown",
          start: T0 + 22_000,
          end: T0 + 24_000,
          status: "unknown",
          label: "Lost",
          text: "Lost",
        },
        {
          id: "child-running",
          start: T0 + 25_000,
          end: undefined,
          status: "running",
          label: "Run",
          text: "Run",
        },
      ],
    },
    {
      sessionID: "ses_third",
      agent: "Reviewer",
      title: "Third work",
      root: false,
      blocks: [
        {
          id: "third-done",
          start: T0 + 2_000,
          end: T0 + 8_000,
          status: "done",
          label: "Read",
          text: "Read",
        },
      ],
    },
  ],
};

/** The geometry's width for a now, as the model builds it at the default zoom in Detail. */
function widthAt(now: number): number {
  const viewport = lanesModule.regionViewport(PANEL_WIDTH);
  return Math.max(viewport, ((now - T0) / 1000) * ZOOM + 32);
}

function maxXAt(now: number): number {
  return widthAt(now) - lanesModule.regionViewport(PANEL_WIDTH);
}

/** A stored value as the host keeps one: its `Changed` fires with null, not with the new value. */
function storeValue<T>(initial: T): StoreValue<T> {
  let value = initial;
  const callbacks = new Set<(value: T | null) => void>();
  return {
    Get: () => value,
    Set: (next) => {
      value = next;
      for (const callback of callbacks) callback(null);
    },
    Version: () => 0,
    Changed: {
      Connect: (callback) => {
        callbacks.add(callback);
        return { Disconnect: () => callbacks.delete(callback) };
      },
    },
  };
}

function fakeMotion(): Motion {
  return {
    start: () => true,
    move: () => true,
    progress: () => 1,
    value: (_key, target) => target,
    cancel: () => {},
    setLanesVisible: () => {},
    sync: () => {},
    serial: () => 0,
    dispose: () => {},
  };
}

function fakeTip(): Tip {
  let placement: Placement | undefined;
  let owner: "hover" | "focus" | undefined;
  const show = (next: Placement, by: "hover" | "focus"): boolean => {
    placement = next;
    owner = by;
    return true;
  };
  return {
    enter: (next) => show(next, "hover"),
    leave: () => {},
    enterTip: () => {},
    focus: (next) => show(next, "focus"),
    releaseFocus: () => {
      owner = undefined;
      placement = undefined;
    },
    place: (next) => {
      placement = next;
    },
    close: () => {
      owner = undefined;
      placement = undefined;
    },
    state: () => ({ open: placement !== undefined, placement, owner }),
  };
}

interface CountingView extends View {
  readonly builds: (key: string) => number;
}

function memoView(): CountingView {
  const versions = new Map<string, string | number | boolean | null | undefined>();
  const kept = new Map<string, Node | null>();
  const counts = new Map<string, number>();
  return {
    dark: true,
    reducedMotion: false,
    Memo: (key, version, build) => {
      // The host's own budget, enforced as the real Desktop does: a version past it throws and
      // would stop the whole plugin half, not just this region.
      checkMemoVersion(key, version);
      if (versions.has(key) && versions.get(key) === version) return kept.get(key) ?? null;
      versions.set(key, version);
      counts.set(key, (counts.get(key) ?? 0) + 1);
      const node = build() ?? null;
      kept.set(key, node);
      return node;
    },
    builds: (key) => counts.get(key) ?? 0,
  };
}

interface MountedRegion {
  readonly region: Region;
  readonly tip: Tip;
  readonly view: CountingView;
  readonly mount: (now: number, lanes?: LanesView) => Node;
}

function mountRegion(
  lanes: LanesView = LANES_VIEW,
  motion: Motion = fakeMotion(),
  regionHeight: number = REGION_HEIGHT,
): MountedRegion {
  const ui = recordingUi();
  const view = memoView();
  const tip = fakeTip();
  const region = lanesModule.createLanesRegion({
    state: storeValue<Readonly<{ open: boolean; height: number }>>({
      open: true,
      height: regionHeight,
    }),
    zoom: storeValue(ZOOM),
    announce: () => {},
    focus: () => {},
    invalidate: () => {},
    motion,
    tip,
    tipText: () => [{ label: "Task", value: "Child task" }],
  });
  return {
    region,
    tip,
    view,
    mount: (now, next) => {
      const node = region.mount(
        ui.ui,
        view,
        next ?? lanes,
        now,
        PANEL_WIDTH,
        PANEL_HEIGHT,
        true,
        undefined,
      );
      if (node === undefined) throw new Error("the lanes region did not mount");
      return node;
    },
  };
}

/** Every key in a tree, in draw order. */
function allKeys(node: Node | null | undefined): string[] {
  if (node === null || node === undefined) return [];
  const key = node.props["key"];
  const keys = key === undefined ? [] : [String(key)];
  for (const child of node.children) keys.push(...allKeys(child));
  return keys;
}

/** The first node carrying a props key, depth first. */
function findKey(node: Node | null | undefined, key: string): Node | undefined {
  if (node === null || node === undefined) return undefined;
  if (node.props["key"] === key) return node;
  for (const child of node.children) {
    const found = findKey(child, key);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** The canvas op fields these tests read; a canvas's ops are the contract's CanvasOp list. */
interface CanvasOpView {
  readonly kind?: string;
  readonly fill?: string;
  readonly stroke?: string;
  readonly color?: string;
  readonly dash?: number[];
}

function pinLeft(node: Node | undefined): number {
  // SAFETY: a pinned node's pin is the host's UiPin record, which this test reads by field.
  const pin = node?.props["pin"] as Readonly<Record<string, number>> | undefined;
  return pin?.["left"] ?? Number.NaN;
}

interface WheelEvent {
  readonly kind: string;
  readonly x?: number;
  readonly dx?: number;
  readonly dy?: number;
  readonly shift?: boolean;
}

/** The plot's wheel handler, as the host would call it. */
function wheelHandler(node: Node): (event: WheelEvent) => void {
  // SAFETY: the plot declares this wheel handler; the event repeats the shape the contract sends.
  return node.props["onScroll"] as unknown as (event: WheelEvent) => void;
}

describe("the mounted lanes region", () => {
  it("opens Detail at the newest end, follows growth, and stops until the user scrolls back", () => {
    const mounted = mountRegion();
    let tree = mounted.mount(T0 + 120_000);
    expect(pinLeft(findKey(tree, "lanes-track"))).toBe(92 - maxXAt(T0 + 120_000));

    const plot = findKey(tree, "lanes-plot");
    expect(plot?.kind).toBe("canvas");
    // The host must not own an offset: no scroll container, only the canvas's wheel.
    expect(plot?.props["scrollX"]).toBeUndefined();
    expect(plot?.props["scrollY"]).toBeUndefined();

    // Each render carries the wheel handler with the limits of its own frame.
    const wheel = (): ((event: WheelEvent) => void) => {
      const current = findKey(tree, "lanes-plot");
      if (current === undefined) throw new Error("missing plot");
      return wheelHandler(current);
    };

    // The host's own offset is always 0 at open; it is not an input, so it cannot unpin.
    wheel()({ kind: "scroll", x: 0, dx: 0 });
    tree = mounted.mount(T0 + 120_000);
    expect(pinLeft(findKey(tree, "lanes-track"))).toBe(92 - maxXAt(T0 + 120_000));

    // Growth while pinned keeps the newest end in view.
    tree = mounted.mount(T0 + 130_000);
    expect(pinLeft(findKey(tree, "lanes-track"))).toBe(92 - maxXAt(T0 + 130_000));

    // The host's deltas move the content: a positive one brings earlier time into view.
    // A user scroll leaves the end; later growth no longer moves the view.
    wheel()({ kind: "scroll", dx: 100 });
    tree = mounted.mount(T0 + 130_000);
    expect(pinLeft(findKey(tree, "lanes-track"))).toBe(92 - (maxXAt(T0 + 130_000) - 100));

    // Coming back to the end re-pins it.
    wheel()({ kind: "scroll", dx: -100 });
    tree = mounted.mount(T0 + 140_000);
    expect(pinLeft(findKey(tree, "lanes-track"))).toBe(92 - maxXAt(T0 + 140_000));

    // Vertical wheel scrolls the lanes, and the sticky labels follow by the same offset.
    wheel()({ kind: "scroll", dy: -40 });
    tree = mounted.mount(T0 + 140_000);
    expect(findKey(tree, "lanes-labels")?.props["pin"]).toEqual({ left: 0, top: 22 - 10 });

    // Shift maps the vertical wheel onto time.
    const before = pinLeft(findKey(tree, "lanes-track"));
    wheel()({ kind: "scroll", dy: 20, shift: true });
    tree = mounted.mount(T0 + 140_000);
    expect(pinLeft(findKey(tree, "lanes-track"))).toBe(before + 20);
  });

  it("scrolls the focused plot with arrows, Home and End, and still resizes from the handle", () => {
    const mounted = mountRegion();
    let tree = mounted.mount(T0 + 120_000);
    const frame = findKey(tree, "lanes");
    if (frame === undefined) throw new Error("missing lanes frame");
    // SAFETY: the lanes frame declares this key handler; the event is the one the host routes.
    const onKey = frame.props["onKey"] as unknown as (event: {
      key: string;
      keyName: string;
    }) => void;

    onKey({ key: "lanes-plot", keyName: "ArrowLeft" });
    tree = mounted.mount(T0 + 120_000);
    expect(pinLeft(findKey(tree, "lanes-track"))).toBe(92 - (maxXAt(T0 + 120_000) - 40));

    onKey({ key: "lanes-plot", keyName: "End" });
    tree = mounted.mount(T0 + 120_000);
    expect(pinLeft(findKey(tree, "lanes-track"))).toBe(92 - maxXAt(T0 + 120_000));

    onKey({ key: "lanes-plot", keyName: "Home" });
    tree = mounted.mount(T0 + 120_000);
    expect(pinLeft(findKey(tree, "lanes-track"))).toBe(92);

    onKey({ key: "lanes-height", keyName: "ArrowUp" });
    tree = mounted.mount(T0 + 120_000);
    expect(findKey(tree, "lanes-plot")?.props["h"]).toBe(REGION_HEIGHT + 24);
  });

  it("resizes by a drag's whole distance and keeps the height the drag set", () => {
    const mounted = mountRegion();
    const height = () => findKey(mounted.mount(T0 + 120_000), "lanes-plot")?.props["h"];
    const handle = findKey(mounted.mount(T0 + 120_000), "lanes-height");
    // SAFETY: the handle declares this drag handler; the events repeat the fields the host sends,
    // which leave the button out and measure `y` from the handle.
    const drag = handle?.props["onDrag"] as unknown as (event: {
      phase: string;
      y?: number;
      dy?: number;
    }) => void;

    drag({ phase: "down", y: 4 });
    drag({ phase: "move", y: -6, dy: -10 });
    drag({ phase: "move", y: 4, dy: -30 });
    expect(height()).toBe(REGION_HEIGHT + 30);
    drag({ phase: "up" });
    drag({ phase: "move", y: 4, dy: 20 });
    expect(height()).toBe(REGION_HEIGHT + 30);
  });

  it("zooms one step per press", () => {
    const mounted = mountRegion();
    const press = () => {
      // SAFETY: the zoom button declares this press handler, which takes no arguments.
      const zoomIn = findKey(mounted.mount(T0 + 120_000), "lanes-zoom-in")?.props[
        "onPress"
      ] as unknown as () => void;
      zoomIn();
    };
    const trackWidth = () => findKey(mounted.mount(T0 + 120_000), "lanes-track")?.props["w"];
    const widths = [trackWidth()];
    press();
    widths.push(trackWidth());
    press();
    widths.push(trackWidth());
    expect(widths).toEqual([...widths].sort((left, right) => Number(left) - Number(right)));
    expect(new Set(widths).size).toBe(3);
  });

  it("makes the blocks pressable again when the lanes reopen on unchanged data", () => {
    const mounted = mountRegion();
    const toggle = (tree: Node) => {
      // SAFETY: the toggle declares this press handler, which takes no arguments.
      const press = findKey(tree, "lanes-toggle")?.props["onPress"] as unknown as () => void;
      press();
      return mounted.mount(T0 + 120_000);
    };
    const block = (tree: Node) => findKey(tree, "lane-block:child-running")?.props;
    const opened = mounted.mount(T0 + 120_000);
    expect(block(opened)?.["focusable"]).toBe(true);
    // Closing also drops an open tip, so the closed track differs from the one last drawn.
    // SAFETY: the block declares this press handler; the region reads none of the event's fields.
    const press = block(opened)?.["onPress"] as unknown as () => void;
    press();

    const closed = toggle(mounted.mount(T0 + 120_000));
    expect(findKey(closed, "lanes-toggle")?.props["label"]).toMatch(/collapsed$/);
    const reopened = toggle(closed);
    expect(findKey(reopened, "lanes-toggle")?.props["label"]).toMatch(/expanded$/);
    expect(block(reopened)).toMatchObject({ focusable: true, disabled: false });
  });

  it("hides axis labels scrolled past the agent names under the corner", () => {
    const plot = findKey(mountRegion().mount(T0 + 120_000), "lanes-plot");
    const keys = plot?.children.map((child) => child.props["key"]) ?? [];
    expect(keys.indexOf("lanes-axis-corner")).toBeGreaterThan(keys.indexOf("lanes-axis-ticks"));
  });

  it("draws the block variants, the pinned connector layers and the tip", () => {
    const mounted = mountRegion();
    // Early enough that every seeded block is inside the plot: past the end, the newest blocks
    // fill the width and the window draws only those.
    const at = T0 + 30_000;
    const tree = mounted.mount(at);
    const nowX = widthAt(at) - 24;

    const background = (id: string) => findKey(tree, `lane-block-bg:${id}`);
    expect(background("root-done")?.props).toMatchObject({
      fill: "surface-2",
      border: "border-base",
      borderWidth: 1,
    });
    expect(background("child-running")?.props).toMatchObject({
      fill: "text-interactive",
      opacity: 0.16,
    });
    expect(background("child-waiting")?.props).toMatchObject({ fill: "status-warning" });
    expect(background("child-failed")?.props).toMatchObject({ fill: "status-danger" });
    // An interrupted execution is drawn by the dashed-unknown layer, not a filled box.
    expect(background("child-unknown")).toBeUndefined();
    expect(findKey(tree, "lane-block-border:child-running")?.props).toMatchObject({
      border: "text-interactive",
      borderWidth: 1,
      opacity: 0.42,
    });

    // SAFETY: a canvas's ops are the contract's CanvasOp list, read here by kind and paint.
    const canvasOps = (key: string) =>
      findKey(tree, key)?.props["shapes"] as unknown as ReadonlyArray<CanvasOpView>;
    expect(canvasOps("lanes-block-edges")).toContainEqual(
      expect.objectContaining({ kind: "rect", fill: "text-interactive" }),
    );
    expect(canvasOps("lanes-block-edges")).toContainEqual(
      expect.objectContaining({ kind: "polygon", fill: "status-warning" }),
    );
    expect(canvasOps("lanes-block-edges")).toContainEqual(
      expect.objectContaining({ kind: "polygon", fill: "status-danger" }),
    );
    expect(canvasOps("lanes-unknown-blocks")).toContainEqual(
      expect.objectContaining({ kind: "rect", stroke: "border-strong", dash: [2, 2] }),
    );

    // Every full-track canvas sits at the track's origin: in flow, one would push the next below it.
    for (const key of ["lanes-block-edges", "lanes-unknown-blocks"]) {
      expect(findKey(tree, key)?.props["pin"]).toEqual({ left: 0, top: 0 });
    }

    // Connectors are pinned at the track's origin, above the rows and under the labels.
    const quiet = findKey(tree, "lanes-connectors-quiet");
    expect(quiet?.props["pin"]).toEqual({ left: 0, top: 0 });
    expect(canvasOps("lanes-connectors-quiet")).toContainEqual(
      expect.objectContaining({ kind: "polyline", color: "text-muted", dash: [2, 3] }),
    );
    const track = findKey(tree, "lanes-track");
    const order = (track?.children ?? []).map((child) => child.props["key"]);
    expect(order.indexOf("lanes-connectors-quiet")).toBeGreaterThan(
      order.indexOf("lane-row:ses_root"),
    );
    expect(order.indexOf("lanes-connectors-quiet")).toBeGreaterThan(
      order.indexOf("lane-block:root-done"),
    );
    expect(order.indexOf("lanes-connectors-quiet")).toBeLessThan(
      order.indexOf("lane-block-label:root-done"),
    );

    // The axis tick labels keep their labels; the now label leaves the newest one its room.
    expect(findKey(tree, "lane-tick:0")?.content).toBe("0");
    const nowBackground = findKey(tree, "lanes-now-label-bg");
    expect(nowBackground?.props).toMatchObject({ w: 26, pin: { left: nowX - 30, top: 0 } });
    const tickNodes = (findKey(tree, "lanes-axis-ticks")?.children ?? []).filter(
      (child) => child.kind === "text" && child.content !== "now",
    );
    expect(tickNodes.length).toBeGreaterThan(0);
    const newest = Math.max(...tickNodes.map(pinLeft));
    expect(newest).toBeLessThanOrEqual(nowX - 64);
    expect(nowX - 30 - (newest + 4)).toBeGreaterThanOrEqual(26);

    // Inspecting a block accents only its connectors and opens the tip with its rows.
    const block = findKey(tree, "lane-block:child-running");
    if (block === undefined) throw new Error("missing child block");
    // SAFETY: the block's press handler is the contract under test.
    const press = block.props["onPress"] as unknown as () => void;
    press();
    const inspected = mounted.mount(at);
    expect(texts(findKey(inspected, "tip") ?? null)).toEqual(
      expect.arrayContaining(["Task", "Child task", "Delegated by", "Orchestrator"]),
    );
    // SAFETY: as above, the accent layer's ops.
    const accentOps = findKey(inspected, "lanes-connectors-accent")?.props[
      "shapes"
    ] as unknown as ReadonlyArray<CanvasOpView>;
    expect(accentOps).toContainEqual(
      expect.objectContaining({ kind: "polyline", color: "text-interactive" }),
    );
  });

  it("rebuilds the track for a motion frame and for a clock frame only while something live reads it", () => {
    let serial = 0;
    const motion: Motion = { ...fakeMotion(), serial: () => serial };
    const mounted = mountRegion(LANES_VIEW, motion);
    // LANES_VIEW has live blocks (no end), so `now` is a geometry input.
    mounted.mount(T0 + 120_000);
    expect(mounted.view.builds("lanes-track")).toBe(1);
    // The same frame again: nothing moved, no host memo is asked to build.
    mounted.mount(T0 + 120_000);
    expect(mounted.view.builds("lanes-track")).toBe(1);
    // One animation step moves the motion serial: the track follows it.
    serial += 1;
    mounted.mount(T0 + 120_000);
    expect(mounted.view.builds("lanes-track")).toBe(2);
    // A live block extends to now, so a clock frame is a real change.
    mounted.mount(T0 + 121_000);
    expect(mounted.view.builds("lanes-track")).toBe(3);

    // With every block closed, `now` is not an input: the geometry is kept and the track with it.
    const closed: LanesView = {
      ...LANES_VIEW,
      lanes: LANES_VIEW.lanes.map((lane) => ({
        ...lane,
        blocks: lane.blocks.map((block) => ({ ...block, end: block.end ?? T0 + 60_000 })),
      })),
    };
    const still = mountRegion(closed, motion);
    still.mount(T0 + 120_000);
    expect(still.view.builds("lanes-track")).toBe(1);
    still.mount(T0 + 125_000);
    expect(still.view.builds("lanes-track")).toBe(1);
  });

  it("splits a big family's canvases so each stays inside the host's canvas caps", () => {
    // Every lane and block in one short instant, so the whole family is in the window at once:
    // the recording ui enforces the host's 2,048-op / 16,384-unit cap on every canvas it records,
    // and a canvas over it would lose its tail. The region is tall enough to draw ten lanes.
    const many: LanesView = {
      from: T0,
      handoffs: [],
      lanes: Array.from({ length: 40 }, (_, lane) => ({
        sessionID: `ses_many_${lane}`,
        agent: `Agent ${lane}`,
        title: undefined,
        root: lane === 0,
        blocks: Array.from({ length: 220 }, (_, run) => ({
          id: `ses_many_${lane}:msg_${run}`,
          start: T0 + run,
          end: T0 + run + 1,
          status: run % 2 === 0 ? ("unknown" as const) : ("running" as const),
          label: undefined,
          text: undefined,
        })),
      })),
    };
    const tree = mountRegion(many, undefined, 240).mount(T0 + 120_000);
    // More than one canvas per layer, each within the caps (a split, not the host's truncation).
    const unknownChunks = allKeys(tree).filter((key) => key.startsWith("lanes-unknown-blocks"));
    const edgeChunks = allKeys(tree).filter((key) => key.startsWith("lanes-block-edges"));
    expect(unknownChunks.length).toBeGreaterThan(1);
    expect(edgeChunks.length).toBeGreaterThan(1);
    expect(new Set(unknownChunks).size).toBe(unknownChunks.length);
    expect(new Set(edgeChunks).size).toBe(edgeChunks.length);
  });

  it("splits a crowded connector layer too", () => {
    const blocks = (lane: number) =>
      Array.from({ length: 1_100 }, (_, run) => ({
        id: `ses_link_${lane}:msg_${run}`,
        start: T0 + run,
        end: T0 + run + 1,
        status: "done" as const,
        label: undefined,
        text: undefined,
      }));
    const linked: LanesView = {
      from: T0,
      handoffs: Array.from({ length: 1_100 }, (_, run) => ({
        id: `handoff_${run}`,
        childID: "ses_link_1",
        at: T0 + run,
        blockID: `ses_link_1:msg_${run}`,
        kind: "delegate" as const,
      })),
      lanes: [
        {
          sessionID: "ses_link_0",
          agent: "Orchestrator",
          title: undefined,
          root: true,
          blocks: blocks(0),
        },
        {
          sessionID: "ses_link_1",
          agent: "Fixer",
          title: undefined,
          root: false,
          blocks: blocks(1),
        },
      ],
    };
    const tree = mountRegion(linked, undefined, 240).mount(T0 + 120_000);
    const quiet = allKeys(tree).filter((key) => key.startsWith("lanes-connectors-quiet"));
    expect(quiet.length).toBeGreaterThan(1);
    expect(new Set(quiet).size).toBe(quiet.length);
  });
});

describe("the lanes region's window", () => {
  const CROWDED: LanesView = {
    from: T0,
    handoffs: [],
    lanes: Array.from({ length: 70 }, (_, index) => ({
      sessionID: `ses_${index}`,
      agent: `Agent ${index}`,
      title: undefined,
      root: index === 0,
      blocks: [
        {
          id: `block-${index}`,
          start: T0,
          end: T0 + 1_000,
          status: "done" as const,
          label: undefined,
          text: undefined,
        },
      ],
    })),
  };

  it("builds only the lanes and blocks the plot shows", () => {
    const keys = allKeys(mountRegion(CROWDED).mount(T0 + 120_000));
    const labels = keys.filter((key) => key.startsWith("lane-label:"));
    const blocks = keys.filter((key) => key.startsWith("lane-block:"));
    expect(labels.length).toBeGreaterThan(0);
    expect(labels.length).toBeLessThan(70);
    expect(blocks.length).toBeGreaterThan(0);
    expect(blocks.length).toBeLessThan(70);
  });

  it("keeps a connector whose ends are off screen but whose curve crosses the window", () => {
    const win = { left: 90, right: 110, top: 0, bottom: 30 };
    // Both x ends are outside the window; the curve between them is not.
    const across = handoffPath({ x: 0, y: 10 }, { x: 200, y: 20 }, 240);
    expect(lanesModule.connectorInWindow(across, win)).toBe(true);
    // Both y ends are outside, and the curve crosses the window's band.
    const down = handoffPath({ x: 100, y: 0 }, { x: 100, y: 100 }, 240);
    expect(lanesModule.connectorInWindow(down, { left: 95, right: 105, top: 40, bottom: 60 })).toBe(
      true,
    );
    // A curve entirely left of the window draws nothing there.
    expect(
      lanesModule.connectorInWindow(across, { left: 300, right: 400, top: 0, bottom: 30 }),
    ).toBe(false);
  });
});

describe("the lanes region on a long session", () => {
  /** One prompt long enough that a dozen runs a lane pass the host's budget together. */
  const PROMPT =
    "Investigate the failing release pipeline, read the logs, and report exactly what blocks " +
    "the publish, which package failed, and what the next step should be. ".repeat(24);

  /**
   * The owner's failing shape: many agents, many runs each, and real prompt text. Its geometry
   * serializes past a megabyte, which is what the host's 4,096-unit memo budget refuses (a
   * string costs `1 + bytes / 256` units). A family of finished agents with one short block each
   * stays in the tens of kilobytes, which is why the earlier large-session checks passed.
   */
  function heavyView(): LanesView {
    return {
      from: T0,
      handoffs: [],
      lanes: Array.from({ length: 56 }, (_, lane) => ({
        sessionID: `ses_heavy_${lane}`,
        agent: lane === 0 ? "Orchestrator" : "Fixer",
        title: `Release lane ${lane}`,
        root: lane === 0,
        blocks: Array.from({ length: 12 }, (_, run) => ({
          id: `ses_heavy_${lane}:msg_${run}`,
          start: T0 + run * 10_000,
          end: T0 + run * 10_000 + 8_000,
          status: "done" as const,
          label: "Run",
          text: PROMPT,
        })),
      })),
    };
  }

  it("stays inside the host's memo budget and still rebuilds when the family changes", () => {
    const heavy = heavyView();
    // The shape is what matters: the lanes alone are past the host's per-key budget as one string.
    expect(JSON.stringify(heavy.lanes).length).toBeGreaterThan(1_048_576);

    const mounted = mountRegion(heavy);
    mounted.mount(T0 + 120_000);
    // A second identical frame reuses every memo.
    mounted.mount(T0 + 120_000);
    expect(mounted.view.builds("lanes-track")).toBe(1);

    // One changed prompt rebuilds the track: the bounded token moves with the full version.
    const changed: LanesView = {
      ...heavy,
      lanes: heavy.lanes.map((lane, index) =>
        index === 3
          ? {
              ...lane,
              blocks: lane.blocks.map((block, run) =>
                run === 2 ? { ...block, text: `${PROMPT} Then do it again.` } : block,
              ),
            }
          : lane,
      ),
    };
    mounted.mount(T0 + 120_000, changed);
    expect(mounted.view.builds("lanes-track")).toBe(2);
  });
});
