// Card rows' move and arrival transitions on the shared frame loop. The panel reports the ordered
// rows and their derived tops; this owns the previous order and starts keyed transitions, so the
// row nodes only read their current visual transform. A move is vertical; a new card slides in
// from the panel's right edge.

const {
  CARD_ENTER_MS,
  CARD_MOVE_MS,
  CARD_STAGGER_MAX_MS,
  CARD_STAGGER_MS,
  RAIL_HOLD_MS,
} = require("./beams.js");

/** Runs while rows may be travelling to new places. */
const RAIL = "card:rail";

/** @typedef {import("./connections.js").RowMotion} RowMotion */
/** @typedef {Readonly<{ id: string, top: number, index: number }>} CardRowPosition */
/**
 * @typedef {Readonly<{
 *   family: string,
 *   rows: readonly CardRowPosition[],
 *   first: number,
 *   last: number,
 *   reduced: boolean,
 *   measured: boolean,
 *   width: number,
 * }>} CardMotionInput
 */

/**
 * @param {string} id
 * @returns {string}
 */
function moveKey(id) {
  return `card:move:${id}`;
}

/**
 * @param {string} id
 * @returns {string}
 */
function enterKey(id) {
  return `card:enter:${id}`;
}

/**
 * @param {Readonly<{ motion: ReturnType<typeof import("./beams.js").createFrameLoop> }>} deps
 * @returns {Readonly<{
 *   sync: (input: CardMotionInput) => boolean,
 *   move: (id: string) => number,
 *   enter: (id: string) => number,
 *   transform: (id: string) => RowMotion,
 *   version: (id: string) => string,
 *   travelling: () => boolean,
 *   reset: () => void,
 * }>}
 */
function createCardMotion(deps) {
  const { motion } = deps;
  /** @type {Map<string, number> | undefined} */
  let tops;
  /** @type {string | undefined} */
  let family;
  /** @type {Set<string>} keys this tracker started, so a reset cancels nothing else. */
  const keys = new Set();
  /** The pane's width at the last sync: how far right an arrival starts. */
  let width = 0;

  /**
   * @param {string} id
   * @returns {void}
   */
  function cancelRow(id) {
    for (const key of [moveKey(id), enterKey(id)]) {
      if (!keys.delete(key)) continue;
      motion.cancel(key);
    }
  }

  /** @returns {void} */
  function reset() {
    for (const key of keys) motion.cancel(key);
    keys.clear();
    tops = undefined;
    family = undefined;
  }

  /**
   * @param {string} id
   * @returns {number}
   */
  function move(id) {
    return motion.value(moveKey(id), 0);
  }

  /**
   * @param {string} id
   * @returns {number}
   */
  function enter(id) {
    return motion.value(enterKey(id), 1);
  }

  /**
   * @param {string} id
   * @returns {RowMotion}
   */
  function transform(id) {
    const progress = enter(id);
    return { offset: { x: width * (1 - progress), y: move(id) }, opacity: progress };
  }

  /**
   * @param {string} id
   * @returns {string}
   */
  function version(id) {
    const { offset, opacity } = transform(id);
    return `${offset.x.toFixed(2)}:${offset.y.toFixed(2)}:${opacity.toFixed(3)}`;
  }

  /** @returns {boolean} whether rows may still be on their way to new places */
  function travelling() {
    return motion.value(RAIL, 0) > 0;
  }

  /**
   * @param {CardMotionInput} input
   * @returns {boolean} whether a transition started or was cancelled, so the caller rebuilds versions
   */
  function sync(input) {
    if (input.reduced || !input.measured) {
      const changed = tops !== undefined || keys.size > 0;
      if (changed) reset();
      return changed;
    }
    let changed = false;
    width = input.width;
    if (family !== input.family) {
      if (family !== undefined || tops !== undefined || keys.size > 0) changed = true;
      reset();
      family = input.family;
    }
    /** @type {Map<string, number>} */
    const next = new Map();
    for (const row of input.rows) next.set(row.id, row.top);
    const nextOrder = input.rows.map((row) => row.id);
    const previous = tops;
    tops = next;
    if (previous === undefined) return changed;
    const shifted = input.rows.some(
      (row) => Math.abs((previous.get(row.id) ?? row.top) - row.top) > 0.5,
    );
    if (shifted && motion.move(RAIL, "move", RAIL_HOLD_MS, 1, 0)) {
      keys.add(RAIL);
      changed = true;
    }
    const previousOrder = [...previous.keys()];
    const pureReorder =
      nextOrder.length === previousOrder.length &&
      nextOrder.every((id) => previous.has(id)) &&
      nextOrder.some((id, index) => id !== previousOrder[index]);
    if (pureReorder) {
      // After a pure reorder whose row count did not change the host's virtual list keeps the old
      // row tops for a moment and slides keyed rows itself; an offset on top of that, or a fresh
      // move on the new tops, throws the cards the wrong way. Start nothing and let the host place
      // the rows.
      for (const row of input.rows) {
        const old = previous.get(row.id);
        if (old === undefined || Math.abs(old - row.top) <= 0.5) continue;
        const key = moveKey(row.id);
        if (!keys.delete(key)) continue;
        motion.cancel(key);
        changed = true;
      }
      return changed;
    }
    const visible = Math.max(1, input.last - input.first + 1);
    const low = input.first - visible;
    const high = input.last + visible;
    let arrivals = 0;
    for (const row of input.rows) {
      const old = previous.get(row.id);
      const inRange = row.index >= low && row.index <= high;
      if (old === undefined) {
        const delay = Math.min(CARD_STAGGER_MAX_MS, arrivals * CARD_STAGGER_MS);
        arrivals += 1;
        if (!inRange) continue;
        const key = enterKey(row.id);
        if (motion.move(key, "out", CARD_ENTER_MS, 0, 1, delay)) {
          keys.add(key);
          changed = true;
        } else {
          motion.cancel(key);
        }
        continue;
      }
      if (!inRange) {
        const moving = keys.has(moveKey(row.id)) || keys.has(enterKey(row.id));
        cancelRow(row.id);
        if (moving) changed = true;
        continue;
      }
      if (Math.abs(old - row.top) <= 0.5) continue;
      const key = moveKey(row.id);
      const from = old + move(row.id) - row.top;
      if (motion.move(key, "move", CARD_MOVE_MS, from, 0)) {
        keys.add(key);
        changed = true;
      } else {
        motion.cancel(key);
      }
    }
    for (const id of previous.keys()) {
      if (next.has(id)) continue;
      const moving = keys.has(moveKey(id)) || keys.has(enterKey(id));
      cancelRow(id);
      if (moving) changed = true;
    }
    return changed;
  }

  return Object.freeze({ sync, move, enter, transform, version, travelling, reset });
}

module.exports = { createCardMotion };
