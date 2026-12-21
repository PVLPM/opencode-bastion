// The Resource Monitor popover's open/close state, with 0.2.2's one leave timer: entering the
// readout opens it, leaving starts 250 ms, entering again or moving into the popover cancels,
// and Escape or a disposed half closes it at once. The host owns the popover surface itself
// (`Popover.Open`/`Close`), its placement and focus, so this module only decides when to ask.
//
// The timer is injected as `after`/`stop`, the way the client takes its scheduler, so the grace
// runs on the host's frame clock in the window and on a fake clock in a test.

/** 0.2.2's leave grace, in the host scheduler's seconds. */
const GRACE_SECONDS = 0.25;

/**
 * @typedef {Readonly<{
 *   isOpen: () => boolean,
 *   open: () => void,
 *   close: () => void,
 *   after: (seconds: number, run: () => void) => TaskHandle,
 *   stop: (handle: TaskHandle) => void,
 *   onChange: () => void,
 * }>} PopoverDeps
 */

/**
 * @typedef {Readonly<{
 *   enter: () => void,
 *   leave: () => void,
 *   press: () => void,
 *   enterPopover: () => void,
 *   leavePopover: () => void,
 *   close: () => void,
 *   dispose: () => void,
 *   pending: () => boolean,
 * }>} PopoverController
 */

/**
 * @param {PopoverDeps} deps
 * @returns {PopoverController}
 */
function createPopoverController(deps) {
  /** @type {TaskHandle | null} */
  let handle = null;

  /** @returns {void} */
  function cancel() {
    if (handle !== null) deps.stop(handle);
    handle = null;
  }

  /**
   * Closes it now, if it is open, and says so once so the readout can redraw its state.
   *
   * @returns {void}
   */
  function closeNow() {
    cancel();
    if (!deps.isOpen()) return;
    deps.close();
    deps.onChange();
  }

  /** @returns {void} */
  function leave() {
    if (!deps.isOpen()) return;
    cancel();
    handle = deps.after(GRACE_SECONDS, () => {
      handle = null;
      if (!deps.isOpen()) return;
      deps.close();
      deps.onChange();
    });
  }

  return {
    /** The pointer or focus reached the readout: open it, or keep it open. */
    enter() {
      cancel();
      if (deps.isOpen()) return;
      deps.open();
      deps.onChange();
    },
    /** The pointer left the readout: the popover stays for the grace, so it can be entered. */
    leave,
    /** The readout was pressed, as a keyboard activation does: the same as entering it. */
    press() {
      this.enter();
    },
    /** The pointer is inside the popover: it is not dismissed under it. */
    enterPopover() {
      cancel();
    },
    /** The pointer left the popover too: the same grace as the readout. */
    leavePopover() {
      leave();
    },
    /** Escape closes it outright, with no grace. */
    close() {
      closeNow();
    },
    /** The half is going away: close without asking for a redraw it will never draw. */
    dispose() {
      cancel();
      if (deps.isOpen()) deps.close();
    },
    /** Whether the grace is armed: a second leave replaces it, never adds one. */
    pending() {
      return handle !== null;
    },
  };
}

module.exports = { createPopoverController };
