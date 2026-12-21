// Beams and lane micro-animations share one host-frame loop. All clock injection stays here so the
// timing maths and the loop's start/stop rules can be proven without a window.

const { easeBezier } = require("../model.bundle.js");
const { curvePoints, positionOn: sampleOn } = require("./connectors.js");

/** @typedef {Readonly<{ id: string, sessionID: string, direction: "out" | "in" }>} Beam */
/** @typedef {import("../model.bundle.js").LanesGeometry} LanesGeometry */
/** @typedef {"linear" | "standard" | "out" | "beam"} Curve */
/**
 * @typedef {Readonly<{
 *   wait: () => Promise<number>,
 *   spawn: (run: () => Promise<void>) => unknown,
 *   defer: (run: () => void) => unknown,
 *   fire: () => void,
 *   visible: () => boolean,
 *   reduced: () => boolean,
 * }>} FrameDeps
 */
/** @typedef {Readonly<{ id: string, sessionID: string, direction: "out" | "in", elapsed: number }>} ActiveBeam */
/** @typedef {Readonly<{ curve: Curve, duration: number, delay: number, elapsed: number, from: number | undefined, to: number | undefined }>} Transition */

const BEAM_MS = 680;
const BLOCK_MS = 320;
const CONNECTOR_MS = 220;
const FIT_MS = 160;
const HEIGHT_MS = 240;
const LABEL_MS = 240;
const LABEL_DELAY_MS = 80;
const LIVE_MS = 1000;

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
  return cubic(progress, 0.23, 1, 0.32, 1);
}

/**
 * @param {readonly (readonly number[])[]} points
 * @param {number} t
 * @returns {number[] | undefined}
 */
function positionOn(points, t) {
  return sampleOn(points, t);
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
 * One demand-driven owner for every active beam and transition.
 *
 * @param {FrameDeps} deps
 * @returns {Readonly<{
 *   active: () => boolean,
 *   addBeam: (beam: Beam) => boolean,
 *   beams: () => readonly ActiveBeam[],
 *   beamProgress: (id: string) => number | undefined,
 *   start: (key: string, curve: Curve, duration: number, delay?: number) => boolean,
 *   move: (key: string, curve: Curve, duration: number, from: number, to: number) => boolean,
 *   progress: (key: string) => number,
 *   value: (key: string, target: number) => number,
 *   cancel: (key: string) => void,
 *   clear: () => void,
 *   setLanesVisible: (visible: boolean, deferSync?: boolean) => void,
 *   sync: () => void,
 *   dispose: () => void,
 * }>}
 */
function createFrameLoop(deps) {
  /** @type {ActiveBeam[]} */
  let beams = [];
  /** @type {Map<string, Transition>} */
  const transitions = new Map();
  let running = false;
  let disposed = false;
  let laneVisible = true;

  /** @returns {boolean} */
  function active() {
    if (laneVisible && beams.length > 0) return true;
    for (const key of transitions.keys()) {
      if (laneVisible || key === "height") return true;
    }
    return false;
  }

  /** @returns {void} */
  function clear() {
    beams = [];
    transitions.clear();
  }

  /**
   * @param {number} milliseconds
   * @returns {void}
   */
  function advance(milliseconds) {
    if (!Number.isFinite(milliseconds) || milliseconds <= 0) return;
    if (laneVisible) {
      for (let index = beams.length - 1; index >= 0; index -= 1) {
        const beam = beams[index];
        if (beam === undefined) continue;
        const elapsed = beam.elapsed + milliseconds;
        if (elapsed > BEAM_MS) beams.splice(index, 1);
        else beams[index] = { ...beam, elapsed };
      }
    }
    for (const [key, transition] of transitions) {
      if (!laneVisible && key !== "height") continue;
      const elapsed = transition.elapsed + milliseconds;
      if (elapsed >= transition.delay + transition.duration) transitions.delete(key);
      else transitions.set(key, { ...transition, elapsed });
    }
  }

  /** The loop itself never runs in a render: starters defer `sync` to the host handler boundary. */
  async function run() {
    try {
      // AGENTS.md's "no other background loops" is satisfied: this is the one approved, transient,
      // demand-driven loop, only while work is active and the panel/window is visible.
      while (!disposed && deps.visible() && !deps.reduced() && active()) {
        const seconds = await deps.wait();
        if (disposed || !deps.visible() || deps.reduced() || !active()) break;
        advance(seconds * 1000);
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
      if (disposed || !deps.visible() || deps.reduced() || !laneVisible) return false;
      if (beams.some((held) => held.id === beam.id)) return false;
      beams.push({ ...beam, elapsed: 0 });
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
     * @param {string} key
     * @param {Curve} curve
     * @param {number} duration
     * @param {number} [delay]
     * @returns {boolean}
     */
    start(key, curve, duration, delay = 0) {
      if (disposed || !deps.visible() || deps.reduced() || !laneVisible) return false;
      transitions.set(key, { curve, duration, delay, elapsed: 0, from: undefined, to: undefined });
      arm();
      return true;
    },
    /**
     * @param {string} key
     * @param {Curve} curve
     * @param {number} duration
     * @param {number} from
     * @param {number} to
     * @returns {boolean}
     */
    move(key, curve, duration, from, to) {
      if (disposed || !deps.visible() || deps.reduced() || (key !== "height" && !laneVisible)) {
        return false;
      }
      transitions.set(key, { curve, duration, delay: 0, elapsed: 0, from, to });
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
      transitions.delete(key);
    },
    clear,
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
 * The visible curve for one observed beam. Outgoing ids carry their tool id. Result ids carry only
 * a sequence, so the latest confirmed handoff for that session is the supported session-wire match.
 *
 * @param {LanesGeometry} geometry
 * @param {Beam} beam
 * @returns {number[][]}
 */
function beamPoints(geometry, beam) {
  /** @type {Map<string, string>} */
  const sessions = new Map();
  for (const lane of geometry.lanes) {
    for (const block of lane.blocks) sessions.set(block.id, lane.sessionID);
  }
  /** @type {LanesGeometry["connectors"][number][]} */
  const candidates = [];
  for (const link of geometry.connectors) {
    if (sessions.get(link.to) === beam.sessionID) candidates.push(link);
  }
  let link = candidates[candidates.length - 1];
  if (beam.direction === "out") {
    const prefix = `out:${beam.sessionID}:`;
    const toolID = beam.id.startsWith(prefix) ? beam.id.slice(prefix.length) : "";
    link = candidates.find((candidate) => candidate.id === toolID);
  }
  // shortcut: result beams use the latest session handoff because Beam ids omit the tool id, upgrade when the model carries it.
  if (link === undefined) return [];
  const points = curvePoints(link.d);
  if (beam.direction === "out") return points;
  /** @type {number[][]} */
  const reversed = [];
  for (let index = points.length - 1; index >= 0; index -= 1) {
    const point = points[index];
    if (point !== undefined) reversed.push(point);
  }
  return reversed;
}

module.exports = {
  BEAM_MS,
  BLOCK_MS,
  CONNECTOR_MS,
  FIT_MS,
  HEIGHT_MS,
  LABEL_DELAY_MS,
  LABEL_MS,
  LIVE_MS,
  beamPoints,
  createFrameLoop,
  positionOn,
  transitionEase,
};
