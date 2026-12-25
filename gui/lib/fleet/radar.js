// The running Soft Radar mark as canvas operations, from wall-clock phase.
//
// The reference is OpenCode's Soft Radar (`packages/ui` `spinner-radar.ts`): a 5x5 grid of 2pt
// dots with 0.48pt corners, 3pt apart on a 16pt square. A lit head sweeps clockwise around each
// square ring with a fading trail, resting at 0.2 and lighting to 1; the centre dot stays at
// 0.64. The old two-icon SMIL overlay ran on engine animation time, which the host's idle frame
// pacing stretched several times past its 1.8s turn; here the phase is `now % 1800` on the wall
// clock, so the sweep is 1.8s whatever rate the host redraws at. The plugin SDK does not expose
// the host's component; the layout and opacity envelope are the same as the 0.2.2 port.

const TURN_MS = 1800;
const DIM = 0.2;
const CORNER = 0.48;
const DOT_SIZE = 2;
const CENTER_LEVEL = 0.55;
const EDGE = 1.5;
/** The reference's 0% -> 15% -> 85% -> 100% fade trail at 4% steps. */
const FADE = [1, 0.987, 0.934, 0.812, 0.599, 0.384, 0.238, 0.143, 0.081, 0.041, 0.017, 0.004, 0];

/** @typedef {readonly [number, number]} TrailStop */
/** @typedef {Readonly<{ x: number, y: number, at: number, steady: boolean, stops: readonly TrailStop[] }>} RadarDot */

/**
 * @param {number} value
 * @returns {number}
 */
function round3(value) {
  return Math.round(value * 1000) / 1000;
}

/**
 * @param {number} value
 * @returns {number}
 */
function frac(value) {
  return value - Math.floor(value);
}

/**
 * @param {readonly TrailStop[]} stops
 * @param {number} percent
 * @returns {number}
 */
function levelAt(stops, percent) {
  const next = stops.findIndex(([at]) => at >= percent);
  if (next <= 0) return stops[0]?.[1] ?? 0;
  const previous = stops[next - 1];
  const following = stops[next];
  if (previous === undefined || following === undefined) throw new Error("missing radar stop");
  const [p0, l0] = previous;
  const [p1, l1] = following;
  return l0 + ((l1 - l0) * (percent - p0)) / (p1 - p0 || 1);
}

/**
 * The 25 dots and each moving dot's opacity curve, built once from the reference geometry. A
 * dot's angle clockwise from 12 o'clock is its phase; its trail against the dots ahead and
 * behind on its own square ring gives the curve its rise and fall.
 *
 * @returns {readonly RadarDot[]}
 */
function buildDots() {
  /** @type {TrailStop[]} */
  const trail = [
    ...FADE.map(
      (level, index) => /** @type {TrailStop} */ ([index * 4, round3(CENTER_LEVEL * level)]),
    ),
    [100, 0],
  ];
  const cells = Array.from({ length: 25 }, (_, index) => ({
    gx: (index % 5) - 2,
    gy: Math.floor(index / 5) - 2,
  }));
  const placed = cells.map((cell) => ({
    cell,
    at: round3(frac(Math.atan2(cell.gx, -cell.gy) / (2 * Math.PI))),
    steady: cell.gx === 0 && cell.gy === 0,
  }));
  /**
   * @param {{ readonly gx: number, readonly gy: number }} cell
   * @returns {number}
   */
  const ringOf = (cell) => Math.max(Math.abs(cell.gx), Math.abs(cell.gy));
  const keys = placed.map((dot) => {
    if (dot.steady) return "";
    const others = placed.filter(
      (other) => other !== dot && !other.steady && ringOf(other.cell) === ringOf(dot.cell),
    );
    const behind = Math.min(...others.map((other) => frac(dot.at - other.at)));
    const ahead = Math.min(...others.map((other) => frac(other.at - dot.at)));
    return `${round3(behind)} ${round3(ahead)}`;
  });
  const unique = [...new Set(keys.filter((key) => key !== ""))];
  /** @type {readonly TrailStop[][]} */
  const curves = unique.map((key) => {
    const [behindText, aheadText] = key.split(" ");
    if (behindText === undefined || aheadText === undefined) throw new Error("bad radar key");
    const behind = Number(behindText) * 100;
    const ahead = Number(aheadText) * 100;
    const off = ahead / 2 + EDGE;
    const on = 100 - behind / 2;
    return [
      [0, 1],
      [ahead / 2, 1],
      [off, levelAt(trail, off)],
      ...trail.filter(([percent]) => percent > off && percent < 100 && percent < on - EDGE),
      [on - EDGE, 0],
      [on, 1],
      [100, 1],
    ];
  });
  return placed.map((dot, index) => ({
    x: round3(8 + dot.cell.gx * 3 - 1),
    y: round3(8 + dot.cell.gy * 3 - 1),
    at: dot.at,
    steady: dot.steady,
    stops: curves[Math.max(0, unique.indexOf(keys[index] ?? ""))] ?? [[0, 0]],
  }));
}

const DOTS = buildDots();

/**
 * A dot's opacity at `phase` (0..1 of the 1.8s turn): the trail envelope, rounded to the
 * reference's three decimals.
 *
 * @param {RadarDot} dot
 * @param {number} phase
 * @returns {number}
 */
function dotOpacity(dot, phase) {
  const level = dot.steady ? CENTER_LEVEL : levelAt(dot.stops, frac(phase - dot.at) * 100);
  return round3(DIM + (1 - DIM) * level);
}

/**
 * The wall-clock phase of the 1.8s turn in `0..1`.
 *
 * @param {number} now milliseconds from the host's clock
 * @returns {number}
 */
function radarPhase(now) {
  return frac(now / TURN_MS);
}

/**
 * The resolved icon ink (`#RRGGBBAA`) at one dot's opacity.
 *
 * @param {string} ink
 * @param {number} opacity
 * @returns {HexColor}
 */
function inkWithAlpha(ink, opacity) {
  const hex = ink.startsWith("#") ? ink.slice(1) : ink;
  const alpha = Math.round(Math.min(1, Math.max(0, opacity)) * 255)
    .toString(16)
    .padStart(2, "0");
  return `#${hex.slice(0, 6)}${alpha}`;
}

/**
 * One canvas frame of the mark: a 2pt rounded square per dot, filled with the resolved ink at
 * its opacity for this phase.
 *
 * @param {number} phase 0..1 of the 1.8s turn
 * @param {string} ink resolved `#RRGGBBAA` icon colour
 * @returns {CanvasOp[]}
 */
function radarOps(phase, ink) {
  const at = frac(phase);
  return DOTS.map((dot) => ({
    kind: "rect",
    rect: [dot.x, dot.y, DOT_SIZE, DOT_SIZE],
    radius: CORNER,
    fill: inkWithAlpha(ink, dotOpacity(dot, at)),
  }));
}

module.exports = { TURN_MS, radarOps, radarPhase };
