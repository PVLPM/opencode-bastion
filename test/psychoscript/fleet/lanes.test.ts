import { createRequire } from "node:module";

import { describe, expect, it } from "vitest";

import type {
  BlockBox,
  LaneBox,
  LanesGeometry,
} from "../../../src/modules/agent-fleet/model/lane-geometry";

const require = createRequire(import.meta.url);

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

function geometry(): LanesGeometry {
  return {
    scale: "detail",
    lanes: [LANE],
    ticks: [],
    connectors: [],
    inbound: new Map(),
    sourceAgent: "Orchestrator",
    width: 240,
    height: 50,
    span: 4_000,
    nowX: undefined,
  };
}

describe("lane measurements and height state", () => {
  it("keeps the 0.2.2 measurements", () => {
    expect([
      lanesModule.LANE_AXIS_HEIGHT,
      lanesModule.LANE_LABEL_WIDTH,
      lanesModule.LANE_BLOCK_HEIGHT,
      lanesModule.LANE_BLOCK_INSET,
      lanesModule.LANE_BLOCK_RADIUS,
      lanesModule.LANE_HANDLE_HEIGHT,
      lanesModule.MIN_LANES_HEIGHT,
      lanesModule.DEFAULT_LANES_HEIGHT,
      lanesModule.LANE_BAR_HEIGHT,
      lanesModule.LANE_KEY_STEP,
      lanesModule.LANES_RESERVED,
    ]).toEqual([22, 92, 20, 4, 4, 9, 96, 176, 36, 24, 160]);
    expect(lanesModule.laneMetrics(2)).toEqual({ laneTop: 56, blockTop: 60, centerY: 70 });
    expect(lanesModule.regionViewport(560)).toBe(444);
    expect(lanesModule.regionViewport(100)).toBe(1);
  });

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

  it("maps Home, End and arrows on the Time scale control", () => {
    expect(lanesModule.scaleForKey("Home", "detail")).toBe("fit");
    expect(lanesModule.scaleForKey("End", "fit")).toBe("detail");
    expect(lanesModule.scaleForKey("ArrowLeft", "detail")).toBe("fit");
    expect(lanesModule.scaleForKey("ArrowRight", "fit")).toBe("detail");
    expect(lanesModule.scaleForKey("ArrowRight", "detail")).toBe("detail");
    expect(lanesModule.scaleForKey("Enter", "detail")).toBeUndefined();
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

  it("versions the serialized block boxes, not inspection state", () => {
    const before = geometry();
    expect(lanesModule.geometryVersion(before)).toBe(lanesModule.geometryVersion(geometry()));
    const moved = {
      ...geometry(),
      lanes: [{ ...LANE, blocks: [{ ...BLOCK, x: 21 }] }],
    };
    expect(lanesModule.geometryVersion(moved)).not.toBe(lanesModule.geometryVersion(before));
  });
});
