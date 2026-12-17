// Agent Fleet's numbers for the Rune half. The engine has no `Intl`, so these are hand-written, and
// `test/psychoscript/fleet/format.test.ts` proves them equal to the frozen GUI's
// `src/modules/agent-fleet/model/format.ts` for the same inputs: the numbers a user reads are the
// same ones the 2.4/2.5 GUI and the TUI show.
//
// One function cannot be equal, and says so where it lives: `formatClock`. The frozen original asks
// `Intl.DateTimeFormat` with the machine's default locale, so its output differs per machine
// ("06:04" here, "06:04 am" under an en-US default). Without `Intl` this half writes the 24-hour
// form, which the parity test pins against a fixed-locale reference.

/**
 * @typedef {Readonly<{ usd: number, estimated: boolean }>} Money
 */

/**
 * @param {number} value
 * @returns {string}
 */
function pad(value) {
  return String(value).padStart(2, "0");
}

/**
 * `0s` for a duration no host reading supports, never a negative one.
 *
 * @param {number} milliseconds
 * @returns {string}
 */
function formatDuration(milliseconds) {
  if (!Number.isFinite(milliseconds)) return "0s";
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1_000));
  const hours = Math.floor(totalSeconds / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${pad(minutes)}m`;
  if (minutes > 0) return `${minutes}m ${pad(seconds)}s`;
  return `${seconds}s`;
}

/**
 * Elapsed time of a member. `now` is only a valid end while the member is live: an inactive member
 * without an end timestamp has no known duration.
 *
 * @param {number | undefined} startedAt
 * @param {number | undefined} endedAt
 * @param {number} now
 * @param {boolean} active
 * @returns {string | undefined}
 */
function formatElapsed(startedAt, endedAt, now, active) {
  if (startedAt === undefined || !Number.isFinite(startedAt)) return undefined;
  const end = endedAt ?? (active ? now : undefined);
  if (end === undefined || !Number.isFinite(end) || end < startedAt) return undefined;
  return formatDuration(end - startedAt);
}

/**
 * Report money as reported, and an estimate with a leading `~`; under a cent keeps its sign.
 *
 * @param {Money} money
 * @returns {string}
 */
function formatMoney(money) {
  const prefix = money.estimated ? "~" : "";
  if (money.usd > 0 && money.usd < 0.01) return `${prefix}<$0.01`;
  return `${prefix}$${money.usd.toFixed(2)}`;
}

/**
 * A token count at one decimal. Rounding at one decimal makes 999_950 render as 1000.0k, so that
 * value is promoted to M.
 *
 * @param {number} count
 * @returns {string}
 */
function formatTokens(count) {
  if (count >= 999_950) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return String(count);
}

/**
 * The compact metric form; `formatTokens` stays for the context ring's tooltip.
 *
 * @param {number} count
 * @returns {string}
 */
function formatTokenMetric(count) {
  return `${formatTokens(count)} tok`;
}

/**
 * Wall-clock time in the machine's zone, 24-hour. See this module's header for why the form is
 * fixed instead of the frozen original's locale-dependent one.
 *
 * @param {number} timestamp
 * @returns {string}
 */
function formatClock(timestamp) {
  if (!Number.isFinite(timestamp)) return "";
  const at = new Date(timestamp);
  return `${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

module.exports = {
  formatClock,
  formatDuration,
  formatElapsed,
  formatMoney,
  formatTokenMetric,
  formatTokens,
};
