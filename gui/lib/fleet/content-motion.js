// The words and figures a card changes, animated on the shared frame loop. The panel reports the
// values once per build; this remembers the previous ones, starts keyed transitions for the ones
// that moved in view, and tells the row how far each has got. Keys start with `card:`, so they run
// while Agent Lanes is collapsed.

const { TICKER_MS, transitionEase } = require("./beams.js");

/** How far a ticker line travels: 70% of the 18pt row, as 0.2.2's keyframes did. */
const TICKER_SHIFT = 12.6;
const TICKER_IN_MS = 220;
const TICKER_OUT_MS = 180;

/** @typedef {Readonly<{ id: string, inView: boolean, activity: string | undefined }>} ContentMember */
/**
 * @typedef {Readonly<{ family: string, reduced: boolean, members: readonly ContentMember[] }>} ContentInput
 */
/**
 * @typedef {Readonly<{
 *   leaving: string | undefined,
 *   inY: number,
 *   inOpacity: number,
 *   outY: number,
 *   outOpacity: number,
 * }>} TickerView
 */
/** @typedef {{ activity: string | undefined, leaving: string | undefined }} Held */

/**
 * @param {string} id
 * @returns {string}
 */
function tickerKey(id) {
  return `card:ticker:${id}`;
}

/**
 * 0.2.2's keying rule: text that only grew or shrank is a stream, not a new activity.
 *
 * @param {string | undefined} from
 * @param {string | undefined} to
 * @returns {boolean}
 */
function streamed(from, to) {
  return from !== undefined && to !== undefined && (to.startsWith(from) || from.startsWith(to));
}

/**
 * @param {Readonly<{ motion: ReturnType<typeof import("./beams.js").createFrameLoop> }>} deps
 */
function createContentMotion(deps) {
  const { motion } = deps;
  /** @type {Map<string, Held>} */
  const held = new Map();
  /** @type {string | undefined} */
  let family;

  /**
   * @param {string} id
   * @returns {void}
   */
  function forget(id) {
    motion.cancel(tickerKey(id));
    held.delete(id);
  }

  /** @returns {void} */
  function reset() {
    for (const id of held.keys()) forget(id);
    family = undefined;
  }

  /**
   * @param {string} id
   * @returns {number} how far the slide has got, 1 when there is none
   */
  function slid(id) {
    return motion.value(tickerKey(id), 1);
  }

  /**
   * One change of activity, keyed as 0.2.2's ticker did: a change that lands while a slide runs
   * only replaces the entering words, so bursts never stack.
   *
   * @param {Held} state
   * @param {ContentMember} member
   * @param {boolean} animate
   * @returns {void}
   */
  function words(state, member, animate) {
    const from = state.activity;
    const next = member.activity;
    if (from === next) return;
    state.activity = next;
    const key = tickerKey(member.id);
    if (animate) {
      if (next !== undefined && (slid(member.id) < 1 || streamed(from, next))) return;
      state.leaving = from;
      if (motion.move(key, "linear", TICKER_MS, 0, 1)) return;
    }
    state.leaving = undefined;
    motion.cancel(key);
  }

  /**
   * @param {ContentInput} input
   * @returns {void}
   */
  function sync(input) {
    if (family !== input.family) {
      reset();
      family = input.family;
    }
    const present = new Set();
    for (const member of input.members) {
      present.add(member.id);
      const state = held.get(member.id);
      if (state === undefined) {
        held.set(member.id, { activity: member.activity, leaving: undefined });
        continue;
      }
      words(state, member, member.inView && !input.reduced);
    }
    for (const id of held.keys()) {
      if (!present.has(id)) forget(id);
    }
  }

  /**
   * @param {string} id
   * @returns {TickerView | undefined} undefined while the line is at rest
   */
  function ticker(id) {
    const progress = slid(id);
    const state = held.get(id);
    if (progress >= 1 || state === undefined) return undefined;
    const elapsed = progress * TICKER_MS;
    const enter = transitionEase(elapsed / TICKER_IN_MS, "standard");
    const leave = transitionEase(elapsed / TICKER_OUT_MS, "standard");
    return {
      leaving: state.leaving,
      inY: TICKER_SHIFT * (1 - enter),
      inOpacity: enter,
      outY: 0 - TICKER_SHIFT * leave,
      outOpacity: 1 - leave,
    };
  }

  /**
   * @param {string} id
   * @returns {string} what of this member's animation a row draws, "" at rest
   */
  function version(id) {
    const progress = slid(id);
    return progress < 1 ? `t${progress.toFixed(3)}` : "";
  }

  return Object.freeze({ sync, ticker, version, reset });
}

module.exports = { TICKER_SHIFT, createContentMotion };
