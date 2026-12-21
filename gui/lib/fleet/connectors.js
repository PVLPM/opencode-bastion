// Handoff curves stay the bundle's own bounded cubic. Contract 1.22 documents canvas path data but
// not its curve commands, so both the visible polyline and its draw-on reveal sample that cubic.

/**
 * @typedef {import("../model.bundle.js").LanesGeometry} LanesGeometry
 * @typedef {import("../model.bundle.js").LanesGeometry["connectors"][number]} Connector
 */

const CURVE_SAMPLES = 16;
const QUIET_LAYER = Object.freeze({ opacity: 0.48, label: "Handoff connectors" });
const ACCENT_LAYER = Object.freeze({ opacity: 1, label: "Handoff connectors, related" });

/**
 * @param {string} d
 * @returns {number[] | undefined}
 */
function operands(d) {
  const parts = d.trim().split(/\s+/u);
  if (parts.length !== 10 || parts[0] !== "M" || parts[3] !== "C") return undefined;
  const values = parts
    .slice(1)
    .filter((_, index) => index !== 2)
    .map(Number);
  if (values.length !== 8 || values.some((value) => !Number.isFinite(value))) return undefined;
  return values;
}

/**
 * Seventeen vertices, t = 0, 1/16 … 1, of the fixed `M x y C …` model path.
 *
 * @param {string} d
 * @returns {number[][]}
 */
function curvePoints(d) {
  const values = operands(d);
  if (values === undefined) return [];
  const start = { x: values[0] ?? 0, y: values[1] ?? 0 };
  const first = { x: values[2] ?? 0, y: values[3] ?? 0 };
  const second = { x: values[4] ?? 0, y: values[5] ?? 0 };
  const land = { x: values[6] ?? 0, y: values[7] ?? 0 };
  /** @type {number[][]} */
  const points = [];
  for (let index = 0; index <= CURVE_SAMPLES; index += 1) {
    const t = index / CURVE_SAMPLES;
    const rest = 1 - t;
    if (index === 0) {
      points.push([start.x, start.y]);
      continue;
    }
    if (index === CURVE_SAMPLES) {
      points.push([land.x, land.y]);
      continue;
    }
    points.push([
      rest * rest * rest * start.x +
        3 * rest * rest * t * first.x +
        3 * rest * t * t * second.x +
        t * t * t * land.x,
      rest * rest * rest * start.y +
        3 * rest * rest * t * first.y +
        3 * rest * t * t * second.y +
        t * t * t * land.y,
    ]);
  }
  return points;
}

/**
 * @param {readonly (readonly number[])[]} points
 * @returns {{ readonly lengths: number[], readonly total: number }}
 */
function arcLengths(points) {
  /** @type {number[]} */
  const lengths = [];
  let total = 0;
  for (let index = 1; index < points.length; index += 1) {
    const before = points[index - 1];
    const at = points[index];
    if (before === undefined || at === undefined) {
      lengths.push(0);
      continue;
    }
    const length = Math.hypot((at[0] ?? 0) - (before[0] ?? 0), (at[1] ?? 0) - (before[1] ?? 0));
    lengths.push(length);
    total += length;
  }
  return { lengths, total };
}

/**
 * The point at fraction `t` of the polyline's arc length, not of its vertex index.
 *
 * @param {readonly (readonly number[])[]} points
 * @param {number} t
 * @returns {number[] | undefined}
 */
function positionOn(points, t) {
  const first = points[0];
  if (first === undefined) return undefined;
  if (points.length === 1) return [first[0] ?? 0, first[1] ?? 0];
  const progress = Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : 0;
  if (progress <= 0) return [first[0] ?? 0, first[1] ?? 0];
  const last = points[points.length - 1];
  if (progress >= 1) {
    return last === undefined ? undefined : [last[0] ?? 0, last[1] ?? 0];
  }
  const { lengths, total } = arcLengths(points);
  if (total <= 0) return [first[0] ?? 0, first[1] ?? 0];
  let wanted = total * progress;
  for (let index = 1; index < points.length; index += 1) {
    const before = points[index - 1];
    const at = points[index];
    const length = lengths[index - 1] ?? 0;
    if (before === undefined || at === undefined) continue;
    if (wanted <= length || index === points.length - 1) {
      const ratio = length <= 0 ? 0 : Math.min(1, wanted / length);
      return [
        (before[0] ?? 0) + ((at[0] ?? 0) - (before[0] ?? 0)) * ratio,
        (before[1] ?? 0) + ((at[1] ?? 0) - (before[1] ?? 0)) * ratio,
      ];
    }
    wanted -= length;
  }
  return undefined;
}

/**
 * The prefix of a polyline at arc-length fraction `t`, with an interpolated final vertex.
 *
 * @param {readonly (readonly number[])[]} points
 * @param {number} t
 * @returns {number[][]}
 */
function slicePoints(points, t) {
  const first = points[0];
  if (first === undefined) return [];
  const progress = Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : 0;
  if (progress <= 0) return [];
  if (progress >= 1) return points.map((point) => [point[0] ?? 0, point[1] ?? 0]);
  const { lengths, total } = arcLengths(points);
  let wanted = total * progress;
  /** @type {number[][]} */
  const slice = [[first[0] ?? 0, first[1] ?? 0]];
  for (let index = 1; index < points.length; index += 1) {
    const before = points[index - 1];
    const at = points[index];
    const length = lengths[index - 1] ?? 0;
    if (before === undefined || at === undefined) continue;
    if (wanted > length) {
      slice.push([at[0] ?? 0, at[1] ?? 0]);
      wanted -= length;
      continue;
    }
    const ratio = length <= 0 ? 0 : wanted / length;
    slice.push([
      (before[0] ?? 0) + ((at[0] ?? 0) - (before[0] ?? 0)) * ratio,
      (before[1] ?? 0) + ((at[1] ?? 0) - (before[1] ?? 0)) * ratio,
    ]);
    break;
  }
  return slice;
}

/**
 * One connector layer. Quiet draws every unrelated handoff; accent draws only the inspected
 * block's inbound or outbound handoffs. A missing/empty model path draws nothing.
 *
 * @param {LanesGeometry} geometry
 * @param {boolean} accent
 * @param {string | undefined} [relatedID]
 * @param {ReadonlyMap<string, number> | undefined} [progress]
 * @returns {CanvasOp[]}
 */
function connectorOps(geometry, accent, relatedID, progress) {
  /** @type {CanvasOp[]} */
  const ops = [];
  for (const link of geometry.connectors) {
    const related = relatedID !== undefined && (link.to === relatedID || link.from === relatedID);
    if (accent ? !related : related) continue;
    const points = curvePoints(link.d);
    if (points.length === 0) continue;
    ops.push({
      kind: "polyline",
      points: slicePoints(points, progress?.get(link.id) ?? 1),
      color: accent ? "accent" : "text-weak",
      width: 1,
      cap: "round",
      join: "round",
      dash: link.kind === "followup" ? [0.5, 3] : [2, 3],
    });
  }
  return ops;
}

/**
 * @param {boolean} accent
 * @returns {Readonly<{ opacity: number, label: string }>}
 */
function connectorLayer(accent) {
  return accent ? ACCENT_LAYER : QUIET_LAYER;
}

module.exports = { connectorLayer, connectorOps, curvePoints, positionOn };
