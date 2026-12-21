import { createRequire } from "node:module";

import { describe, expect, it } from "vitest";

import {
  type BlockBox,
  type LaneBox,
  type LanesGeometry,
} from "../../../src/modules/agent-fleet/model/lane-geometry";
import type { LanesView } from "../../../src/modules/agent-fleet/model/types";
import { type Node, type UiSurface } from "./panel-harness";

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
    readonly Connect: (callback: (value: T) => void) => { readonly Disconnect: () => void };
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
  readonly dragHeight: (
    startHeight: number,
    startY: number,
    currentY: number,
    panelHeight: number,
  ) => number;
  readonly keyboardHeight: (
    key: string,
    current: number,
    panelHeight: number,
  ) => number | undefined;
  readonly heightLabel: (height: number, panelHeight: number) => string;
  readonly scrollState: (
    current: number,
    x: number | undefined,
    maxX: number,
    dx: number | undefined,
    fx?: number,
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
  readonly geometryVersion: (geometry: LanesGeometry) => string;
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
  it("clamps at 96 and max(96, panel minus 160), rounding drag deltas", () => {
    expect(lanesModule.heightBounds(800)).toEqual({ min: 96, max: 640 });
    expect(lanesModule.heightBounds(100)).toEqual({ min: 96, max: 96 });
    expect(lanesModule.clampHeight(20, 800)).toBe(96);
    expect(lanesModule.clampHeight(999, 800)).toBe(640);
    expect(lanesModule.clampHeight(176.4, 800)).toBe(176);
    expect(lanesModule.dragHeight(176, 300, 250, 800)).toBe(226);
    expect(lanesModule.dragHeight(176, 300, 350, 800)).toBe(126);
    expect(lanesModule.dragHeight(176, 300, 250.4, 800)).toBe(226);
    expect(lanesModule.dragHeight(176, 300, -500, 800)).toBe(640);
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
  it("derives pinning from x, maxX and dx, never from fx", () => {
    expect(lanesModule.scrollState(0, 100, 200, 0, 1)).toEqual({ x: 100, pinned: false });
    expect(lanesModule.scrollState(0, 196, 200, 0, 0)).toEqual({ x: 196, pinned: true });
    expect(lanesModule.scrollState(100, undefined, 200, 96, 0)).toEqual({
      x: 196,
      pinned: true,
    });
    expect(lanesModule.scrollState(200, undefined, 200, -20, 1)).toEqual({
      x: 180,
      pinned: false,
    });
    expect(lanesModule.scrollState(0, 500, 200, 0, 0)).toEqual({ x: 200, pinned: true });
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
