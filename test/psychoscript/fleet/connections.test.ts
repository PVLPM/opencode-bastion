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
// SAFETY: the card module is CommonJS; the wire height must be its own collapsed metric.
const card = require("../../../gui/lib/fleet/card.js") as { readonly COLLAPSED_HEIGHT: number };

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
  it("derives root, child and Finished-group offsets from the fixed card metrics", () => {
    const layout = connections.wireLayout(MEMBERS, 1);

    expect(layout.nodeY).toBe(75);
    expect(layout.lastActive).toBe(0);
    expect(layout.rows).toEqual([
      { sessionID: "a", top: 81, centerY: 118.5, inactive: false, index: 0 },
      { sessionID: "b", top: 186, centerY: 223.5, inactive: true, index: 1 },
    ]);
  });

  it("derives the wire card height from the card's own collapsed metrics", () => {
    expect(connections.CARD_HEIGHT).toBe(card.COLLAPSED_HEIGHT);
    expect(card.COLLAPSED_HEIGHT).toBe(73);
  });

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

describe("native card wires", () => {
  it("draws the root node at the root bottom with live and quiet states", () => {
    const ui = recordingUi();
    const live = connections.rootRow(ui.ui, ui.ui.box({ key: "card" }), true);
    const quiet = connections.rootRow(ui.ui, ui.ui.box({ key: "card" }), false);

    expect(required(keyed(live, "wire-node"), "wire-node").props).toMatchObject({
      w: 6,
      h: 6,
      radius: 3,
      pin: { left: 7.5, bottom: -3 },
      fill: "bg-base",
      border: "accent",
      borderWidth: 1.5,
      opacity: 0.85,
    });
    expect(required(keyed(quiet, "wire-node"), "wire-node").props).toMatchObject({
      border: "icon-weaker",
      opacity: 1,
    });
  });

  it("pulls child and group gutters back by the branch indent so their spines align with the root's", () => {
    const ui = recordingUi();
    const layout = connections.wireLayout(MEMBERS, 1);
    const row = required(layout.rows[0], "row a");
    const idle: Motion = {
      beams: () => [],
      beamProgress: () => undefined,
      beamOpacity: () => undefined,
    };
    const root = connections.rootRow(ui.ui, ui.ui.box({ key: "card" }), true);
    const child = connections.childRow(ui.ui, ui.ui.box({ key: "card" }), layout, row, idle, false);
    const group = connections.groupRow(ui.ui, ui.ui.row({ key: "finished" }, []));

    expect(required(keyed(root, "wire-root"), "wire-root").props).toMatchObject({
      pin: { left: 0 },
    });
    expect(required(keyed(child, "wire-a"), "wire-a").props).toMatchObject({
      pin: { left: -connections.BRANCH_INDENT },
    });
    expect(required(keyed(group, "wire-group"), "wire-group").props).toMatchObject({
      pin: { left: -connections.BRANCH_INDENT },
    });
  });

  it("centers a semantic elbow between equal growing spine halves", () => {
    const ui = recordingUi();
    const layout = connections.wireLayout(MEMBERS, 1);
    const row = required(layout.rows[0], "row a");
    const idle: Motion = {
      beams: () => [],
      beamProgress: () => undefined,
      beamOpacity: () => undefined,
    };
    const node = connections.childRow(ui.ui, ui.ui.box({ key: "card" }), layout, row, idle, false);
    const elbow = required(keyed(node, "wire-elbow-a"), "wire-elbow-a");

    expect(elbow.props).toMatchObject({ w: 22, h: 16, viewBox: [22, 16], opacity: 0.85 });
    // SAFETY: the elbow builder declares its canvas shapes as polyline ops with numeric points.
    const ops = elbow.props["shapes"] as Array<{
      readonly kind: string;
      readonly points: number[][];
      readonly color: string;
      readonly width: number;
      readonly cap: string;
      readonly join: string;
    }>;
    expect(ops[0]).toMatchObject({
      kind: "polyline",
      color: "accent",
      width: 1.5,
      cap: "round",
      join: "round",
    });
    expect(ops[0]?.points[0]).toEqual([10.5, 0]);
    expect(ops[0]?.points.at(-1)).toEqual([21, 8]);
    expect(required(keyed(node, "wire-spine-top-a"), "wire-spine-top-a").props["grow"]).toBe(1);
    expect(required(keyed(node, "wire-spine-bottom-a"), "wire-spine-bottom-a").props["grow"]).toBe(
      1,
    );
    expect(
      required(keyed(node, "wire-spine-top-line-a"), "wire-spine-top-line-a").props,
    ).toMatchObject({
      pin: { top: -6, bottom: 0 },
      fill: "accent",
    });
    expect(
      required(keyed(node, "wire-spine-bottom-line-a"), "wire-spine-bottom-line-a").props["fill"],
    ).toBe("icon-weaker");
  });

  it("uses quiet tones for a finished child elbow", () => {
    const ui = recordingUi();
    const layout = connections.wireLayout(MEMBERS, 1);
    const row = required(layout.rows[1], "row b");
    const idle: Motion = {
      beams: () => [],
      beamProgress: () => undefined,
      beamOpacity: () => undefined,
    };
    const node = connections.childRow(ui.ui, ui.ui.box({ key: "card" }), layout, row, idle, false);
    const elbow = required(keyed(node, "wire-elbow-b"), "wire-elbow-b");

    expect(elbow.props["opacity"]).toBe(1);
    // SAFETY: the elbow builder declares one polyline op with a semantic color.
    const ops = elbow.props["shapes"] as Array<{ readonly color: string }>;
    expect(ops[0]?.color).toBe("icon-weaker");
  });

  it("keeps the Finished group on the quiet spine", () => {
    const ui = recordingUi();
    const node = connections.groupRow(ui.ui, ui.ui.row({ key: "finished" }, []));

    expect(required(keyed(node, "wire-group-line"), "wire-group-line").props).toMatchObject({
      pin: { left: 9.75, top: -6, bottom: 0 },
      fill: "icon-weaker",
      opacity: 1,
    });
  });
});

describe("card-wire beams", () => {
  it.each([
    { direction: "out", start: [8, -8.5], end: [18.5, 35] },
    { direction: "in", start: [18.5, 35], end: [8, -8.5] },
  ] as const)(
    "travels $direction from the matching root and card endpoints",
    ({ direction, start, end }) => {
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
      expect(required(keyed(node, `card-beam-glow:${beam.id}`), "glow").props["opacity"]).toBe(
        0.22,
      );

      progress = 1;
      node = connections.childRow(ui.ui, ui.ui.box({ key: "card" }), layout, row, clock, false);
      expect(required(keyed(node, id), id).props["pin"]).toEqual({ left: end[0], top: end[1] });
    },
  );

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
