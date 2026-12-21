// Agent Lanes' native-node region. The bundle owns time geometry; this file owns presentation
// state, host nodes and the arithmetic that turns pointer/key/scroll events into that state.

const { LANE_HEIGHT, statusLabel } = require("../model.bundle.js");

/** @typedef {import("../model.bundle.js").BlockBox} BlockBox */
/** @typedef {import("../model.bundle.js").LaneBox} LaneBox */
/** @typedef {import("../model.bundle.js").LanesGeometry} LanesGeometry */

// The bundle exports LANE_HEIGHT and the zoom ladder, but not these GUI/CSS measurements. They
// mirror agent-lanes.tsx:39-47 and styles.css; expanding the bundle is outside this task's scope.
const LANE_AXIS_HEIGHT = 22;
const LANE_LABEL_WIDTH = 92;
const LANE_BLOCK_HEIGHT = 20;
const LANE_BLOCK_INSET = 4;
const LANE_BLOCK_RADIUS = 4;
const LANE_HANDLE_HEIGHT = 9;
const LANE_BAR_HEIGHT = 36;
const MIN_LANES_HEIGHT = 96;
const DEFAULT_LANES_HEIGHT = 176;
const LANE_KEY_STEP = 24;
const LANES_RESERVED = 160;
const LANE_PANEL_INSET = 24;
const EDGE_SLACK = 4;

/**
 * @param {number} panelHeight
 * @returns {Readonly<{ min: number, max: number }>}
 */
function heightBounds(panelHeight) {
  return { min: MIN_LANES_HEIGHT, max: Math.max(MIN_LANES_HEIGHT, panelHeight - LANES_RESERVED) };
}

/**
 * @param {number} value
 * @param {number} panelHeight
 * @returns {number}
 */
function clampHeight(value, panelHeight) {
  const bounds = heightBounds(panelHeight);
  return Math.round(Math.min(bounds.max, Math.max(bounds.min, value)));
}

/**
 * Dragging up grows the region: the pointer delta is subtracted, as agent-lanes.tsx:434 does.
 *
 * @param {number} startHeight
 * @param {number} startY
 * @param {number} currentY
 * @param {number} panelHeight
 * @returns {number}
 */
function dragHeight(startHeight, startY, currentY, panelHeight) {
  return clampHeight(startHeight + startY - currentY, panelHeight);
}

/**
 * @param {string} key
 * @param {number} current
 * @param {number} panelHeight
 * @returns {number | undefined}
 */
function keyboardHeight(key, current, panelHeight) {
  if (key === "ArrowUp") return clampHeight(current + LANE_KEY_STEP, panelHeight);
  if (key === "ArrowDown") return clampHeight(current - LANE_KEY_STEP, panelHeight);
  if (key === "Home") return MIN_LANES_HEIGHT;
  if (key === "End") return heightBounds(panelHeight).max;
  return undefined;
}

/**
 * @param {number} height
 * @param {number} panelHeight
 * @returns {string}
 */
function heightLabel(height, panelHeight) {
  const current = clampHeight(height, panelHeight);
  return `Agent Lanes height, ${current} px (${MIN_LANES_HEIGHT}–${heightBounds(panelHeight).max})`;
}

/**
 * @param {number} current
 * @param {number} [x]
 * @param {number} [maxX]
 * @param {number} [dx]
 * @returns {Readonly<{ x: number, pinned: boolean }>}
 */
function scrollState(current, x = Number.NaN, maxX = Number.NaN, dx = 0) {
  const maximum = Number.isFinite(maxX) ? Math.max(0, maxX) : 0;
  const fallback = (Number.isFinite(current) ? current : 0) + (Number.isFinite(dx) ? dx : 0);
  const offset = Number.isFinite(x) ? x : fallback;
  const next = Math.min(maximum, Math.max(0, offset));
  return { x: next, pinned: next >= maximum - EDGE_SLACK };
}

/**
 * @param {boolean} pinned
 * @param {string} scale
 * @param {number} current
 * @param {number} maxX
 * @returns {number}
 */
function followOffset(pinned, scale, current, maxX) {
  return pinned && scale === "detail" ? maxX : current;
}

/**
 * @param {number} contentWidth
 * @param {number} contentHeight
 * @param {number} viewportWidth
 * @param {number} viewportHeight
 * @returns {Readonly<{ maxX: number, maxY: number }>}
 */
function scrollLimits(contentWidth, contentHeight, viewportWidth, viewportHeight) {
  return {
    maxX: Math.max(0, contentWidth - viewportWidth),
    maxY: Math.max(0, contentHeight - viewportHeight),
  };
}

/**
 * @param {number} panelWidth
 * @returns {number}
 */
function regionViewport(panelWidth) {
  return Math.max(1, panelWidth - LANE_PANEL_INSET - LANE_LABEL_WIDTH);
}

/**
 * @param {string} key
 * @param {string} current
 * @returns {string | undefined}
 */
function scaleForKey(key, current) {
  const scale = current === "fit" ? "fit" : "detail";
  if (key === "Home" || key === "ArrowLeft" || key === "ArrowUp") {
    return key === "Home" || scale === "detail" ? "fit" : scale;
  }
  if (key === "End" || key === "ArrowRight" || key === "ArrowDown") {
    return key === "End" || scale === "fit" ? "detail" : scale;
  }
  return undefined;
}

/**
 * @param {number} index
 * @returns {Readonly<{ laneTop: number, blockTop: number, centerY: number }>}
 */
function laneMetrics(index) {
  const laneTop = index * LANE_HEIGHT;
  return { laneTop, blockTop: laneTop + LANE_BLOCK_INSET, centerY: laneTop + LANE_HEIGHT / 2 };
}

/**
 * @param {LanesGeometry} geometry
 * @returns {string}
 */
function geometryVersion(geometry) {
  return JSON.stringify(geometry.lanes);
}

/**
 * @param {LaneBox} lane
 * @param {BlockBox} block
 * @returns {string | undefined}
 */
function blockText(lane, block) {
  return block.label ?? lane.title;
}

/**
 * @param {LaneBox} lane
 * @param {BlockBox} block
 * @returns {string}
 */
function blockAccessibleLabel(lane, block) {
  return `${lane.agent}: ${blockText(lane, block) ?? "Execution"}, ${statusLabel(block.status)}`;
}

module.exports = {
  DEFAULT_LANES_HEIGHT,
  LANES_RESERVED,
  LANE_AXIS_HEIGHT,
  LANE_BAR_HEIGHT,
  LANE_BLOCK_HEIGHT,
  LANE_BLOCK_INSET,
  LANE_BLOCK_RADIUS,
  LANE_HANDLE_HEIGHT,
  LANE_KEY_STEP,
  LANE_LABEL_WIDTH,
  MIN_LANES_HEIGHT,
  blockAccessibleLabel,
  blockText,
  clampHeight,
  dragHeight,
  followOffset,
  geometryVersion,
  heightBounds,
  heightLabel,
  keyboardHeight,
  laneMetrics,
  regionViewport,
  scaleForKey,
  scrollLimits,
  scrollState,
};
