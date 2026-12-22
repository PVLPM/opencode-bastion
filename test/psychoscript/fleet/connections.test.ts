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

interface ConnectionsModule {
  readonly BRANCH_INDENT: number;
  readonly CARD_HEIGHT: number;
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
  readonly rootRow: (ui: UiSurface, card: Node, live: boolean) => Node;
  readonly childRow: (
    ui: UiSurface,
    card: Node,
    layout: WireLayout,
    row: WireRow,
    motion: Motion,
    reduced: boolean,
    expanded?: boolean,
  ) => Node;
  readonly groupRow: (ui: UiSurface, node: Node) => Node;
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
    expect(out.at(-1)).toEqual([21, 118.5]);
    expect(back[0]).toEqual([21, 118.5]);
    expect(back.at(-1)).toEqual([10.5, 75]);
    expect(other.at(-1)).toEqual([21, 223.5]);
  });
});

describe("card-wire beams", () => {
  it.each([
    { direction: "out", start: [8, -8.5], end: [18.5, 35] },
    { direction: "in", start: [18.5, 35], end: [8, -8.5] },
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
      fill: "accent",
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
  readonly width?: number;
  readonly cap?: string;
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

  function child(id: string): Node {
    const ui = recordingUi();
    const layout = connections.wireLayout(MEMBERS, 1);
    const row = required(
      layout.rows.find((entry) => entry.sessionID === id),
      `row ${id}`,
    );
    return connections.childRow(ui.ui, ui.ui.box({ key: "card" }), layout, row, noBeams, true);
  }

  it("centres the circle, the spine and the elbow on one x", () => {
    const ui = recordingUi();
    const root = connections.rootRow(ui.ui, ui.ui.box({ key: "card" }), true);
    const circle = required(keyed(root, "wire-node"), "wire-node");
    const ring = required(drawOps(circle)[0], "ring");
    // Every rail canvas starts at the gutter's left edge, so one local x is one shared x.
    expect(offset(circle, "left")).toBe(0);
    expect(required(ring.center?.[0], "ring x")).toBe(connections.SPINE_X);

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

  it("butts each piece against the next with no doubled stroke", () => {
    const node = child("a");
    const top = required(keyed(node, "wire-spine-top-line-a"), "top");
    const bottom = required(keyed(node, "wire-spine-bottom-line-a"), "bottom");
    const elbow = required(keyed(node, "wire-elbow-a"), "elbow");

    // The top spine ends at the elbow's top edge; the elbow carries the spine down to its
    // centre line; the bottom spine starts exactly there.
    expect(offset(top, "bottom")).toBe(0);
    expect(offset(bottom, "top")).toBe(-connections.CORNER);
    for (const piece of [top, bottom, elbow]) {
      expect(drawOps(piece)).toHaveLength(1);
      expect(drawOps(piece)[0]?.cap).toBe("butt");
    }
    const points = required(drawOps(elbow)[0]?.points, "elbow points");
    expect(points[0]).toEqual([connections.SPINE_X, connections.CORNER]);
    expect(points[1]).toEqual([connections.SPINE_X, 0]);
    expect(points.at(-1)).toEqual([connections.BRANCH_INDENT - 1, connections.CORNER]);

    // The last card's elbow ends the rail: no vertical run below it and no bottom spine.
    const last = child("b");
    expect(keyed(last, "wire-spine-bottom-line-b")).toBeUndefined();
    const lastElbow = required(keyed(last, "wire-elbow-b"), "last elbow");
    expect(drawOps(lastElbow)[0]?.points?.[0]).toEqual([connections.SPINE_X, 0]);
  });
});
