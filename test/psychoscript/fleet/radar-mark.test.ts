import { createRequire } from "node:module";

import { describe, expect, it } from "vitest";

// The running mark is a canvas of 25 rounded-square dots whose opacities come from a wall-clock
// phase. These tests hold the canvas geometry and every dot's opacity to the reference Soft Radar
// algorithm in `packages/ui/src/components/spinner-radar.ts`, and hold the phase to the 1.8 s turn.

const require = createRequire(import.meta.url);

interface RadarCanvasOp {
  readonly kind: string;
  readonly rect?: ReadonlyArray<number>;
  readonly radius?: number;
  readonly fill?: string;
}

interface RadarModule {
  readonly TURN_MS: number;
  readonly radarOps: (phase: number, ink: string) => ReadonlyArray<RadarCanvasOp>;
  readonly radarPhase: (now: number) => number;
}

// SAFETY: gui/lib/fleet/radar.js is plain CommonJS; this is the surface the tests exercise.
const radar = require("../../../gui/lib/fleet/radar.js") as RadarModule;

const DIM = 0.2;
const FADE = [1, 0.987, 0.934, 0.812, 0.599, 0.384, 0.238, 0.143, 0.081, 0.041, 0.017, 0.004, 0];
const SAMPLE_PHASES = [0, 0.07, 0.13, 0.26, 0.41, 0.55, 0.67, 0.79, 0.88, 0.99];
const INK = "#aabbccff";

interface ReferenceDot {
  readonly gx: number;
  readonly gy: number;
  readonly x: number;
  readonly y: number;
  readonly at: number;
  readonly steady: boolean;
  readonly curve: number;
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function frac(value: number): number {
  return value - Math.floor(value);
}

// The reference layout, copied from `spinner-radar.ts` as an independent check.
function levelAt(stops: ReadonlyArray<readonly [number, number]>, percent: number): number {
  const next = stops.findIndex(([at]) => at >= percent);
  if (next <= 0) return stops[0]?.[1] ?? 0;
  const previous = stops[next - 1];
  const following = stops[next];
  if (previous === undefined || following === undefined) throw new Error("missing stop");
  const [p0, l0] = previous;
  const [p1, l1] = following;
  return l0 + ((l1 - l0) * (percent - p0)) / (p1 - p0 || 1);
}

function reference() {
  const trail: Array<readonly [number, number]> = [
    ...FADE.map((level, index) => [index * 4, round(0.55 * level)] as const),
    [100, 0] as const,
  ];
  const cells = Array.from({ length: 25 }, (_, index) => ({
    gx: (index % 5) - 2,
    gy: Math.floor(index / 5) - 2,
  }));
  const placed = cells.map((cell) => ({
    cell,
    at: round(frac(Math.atan2(cell.gx, -cell.gy) / (2 * Math.PI))),
    steady: cell.gx === 0 && cell.gy === 0,
  }));
  const ringOf = (cell: { gx: number; gy: number }) =>
    Math.max(Math.abs(cell.gx), Math.abs(cell.gy));
  const keys = placed.map((dot) => {
    if (dot.steady) return "";
    const others = placed.filter(
      (other) => other !== dot && !other.steady && ringOf(other.cell) === ringOf(dot.cell),
    );
    const behind = Math.min(...others.map((other) => frac(dot.at - other.at)));
    const ahead = Math.min(...others.map((other) => frac(other.at - dot.at)));
    return `${round(behind)} ${round(ahead)}`;
  });
  const unique = [...new Set(keys.filter((key) => key !== ""))];
  const curves = unique.map((key) => {
    const [behindText, aheadText] = key.split(" ");
    if (behindText === undefined || aheadText === undefined) throw new Error("bad key");
    const behind = Number(behindText) * 100;
    const ahead = Number(aheadText) * 100;
    const edge = 1.5;
    const off = ahead / 2 + edge;
    const on = 100 - behind / 2;
    const stops: Array<readonly [number, number]> = [
      [0, 1],
      [ahead / 2, 1],
      [off, levelAt(trail, off)],
      ...trail.filter(([percent]) => percent > off && percent < 100 && percent < on - edge),
      [on - edge, 0],
      [on, 1],
      [100, 1],
    ];
    return { stops };
  });
  const dots: ReferenceDot[] = placed.map((dot, index) => ({
    gx: dot.cell.gx,
    gy: dot.cell.gy,
    x: round(8 + dot.cell.gx * 3 - 1),
    y: round(8 + dot.cell.gy * 3 - 1),
    at: dot.at,
    steady: dot.steady,
    curve: Math.max(0, unique.indexOf(keys[index] ?? "")),
  }));
  const opacity = (dot: ReferenceDot, phase: number): number => {
    const level = dot.steady
      ? (trail[0]?.[1] ?? 0)
      : levelAt(curves[dot.curve]?.stops ?? [], frac(phase - dot.at) * 100);
    return round(DIM + (1 - DIM) * level);
  };
  return { dots, opacity };
}

function alpha(opacity: number): string {
  const clamped = Math.min(1, Math.max(0, opacity));
  return Math.round(clamped * 255)
    .toString(16)
    .padStart(2, "0");
}

describe("the canvas Soft Radar", () => {
  const expected = reference();

  it("draws 25 distinct 2pt rounded-square dots on the reference grid", () => {
    const ops = radar.radarOps(0, INK);
    expect(ops).toHaveLength(25);
    const seen = new Set<string>();
    for (const op of ops) {
      expect(op.kind).toBe("rect");
      expect(op.rect?.slice(2)).toEqual([2, 2]);
      expect(op.radius).toBe(0.48);
      seen.add(`${op.rect?.[0]},${op.rect?.[1]}`);
    }
    expect(seen.size).toBe(25);
    expect(seen).toEqual(new Set(expected.dots.map((dot) => `${dot.x},${dot.y}`)));
  });

  for (const phase of SAMPLE_PHASES) {
    it(`matches the reference opacity for every dot at phase ${phase}`, () => {
      const ops = radar.radarOps(phase, INK);
      for (const dot of expected.dots) {
        const op = ops.find((item) => item.rect?.[0] === dot.x && item.rect?.[1] === dot.y);
        expect(op).toBeDefined();
        expect(op?.fill).toBe(`${INK.slice(0, 7)}${alpha(expected.opacity(dot, phase))}`);
      }
    });
  }

  it("takes its phase from the wall clock at 1.8 s per turn", () => {
    expect(radar.TURN_MS).toBe(1800);
    expect(radar.radarPhase(0)).toBe(0);
    expect(radar.radarPhase(900)).toBeCloseTo(0.5, 10);
    expect(radar.radarPhase(1800)).toBe(0);
    expect(radar.radarPhase(1800 + 450)).toBeCloseTo(0.25, 10);
    expect(radar.radarPhase(-450)).toBeCloseTo(0.75, 10);
  });
});
