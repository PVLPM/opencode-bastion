// Beams and lane micro-animations share one host-frame loop. All clock injection stays here so the
// timing maths and the loop's start/stop rules can be proven without a window.

const { easeBezier } = require("../model.bundle.js");

/** @typedef {Readonly<{ id: string, sessionID: string, direction: "out" | "in" }>} Beam */
/** @typedef {"linear" | "standard" | "out" | "move" | "beam"} Curve */
/**
 * @typedef {Readonly<{
 *   wait: () => Promise<number>,
 *   now: () => number,
 *   spawn: (run: () => Promise<void>) => unknown,
 *   defer: (run: () => void) => unknown,
 *   fire: () => void,
 *   visible: () => boolean,
 *   reduced: () => boolean,
 *   after: (seconds: number, run: () => void) => TaskHandle,
 *   stop: (handle: TaskHandle) => void,
 * }>} FrameDeps
 */
/** @typedef {Readonly<{ id: string, sessionID: string, direction: "out" | "in", elapsed: number }>} ActiveBeam */
/** @typedef {Readonly<{ curve: Curve, duration: number, delay: number, elapsed: number, from: number | undefined, to: number | undefined }>} Transition */

const BEAM_MS = 680;
const BEAM_EXPIRY_MS = 900;
const BLOCK_MS = 320;
const CARD_ENTER_MS = 280;
const CARD_MOVE_MS = 240;
/** How long rows may still be travelling after they change places: the host slides them itself,
 * for longer than a card move, and tells nothing about when it is done. */
const RAIL_HOLD_MS = 1000;
const CARD_STAGGER_MAX_MS = 160;
const CARD_STAGGER_MS = 40;
const CONNECTOR_MS = 220;
const DETAILS_CLOSE_MS = 240;
const DETAILS_OPEN_MS = 260;
const DETAILS_ROTATE_MS = 160;
const FIT_MS = 160;
const HEIGHT_MS = 240;
const LABEL_MS = 240;
const LABEL_DELAY_MS = 80;
const LIVE_MS = 1000;
/** One roll of a changed digit, as 0.2.2's `bn-money-roll`. */
const ROLL_MS = 440;
/** The running mark's wake: about 30 steps a second while a running card is drawn. */
const MARK_STEP_SECONDS = 1 / 30;
/** The activity ticker's settle: 220ms in, 180ms out, and a frame, as 0.2.2. */
const TICKER_MS = 240;

/**
 * A key that runs whether or not the lanes region is collapsed: the lanes' own height, a card's
 * details transitions and its row's move or arrival (the card list is not Agent Lanes).
 *
 * @param {string} key
 * @returns {boolean}
 */
function runsCollapsed(key) {
  return key === "height" || key.startsWith("details") || key.startsWith("card:");
}

/**
 * @param {number} progress
 * @returns {number}
 */
function clampProgress(progress) {
  return Number.isFinite(progress) ? Math.min(1, Math.max(0, progress)) : 0;
}

/**
 * @param {number} one
 * @param {number} two
 * @param {number} at
 * @returns {number}
 */
function axis(one, two, at) {
  const rest = 1 - at;
  return 3 * rest * rest * at * one + 3 * rest * at * at * two + at * at * at;
}

/**
 * Evaluate a CSS cubic-bezier whose control x values keep its x axis monotonic.
 *
 * @param {number} progress
 * @param {number} x1
 * @param {number} y1
 * @param {number} x2
 * @param {number} y2
 * @returns {number}
 */
function cubic(progress, x1, y1, x2, y2) {
  const target = clampProgress(progress);
  if (target === 0 || target === 1) return target;
  let low = 0;
  let high = 1;
  for (let step = 0; step < 30; step += 1) {
    const middle = (low + high) / 2;
    if (axis(x1, x2, middle) < target) low = middle;
    else high = middle;
  }
  return axis(y1, y2, (low + high) / 2);
}

/**
 * The bundle has the beam curve only; these two local evaluators are the other CSS curves from
 * styles.css (`--bn-ease` and `--bn-ease-out`), without expanding the prohibited bundle surface.
 *
 * @param {number} progress
 * @param {Curve} curve
 * @returns {number}
 */
function transitionEase(progress, curve) {
  if (curve === "beam") return easeBezier(progress);
  if (curve === "linear") return clampProgress(progress);
  if (curve === "standard") return cubic(progress, 0.2, 0, 0, 1);
  if (curve === "move") return cubic(progress, 0.77, 0, 0.175, 1);
  return cubic(progress, 0.23, 1, 0.32, 1);
}

/**
 * @param {number} elapsed
 * @param {number} duration
 * @param {number} delay
 * @param {Curve} curve
 * @returns {number}
 */
function timing(elapsed, duration, delay, curve) {
  if (duration <= 0) return 1;
  return transitionEase((elapsed - Math.max(0, delay)) / duration, curve);
}

/**
 * The reference's 0% → 15% → 85% → 100% opacity envelope, on the same eased clock as travel.
 *
 * @param {number} elapsed
 * @returns {number}
 */
function beamEnvelope(elapsed) {
  const progress = transitionEase(elapsed / BEAM_MS, "beam");
  if (progress <= 0) return 0;
  if (progress < 0.15) return progress / 0.15;
  if (progress <= 0.85) return 1;
  if (progress < 1) return (1 - progress) / 0.15;
  return 0;
}

/**
 * One demand-driven owner for every active beam and transition.
 *
 * @param {FrameDeps} deps
 * @returns {Readonly<{
 *   active: () => boolean,
 *   addBeam: (beam: Beam) => boolean,
 *   beams: () => readonly ActiveBeam[],
 *   beamProgress: (id: string) => number | undefined,
 *   beamOpacity: (id: string) => number | undefined,
 *   start: (key: string, curve: Curve, duration: number, delay?: number) => boolean,
 *   move: (
 *     key: string,
 *     curve: Curve,
 *     duration: number,
 *     from: number,
 *     to: number,
 *     delay?: number,
 *   ) => boolean,
 *   progress: (key: string) => number,
 *   value: (key: string, target: number) => number,
 *   cancel: (key: string) => void,
 *   clear: () => void,
 *   clearLanes: () => void,
 *   setLanesVisible: (visible: boolean, deferSync?: boolean) => void,
 *   sync: () => void,
 *   serial: () => number,
 *   dispose: () => void,
 * }>}
 */
function createFrameLoop(deps) {
  /** @type {ActiveBeam[]} */
  let beams = [];
  /** @type {Map<string, Transition>} */
  const transitions = new Map();
  /** @type {Map<string, TaskHandle>} */
  const expiries = new Map();
  let running = false;
  let disposed = false;
  let laneVisible = true;
  /**
   * Moves whenever any transition or beam changes: a memo version can name this one number
   * instead of a serialization of every animated value.
   */
  let serial = 0;
  function moved() {
    serial += 1;
  }

  /** @returns {boolean} */
  function active() {
    // Card beams belong to the card list, not to Agent Lanes: collapsing the lanes stops only
    // lane transitions, never a delegation marker travelling between a card and its root.
    if (beams.some((beam) => beam.elapsed < BEAM_MS)) return true;
    for (const key of transitions.keys()) {
      if (laneVisible || runsCollapsed(key)) return true;
    }
    return false;
  }

  /** @returns {void} */
  function clear() {
    for (const handle of expiries.values()) deps.stop(handle);
    expiries.clear();
    beams = [];
    transitions.clear();
    moved();
  }

  /**
   * Drops what belongs to Agent Lanes alone. The region hides on every frame of a family with no
   * lane to draw, so this never touches a beam, a card's details or a card's move.
   *
   * @returns {void}
   */
  function clearLanes() {
    let dropped = false;
    for (const key of [...transitions.keys()]) {
      if (key !== "height" && runsCollapsed(key)) continue;
      transitions.delete(key);
      dropped = true;
    }
    if (dropped) moved();
  }

  /**
   * @param {number} milliseconds
   * @returns {void}
   */
  function advance(milliseconds) {
    if (!Number.isFinite(milliseconds) || milliseconds <= 0) return;
    for (let index = beams.length - 1; index >= 0; index -= 1) {
      const beam = beams[index];
      if (beam === undefined) continue;
      const elapsed = beam.elapsed + milliseconds;
      beams[index] = { ...beam, elapsed };
    }
    for (const [key, transition] of transitions) {
      if (!laneVisible && !runsCollapsed(key)) continue;
      const elapsed = transition.elapsed + milliseconds;
      if (elapsed >= transition.delay + transition.duration) transitions.delete(key);
      else transitions.set(key, { ...transition, elapsed });
      moved();
    }
  }

  /** The loop itself never runs in a render: starters defer `sync` to the host handler boundary. */
  async function run() {
    try {
      // AGENTS.md's "no other background loops" is satisfied: this is the one approved, transient,
      // demand-driven loop, only while work is active and the panel/window is visible.
      let at = deps.now();
      while (!disposed && deps.visible() && !deps.reduced() && active()) {
        const seconds = await deps.wait();
        if (disposed || !deps.visible() || deps.reduced() || !active()) break;
        const now = deps.now();
        // A frame's own number can be the work it did rather than the time that passed (the host
        // reports a few milliseconds even between scarce frames), so a transition's duration is
        // measured on the wall clock, and the frame's number only fills in when it is longer.
        advance(Math.max(seconds * 1000, now - at));
        at = now;
        deps.fire();
      }
    } finally {
      running = false;
      if (!disposed && deps.visible() && !deps.reduced() && active()) sync();
    }
  }

  /** @returns {void} */
  function sync() {
    if (deps.reduced()) {
      clear();
      return;
    }
    if (running || disposed || !deps.visible() || !active()) return;
    running = true;
    deps.spawn(run);
  }

  /** @returns {void} */
  function arm() {
    deps.defer(sync);
  }

  return Object.freeze({
    active,
    /**
     * @param {Beam} beam
     * @returns {boolean}
     */
    addBeam(beam) {
      if (disposed || !deps.visible() || deps.reduced()) return false;
      if (beams.some((held) => held.id === beam.id)) return false;
      beams.push({ ...beam, elapsed: 0 });
      const handle = deps.after(BEAM_EXPIRY_MS / 1000, () => {
        expiries.delete(beam.id);
        if (disposed || !beams.some((held) => held.id === beam.id)) return;
        beams = beams.filter((held) => held.id !== beam.id);
        deps.fire();
      });
      expiries.set(beam.id, handle);
      deps.fire();
      sync();
      return true;
    },
    /** @returns {readonly ActiveBeam[]} */
    beams() {
      return beams.slice();
    },
    /**
     * @param {string} id
     * @returns {number | undefined}
     */
    beamProgress(id) {
      const beam = beams.find((held) => held.id === id);
      return beam === undefined ? undefined : transitionEase(beam.elapsed / BEAM_MS, "beam");
    },
    /**
     * @param {string} id
     * @returns {number | undefined}
     */
    beamOpacity(id) {
      const beam = beams.find((held) => held.id === id);
      return beam === undefined ? undefined : beamEnvelope(beam.elapsed);
    },
    /**
     * @param {string} key
     * @param {Curve} curve
     * @param {number} duration
     * @param {number} [delay]
     * @returns {boolean}
     */
    start(key, curve, duration, delay = 0) {
      if (disposed || !deps.visible() || deps.reduced() || !laneVisible) return false;
      transitions.set(key, { curve, duration, delay, elapsed: 0, from: undefined, to: undefined });
      moved();
      arm();
      return true;
    },
    /**
     * @param {string} key
     * @param {Curve} curve
     * @param {number} duration
     * @param {number} from
     * @param {number} to
     * @param {number} [delay]
     * @returns {boolean}
     */
    move(key, curve, duration, from, to, delay = 0) {
      if (disposed || !deps.visible() || deps.reduced() || (!laneVisible && !runsCollapsed(key))) {
        return false;
      }
      transitions.set(key, { curve, duration, delay, elapsed: 0, from, to });
      moved();
      arm();
      return true;
    },
    /**
     * @param {string} key
     * @returns {number}
     */
    progress(key) {
      const transition = transitions.get(key);
      return transition === undefined
        ? 1
        : timing(transition.elapsed, transition.duration, transition.delay, transition.curve);
    },
    /**
     * @param {string} key
     * @param {number} target
     * @returns {number}
     */
    value(key, target) {
      const transition = transitions.get(key);
      if (
        transition === undefined ||
        transition.from === undefined ||
        transition.to === undefined
      ) {
        return target;
      }
      const progress = timing(
        transition.elapsed,
        transition.duration,
        transition.delay,
        transition.curve,
      );
      return transition.from + (transition.to - transition.from) * progress;
    },
    /** @param {string} key @returns {void} */
    cancel(key) {
      if (!transitions.delete(key)) return;
      moved();
    },
    clear,
    clearLanes,
    /** How many changes the animations have made: a memo version that follows every one. */
    serial() {
      return serial;
    },
    /**
     * @param {boolean} visible
     * @param {boolean} [deferSync]
     * @returns {void}
     */
    setLanesVisible(visible, deferSync = false) {
      laneVisible = visible;
      if (deferSync) deps.defer(sync);
      else sync();
    },
    sync,
    /** @returns {void} */
    dispose() {
      disposed = true;
      clear();
    },
  });
}

/**
 * One shared wake for every running mark: a timer chain at about 30 steps a second, armed only
 * while the panel is visible, motion is not reduced and a running card is drawn. Each step fires
 * a redraw, and the cards read their 1.8 s phase from the wall clock, so a late or scarce wake
 * cannot stretch the turn. The loop stops the moment any of those conditions is false.
 *
 * @param {Readonly<{
 *   after: (seconds: number, run: () => void) => TaskHandle,
 *   stop: (handle: TaskHandle) => void,
 *   fire: () => void,
 *   visible: () => boolean,
 *   reduced: () => boolean,
 *   marks: () => boolean,
 * }>} deps
 * @returns {Readonly<{ sync: () => void, running: () => boolean, dispose: () => void }>}
 */
function createMarkLoop(deps) {
  /** @type {TaskHandle | null} */
  let handle = null;
  let disposed = false;
  /** @returns {boolean} */
  function wanted() {
    return !disposed && deps.visible() && !deps.reduced() && deps.marks();
  }
  /** @returns {void} */
  function stopHandle() {
    if (handle === null) return;
    deps.stop(handle);
    handle = null;
  }
  /** @returns {void} */
  function arm() {
    if (handle !== null || !wanted()) return;
    handle = deps.after(MARK_STEP_SECONDS, tick);
  }
  /** @returns {void} */
  function tick() {
    handle = null;
    if (!wanted()) return;
    deps.fire();
    arm();
  }
  return Object.freeze({
    /** @returns {void} */
    sync() {
      if (!wanted()) {
        stopHandle();
        return;
      }
      arm();
    },
    /** @returns {boolean} */
    running() {
      return handle !== null;
    },
    /** @returns {void} */
    dispose() {
      disposed = true;
      stopHandle();
    },
  });
}

module.exports = {
  BEAM_MS,
  BEAM_EXPIRY_MS,
  BLOCK_MS,
  CARD_ENTER_MS,
  CARD_MOVE_MS,
  RAIL_HOLD_MS,
  CARD_STAGGER_MAX_MS,
  CARD_STAGGER_MS,
  CONNECTOR_MS,
  DETAILS_CLOSE_MS,
  DETAILS_OPEN_MS,
  DETAILS_ROTATE_MS,
  FIT_MS,
  HEIGHT_MS,
  LABEL_DELAY_MS,
  LABEL_MS,
  LIVE_MS,
  MARK_STEP_SECONDS,
  ROLL_MS,
  TICKER_MS,
  createFrameLoop,
  createMarkLoop,
  transitionEase,
};
