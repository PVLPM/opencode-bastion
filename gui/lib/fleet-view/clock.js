// Agent Fleet's one-second clock for the Rune half. Elapsed time and the lane strip's now line are
// the only values that move without the host telling this half anything, so they need a wake of
// their own: exactly one, armed only while something still draws them.
//
// Everything is injected — the scheduler, its cancel and the redraw — so a plain Node test drives it
// with a fake `task` and `features/fleet.js` binds it to `task.delay` / `task.cancel`. Nothing here
// reads the wall clock: the redraw's fire reads `System.Now()` itself, outside the render.

/**
 * The four conditions of the wake, as the panel's render reads them: the module on, the panel's
 * tab selected (`PanelProps.active`), the window itself shown (the last `App.VisibilityChanged`),
 * and a member still live for the elapsed times to advance.
 *
 * @typedef {Readonly<{ enabled: boolean, drawing: boolean, visible: boolean, live: number }>} ClockState
 */

/**
 * Whether the next second has something to redraw. `live` counts the members running or waiting: a
 * finished family's elapsed times are fixed, and the composer pill's line follows statuses rather
 * than time, so a closed panel with nothing waiting arms no wake at all.
 *
 * @param {ClockState} state
 * @returns {boolean}
 */
function clockWanted(state) {
  return state.enabled && state.drawing && state.visible && state.live > 0;
}

/**
 * The handle is the host's `TaskHandle`: the scheduler is `task.delay` and its cancel is
 * `task.cancel` in `features/fleet.js`, and the clock only ever gives that handle back.
 *
 * @typedef {(seconds: number, run: () => void) => TaskHandle} ClockAfter
 * @typedef {(handle: TaskHandle) => void} ClockStop
 * @typedef {Readonly<{ after: ClockAfter, stop: ClockStop, fire: () => void }>} ClockDeps
 * @typedef {Readonly<{ sync: (wanted: boolean) => void, running: () => boolean,
 *   dispose: () => void }>} FleetClock
 */

/** The tick the panel's elapsed times and now line advance by. */
const SECONDS = 1;

/**
 * The one wake. `sync` is called with what the current frame wants, so the panel states the rule and
 * this only keeps at most one wake alive: a second `sync(true)` while one is armed changes nothing.
 *
 * @param {ClockDeps} deps
 * @returns {FleetClock}
 */
function createFleetClock(deps) {
  /** The wake in flight, or null. Only ever one. */
  /** @type {TaskHandle | null} */
  let handle = null;

  /**
   * @returns {void}
   */
  function arm() {
    handle = deps.after(SECONDS, beat);
  }

  /**
   * The wake that ran is no longer pending, so the redraw is free to stop the clock: a frame that
   * finds nothing live any more must not be given back a wake it just cancelled. Nothing is armed
   * here: the redraw rebuilds the panel, and that frame's `sync` arms the next second only if the
   * panel still draws a live member. A panel that is no longer drawn therefore stops ticking instead
   * of re-running the plugin's script surface once a second.
   *
   * @returns {void}
   */
  function beat() {
    handle = null;
    deps.fire();
  }

  /**
   * @param {boolean} now
   * @returns {void}
   */
  function sync(now) {
    if (!now) {
      if (handle !== null) deps.stop(handle);
      handle = null;
      return;
    }
    if (handle === null) arm();
  }

  return {
    sync,
    running: () => handle !== null,
    /**
     * A withdrawn half keeps no wake.
     *
     * @returns {void}
     */
    dispose() {
      sync(false);
    },
  };
}

module.exports = { clockWanted, createFleetClock };
