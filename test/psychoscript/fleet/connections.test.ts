import { createRequire } from "node:module";

import { describe, expect, it } from "vitest";

import type { Beam } from "../../../src/modules/agent-fleet/model/types";
import { recordingUi, type Node, type UiSurface } from "./panel-harness";

const require = createRequire(import.meta.url);

interface WireRow {
  readonly sessionID: string;
  readonly top: number;
  readonly centerY: number;
  readonly inactive: boolean;
  readonly index: number;
}

interface WireLayout {
  readonly nodeY: number;
  readonly lastActive: number;
  readonly rows: readonly WireRow[];
}

interface Motion {
  readonly beams: () => readonly Beam[];
  readonly beamProgress: (id: string) => number | undefined;
  readonly beamOpacity: (id: string) => number | undefined;
}

interface HeldRail {
  readonly from: number;
  readonly turn: number;
  readonly to: number;
}

interface RowMotion {
  readonly offset: Readonly<{ x: number; y: number }>;
  readonly opacity: number;
}

interface ConnectionsModule {
  readonly BRANCH_INDENT: number;
  readonly CARD_HEIGHT: number;
  readonly CARD_GAP: number;
  readonly SPINE_X: number;
  readonly CORNER: number;
  readonly wireLayout: (
    members: ReadonlyArray<Readonly<{ sessionID: string }>>,
    activeCount: number,
  ) => WireLayout;
  readonly wirePoints: (
    layout: WireLayout,
    sessionID: string,
    direction: Beam["direction"],
  ) => number[][];
  readonly rootRow: (
    ui: UiSurface,
    card: Node,
    live: boolean,
    hasChildren: boolean,
    rail?: HeldRail,
  ) => Node;
  readonly heldRail: (layout: WireLayout, offsetOf: (sessionID: string) => number) => HeldRail;
  readonly childRow: (
    ui: UiSurface,
    card: Node,
    layout: WireLayout,
    row: WireRow,
    motion: Motion,
    reduced: boolean,
    expanded?: boolean,
    rowMotion?: RowMotion,
    travelling?: boolean,
  ) => Node;
  readonly groupRow: (
    ui: UiSurface,
    node: Node,
    rowMotion?: RowMotion,
    travelling?: boolean,
  ) => Node;
}

// SAFETY: the native card-wire module is CommonJS; these tests exercise its real geometry and nodes.
const connections = require("../../../gui/lib/fleet/connections.js") as ConnectionsModule;

const MEMBERS = [{ sessionID: "root" }, { sessionID: "a" }, { sessionID: "b" }] as const;

function keyed(node: Node, key: string): Node | undefined {
  if (node.props["key"] === key) return node;
  for (const child of node.children) {
    const found = keyed(child, key);
    if (found !== undefined) return found;
  }
  return undefined;
}

function required<T>(value: T | undefined, key: string): T {
  if (value === undefined) throw new Error(`missing ${key}`);
  return value;
}

function motion(beam: Beam, progress: () => number, opacity = 1): Motion {
  return {
    beams: () => [beam],
    beamProgress: () => progress(),
    beamOpacity: () => opacity,
  };
}

describe("card-wire geometry", () => {
  it("matches out and in paths by session with exact root and card endpoints", () => {
    const layout = connections.wireLayout(MEMBERS, 1);
    const out = connections.wirePoints(layout, "a", "out");
    const back = connections.wirePoints(layout, "a", "in");
    const other = connections.wirePoints(layout, "b", "out");

    expect(out[0]).toEqual([10.5, 75]);
    expect(out.at(-1)).toEqual([22, 118.5]);
    expect(back[0]).toEqual([22, 118.5]);
    expect(back.at(-1)).toEqual([10.5, 75]);
    expect(other.at(-1)).toEqual([22, 223.5]);
  });
});

describe("card-wire beams", () => {
  it.each([
    { direction: "out", start: [8, -8.5], end: [19.5, 35] },
    { direction: "in", start: [19.5, 35], end: [8, -8.5] },
  ] as const)("travels $direction from the matching root and card endpoints", ({
    direction,
    start,
    end,
  }) => {
    const ui = recordingUi();
    const layout = connections.wireLayout(MEMBERS, 1);
    const row = required(layout.rows[0], "row a");
    const beam: Beam = { id: `${direction}:a`, sessionID: "a", direction };
    let progress = 0;
    const clock = motion(beam, () => progress);
    let node = connections.childRow(ui.ui, ui.ui.box({ key: "card" }), layout, row, clock, false);
    const id = `card-beam:${beam.id}`;

    expect(required(keyed(node, id), id).props).toMatchObject({
      w: 5,
      h: 5,
      radius: 3,
      fill: "text-interactive",
      pin: { left: start[0], top: start[1] },
      opacity: 1,
    });
    expect(required(keyed(node, `card-beam-glow:${beam.id}`), "glow").props["opacity"]).toBe(0.22);

    progress = 1;
    node = connections.childRow(ui.ui, ui.ui.box({ key: "card" }), layout, row, clock, false);
    expect(required(keyed(node, id), id).props["pin"]).toEqual({ left: end[0], top: end[1] });
  });

  it("applies the opacity envelope to dot and glow and renders nothing under reduced motion", () => {
    const ui = recordingUi();
    const layout = connections.wireLayout(MEMBERS, 1);
    const row = required(layout.rows[0], "row a");
    const beam: Beam = { id: "out:a", sessionID: "a", direction: "out" };
    const clock = motion(beam, () => 0.5, 0.5);
    const node = connections.childRow(ui.ui, ui.ui.box({ key: "card" }), layout, row, clock, false);

    expect(required(keyed(node, "card-beam:out:a"), "dot").props["opacity"]).toBe(0.5);
    expect(required(keyed(node, "card-beam-glow:out:a"), "glow").props["opacity"]).toBe(0.11);
    const reduced = connections.childRow(
      ui.ui,
      ui.ui.box({ key: "card" }),
      layout,
      row,
      clock,
      true,
    );
    expect(keyed(reduced, "card-beam:out:a")).toBeUndefined();
    expect(keyed(reduced, "card-beam-glow:out:a")).toBeUndefined();
  });

  it("suppresses beam dots while any card's details are open", () => {
    const ui = recordingUi();
    const layout = connections.wireLayout(MEMBERS, 1);
    const row = required(layout.rows[0], "row a");
    const beam: Beam = { id: "out:a", sessionID: "a", direction: "out" };
    const clock = motion(beam, () => 0.5);
    const node = connections.childRow(
      ui.ui,
      ui.ui.box({ key: "card" }),
      layout,
      row,
      clock,
      false,
      true,
    );

    expect(keyed(node, "card-beam:out:a")).toBeUndefined();
    expect(keyed(node, "card-beam-glow:out:a")).toBeUndefined();
    // The rail itself still draws: only the unmeasurable travelling dot pauses.
    expect(keyed(node, "wire-elbow-a")).toBeDefined();
  });
});

interface CanvasOp {
  readonly kind: string;
  readonly points?: ReadonlyArray<ReadonlyArray<number>>;
  readonly center?: ReadonlyArray<number>;
  readonly radius?: number;
  readonly width?: number;
  readonly cap?: string;
  readonly color?: string;
  readonly fill?: string;
  readonly stroke?: string;
}

/** The draw operations of a canvas node. */
function drawOps(node: Node): ReadonlyArray<CanvasOp> {
  const value = node.props["shapes"];
  if (!Array.isArray(value)) throw new Error("the node draws nothing");
  // SAFETY: a canvas's shapes prop is the CanvasOp list the module built; CanvasOp declares only
  // the fields these tests read, and each one is asserted where it is used.
  return value as unknown as ReadonlyArray<CanvasOp>;
}

/** A node's pin offsets. */
function pin(node: Node): Readonly<Record<string, number>> {
  const value = node.props["pin"];
  if (value === undefined || Array.isArray(value)) throw new Error("the node has no pin");
  // SAFETY: UiPin is a record of numeric offsets, and the wire only ever pins numbers.
  return value as Readonly<Record<string, number>>;
}

function offset(node: Node, name: string): number {
  const value = pin(node)[name];
  if (value === undefined) throw new Error(`the node has no pin ${name}`);
  return value;
}

/** The x of a spine canvas's one vertical line. */
function lineX(node: Node): number {
  const x = drawOps(node)[0]?.points?.[0]?.[0];
  if (x === undefined) throw new Error("the node draws no line");
  return x;
}

describe("card-wire alignment", () => {
  const noBeams: Motion = {
    beams: () => [],
    beamProgress: () => undefined,
    beamOpacity: () => undefined,
  };
  const FOUR = [
    { sessionID: "root" },
    { sessionID: "a" },
    { sessionID: "b" },
    { sessionID: "c" },
  ] as const;

  function child(
    id: string,
    members: ReadonlyArray<Readonly<{ sessionID: string }>> = MEMBERS,
    activeCount = 1,
  ): Node {
    const ui = recordingUi();
    const layout = connections.wireLayout(members, activeCount);
    const row = required(
      layout.rows.find((entry) => entry.sessionID === id),
      `row ${id}`,
    );
    return connections.childRow(ui.ui, ui.ui.box({ key: "card" }), layout, row, noBeams, true);
  }

  it("centres the filled dot, the spine and the elbow on one x", () => {
    const ui = recordingUi();
    const card = ui.ui.box({ key: "card" });
    const root = connections.rootRow(ui.ui, card, true, true);
    const circle = required(keyed(root, "wire-node"), "wire-node");
    const dot = required(drawOps(circle)[0], "dot");
    // Every rail canvas starts at the gutter's left edge, so one local x is one shared x.
    expect(offset(circle, "left")).toBe(0);
    expect(required(dot.center?.[0], "dot x")).toBe(connections.SPINE_X);
    // A filled dot in the wire's own colour, not a ring.
    expect(dot.fill).toBe("text-interactive");
    expect(dot.stroke).toBeUndefined();
    expect(circle.props["opacity"]).toBe(0.85);

    // The gutter comes first, then the opaque backing, then the card: the card covers the dot's
    // upper half, so only the part below its bottom edge shows, joined to the wire below.
    expect(root.children.map((entry) => entry.props["key"])).toEqual([
      "wire-root",
      "card-backing",
      "card",
    ]);
    const gutter = required(keyed(root, "wire-root"), "wire-root");
    expect(gutter.children.map((entry) => entry.props["key"])).toEqual(["wire-node"]);
    // The backing is the base a finished card's translucent fill composites over, so the dot
    // cannot show through the card in either theme.
    expect(required(keyed(root, "card-backing"), "card-backing").props["fill"]).toBe("bg-base");

    const quietDot = required(
      drawOps(
        required(keyed(connections.rootRow(ui.ui, card, false, true), "wire-node"), "quiet"),
      )[0],
      "quiet dot",
    );
    expect(quietDot.fill).toBe("icon-weaker");

    const node = child("a");
    for (const key of ["wire-spine-top-line-a", "wire-spine-bottom-line-a"]) {
      const spine = required(keyed(node, key), key);
      expect(offset(spine, "left")).toBe(0);
      expect(lineX(spine)).toBe(connections.SPINE_X);
    }
    const elbowNode = required(keyed(node, "wire-elbow-a"), "elbow");
    expect(elbowNode.props["pin"]).toBeUndefined();
    const elbow = required(drawOps(elbowNode)[0], "elbow");
    expect(elbow.points?.[0]?.[0]).toBe(connections.SPINE_X);

    const group = connections.groupRow(ui.ui, ui.ui.box({ key: "group" }));
    const groupLine = required(keyed(group, "wire-group-line"), "wire-group-line");
    expect(lineX(groupLine)).toBe(connections.SPINE_X);
    expect(drawOps(groupLine)[0]?.width).toBe(
      drawOps(required(keyed(node, "wire-elbow-a"), "elbow"))[0]?.width,
    );
  });

  it("draws no dot and no wire when the main agent has no subagents", () => {
    const ui = recordingUi();
    const root = connections.rootRow(ui.ui, ui.ui.box({ key: "card" }), true, false);

    expect(keyed(root, "wire-root")).toBeUndefined();
    expect(keyed(root, "wire-node")).toBeUndefined();
    expect(root.children.map((entry) => entry.props["key"])).toEqual(["card-backing", "card"]);
  });

  it("butts each piece against the next with no doubled stroke", () => {
    const ui = recordingUi();
    const root = connections.rootRow(ui.ui, ui.ui.box({ key: "card" }), true, true);
    const dotRadius = required(drawOps(required(keyed(root, "wire-node"), "dot"))[0], "dot").radius;
    const seam = connections.CARD_GAP - required(dotRadius, "dot radius");
    const node = child("a");
    const top = required(keyed(node, "wire-spine-top-line-a"), "top");
    const bottom = required(keyed(node, "wire-spine-bottom-line-a"), "bottom");
    const elbow = required(keyed(node, "wire-elbow-a"), "elbow");

    // The first rail piece starts at the dot's lower edge and each later one where the previous
    // ended; the top spine ends at the elbow's top edge and the bottom spine continues from there.
    expect(offset(top, "top")).toBe(-seam);
    expect(offset(top, "bottom")).toBe(0);
    expect(offset(bottom, "bottom")).toBe(-required(dotRadius, "dot radius"));
    for (const piece of [top, bottom, elbow]) {
      expect(drawOps(piece)).toHaveLength(1);
      expect(drawOps(piece)[0]?.cap).toBe("butt");
    }

    // This row is the last active one: its elbow leaves the vertical to the quiet tail, a stub
    // from the elbow's top edge to its centre line inside the top frame, under the accent curve.
    const tail = required(keyed(node, "wire-spine-tail-a"), "tail");
    expect(offset(tail, "bottom")).toBe(-connections.CORNER);
    expect(tail.props["h"]).toBe(connections.CORNER);
    expect(drawOps(tail)[0]?.color).toBe("icon-weaker");
    expect(drawOps(tail)[0]?.cap).toBe("butt");
    expect(drawOps(bottom)[0]?.color).toBe("icon-weaker");
    expect(drawOps(elbow)[0]?.color).toBe("text-interactive");
    expect(drawOps(elbow)[0]?.points?.[0]).toEqual([connections.SPINE_X, 0]);
    expect(drawOps(elbow)[0]?.points?.at(-1)).toEqual([
      connections.BRANCH_INDENT,
      connections.CORNER,
    ]);
    // The elbow keeps the middle of the row; the tail is inside the frame drawn before it.
    const gutter = required(keyed(node, "wire-a"), "gutter");
    expect(gutter.children.map((entry) => entry.props["key"])).toEqual([
      "wire-spine-top-a",
      "wire-elbow-a",
      "wire-spine-bottom-a",
    ]);
    const topFrame = required(keyed(node, "wire-spine-top-a"), "top frame");
    expect(topFrame.children.map((entry) => entry.props["key"])).toEqual([
      "wire-spine-top-line-a",
      "wire-spine-tail-a",
    ]);

    // A row that is active but not the last keeps the vertical in its own accent elbow.
    const middle = child("a", FOUR, 2);
    expect(
      drawOps(required(keyed(middle, "wire-elbow-a"), "middle elbow"))[0]?.points?.[0],
    ).toEqual([connections.SPINE_X, connections.CORNER]);
    expect(
      offset(required(keyed(middle, "wire-spine-bottom-line-a"), "middle bottom"), "top"),
    ).toBe(-connections.CORNER);

    // The last card's elbow ends the rail: no vertical run below it and no bottom spine.
    const last = child("b");
    expect(keyed(last, "wire-spine-bottom-line-b")).toBeUndefined();
    const lastElbow = required(keyed(last, "wire-elbow-b"), "last elbow");
    expect(drawOps(lastElbow)[0]?.points?.[0]).toEqual([connections.SPINE_X, 0]);
  });
});

describe("row motion transforms", () => {
  const noBeams: Motion = {
    beams: () => [],
    beamProgress: () => undefined,
    beamOpacity: () => undefined,
  };
  const layout = connections.wireLayout(MEMBERS, 1);
  const arriving = { offset: { x: 300, y: 18 }, opacity: 0.5 };

  function childRow(rowMotion?: RowMotion): Node {
    const ui = recordingUi();
    return connections.childRow(
      ui.ui,
      ui.ui.box({ key: "card" }),
      layout,
      required(layout.rows[0], "row a"),
      noBeams,
      false,
      false,
      rowMotion,
    );
  }

  it("slides the card in sideways while its wire stays on the rail and fades in", () => {
    const row = childRow(arriving);
    // The row carries only the vertical part, so a move between groups stays vertical.
    expect(row.props["offset"]).toEqual({ x: 0, y: 18 });
    expect(row.props["layout"]).toBeUndefined();
    const gutter = required(keyed(row, `wire-${layout.rows[0]?.sessionID}`), "gutter");
    expect(gutter.props["offset"]).toBeUndefined();
    expect(gutter.props["opacity"]).toBe(0.5);
    const slide = required(keyed(row, "card-slide"), "card slide");
    expect(slide.props["offset"]).toEqual({ x: 300, y: 0 });
    expect(slide.props["opacity"]).toBe(0.5);
  });

  it("rests at no offset, and keeps the same nodes, without motion", () => {
    const row = childRow();
    expect(row.props["offset"]).toEqual({ x: 0, y: 0 });
    const slide = required(keyed(row, "card-slide"), "card slide");
    expect(slide.props["offset"]).toEqual({ x: 0, y: 0 });
    expect(slide.props["opacity"]).toBe(1);
  });

  it("moves and fades the finished group's row, and never the root's", () => {
    const ui = recordingUi();
    const group = connections.groupRow(ui.ui, ui.ui.box({ key: "group" }), arriving);
    expect(group.props["offset"]).toEqual({ x: 0, y: 18 });
    expect(group.props["opacity"]).toBe(0.5);
    const root = connections.rootRow(ui.ui, ui.ui.box({ key: "card" }), true, true);
    expect(root.props["offset"]).toBeUndefined();
  });
});

describe("the rail while rows travel", () => {
  const noBeams: Motion = {
    beams: () => [],
    beamProgress: () => undefined,
    beamOpacity: () => undefined,
  };
  // Two running agents, then the Finished header and two finished ones.
  const members = ["root", "a", "b", "c", "d"].map((sessionID) => ({ sessionID }));
  const layout = connections.wireLayout(members, 2);
  /** A root row's own top in list coordinates. */
  const LIST_TOP = 2;

  function span(root: Node, key: string): readonly [number, number] | undefined {
    const line = keyed(root, key);
    if (line === undefined) return undefined;
    const top = offset(line, "top") + LIST_TOP;
    return [top, top + Number(line.props["h"])];
  }

  // Each row is drawn at another row's slot: the place it is still coming from.
  it.each([
    ["at their places", [0, 1, 2, 3]],
    ["with the first and the last swapped", [3, 1, 2, 0]],
    ["after a finish", [0, 2, 1, 3]],
    ["after a resume from the last place", [0, 3, 1, 2]],
  ] as const)("is one unbroken line that every elbow meets, rows %s", (_name, slots) => {
    const ui = recordingUi();
    const offsetOf = (id: string): number => {
      const index = layout.rows.findIndex((row) => row.sessionID === id);
      const from = required(layout.rows[required(slots[index], "slot")], "row");
      return from.top - required(layout.rows[index], id).top;
    };
    const rail = connections.heldRail(layout, offsetOf);
    const root = connections.rootRow(ui.ui, ui.ui.box({ key: "card" }), true, true, rail);
    const live = required(span(root, "wire-held-live"), "live line");
    // The finished part continues the running one, when anything is left below it.
    const quiet = span(root, "wire-held-quiet") ?? [live[1], live[1]];

    expect(live[0]).toBe(layout.nodeY + 3.75);
    expect(quiet[0]).toBe(live[1]);
    for (const row of layout.rows) {
      const node = connections.childRow(
        ui.ui,
        ui.ui.box({ key: "card" }),
        layout,
        row,
        noBeams,
        false,
        false,
        { offset: { x: 0, y: offsetOf(row.sessionID) }, opacity: 1 },
        true,
      );
      // No piece of its own rail, which would travel with the row and part from its neighbours.
      const gutter = required(keyed(node, `wire-${row.sessionID}`), "gutter");
      expect(gutter.children.map((entry) => entry.props["key"])).toEqual([
        `wire-elbow-${row.sessionID}`,
      ]);
      const elbow = required(keyed(node, `wire-elbow-${row.sessionID}`), "elbow");
      expect(drawOps(elbow)[0]?.points?.[0]).toEqual([connections.SPINE_X, 0]);
      // Where the elbow leaves the rail, both where its row is now and where it will rest.
      for (const moved of [offsetOf(row.sessionID), 0]) {
        const meets = row.top + offset(elbow, "top") + moved;
        expect(meets).toBeGreaterThanOrEqual(live[0]);
        expect(meets).toBeLessThanOrEqual(row.inactive ? quiet[1] : live[1]);
      }
    }
    const group = connections.groupRow(ui.ui, ui.ui.box({ key: "group" }), undefined, true);
    expect(keyed(group, "wire-group-line")).toBeUndefined();
  });

  // The host takes a canvas 1 to 4096 pt tall and fails the whole panel's frame otherwise; the
  // recording surface refuses the same sizes.
  it.each([
    ["a family far longer than the host's canvas", 500, 20, 0],
    ["a finished tail under one point", 4, 2, -0.5],
  ] as const)("stays within the host's canvas sizes with %s", (_name, count, activeCount, short) => {
    const ui = recordingUi();
    const family = Array.from({ length: count + 1 }, (_, index) => ({ sessionID: `s${index}` }));
    const long = connections.wireLayout(family, activeCount);
    const last = required(long.rows[long.rows.length - 1], "last row");
    const moving = required(long.rows[0], "first row");
    // Nonzero only in the tail case: a running row on its way up, still just short of the last one.
    const offsetOf = (id: string): number =>
      short !== 0 && id === moving.sessionID ? last.top - moving.top + short : 0;
    const rail = connections.heldRail(long, offsetOf);

    expect(() =>
      connections.rootRow(ui.ui, ui.ui.box({ key: "card" }), true, true, rail),
    ).not.toThrow();
  });
});
