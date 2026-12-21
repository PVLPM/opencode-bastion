import { createRequire } from "node:module";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  laneGeometry,
  type BlockBox,
  type LaneBox,
  type LanesGeometry,
} from "../../../src/modules/agent-fleet/model/lane-geometry";
import type { Beam, LanesView } from "../../../src/modules/agent-fleet/model/types";
import { flush } from "../stub-host";
import { type Node, type UiSurface, recordingUi, texts } from "./panel-harness";

const require = createRequire(import.meta.url);

type Handler<Event> = (event: Event) => void;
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
interface ActiveBeam {
  readonly id: string;
  readonly sessionID: string;
  readonly direction: "out" | "in";
  readonly elapsed: number;
}
interface Motion {
  readonly addBeam: (beam: Beam) => boolean;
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
  readonly beams: () => readonly ActiveBeam[];
  readonly beamProgress: (id: string) => number | undefined;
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
interface MotionModule {
  readonly createFrameLoop: (deps: {
    readonly wait: () => Promise<number>;
    readonly spawn: (run: () => Promise<void>) => void;
    readonly defer: (run: () => void) => void;
    readonly fire: () => void;
    readonly visible: () => boolean;
    readonly reduced: () => boolean;
  }) => Motion;
}
interface TipModule {
  readonly createTipController: (deps: {
    readonly after: (seconds: number, run: () => void) => number;
    readonly stop: (handle: number) => void;
    readonly onChange: () => void;
  }) => Tip;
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
// SAFETY: as above, these CommonJS siblings supply the real loop and tip controller.
const motionModule = require("../../../gui/lib/fleet/beams.js") as MotionModule;
const tipModule = require("../../../gui/lib/fleet/tip.js") as TipModule;
// SAFETY: the pure panel view is CommonJS; the region tests use its real tip row builder.
const viewModel = require("../../../gui/lib/fleet-view/view.js") as {
  readonly blockTip: RegionDeps["tipText"];
};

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

  it("maps every status to semantic fill, edge and text tones", () => {
    expect(lanesModule.blockTone("running")).toEqual({
      fill: "accent",
      border: "accent",
      text: "text-strong",
    });
    expect(lanesModule.blockTone("waiting")).toEqual({
      fill: "status-warning",
      border: "status-warning",
      text: "text-strong",
    });
    expect(lanesModule.blockTone("failed")).toEqual({
      fill: "status-danger",
      border: "status-danger",
      text: "text-strong",
    });
    expect(lanesModule.blockTone("done")).toEqual({
      fill: "surface-2",
      border: "border-base",
      text: "text-weak",
    });
    expect(lanesModule.blockTone("unknown")).toEqual({
      fill: "bg-base",
      border: "border-strong",
      text: "text-weak",
    });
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

interface SetupOptions {
  readonly open?: boolean;
  readonly height?: number;
  readonly zoom?: number;
  readonly reduced?: boolean;
}
interface MountOptions {
  readonly lanes?: LanesView;
  readonly now?: number;
  readonly width?: number;
  readonly height?: number;
  readonly active?: boolean;
  readonly reduced?: boolean;
}
interface Setup {
  readonly state: StoreValue<Readonly<{ open: boolean; height: number }>>;
  readonly zoom: StoreValue<number>;
  readonly motion: Motion;
  readonly moves: Array<{
    readonly key: string;
    readonly curve: string;
    readonly duration: number;
    readonly from: number;
    readonly to: number;
  }>;
  readonly tip: Tip;
  readonly announce: ReturnType<typeof vi.fn>;
  readonly focus: ReturnType<typeof vi.fn>;
  readonly invalidate: ReturnType<typeof vi.fn>;
  readonly mount: (options?: MountOptions) => Node;
  readonly memoBuilds: (key: string) => number;
  readonly flushFrames: () => Promise<void>;
  readonly resolveNext: (seconds: number) => Promise<void>;
  readonly dispose: () => Promise<void>;
}

let currentSetup: Setup | undefined;

function storeValue<T>(initial: T): StoreValue<T> {
  let value = initial;
  let version = 0;
  const callbacks = new Set<(next: T) => void>();
  return {
    Get: () => value,
    Set: (next) => {
      if (JSON.stringify(value) === JSON.stringify(next)) return;
      value = next;
      version += 1;
      for (const callback of callbacks) callback(next);
    },
    Version: () => version,
    Changed: {
      Connect: (callback) => {
        callbacks.add(callback);
        return {
          Disconnect: () => {
            callbacks.delete(callback);
          },
        };
      },
    },
  };
}

function makeLanes(extra = false, status: BlockBox["status"] = "running", long = false): LanesView {
  const now = long ? 120_000 : 10_000;
  const childBlocks = [
    {
      id: "child-a",
      start: 2_000,
      end: status === "running" || status === "waiting" ? undefined : 5_000,
      status,
      label: "Fix the parser",
      text: "Fix the parser\nand its tests",
    },
  ];
  if (extra) {
    childBlocks.push({
      id: "child-b",
      start: 6_000,
      end: 7_000,
      status: "done",
      label: "Cover the edge",
      text: "Cover the edge",
    });
  }
  return {
    lanes: [
      {
        sessionID: "ses_root",
        agent: "Orchestrator",
        title: "Coordinate the work",
        root: true,
        blocks: [
          {
            id: "root-a",
            start: 0,
            end: long ? now - 1_000 : 9_000,
            status: "done",
            label: "Coordinate",
            text: "Coordinate the work",
          },
        ],
      },
      {
        sessionID: "ses_child",
        agent: "Fixer",
        title: "Parser work",
        root: false,
        blocks: childBlocks,
      },
    ],
    handoffs: [
      {
        id: "call-a",
        childID: "ses_child",
        at: 1_000,
        blockID: "child-a",
        kind: "delegate",
      },
    ],
    from: 0,
  };
}

function setup(options: SetupOptions = {}): Setup {
  const state = storeValue<Readonly<{ open: boolean; height: number }>>({
    open: options.open ?? true,
    height: options.height ?? 176,
  });
  const zoom = storeValue(options.zoom ?? 5);
  const announce = vi.fn();
  const focus = vi.fn();
  const invalidate = vi.fn();
  const waits: Array<(seconds: number) => void> = [];
  const runs: Array<() => Promise<void>> = [];
  const defers: Array<() => void> = [];
  const promises: Array<Promise<void>> = [];
  let visible = true;
  let reduced = options.reduced ?? false;
  const loop = motionModule.createFrameLoop({
    wait: () =>
      new Promise<number>((resolve) => {
        waits.push(resolve);
      }),
    spawn: (run) => {
      runs.push(run);
    },
    defer: (run) => {
      defers.push(run);
    },
    fire: invalidate,
    visible: () => visible,
    reduced: () => reduced,
  });
  const moves: Setup["moves"] = [];
  const motion: Motion = {
    ...loop,
    move: (key, curve, duration, from, to) => {
      moves.push({ key, curve, duration, from, to });
      return loop.move(key, curve, duration, from, to);
    },
  };
  const tip = tipModule.createTipController({
    after: () => 1,
    stop: () => {},
    onChange: invalidate,
  });
  const region = lanesModule.createLanesRegion({
    state,
    zoom,
    announce,
    focus,
    invalidate,
    motion,
    tip,
    tipText: viewModel.blockTip,
  });
  const recorded = recordingUi();
  const memo = new Map<string, string | number | boolean | null | undefined>();
  const kept = new Map<string, Node | null>();
  const builds = new Map<string, number>();
  const view: View = {
    dark: true,
    get reducedMotion() {
      return reduced;
    },
    Memo: (key, version, build) => {
      if (memo.get(key) === version && kept.has(key)) return kept.get(key) ?? null;
      memo.set(key, version);
      builds.set(key, (builds.get(key) ?? 0) + 1);
      const node = build() ?? null;
      kept.set(key, node);
      return node;
    },
  };
  const made: Setup = {
    state,
    zoom,
    motion,
    moves,
    tip,
    announce,
    focus,
    invalidate,
    mount: (mountOptions = {}) => {
      visible = mountOptions.active ?? true;
      reduced = mountOptions.reduced ?? reduced;
      const node = region.mount(
        recorded.ui,
        view,
        mountOptions.lanes ?? makeLanes(),
        mountOptions.now ?? 10_000,
        mountOptions.width ?? 560,
        mountOptions.height ?? 800,
        visible,
        undefined,
      );
      if (node === undefined) throw new Error("the lanes region did not mount");
      return node;
    },
    memoBuilds: (key) => builds.get(key) ?? 0,
    flushFrames: async () => {
      for (const run of defers.splice(0)) run();
      for (const run of runs.splice(0)) {
        const promise = run();
        promises.push(promise);
      }
      await flush();
    },
    resolveNext: async (seconds) => {
      const resolve = waits.shift();
      if (resolve === undefined) throw new Error("no frame wait is pending");
      resolve(seconds);
      await flush();
    },
    dispose: async () => {
      region.dispose();
      motion.dispose();
      for (const resolve of waits.splice(0)) resolve(0);
      await Promise.all(promises);
    },
  };
  currentSetup = made;
  return made;
}

afterEach(async () => {
  await currentSetup?.dispose();
  currentSetup = undefined;
});

function keyed(node: Node, key: string): Node | undefined {
  if (node.props["key"] === key) return node;
  for (const child of node.children) {
    const found = keyed(child, key);
    if (found !== undefined) return found;
  }
  return undefined;
}

function on<Event>(node: Node, name: string): Handler<Event> {
  return node.props[name] as Handler<Event>;
}

function required(node: Node | undefined, key: string): Node {
  if (node === undefined) throw new Error(`missing node ${key}`);
  return node;
}

interface DragEvent {
  readonly phase: "down" | "move" | "up";
  readonly button?: string;
  readonly y?: number;
  readonly dy?: number;
  readonly cancelled?: boolean;
}
interface KeyEvent {
  readonly key?: string;
  readonly keyName?: string;
}
interface ScrollEvent {
  readonly x?: number;
  readonly y?: number;
  readonly maxX?: number;
  readonly maxY?: number;
  readonly dx?: number;
  readonly dy?: number;
  readonly fx?: number;
}
interface CanvasOpRecord {
  readonly kind: string;
  readonly points?: number[][];
  readonly rect?: number[];
  readonly dash?: number[];
  readonly color?: string;
  readonly fill?: string;
  readonly stroke?: string;
}

function canvasOps(node: Node): readonly CanvasOpRecord[] {
  return node.props["shapes"] as unknown as readonly CanvasOpRecord[];
}

describe("the native lanes region", () => {
  it("mounts the open bar, handle, scale, axis, lanes, blocks and connector layers", () => {
    const host = setup();
    const node = host.mount();
    const handle = required(keyed(node, "lanes-height"), "lanes-height");
    expect(handle.props).toMatchObject({
      h: 9,
      focusable: true,
      cursor: "row-resize",
      label: "Agent Lanes height, 176 px (96–640)",
    });
    const scale = required(keyed(node, "lanes-scale"), "lanes-scale");
    expect(scale.props).toMatchObject({ label: "Time scale", value: "detail", showLabels: true });
    expect(keyed(node, "lanes-zoom-out")).toBeDefined();
    expect(keyed(node, "lanes-zoom-in")).toBeDefined();
    expect(keyed(node, "lanes-axis")?.props["h"]).toBe(22);
    expect(keyed(node, "lanes-labels")?.props["w"]).toBe(92);
    expect(keyed(node, "lanes-toggle")?.props["text"]).toBe("Lanes");
    expect(texts(node)).toEqual(
      expect.arrayContaining(["Orchestrator", "Fixer", "Fix the parser", "now"]),
    );
    const block = required(keyed(node, "lane-block:child-a"), "lane-block:child-a");
    expect(block.props).toMatchObject({
      role: "img",
      focusable: true,
      label: "Fixer: Fix the parser, Running",
    });
    const quiet = required(keyed(node, "lanes-connectors-quiet"), "lanes-connectors-quiet");
    const accent = required(keyed(node, "lanes-connectors-accent"), "lanes-connectors-accent");
    expect(quiet.props["opacity"]).toBe(0.48);
    expect(accent.props["opacity"]).toBe(1);
    expect(canvasOps(quiet).length).toBeGreaterThan(0);
    expect(canvasOps(quiet)[0]?.points).toHaveLength(17);
  });

  it("changes scale and zoom through their real handlers and persists the zoom rung", () => {
    const host = setup({ zoom: 1 });
    let node = host.mount();
    const out = required(keyed(node, "lanes-zoom-out"), "lanes-zoom-out");
    const incoming = required(keyed(node, "lanes-zoom-in"), "lanes-zoom-in");
    expect(out.props["disabled"]).toBe(true);
    expect(incoming.props["disabled"]).toBe(false);
    on<Record<string, never>>(incoming, "onPress")({});
    expect(host.zoom.Get()).toBe(2);

    node = host.mount();
    const scale = required(keyed(node, "lanes-scale"), "lanes-scale");
    on<{ value?: string }>(scale, "onChange")({ value: "fit" });
    node = host.mount();
    expect(keyed(node, "lanes-scale")?.props["value"]).toBe("fit");
    expect(keyed(node, "lanes-zoom-out")).toBeUndefined();
    expect(keyed(node, "lanes-zoom-in")).toBeUndefined();

    const frame = required(keyed(node, "lanes-scale-frame"), "lanes-scale-frame");
    on<KeyEvent>(frame, "onKey")({ keyName: "End", key: "lanes-scale-fit" });
    expect(host.focus).toHaveBeenCalledWith("lanes-scale-detail");
    node = host.mount();
    expect(keyed(node, "lanes-scale")?.props["value"]).toBe("detail");
  });

  it("drags by subtracting pointer delta without announcements or a height transition", () => {
    const host = setup();
    const node = host.mount();
    const handle = required(keyed(node, "lanes-height"), "lanes-height");
    const drag = on<DragEvent>(handle, "onDrag");
    drag({ phase: "down", button: "right", y: 300 });
    drag({ phase: "move", y: 250 });
    expect(host.state.Get().height).toBe(176);
    drag({ phase: "down", button: "left", y: 300 });
    drag({ phase: "move", y: 250 });
    expect(host.state.Get().height).toBe(226);
    drag({ phase: "move", y: 350 });
    expect(host.state.Get().height).toBe(126);
    drag({ phase: "up", y: 350 });
    drag({ phase: "move", y: 300 });
    expect(host.state.Get().height).toBe(126);
    expect(host.announce).not.toHaveBeenCalled();
    expect(host.motion.value("height", 126)).toBe(126);
  });

  it("announces once per effective keyboard change and keeps the last height across collapse", () => {
    const host = setup();
    let node = host.mount();
    let region = required(keyed(node, "lanes"), "lanes");
    on<KeyEvent>(region, "onKey")({ key: "lanes-height", keyName: "ArrowUp" });
    expect(host.state.Get().height).toBe(200);
    expect(host.announce).toHaveBeenCalledTimes(1);
    expect(host.announce).toHaveBeenLastCalledWith("Agent Lanes height, 200 px", "polite");
    expect(host.motion.value("height", 200)).toBe(176);

    node = host.mount();
    region = required(keyed(node, "lanes"), "lanes");
    on<KeyEvent>(region, "onKey")({ key: "lanes-height", keyName: "End" });
    expect(host.state.Get().height).toBe(640);
    on<KeyEvent>(region, "onKey")({ key: "lanes-height", keyName: "End" });
    expect(host.announce).toHaveBeenCalledTimes(2);
    on<KeyEvent>(region, "onKey")({ key: "lanes-height", keyName: "Home" });
    expect(host.state.Get().height).toBe(96);
    expect(host.announce).toHaveBeenCalledTimes(3);

    node = host.mount();
    const toggle = required(keyed(node, "lanes-toggle"), "lanes-toggle");
    on<Record<string, never>>(toggle, "onPress")({});
    expect(host.state.Get()).toEqual({ open: false, height: 96 });
    node = host.mount();
    expect(keyed(node, "lanes-height")).toBeUndefined();
    expect(keyed(node, "lanes-scale")).toBeUndefined();
    const closedToggle = required(keyed(node, "lanes-toggle"), "lanes-toggle");
    on<Record<string, never>>(closedToggle, "onPress")({});
    expect(host.state.Get()).toEqual({ open: true, height: 96 });
    node = host.mount();
    expect(keyed(node, "lanes-height")).toBeDefined();
  });

  it("omits the handle and plot when initially closed", () => {
    const host = setup({ open: false });
    const node = host.mount();
    expect(keyed(node, "lanes-height")).toBeUndefined();
    expect(keyed(node, "lanes-plot")).toBeUndefined();
    expect(keyed(node, "lanes-scale")).toBeUndefined();
    expect(host.state.Get().height).toBe(176);
  });

  it("follows the newest offset only while pinned and never reads fx", () => {
    const host = setup();
    const long = makeLanes(false, "running", true);
    let node = host.mount({ lanes: long, now: 120_000 });
    let plot = required(keyed(node, "lanes-plot"), "lanes-plot");
    on<ScrollEvent>(plot, "onScroll")({ x: 20, maxX: 188, dx: 0, fx: 1 });
    node = host.mount({ lanes: long, now: 120_000 });
    let track = required(keyed(node, "lanes-track"), "lanes-track");
    expect(track.props["pin"]).toMatchObject({ left: 72 });

    plot = required(keyed(node, "lanes-plot"), "lanes-plot");
    on<ScrollEvent>(plot, "onScroll")({ x: 188, maxX: 188, dx: 0, fx: 0 });
    node = host.mount({ lanes: long, now: 121_000 });
    track = required(keyed(node, "lanes-track"), "lanes-track");
    expect(track.props["pin"]).toMatchObject({ left: -101 });
  });

  it("uses measured now geometry without animating it in Fit", () => {
    const host = setup();
    const lanes = makeLanes();
    let node = host.mount({ lanes, now: 10_000 });
    const scale = required(keyed(node, "lanes-scale"), "lanes-scale");
    on<{ value?: string }>(scale, "onChange")({ value: "fit" });
    node = host.mount({ lanes, now: 10_000 });
    host.moves.length = 0;

    node = host.mount({ lanes, now: 11_000, width: 600 });

    expect(host.moves.some((move) => move.key === "now")).toBe(false);
    const nowX = laneGeometry(lanes, 11_000, 484, "fit", 5)?.nowX;
    if (nowX === undefined) throw new Error("missing Fit now position");
    expect(keyed(node, "lanes-now")?.props["pin"]).toMatchObject({ left: nowX });
    expect(keyed(node, "lanes-post-now")?.props["pin"]).toMatchObject({ left: nowX });
    expect(keyed(node, "lanes-now-label")?.props["pin"]).toMatchObject({ left: nowX - 64 });
    expect(keyed(node, "lanes-now-label-bg")?.props["pin"]).toMatchObject({ left: nowX - 64 });
  });

  it("wipes only a later block's visual layer and skips it under reduced motion", async () => {
    const host = setup({ zoom: 40 });
    let node = host.mount({ lanes: makeLanes() });
    expect(keyed(node, "lane-block:child-a")?.props["w"]).toBeGreaterThan(0);
    const quiet = required(keyed(node, "lanes-connectors-quiet"), "lanes-connectors-quiet");
    expect(canvasOps(quiet)[0]?.points).toHaveLength(17);
    const existingBuilds = host.memoBuilds("lane-block:child-a");
    const axisBuilds = host.memoBuilds("lanes-axis-ticks");

    node = host.mount({ lanes: makeLanes(true) });
    const entering = required(keyed(node, "lane-block:child-b"), "lane-block:child-b");
    const finalWidth = Number(entering.props["w"]);
    expect(finalWidth).toBe(40);
    expect(entering.props["focusable"]).toBe(true);
    expect(keyed(node, "lane-block-bg:child-b")).toBeDefined();
    expect(keyed(node, "lane-block-bg:child-b")?.props["w"]).toBe(0);
    const enteringLabel = required(
      keyed(node, "lane-block-label:child-b"),
      "lane-block-label:child-b",
    );
    expect(enteringLabel.props["w"]).toBe(finalWidth);
    expect(enteringLabel.props["opacity"]).toBe(0);
    expect(host.memoBuilds("lane-block:child-a")).toBe(existingBuilds);
    const enteringBuilds = host.memoBuilds("lane-block:child-b");
    await host.flushFrames();
    await host.resolveNext(0.16);
    node = host.mount({ lanes: makeLanes(true) });
    expect(host.memoBuilds("lane-block:child-b")).toBeGreaterThan(enteringBuilds);
    expect(host.memoBuilds("lane-block:child-a")).toBe(existingBuilds);
    expect(host.memoBuilds("lanes-axis-ticks")).toBe(axisBuilds);
    expect(keyed(node, "lane-block:child-b")?.props["w"]).toBe(finalWidth);
    const visualWidth = Number(keyed(node, "lane-block-bg:child-b")?.props["w"]);
    expect(visualWidth).toBeGreaterThan(0);
    expect(visualWidth).toBeLessThan(finalWidth);
    expect(keyed(node, "lane-block-label:child-b")?.props["w"]).toBe(finalWidth);
    expect(Number(keyed(node, "lane-block-label:child-b")?.props["opacity"])).toBeGreaterThan(0);

    const reduced = setup({ reduced: true, zoom: 40 });
    reduced.mount({ lanes: makeLanes() });
    const still = reduced.mount({ lanes: makeLanes(true) });
    expect(keyed(still, "lane-block:child-b")?.props["w"]).toBe(40);
    expect(keyed(still, "lane-block-bg:child-b")?.props["w"]).toBe(40);
    expect(keyed(still, "lane-block-label:child-b")?.props["w"]).toBe(40);
    expect(keyed(still, "lane-block-label:child-b")?.props["opacity"]).toBe(1);
    expect(reduced.motion.progress("enter:child-b")).toBe(1);
  });

  it("refreshes a block's accessible name when its label or lane agent changes", () => {
    const host = setup();
    host.mount();
    const lanes = makeLanes();
    const renamed: LanesView = {
      ...lanes,
      lanes: lanes.lanes.map((lane) =>
        lane.sessionID === "ses_child"
          ? {
              ...lane,
              agent: "Reviewer",
              blocks: lane.blocks.map((block) => ({ ...block, label: "Rewrite the parser" })),
            }
          : lane,
      ),
    };

    const node = host.mount({ lanes: renamed });

    expect(keyed(node, "lane-block:child-a")?.props["label"]).toBe(
      "Reviewer: Rewrite the parser, Running",
    );
  });

  it("keeps every resting subtree memoized", () => {
    const host = setup();
    host.mount();
    const keys = [
      "lanes-axis-ticks",
      "lanes-labels",
      "lane-block:child-a",
      "lanes-connectors-quiet",
      "lanes-connectors-accent",
      "lanes-plot",
    ];
    const before = keys.map((key) => host.memoBuilds(key));
    host.mount();
    expect(keys.map((key) => host.memoBuilds(key))).toEqual(before);
  });

  it("renders structured task, delegation, status, start and duration rows", () => {
    const host = setup();
    let node = host.mount();
    const block = required(keyed(node, "lane-block:child-a"), "lane-block:child-a");
    on<{ entered?: boolean }>(block, "onHover")({ entered: true });
    node = host.mount();
    const tip = required(keyed(node, "tip"), "tip");

    expect(keyed(tip, "tip-label-0")?.content).toBe("Task");
    expect(keyed(tip, "tip-value-0")?.content).toBe("Fix the parser\nand its tests");
    expect(keyed(tip, "tip-label-1")?.content).toBe("Delegated by");
    expect(keyed(tip, "tip-value-1")?.content).toBe("Orchestrator");
    expect(keyed(tip, "tip-label-2")?.content).toBe("Status");
    expect(keyed(tip, "tip-value-2")?.content).toBe("Running");
    expect(keyed(tip, "tip-label-3")?.content).toBe("Started");
    expect(keyed(tip, "tip-value-3")?.content).toMatch(/^\d{2}:\d{2}:\d{2}$/u);
    expect(keyed(tip, "tip-label-4")?.content).toBe("Duration");
    expect(keyed(tip, "tip-value-4")?.content).toBe("8s");
    expect(keyed(tip, "tip-value-scroll-0")?.props["focusable"]).toBe(false);

    const root = required(keyed(node, "lane-block:root-a"), "lane-block:root-a");
    on<{ entered?: boolean }>(root, "onHover")({ entered: true });
    node = host.mount();
    const rootTip = required(keyed(node, "tip"), "tip");
    expect(keyed(rootTip, "tip-label-0")?.content).toBe("Prompt");
    expect(keyed(rootTip, "tip-value-0")?.content).toBe("Coordinate the work");
  });

  it("makes only the overflowing task text focusable for scrolling", () => {
    const host = setup();
    const lanes = makeLanes();
    const long: LanesView = {
      ...lanes,
      lanes: lanes.lanes.map((lane) =>
        lane.sessionID === "ses_child"
          ? {
              ...lane,
              blocks: lane.blocks.map((block) => ({
                ...block,
                text: Array(10).fill("line").join("\n"),
              })),
            }
          : lane,
      ),
    };
    let node = host.mount({ lanes: long });
    const block = required(keyed(node, "lane-block:child-a"), "lane-block:child-a");
    on<{ entered?: boolean }>(block, "onHover")({ entered: true });
    node = host.mount({ lanes: long });
    const scroll = required(keyed(node, "tip-value-scroll-0"), "tip-value-scroll-0");

    expect(scroll.props).toMatchObject({ maxH: 144, scrollY: true, focusable: true });
  });

  it("keeps keyboard inspection ownership and dismisses Escape through the lanes ancestor", () => {
    const host = setup();
    let node = host.mount();
    const block = required(keyed(node, "lane-block:child-a"), "lane-block:child-a");
    on<{ entered?: boolean }>(block, "onHover")({ entered: true });
    expect(host.tip.state()).toMatchObject({ open: true, owner: "hover" });
    node = host.mount();
    expect(keyed(node, "tip")).toBeDefined();
    const accent = required(keyed(node, "lanes-connectors-accent"), "lanes-connectors-accent");
    expect(canvasOps(accent)).toHaveLength(1);

    on<Record<string, never>>(block, "onPress")({});
    expect(host.tip.state()).toMatchObject({ open: true, owner: "focus" });
    node = host.mount();
    const root = required(keyed(node, "lane-block:root-a"), "lane-block:root-a");
    on<{ entered?: boolean }>(root, "onHover")({ entered: true });
    node = host.mount();
    const tip = required(keyed(node, "tip"), "tip");
    expect(texts(tip)).toContain("Fix the parser\nand its tests");
    expect(texts(tip)).not.toContain("Coordinate the work");

    const region = required(keyed(node, "lanes"), "lanes");
    expect(region.props["keys"]).toContain("Escape");
    on<KeyEvent>(region, "onKey")({ key: "lane-block:child-a", keyName: "Escape" });
    expect(host.tip.state().open).toBe(false);
    expect(host.focus).toHaveBeenCalledWith("lane-block:child-a");
  });

  it("pins a beam to its handoff through the last frame and then expires it", async () => {
    const host = setup();
    const lanes = makeLanes();
    host.mount({ lanes });
    const beam: Beam = {
      id: "out:ses_child:call-a",
      sessionID: "ses_child",
      direction: "out",
    };
    expect(host.motion.addBeam(beam)).toBe(true);
    let node = host.mount({ lanes });
    const id = "lane-beam:out:ses_child:call-a";
    const first = required(keyed(node, id), id).props["pin"];
    expect(keyed(node, "lane-beam-glow:out:ses_child:call-a")).toBeDefined();

    await host.flushFrames();
    await host.resolveNext(0.34);
    node = host.mount({ lanes });
    const middle = required(keyed(node, id), id).props["pin"];
    expect(middle).not.toEqual(first);
    await host.resolveNext(0.34);
    node = host.mount({ lanes });
    expect(keyed(node, id)).toBeDefined();
    await host.resolveNext(0.01);
    node = host.mount({ lanes });
    expect(keyed(node, id)).toBeUndefined();
  });

  it("keeps a narrow failed block's end cap inside its right inset", () => {
    const host = setup({ zoom: 1 });
    const lanes = makeLanes(false, "failed");
    const narrow: LanesView = {
      ...lanes,
      lanes: lanes.lanes.map((lane) =>
        lane.sessionID === "ses_child"
          ? {
              ...lane,
              blocks: lane.blocks.map((block) => ({ ...block, end: 7_000 })),
            }
          : lane,
      ),
    };

    const node = host.mount({ lanes: narrow });
    const block = required(keyed(node, "lane-block:child-a"), "lane-block:child-a");
    const width = Number(block.props["w"]);
    expect(width).toBe(5);
    const measured = laneGeometry(narrow, 10_000, 444, "detail", 1);
    const modelBlock = measured?.lanes
      .find((lane) => lane.sessionID === "ses_child")
      ?.blocks.find((block) => block.id === "child-a");
    if (modelBlock === undefined) throw new Error("missing model block");
    const right = modelBlock.x + modelBlock.width;
    const polygon = canvasOps(required(keyed(node, "lanes-block-edges"), "lanes-block-edges")).find(
      (op) => op.kind === "polygon",
    );
    const xs = polygon?.points?.map((point) => point[0] ?? Number.NaN) ?? [];

    expect(Math.max(...xs)).toBe(right - 1);
    expect(Math.min(...xs)).toBe(right - 1 - Math.min(6, width));
  });

  it("draws semantic status edges and a dashed unknown outline", async () => {
    for (const [status, tone] of [
      ["running", "accent"],
      ["waiting", "status-warning"],
      ["failed", "status-danger"],
    ] as const) {
      const host = setup();
      const node = host.mount({ lanes: makeLanes(false, status) });
      const edges = required(keyed(node, "lanes-block-edges"), "lanes-block-edges");
      expect(canvasOps(edges).some((op) => op.fill === tone)).toBe(true);
      if (status !== "running") {
        expect(canvasOps(edges).some((op) => op.kind === "polygon")).toBe(true);
      }
      await host.dispose();
      currentSetup = undefined;
    }

    const unknown = setup();
    const node = unknown.mount({ lanes: makeLanes(false, "unknown") });
    const outlines = required(keyed(node, "lanes-unknown-blocks"), "lanes-unknown-blocks");
    expect(
      canvasOps(outlines).some(
        (op) => op.kind === "rect" && op.stroke === "border-strong" && op.dash?.join(",") === "2,2",
      ),
    ).toBe(true);
  });
});
