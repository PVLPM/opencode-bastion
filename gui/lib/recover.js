// One narrow boundary around a render callback.
//
// A throw inside a plugin render does not fail one card: the host stops drawing the whole plugin
// half and shows its error card until the plugin is reloaded (rune-psychoscript `ui/view.rs`, the
// Rune README's "still renders, as an error card"). So anywhere that draws from session data has
// to keep its own errors inside: this guard runs the draw, and when it throws it
//
// - reports the error once per failing streak through the caller's log (the Console service),
//   never drawing its text;
// - schedules one retry with a bounded back-off (1, 2, 4, 8, 16, then 30 seconds), so a transient
//   failure comes back by itself and a lasting one is retried rarely, without user action;
// - answers the caller's fallback for that frame, so only the guarded region is lost.
//
// A success resets the streak and cancels the pending retry. The caller's retry must change
// something the failed memo's version reads (a redraw counter, a signal version, a gate forget),
// because the host caches a failed build's empty node under the same version.

/**
 * @typedef {Readonly<{
 *   log: (error: Error) => void,
 *   retry: () => void,
 *   after: (seconds: number, run: () => void) => TaskHandle,
 *   stop: (handle: TaskHandle) => void,
 *   maxSeconds?: number,
 * }>} RecoveryOptions
 */

/** The longest a retry waits, in seconds. */
const MAX_SECONDS = 30;

/**
 * @param {RecoveryOptions} options
 * @returns {Readonly<{
 *   guard: <Value>(draw: () => Value, fallback: () => Value) => Value,
 *   fail: (error: Error) => void,
 *   blocked: () => boolean,
 *   failures: () => number,
 *   dispose: () => void,
 * }>}
 */
function createRecovery(options) {
  const maxSeconds = options.maxSeconds ?? MAX_SECONDS;
  let failures = 0;
  let logged = false;
  /** @type {TaskHandle | undefined} */
  let pending;

  /** @returns {void} */
  function cancel() {
    if (pending === undefined) return;
    options.stop(pending);
    pending = undefined;
  }

  /**
   * Counts one failure: one log line per streak, one bounded retry pending at a time.
   *
   * @param {Error} error
   * @returns {void}
   */
  function fail(error) {
    failures += 1;
    if (!logged) {
      logged = true;
      options.log(error);
    }
    if (pending !== undefined) return;
    const seconds = Math.min(maxSeconds, 2 ** Math.min(failures - 1, 5));
    pending = options.after(seconds, () => {
      pending = undefined;
      options.retry();
    });
  }

  return Object.freeze({
    /**
     * Runs `draw`; a throw is counted, logged once, retried later, and answered with `fallback`.
     * The fallback is a function so a successful frame builds none of it.
     *
     * @template Value
     * @param {() => Value} draw
     * @param {() => Value} fallback
     * @returns {Value}
     */
    guard(draw, fallback) {
      try {
        const value = draw();
        failures = 0;
        logged = false;
        cancel();
        return value;
      } catch (error) {
        // A thrown value is not always an Error; the log line keeps the cause, not session text.
        fail(error instanceof Error ? error : new Error(String(error)));
        return fallback();
      }
    },
    /**
     * Counts one failure without a draw of its own: for a caller that catches around its own
     * work but still wants the one log line and the bounded retry.
     *
     * @param {Error} error
     * @returns {void}
     */
    fail,
    /** Whether the last failure's retry is still pending: the caller can skip work until it runs. */
    blocked() {
      return pending !== undefined;
    },
    /** How many failures in the current streak, for a version that must move on retry. */
    failures() {
      return failures;
    },
    /** Cancels a pending retry, as a withdrawn window must. @returns {void} */
    dispose() {
      cancel();
    },
  });
}

module.exports = { MAX_SECONDS, createRecovery };
