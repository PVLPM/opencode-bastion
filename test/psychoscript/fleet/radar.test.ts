import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

// The running mark is split across two icons because the host counts SMIL animations per
// document: `radar.svg` carries the outer ring's sixteen and `radar-core.svg` the inner ring's
// eight plus the steady centre. These tests parse both files and hold every dot, stop and begin
// to the reference Soft Radar algorithm in `packages/ui/src/components/spinner-radar.ts`.

const LOOP = 1.8;
const DIM = 0.2;
const FADE = [1, 0.987, 0.934, 0.812, 0.599, 0.384, 0.238, 0.143, 0.081, 0.041, 0.017, 0.004, 0];
const SAMPLE_PHASES = [0, 0.07, 0.13, 0.26, 0.41, 0.55, 0.67, 0.79, 0.88, 0.99];

interface ParsedAnimate {
  readonly attributeName: string;
  readonly dur: string;
  readonly repeatCount: string;
  readonly calcMode: string;
  readonly keyTimes: ReadonlyArray<number>;
  readonly values: ReadonlyArray<number>;
  readonly begin: number;
}

interface ParsedDot {
  readonly file: "radar" | "radar-core";
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly radius: number;
  readonly fill: string;
  readonly fillOpacity: number | undefined;
  readonly animate: ParsedAnimate | undefined;
}

interface ReferenceDot {
  readonly gx: number;
  readonly gy: number;
  readonly x: number;
  readonly y: number;
  readonly at: number;
  readonly steady: boolean;
  readonly curve: number;
}

interface ReferenceCurve {
  readonly stops: ReadonlyArray<readonly [number, number]>;
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function frac(value: number): number {
  return value - Math.floor(value);
}

function group(match: RegExpExecArray, index: number): string {
  const value = match[index];
  if (value === undefined) throw new Error(`missing capture ${index}`);
  return value;
}

function attributes(text: string): ReadonlyMap<string, string> {
  const attrs = new Map<string, string>();
  for (const match of text.matchAll(/([a-zA-Z-]+)="([^"]*)"/gu)) {
    attrs.set(group(match, 1), group(match, 2));
  }
  return attrs;
}

function required(attrs: ReadonlyMap<string, string>, name: string): string {
  const value = attrs.get(name);
  if (value === undefined) throw new Error(`missing attribute ${name}`);
  return value;
}

function numbers(text: string): ReadonlyArray<number> {
  return text.split(";").map((part) => {
    const value = Number(part);
    if (!Number.isFinite(value)) throw new Error(`not a number: ${part}`);
    return value;
  });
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
  const curves: ReferenceCurve[] = unique.map((key) => {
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
  return { dots, curves, opacity };
}

function parseSvg(file: "radar" | "radar-core", text: string): ReadonlyArray<ParsedDot> {
  const uncommented = text.replace(/<!--[\s\S]*?-->/gu, "");
  if (!uncommented.includes('viewBox="0 0 16 16"')) throw new Error(`${file}: viewBox`);
  const dots: ParsedDot[] = [];
  const pathPattern = /<path\b([^>]*?)(?:\/>|>([\s\S]*?)<\/path>)/gu;
  for (const match of uncommented.matchAll(pathPattern)) {
    const attrs = attributes(group(match, 1));
    const body = match[2] ?? "";
    const d = required(attrs, "d");
    const rounded =
      /^M([\d.]+) ([\d.]+)H[\d.]+A([\d.]+) [\d.]+ 0 0 1 ([\d.]+) [\d.]+V[\d.]+A[\d.]+ [\d.]+ 0 0 1 [\d.]+ ([\d.]+)H[\d.]+A[\d.]+ [\d.]+ 0 0 1 [\d.]+ [\d.]+V[\d.]+A[\d.]+ [\d.]+ 0 0 1 [\d.]+ [\d.]+Z$/u.exec(
        d,
      );
    if (rounded === null) throw new Error(`${file}: not a rounded square: ${d}`);
    const radius = round(Number(group(rounded, 3)));
    const left = round(Number(group(rounded, 1)) - radius);
    const top = round(Number(group(rounded, 2)));
    const right = round(Number(group(rounded, 4)));
    const bottom = round(Number(group(rounded, 5)));
    const opacityText = attrs.get("fill-opacity");
    const animateText = /<animate\b([^>]*)\/>/u.exec(body);
    let animate: ParsedAnimate | undefined;
    if (animateText !== null) {
      const animateAttrs = attributes(group(animateText, 1));
      const keyTimesText = required(animateAttrs, "keyTimes");
      const valuesText = required(animateAttrs, "values");
      const beginText = required(animateAttrs, "begin");
      if (!beginText.endsWith("s")) throw new Error(`${file}: begin unit: ${beginText}`);
      animate = {
        attributeName: required(animateAttrs, "attributeName"),
        dur: required(animateAttrs, "dur"),
        repeatCount: required(animateAttrs, "repeatCount"),
        calcMode: required(animateAttrs, "calcMode"),
        keyTimes: numbers(keyTimesText),
        values: numbers(valuesText),
        begin: Number(beginText.slice(0, -1)),
      };
    }
    dots.push({
      file,
      x: left,
      y: top,
      width: round(right - left),
      height: round(bottom - top),
      radius,
      fill: required(attrs, "fill"),
      fillOpacity: opacityText === undefined ? undefined : Number(opacityText),
      animate,
    });
  }
  return dots;
}

function sampleAnimate(animate: ParsedAnimate, local: number): number {
  const { keyTimes, values } = animate;
  if (keyTimes.length !== values.length) throw new Error("keyTimes/values length");
  for (let index = 0; index < keyTimes.length - 1; index += 1) {
    const t0 = keyTimes[index];
    const t1 = keyTimes[index + 1];
    const v0 = values[index];
    const v1 = values[index + 1];
    if (t0 === undefined || t1 === undefined || v0 === undefined || v1 === undefined) continue;
    if (local >= t0 && local <= t1) {
      if (t1 === t0) return v0;
      return v0 + ((v1 - v0) * (local - t0)) / (t1 - t0);
    }
  }
  return local < (keyTimes[0] ?? 0) ? (values[0] ?? 0) : (values[values.length - 1] ?? 0);
}

const svgFiles = {
  radar: readFileSync(new URL("../../../gui/icons/radar.svg", import.meta.url), "utf8"),
  "radar-core": readFileSync(new URL("../../../gui/icons/radar-core.svg", import.meta.url), "utf8"),
};
const parsed = [
  ...parseSvg("radar", svgFiles.radar),
  ...parseSvg("radar-core", svgFiles["radar-core"]),
];

describe("the running Soft Radar icons", () => {
  const expected = reference();

  it("draws 25 distinct 2px dots with 0.48 corners on the reference grid", () => {
    const seen = new Set<string>();
    for (const dot of parsed) {
      seen.add(`${dot.x},${dot.y}`);
      expect(dot.width).toBe(2);
      expect(dot.height).toBe(2);
      expect(dot.radius).toBe(0.48);
      expect(dot.fill).toBe("currentColor");
    }
    expect(seen.size).toBe(25);
    expect(parsed).toHaveLength(25);
    expect(new Set(parsed.map((dot) => `${dot.x},${dot.y}`))).toEqual(
      new Set(expected.dots.map((dot) => `${dot.x},${dot.y}`)),
    );
  });

  it("splits the 24 moving dots as 16 outer and 8 inner, with the centre steady at 0.64", () => {
    const outer = parsed.filter((dot) => dot.file === "radar");
    const inner = parsed.filter((dot) => dot.file === "radar-core");
    expect(outer).toHaveLength(16);
    expect(inner).toHaveLength(9);
    expect(outer.every((dot) => Math.max(Math.abs(dot.x - 7), Math.abs(dot.y - 7)) > 3)).toBe(true);
    expect(inner.filter((dot) => dot.animate !== undefined)).toHaveLength(8);
    const centre = inner.find((dot) => dot.x === 7 && dot.y === 7);
    expect(centre?.animate).toBeUndefined();
    expect(centre?.fillOpacity).toBe(0.64);
  });

  for (const dot of parsed.filter((item) => item.animate !== undefined)) {
    const ref = expected.dots.find((item) => item.x === dot.x && item.y === dot.y);
    if (ref === undefined) throw new Error(`unexpected dot at ${dot.x},${dot.y}`);

    it(`sweeps clockwise from ${ref.at} at (${dot.x},${dot.y}) within 0.01 of the reference`, () => {
      const animate = dot.animate;
      if (animate === undefined) throw new Error("missing animate");
      expect(animate.attributeName).toBe("fill-opacity");
      expect(animate.dur).toBe("1.8s");
      expect(animate.repeatCount).toBe("indefinite");
      expect(animate.calcMode).toBe("linear");
      expect(animate.keyTimes.length).toBe(animate.values.length);
      expect(animate.keyTimes.length).toBeLessThanOrEqual(64);
      expect(animate.keyTimes[0]).toBe(0);
      expect(animate.keyTimes[animate.keyTimes.length - 1]).toBe(1);
      for (let index = 1; index < animate.keyTimes.length; index += 1) {
        const before = animate.keyTimes[index - 1];
        const after = animate.keyTimes[index];
        if (before === undefined || after === undefined) throw new Error("missing keyTime");
        expect(after).toBeGreaterThanOrEqual(before);
      }
      expect(animate.begin).toBeCloseTo((ref.at - 1) * LOOP, 3);
      for (const phase of SAMPLE_PHASES) {
        const local = frac(phase - animate.begin / LOOP);
        expect(Math.abs(sampleAnimate(animate, local) - expected.opacity(ref, phase))).toBeLessThan(
          0.01,
        );
      }
    });
  }
});
