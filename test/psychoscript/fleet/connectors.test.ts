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

  it("names the quiet and accent layers as 0.2.2 draws them", () => {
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
