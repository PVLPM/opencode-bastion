// Agent Lanes' layout for the Rune half, ported from the frozen GUI's
// `src/modules/agent-fleet/gui/lane-geometry.ts`. Same numbers, same mapping, same tick ladder: the
// panel's lane drawing is unchanged between the two packages.
//
// Pure and clock-free: `now` is an argument, because the render task owns the clock. It returns
// track pixels only — the renderer adds its own CSS and its own markings on the ticks.

/** Row metrics shared by the CSS (see `.bn-lanes`) and the connector paths. */
const AXIS_HEIGHT = 22;
const LANE_HEIGHT = 28;

/** Inset of the time origin from the track's left edge, and room after the last block. */
const START_PAD = 8;
const END_PAD = 24;
const MIN_BLOCK = 3;
/** Gap a label keeps before the next block on its lane. */
const LABEL_GAP = 6;
/** Three characters at the 11px label font, plus 6px and 2px inline padding. */
const MIN_LABEL = 26;
const MIN_TICK_SPACING = 64;
const MIN_FIT_TICK_SPACING = 44;
const NOW_LABEL_ROOM = 64;

/**
 * Detail zoom levels in px per second, largest first. The zoom buttons step through this ladder;
 * one pixel per second is the floor because below it a minute-long execution is too short to carry
 * its label.
 */
const DETAIL_ZOOMS = Object.freeze([40, 20, 10, 5, 2, 1]);
/** The zoom a panel opens at until the user picks another (D18). */
const DEFAULT_DETAIL_ZOOM = 5;
const TICK_STEPS = Object.freeze([5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200]);
/** Ages, in seconds, that may carry a marker on the Fit axis. */
const FIT_TICKS = Object.freeze([10, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14_400]);

/**
 * The lane view laid out here is `model.js`'s, defined once where it is derived, so the two modules
 * cannot drift apart on what a block, a lane or a status is. Only the boxes this module measures are
 * declared here.
 *
 * @typedef {"detail" | "fit"} LaneScale
 * @typedef {import("./model.js").AgentStatus} AgentStatus
 * @typedef {import("./model.js").Handoff} Handoff
 * @typedef {import("./model.js").Lane} Lane
 * @typedef {import("./model.js").LaneBlock} LaneBlock
 * @typedef {import("./model.js").LanesView} LanesView
 * @typedef {Readonly<{ id: string, x: number, width: number, start: number, end: number,
 *   status: AgentStatus, label: string | undefined, text: string | undefined, labelWidth: number,
 *   live: boolean }>} BlockBox
 * @typedef {Readonly<{ sessionID: string, agent: string | undefined, title: string | undefined,
 *   root: boolean, blocks: readonly BlockBox[] }>} LaneBox
 * @typedef {Readonly<{ key: string, x: number, label: string }>} Tick
 * @typedef {Readonly<{ id: string, from: string | undefined, to: string, kind: Handoff["kind"],
 *   live: boolean, d: string }>} Connector
 * @typedef {Readonly<{ scale: LaneScale, lanes: readonly LaneBox[], ticks: readonly Tick[],
 *   connectors: readonly Connector[], inbound: ReadonlyMap<string, ReadonlySet<string>>,
 *   sourceAgent: string | undefined, width: number, height: number, span: number,
 *   nowX: number | undefined }>} LanesGeometry
 */

/**
 * The neighbouring zoom in the ladder; `1` zooms in (more pixels per second).
 *
 * @param {number} zoom
 * @param {1 | -1} direction
 * @returns {number}
 */
function stepZoom(zoom, direction) {
  const index = DETAIL_ZOOMS.indexOf(zoom);
  if (index === -1) return DEFAULT_DETAIL_ZOOM;
  return DETAIL_ZOOMS[index - direction] ?? zoom;
}

/**
 * @param {number} seconds
 * @returns {string}
 */
function formatTick(seconds) {
  if (seconds === 0) return "0";
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) {
    const rest = seconds % 60;
    return rest === 0 ? `${seconds / 60}m` : `${Math.floor(seconds / 60)}m ${rest}s`;
  }
  const minutes = Math.floor((seconds % 3600) / 60);
  const hours = Math.floor(seconds / 3600);
  return minutes === 0 ? `${hours}h` : `${hours}h ${String(minutes).padStart(2, "0")}m`;
}

/**
 * The Fit mapping from a time to track x: `from` lands at the left inset and `end` at the right
 * edge; x grows with ln(1 + age / knee) of the time left until `end`, so it is strictly monotonic
 * and keeps every block in order.
 *
 * @param {number} from
 * @param {number} end
 * @param {number} viewport
 * @returns {(time: number) => number}
 */
function fitScale(from, end, viewport) {
  const span = Math.max(1, (end - from) / 1000);
  // The knee sets how much room recent time keeps: about a sixtieth of the span.
  const knee = Math.min(300, Math.max(5, span / 60));
  const width = Math.max(1, viewport - START_PAD - END_PAD);
  const total = Math.log1p(span / knee);
  return (time) => {
    const age = Math.min(span, Math.max(0, (end - time) / 1000));
    return START_PAD + width * (1 - Math.log1p(age / knee) / total);
  };
}

/**
 * @param {number} index
 * @returns {number}
 */
function laneCenter(index) {
  return AXIS_HEIGHT + index * LANE_HEIGHT + LANE_HEIGHT / 2;
}

/**
 * @param {number} value
 * @returns {number}
 */
function round(value) {
  return Math.round(value * 10) / 10;
}

/**
 * Keep both tangents horizontal. Monotonic y prevents even a reverse-x curve from looping.
 *
 * @param {{ readonly x: number, readonly y: number }} start
 * @param {{ readonly x: number, readonly y: number }} target
 * @param {number} right
 * @returns {string}
 */
function handoffPath(start, target, right) {
  const reach = Math.min(40, Math.max(12, Math.abs(target.x - start.x) * 0.42));
  // At a plot boundary, point the handle back into the plot instead of clipping away the curve.
  const out = start.x < right ? Math.min(right, start.x + reach) : Math.max(0, start.x - reach);
  const into = target.x > 0 ? Math.max(0, target.x - reach) : Math.min(right, target.x + reach);
  return `M ${start.x} ${start.y} C ${Math.min(right, round(out))} ${start.y} ${Math.min(right, round(into))} ${target.y} ${target.x} ${target.y}`;
}

/**
 * @param {(time: number) => number} x
 * @param {number} from
 * @param {number} span
 * @param {number} scale
 * @param {number | undefined} nowX
 * @returns {Tick[]}
 */
function detailTicks(x, from, span, scale, nowX) {
  let step = 7200;
  for (const candidate of TICK_STEPS) {
    if (candidate * scale >= MIN_TICK_SPACING) {
      step = candidate;
      break;
    }
  }
  const ticks = [];
  for (let seconds = 0; seconds <= span / 1000; seconds += step) {
    const at = x(from + seconds * 1000);
    // The "now" label sits just left of the now line; a tick label there would collide.
    if (nowX !== undefined && at > nowX - NOW_LABEL_ROOM) break;
    ticks.push({ key: String(seconds), x: at, label: formatTick(seconds) });
  }
  return ticks;
}

/**
 * Age markers, newest first, kept only where they have room; labelled as time before the end.
 *
 * @param {(time: number) => number} x
 * @param {number} end
 * @param {number} span
 * @returns {Tick[]}
 */
function fitTicks(x, end, span) {
  const ticks = [];
  let edge = x(end) - NOW_LABEL_ROOM;
  for (const age of FIT_TICKS) {
    if (age * 1000 > span) break;
    const at = x(end - age * 1000);
    if (at > edge) continue;
    ticks.push({ key: `-${age}`, x: at, label: `−${formatTick(age)}` });
    edge = at - MIN_FIT_TICK_SPACING;
  }
  return ticks.toReversed();
}

/**
 * First start to the last end (now while anything is live), and whether anything is.
 *
 * @param {LanesView} view
 * @param {number} now
 * @returns {{ readonly span: number, readonly live: boolean } | undefined}
 */
function laneSpan(view, now) {
  const from = view.from;
  if (from === undefined) return undefined;
  let to = from;
  let live = false;
  for (const lane of view.lanes) {
    for (const block of lane.blocks) {
      if (block.end === undefined) live = true;
      to = Math.max(to, block.end ?? now);
    }
  }
  return { span: to - from, live };
}

/**
 * Pure layout of the lanes on one shared time axis, in track pixels. In Detail `now` only feeds
 * live blocks and the axis end, so closed blocks depend on nothing but their own timestamps and the
 * zoom level. In Fit the whole span maps onto the viewport and everything drifts left as time
 * passes.
 *
 * @param {LanesView} view
 * @param {number} now
 * @param {number} viewport
 * @param {LaneScale} [scale]
 * @param {number} [zoom]
 * @returns {LanesGeometry | undefined}
 */
function laneGeometry(view, now, viewport, scale, zoom) {
  const mode = scale ?? "detail";
  const perSecond = zoom ?? DEFAULT_DETAIL_ZOOM;
  const from = view.from;
  const measured = laneSpan(view, now);
  if (from === undefined || measured === undefined) return undefined;
  const span = measured.span;
  const to = from + span;
  // Detail holds the end at the right inset and grows to the left, so now never moves; Fit maps
  // the whole span onto the viewport.
  const width =
    mode === "fit" ? viewport : Math.max(viewport, (span / 1000) * perSecond + START_PAD + END_PAD);
  const mapX =
    mode === "fit"
      ? fitScale(from, to, viewport)
      : (/** @type {number} */ time) => width - END_PAD - ((to - time) / 1000) * perSecond;
  const x = mode === "fit" ? (/** @type {number} */ time) => Math.round(mapX(time)) : mapX;
  const nowX = measured.live ? x(now) : undefined;
  const limit = nowX ?? width;
  const lanes = view.lanes.map((lane) => ({
    sessionID: lane.sessionID,
    agent: lane.agent,
    title: lane.title,
    root: lane.root,
    blocks: lane.blocks.map((block, index) => {
      const end = block.end ?? Math.max(now, block.start);
      const left = x(block.start);
      const next = lane.blocks[index + 1];
      const blockWidth = Math.max(0, Math.min(limit - left, Math.max(MIN_BLOCK, x(end) - left)));
      const gapRoom =
        Math.min(limit, next === undefined ? width : x(next.start)) - LABEL_GAP - left;
      const labelRoom = Math.min(blockWidth, gapRoom);
      return {
        id: block.id,
        x: left,
        width: blockWidth,
        start: block.start,
        end,
        status: block.status,
        label: block.label,
        text: block.text,
        labelWidth: labelRoom >= MIN_LABEL ? labelRoom : 0,
        live: block.end === undefined,
      };
    }),
  }));

  const ticks =
    mode === "fit" ? fitTicks(x, to, span) : detailTicks(x, from, span, perSecond, nowX);

  const rootIndex = lanes.findIndex((lane) => lane.root);
  const rootBlocks = lanes[rootIndex]?.blocks ?? [];
  const startY = laneCenter(Math.max(0, rootIndex));
  const targets = new Map();
  for (const [index, lane] of lanes.entries()) {
    if (lane.root) continue;
    for (const block of lane.blocks) {
      targets.set(block.id, { block, y: laneCenter(index), sessionID: lane.sessionID });
    }
  }
  const connectors = [];
  const inbound = new Map();
  let rootCursor = -1;
  for (const handoff of view.handoffs) {
    if (handoff.blockID === undefined) continue;
    const target = targets.get(handoff.blockID);
    if (target === undefined || target.sessionID !== handoff.childID || target.block.width === 0)
      continue;
    // The view's handoffs and root blocks both arrive in chronological order.
    while ((rootBlocks[rootCursor + 1]?.start ?? Number.POSITIVE_INFINITY) <= handoff.at)
      rootCursor += 1;
    const source = rootBlocks[rootCursor];
    const { block, y } = target;
    const atX = Math.max(0, Math.min(limit, x(handoff.at)));
    const inserted = handoff.at > block.start && (block.live || handoff.at < block.end);
    const landing = inserted ? Math.min(block.x + block.width, atX) : block.x;
    const kinds = inbound.get(block.id) ?? new Set();
    kinds.add(handoff.kind);
    inbound.set(block.id, kinds);
    connectors.push({
      id: handoff.id,
      from: source?.id,
      to: block.id,
      kind: handoff.kind,
      live: block.live,
      // Start at the call itself: a child block that starts after the call would make a line from
      // the source block's right edge bend backwards.
      d: handoffPath({ x: atX, y: startY }, { x: landing, y }, limit),
    });
  }

  return {
    scale: mode,
    lanes,
    ticks,
    connectors,
    inbound,
    sourceAgent: lanes[rootIndex]?.agent,
    width,
    height: AXIS_HEIGHT + lanes.length * LANE_HEIGHT,
    span,
    nowX,
  };
}

module.exports = {
  DEFAULT_DETAIL_ZOOM,
  DETAIL_ZOOMS,
  LANE_HEIGHT,
  fitScale,
  formatTick,
  handoffPath,
  laneGeometry,
  stepZoom,
};
