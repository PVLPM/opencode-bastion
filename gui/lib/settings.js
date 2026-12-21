// The two module toggles as this half shows them. The rules mirror the main package's
// `src/shared/settings.ts`: both modules default to on, a write carries a patch of known fields
// only, nothing here throws, and writes run one at a time so two quick toggles cannot overwrite
// each other.
//
// A read that has not answered yet is not a state to show: until one does the switches are
// un-committed, so a missing server part never looks like two modules on. Read and write failures
// are logged, not drawn. A switch moves only when the server's `settings.changed` announcement
// arrives; a write's answer is ignored, and a stale read cannot overwrite a newer announcement.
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
 * Where a failed read or write is reported: the host's `Console` in the plugin, a recorder in a test.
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
 * @param {SettingsTransport} transport
 * @param {() => void} notify Called after every visible change, so the host redraws.
 * @param {SettingsLog} [log] Called for a failed write, and once per run of failed reads.
 * @returns {SettingsView}
 */
function createSettingsView(transport, notify, log) {
  /** What the page draws: the last value a read or announcement gave. */
  let value = DEFAULT_SETTINGS;
  /** A read is in flight, from creation until the first answer. */
  let reading = true;
  /** The server has answered: the switches show its values and may be moved. */
  let committed = false;
  let readFailed = false;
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
      if (answered === stamp) value = answer;
      committed = true;
      readFailed = false;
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
   * Sends one patch. Its answer is not a settings announcement and changes no switch; it only
   * invalidates a read whose snapshot predates the write.
   *
   * @param {ModuleId} id
   * @param {boolean} on
   */
  async function write(id, on) {
    try {
      await transport.set({ [id]: on });
      answered += 1;
    } catch (error) {
      if (log !== undefined) log(`${id} settings.set failed`, error);
    }
  }

  return Object.freeze({
    values: () => value,
    loading: () => reading,
    committed: () => committed,
    readFailed: () => readFailed,
    load,
    apply(settings) {
      // No data is not a state: the next answer decides, and what the last one said stays.
      if (!isJsonObject(settings)) return;
      answered += 1;
      value = parseSettings(settings);
      committed = true;
      reading = false;
      readFailed = false;
      // A change is the server answering too, so the next read failure is news again.
      reported = false;
      notify();
    },
    set(id, on) {
      if (!isModuleId(id) || !isBoolean(on)) return Promise.resolve();
      // Nothing is written before a read: a switch nobody could have read may not be the server's.
      if (!committed) return Promise.resolve();
      // Writes run one at a time; a failed write is logged and never blocks the next.
      const result = queue.then(() => write(id, on));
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
