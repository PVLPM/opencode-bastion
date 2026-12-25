// The words and figures a card changes, animated on the shared frame loop. The panel reports the
// values once per build; this remembers the previous ones, starts keyed transitions for the ones
// that moved in view, and tells the row how far each has got. Keys start with `card:`, so they run
// while Agent Lanes is collapsed.

const { ROLL_MS, TICKER_MS, transitionEase } = require("./beams.js");

/** How far a ticker line travels: 70% of the 18pt row, as 0.2.2's keyframes did. */
const TICKER_SHIFT = 12.6;
const TICKER_IN_MS = 220;
const TICKER_OUT_MS = 180;
const DIGIT = /^[0-9]$/;
/** The figures a row or the header rolls. */
const FIELDS = /** @type {const} */ (["tokens", "cost"]);

/**
 * @typedef {Readonly<{
 *   id: string,
 *   inView: boolean,
 *   activity: string | undefined,
 *   tokens?: string | undefined,
 *   cost?: string | undefined,
 * }>} ContentMember the header is one more, with no activity
 */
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
/** @typedef {Readonly<{ chars: readonly string[], at: number }>} Reel a digit cell's strip and place in it */
/** @typedef {Readonly<{ chars: readonly string[], start: number }>} Strip */
/** @typedef {{ text: string | undefined, strips: ReadonlyMap<number, Strip> }} Figure */
/**
 * @typedef {{
 *   activity: string | undefined,
 *   leaving: string | undefined,
 *   tokens: Figure,
 *   cost: Figure,
 * }} Held
 */

/**
 * @param {string} id
 * @returns {string}
 */
function tickerKey(id) {
  return `card:ticker:${id}`;
}

/**
 * @param {string} id
 * @param {(typeof FIELDS)[number]} field
 * @returns {string}
 */
function rollKey(id, field) {
  return `card:roll:${id}:${field}`;
}

/**
 * Where a strip has got to, as an index into its characters.
 *
 * @param {Strip} strip
 * @param {number} progress
 * @returns {number}
 */
function place(strip, progress) {
  return strip.start + (strip.chars.length - 1 - strip.start) * progress;
}

/**
 * The digit cells that roll from one formatted value to the next, keyed by their place from the
 * end, so a new leading digit or a suffix leaves the others where they are. A cell still rolling
 * keeps the two digits in its window and goes on from there to the new one.
 *
 * @param {ReadonlyMap<number, Strip>} rolling
 * @param {string} from
 * @param {string} to
 * @param {number} progress of the running roll, 1 when there is none
 * @returns {Map<number, Strip>}
 */
function retarget(rolling, from, to, progress) {
  /** @type {Map<number, Strip>} */
  const next = new Map();
  for (let position = 1; position <= to.length; position += 1) {
    const target = to.charAt(to.length - position);
    if (!DIGIT.test(target)) continue;
    const strip = progress < 1 ? rolling.get(position) : undefined;
    if (strip !== undefined) {
      const at = place(strip, progress);
      const low = Math.floor(at);
      const chars = strip.chars.slice(low, Math.ceil(at) + 1);
      if (chars[chars.length - 1] !== target) chars.push(target);
      if (chars.length > 1) next.set(position, { chars, start: at - low });
      continue;
    }
    const shown = from.charAt(from.length - position);
    if (shown !== target && DIGIT.test(shown)) {
      next.set(position, { chars: [shown, target], start: 0 });
    }
  }
  return next;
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
    for (const field of FIELDS) motion.cancel(rollKey(id, field));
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
   * One change of a formatted figure.
   *
   * @param {Figure} figure
   * @param {string} key
   * @param {string | undefined} text
   * @param {boolean} animate
   * @returns {void}
   */
  function figures(figure, key, text, animate) {
    const from = figure.text;
    if (from === text) return;
    figure.text = text;
    if (animate && from !== undefined && text !== undefined) {
      figure.strips = retarget(figure.strips, from, text, motion.value(key, 1));
      if (figure.strips.size > 0 && motion.move(key, "standard", ROLL_MS, 0, 1)) return;
    }
    figure.strips = new Map();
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
        held.set(member.id, {
          activity: member.activity,
          leaving: undefined,
          tokens: { text: member.tokens, strips: new Map() },
          cost: { text: member.cost, strips: new Map() },
        });
        continue;
      }
      const animate = member.inView && !input.reduced;
      words(state, member, animate);
      for (const field of FIELDS) {
        figures(state[field], rollKey(member.id, field), member[field], animate);
      }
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
   * @param {(typeof FIELDS)[number]} field
   * @returns {ReadonlyMap<number, Reel>} the digit cells rolling now, by place from the end
   */
  function reels(id, field) {
    /** @type {Map<number, Reel>} */
    const rolling = new Map();
    const progress = motion.value(rollKey(id, field), 1);
    const figure = held.get(id)?.[field];
    if (progress >= 1 || figure === undefined) return rolling;
    for (const [position, strip] of figure.strips) {
      rolling.set(position, { chars: strip.chars, at: place(strip, progress) });
    }
    return rolling;
  }

  /**
   * @param {string} id
   * @returns {string} what of this member's animation a row draws, "" at rest
   */
  function version(id) {
    const slide = slid(id);
    const tokens = motion.value(rollKey(id, "tokens"), 1);
    const cost = motion.value(rollKey(id, "cost"), 1);
    if (slide >= 1 && tokens >= 1 && cost >= 1) return "";
    return `${slide.toFixed(3)}/${tokens.toFixed(3)}/${cost.toFixed(3)}`;
  }

  return Object.freeze({ sync, ticker, reels, version, reset });
}

module.exports = { TICKER_SHIFT, createContentMotion };
