// The two module toggles as this half shows them. The rules mirror the main package's
// `src/shared/settings.ts`: both modules default to on, a write carries a patch of known fields
// only, nothing here throws, and writes run one at a time so two quick toggles cannot overwrite
// each other.
//
// Three states are kept apart, because the host cannot tell them apart for us:
// - A read that has not answered yet is not a state to show: until one does the switches are
//   un-committed, so a missing server part never looks like two modules on.
// - A failed read is not a failed write: the first means the server part is not answering, the
//   second that one patch did not land. `load` is not latched, so a read can be retried, and a
//   failure is logged once per run of them rather than once per attempt.
// - A write's answer reconciles only the field that write named, and a read's answer is dropped
//   when a change landed while it was in flight: a stale answer never overwrites a newer one.
//
// Dependency-free on purpose: the server service is injected as `transport`, so the model runs in
// plain Node with a fake host.

/**
 * A JSON value the server sent, before it is checked. Mirrors the main package's `StoredValue`.
 *
 * @typedef {null | boolean | number | string | readonly BastionJson[] | { readonly [key: string]: BastionJson }} BastionJson
 */

/**
 * The module toggles, as the server stores them.
 *
 * @typedef {Readonly<{ agentFleet: boolean, resourceMonitor: boolean }>} BastionSettings
 */

/**
 * A write: the fields it names, and only the known ones.
 *
 * @typedef {{ agentFleet?: boolean, resourceMonitor?: boolean }} BastionPatch
 */

/**
 * @typedef {keyof BastionSettings} ModuleId
 */

/**
 * What the model calls to reach the server part.
 *
 * @typedef {Readonly<{
 *   get: () => Promise<BastionJson | undefined>,
 *   set: (patch: BastionPatch) => Promise<BastionJson | undefined>,
 * }>} SettingsTransport
 */

/**
 * Where a failed read is reported: the host's `Console` in the plugin, a recorder in a test.
 *
 * @typedef {(message: string, cause: unknown) => void} SettingsLog
 */

/**
 * `committed` is what the settings page keys the switches' `disabled` on: only once the server has
 * answered can a switch be moved, because only then is its position the server's.
 *
 * @typedef {Readonly<{
 *   values: () => BastionSettings,
 *   loading: () => boolean,
 *   committed: () => boolean,
 *   readFailed: () => boolean,
 *   saveFailed: () => boolean,
 *   load: () => Promise<void>,
 *   set: (id: string, on: boolean) => Promise<void>,
 *   apply: (settings: BastionJson | undefined) => void,
 * }>} SettingsView
 */

/** @type {ReadonlyArray<ModuleId>} */
const MODULE_IDS = Object.freeze(["agentFleet", "resourceMonitor"]);

/** @type {BastionSettings} */
const DEFAULT_SETTINGS = Object.freeze({ agentFleet: true, resourceMonitor: true });

/** The one line a failed read leaves in the host console, however many attempts it took. */
const READ_FAILED = "Bastion could not read the module settings from the opencode-bastion package";

/**
 * @param {BastionJson | undefined} value
 * @returns {value is { readonly [key: string]: BastionJson }}
 */
function isJsonObject(value) {
  return Object.prototype.toString.call(value) === "[object Object]";
}

/**
 * @param {BastionJson | undefined} value
 * @returns {value is boolean}
 */
function isBoolean(value) {
  return value === true || value === false;
}

/**
 * @param {string} id
 * @returns {id is ModuleId}
 */
function isModuleId(id) {
  return MODULE_IDS.some((known) => known === id);
}

/**
 * The settings with `id` set to `on`, leaving the other module as it was.
 *
 * @param {BastionSettings} settings
 * @param {ModuleId} id
 * @param {boolean} on
 * @returns {BastionSettings}
 */
function withToggle(settings, id, on) {
  return { ...settings, [id]: on };
}

/**
 * Each missing or invalid field falls back to its default; never throws.
 *
 * @param {BastionJson | undefined} value
 * @returns {BastionSettings}
 */
function parseSettings(value) {
  if (!isJsonObject(value)) return DEFAULT_SETTINGS;
  /** @type {{ agentFleet: boolean, resourceMonitor: boolean }} */
  const settings = { ...DEFAULT_SETTINGS };
  for (const id of MODULE_IDS) {
    const field = value[id];
    if (isBoolean(field)) settings[id] = field;
  }
  return settings;
}

/**
 * The answer's value for the one field a write named, or the value it asked for when the answer
 * does not carry that field.
 *
 * @param {BastionJson | undefined} answer
 * @param {ModuleId} id
 * @param {boolean} requested
 * @returns {boolean}
 */
function answeredField(answer, id, requested) {
  if (!isJsonObject(answer)) return requested;
  const field = answer[id];
  return isBoolean(field) ? field : requested;
}

/**
 * @param {SettingsTransport} transport
 * @param {() => void} notify Called after every visible change, so the host redraws.
 * @param {SettingsLog} [log] Called once per run of failed reads, with the first of them.
 * @returns {SettingsView}
 */
function createSettingsView(transport, notify, log) {
  /** What the page draws: the last value the server gave, with an in-flight switch over it. */
  let value = DEFAULT_SETTINGS;
  /** The last values the server answered with, field by field, so a failure can go back to them. */
  let known = DEFAULT_SETTINGS;
  /** A read is in flight, from creation until the first answer. */
  let reading = true;
  /** The server has answered: the switches show its values and may be moved. */
  let committed = false;
  let readFailed = false;
  let saveFailed = false;
  /**
   * One line per run of failures: a read that answers and an announcement that answers clear it, so
   * a later outage is news again. A write that lands does not, because its answer reports the patch
   * and not the settings read the failure came from.
   */
  let reported = false;
  /** How many answers have landed: a change during a read is newer than that read's answer. */
  let answered = 0;
  /** @type {Promise<void> | undefined} */
  let readingNow;
  /** @type {Promise<void>} */
  let queue = Promise.resolve();

  /**
   * One read of the stored settings. A failure leaves the switches un-committed rather than
   * showing defaults as if the server had them.
   *
   * @returns {Promise<void>}
   */
  async function read() {
    // A change that lands while this read is in flight is newer than the read's answer.
    const stamp = answered;
    try {
      const answer = parseSettings(await transport.get());
      if (answered === stamp) {
        known = answer;
        value = answer;
      }
      committed = true;
      readFailed = false;
      saveFailed = false;
      reported = false;
    } catch (error) {
      // Once the server has answered, a read is a refresh: it may fail without the page claiming
      // the server part is missing.
      if (!committed) readFailed = true;
      if (!reported) {
        reported = true;
        if (log !== undefined) log(READ_FAILED, error);
      }
    } finally {
      reading = false;
      notify();
    }
  }

  /**
   * Reads the stored settings, once per call: a failed read is retried by calling this again, and
   * a call made while a read is in flight waits for that one.
   *
   * @returns {Promise<void>}
   */
  function load() {
    if (readingNow !== undefined) return readingNow;
    reading = true;
    readFailed = false;
    notify();
    const pending = read();
    readingNow = pending;
    return pending.then(() => {
      readingNow = undefined;
    });
  }

  /**
   * Sends one patch and reconciles only the field it named.
   *
   * @param {ModuleId} id
   * @param {boolean} on
   */
  async function write(id, on) {
    // Move the switch now; the server's answer confirms it or takes it back.
    value = withToggle(value, id, on);
    saveFailed = false;
    notify();
    try {
      const confirmed = answeredField(await transport.set({ [id]: on }), id, on);
      // A read in flight took its snapshot before this answer, so its answer is older news than
      // the value this write just confirmed.
      answered += 1;
      known = withToggle(known, id, confirmed);
      // This field and no other: a change another client made while this write was in flight
      // stays as it arrived, instead of being overwritten by an answer computed before it.
      value = withToggle(value, id, confirmed);
      notify();
    } catch (error) {
      // The switch goes back to the last value the server gave, and the page says the save failed.
      value = withToggle(value, id, known[id]);
      saveFailed = true;
      notify();
      throw error;
    }
  }

  return Object.freeze({
    values: () => value,
    loading: () => reading,
    committed: () => committed,
    readFailed: () => readFailed,
    saveFailed: () => saveFailed,
    load,
    apply(settings) {
      // No data is not a state: the next answer decides, and what the last one said stays.
      if (!isJsonObject(settings)) return;
      answered += 1;
      known = parseSettings(settings);
      value = known;
      committed = true;
      reading = false;
      readFailed = false;
      saveFailed = false;
      // A change is the server answering too, so the next read failure is news again.
      reported = false;
      notify();
    },
    set(id, on) {
      if (!isModuleId(id) || !isBoolean(on)) return Promise.resolve();
      // Nothing is written before a read: a switch nobody could have read may not be the server's.
      if (!committed) return Promise.resolve();
      // Writes run one at a time; a failed write never blocks the next, and never rejects here.
      const result = queue.then(() => write(id, on)).catch(() => undefined);
      queue = result;
      return result;
    },
  });
}

module.exports = {
  createSettingsView,
  DEFAULT_SETTINGS,
  parseSettings,
};
