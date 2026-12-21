import { createRequire } from "node:module";

import { describe, expect, it } from "vitest";

import { handoffPath } from "../../../src/modules/agent-fleet/model/lane-geometry";
import type { LanesGeometry } from "../../../src/modules/agent-fleet/model/lane-geometry";

const require = createRequire(import.meta.url);

interface ConnectorsModule {
  readonly curvePoints: (d: string) => number[][];
  readonly positionOn: (points: readonly (readonly number[])[], t: number) => number[] | undefined;
  readonly connectorOps: (
    geometry: LanesGeometry,
    accent: boolean,
    relatedID?: string | undefined,
    progress?: ReadonlyMap<string, number> | undefined,
  ) => Array<{
    readonly kind: string;
    readonly points?: number[][];
    readonly color?: string;
    readonly width?: number;
    readonly cap?: string;
    readonly join?: string;
    readonly dash?: number[];
  }>;
  readonly connectorLayer: (accent: boolean) => Readonly<{ opacity: number; label: string }>;
}

// SAFETY: the Psychoscript view is CommonJS; this is the surface the tests exercise.
const connectors = require("../../../gui/lib/fleet/connectors.js") as ConnectorsModule;

function geometry(): LanesGeometry {
  const first = handoffPath({ x: 20, y: 36 }, { x: 180, y: 92 }, 240);
  const second = handoffPath({ x: 60, y: 36 }, { x: 140, y: 120 }, 240);
  return {
    scale: "detail",
    lanes: [],
    ticks: [],
    connectors: [
      {
        id: "call-a",
        from: "root-block",
        to: "child-block",
        kind: "delegate",
        live: false,
        d: first,
      },
      {
        id: "call-b",
        from: "root-block",
        to: "other-block",
        kind: "followup",
        live: true,
        d: second,
      },
      { id: "empty", from: undefined, to: "missing-block", kind: "delegate", live: false, d: "" },
    ],
    inbound: new Map(),
    sourceAgent: "Orchestrator",
    width: 240,
    height: 148,
    span: 10_000,
    nowX: 220,
  };
}

describe("lane connector geometry", () => {
  it("samples the model cubic into seventeen vertices with exact endpoints", () => {
    const d = handoffPath({ x: 10, y: 36 }, { x: 200, y: 120 }, 240);
    const points = connectors.curvePoints(d);

    expect(points).toHaveLength(17);
    expect(points[0]).toEqual([10, 36]);
    expect(points[16]).toEqual([200, 120]);
    for (let index = 1; index < points.length; index += 1) {
      const before = points[index - 1];
      const at = points[index];
      expect(before).toBeDefined();
      expect(at).toBeDefined();
      if (before === undefined || at === undefined) continue;
      expect(at[1]).toBeGreaterThanOrEqual(before[1] ?? Number.NaN);
    }
  });

  it("returns no vertices for an empty or malformed path", () => {
    expect(connectors.curvePoints("")).toEqual([]);
    expect(connectors.curvePoints("M 0 0 L 1 1")).toEqual([]);
  });

  it("positions by arc length and clamps both ends", () => {
    const points = [
      [0, 0],
      [3, 4],
      [3, 10],
    ];
    expect(connectors.positionOn(points, -1)).toEqual([0, 0]);
    expect(connectors.positionOn(points, 0.5)).toEqual([3, 4.5]);
    expect(connectors.positionOn(points, 2)).toEqual([3, 10]);
  });
});

describe("lane connector layers", () => {
  it("emits bounded round polylines with the handoff-specific dashes", () => {
    const ops = connectors.connectorOps(geometry(), false);

    expect(ops).toHaveLength(2);
    expect(ops.map((op) => op.dash)).toEqual([
      [2, 3],
      [0.5, 3],
    ]);
    for (const op of ops) {
      expect(op.kind).toBe("polyline");
      expect(op.color).toBe("text-weak");
      expect(op.width).toBe(1);
      expect(op.cap).toBe("round");
      expect(op.join).toBe("round");
      expect(op.points?.length).toBeGreaterThan(1);
    }
  });

  it("moves only connectors related to the inspected block into the accent layer", () => {
    const quiet = connectors.connectorOps(geometry(), false, "child-block");
    const accent = connectors.connectorOps(geometry(), true, "child-block");
    const sourceAccent = connectors.connectorOps(geometry(), true, "root-block");

    expect(quiet).toHaveLength(1);
    expect(accent).toHaveLength(1);
    expect(accent[0]?.color).toBe("accent");
    expect(accent[0]?.dash).toEqual([2, 3]);
    expect(sourceAccent).toHaveLength(2);
    expect(connectors.connectorOps(geometry(), true)).toEqual([]);
  });

  it("draws a new connector along its sampled curve without moving its final endpoint", () => {
    const viewed = geometry();
    const progress = new Map([["call-a", 0.5]]);
    const partial = connectors.connectorOps(viewed, false, undefined, progress);
    const complete = connectors.connectorOps(viewed, false, undefined, new Map([["call-a", 1]]));
    const first = partial[0];
    const done = complete[0];

    expect(first?.points?.length).toBeGreaterThan(1);
    expect(first?.points?.length).toBeLessThan(done?.points?.length ?? 0);
    expect(done?.points?.[0]).toEqual([20, 36]);
    expect(done?.points?.at(-1)).toEqual([180, 92]);
    expect(
      connectors.connectorOps(viewed, false, undefined, new Map([["call-a", 0]]))[0]?.points,
    ).toEqual([]);
  });

  it("names the layers and keeps the quiet layer at 48 percent", () => {
    expect(connectors.connectorLayer(false)).toEqual({
      opacity: 0.48,
      label: "Handoff connectors",
    });
    expect(connectors.connectorLayer(true)).toEqual({
      opacity: 1,
      label: "Handoff connectors, related",
    });
  });
});
