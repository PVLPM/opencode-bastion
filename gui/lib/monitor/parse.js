// What a subscribe answer and a sample event are allowed to mean. The values cross the RPC as JSON,
// so nothing is trusted before it is checked: a sample this module cannot read is dropped, and the
// header keeps the last one it could read instead of drawing a field the server never sent. Ported
// from the frozen GUI's `src/modules/resource-monitor/model/parse.ts`, minus the per-process `rows`
// this half does not draw yet.

/** Every group the collector reports, in the order the frozen model fixes. */
const GROUP_ORDER = ["opencode", "harness", "mcp", "shared", "unattributed"];

/**
 * @typedef {import("../settings.js").BastionJson} BastionJson
 * @typedef {import("./format.js").GroupSample} GroupSample
 * @typedef {import("./format.js").ResourceSample} ResourceSample
 * @typedef {import("./format.js").SystemSample} SystemSample
 * @typedef {Readonly<{ sample?: ResourceSample, history: readonly ResourceSample[] }>} SubscribeResult
 */

/**
 * @param {BastionJson | undefined} value
 * @returns {value is { readonly [key: string]: BastionJson }}
 */
function isRecord(value) {
  return Object.prototype.toString.call(value) === "[object Object]";
}

/**
 * `Number.isFinite` accepts only number primitives, so `Number` keeps the value.
 *
 * @param {BastionJson | undefined} value
 * @returns {number | undefined}
 */
function finite(value) {
  return Number.isFinite(value) ? Number(value) : undefined;
}

/**
 * `String` reproduces a string verbatim; every other JSON value changes under it.
 *
 * @param {BastionJson | undefined} value
 * @returns {string | undefined}
 */
function textValue(value) {
  const text = String(value);
  return text === value ? text : undefined;
}

/**
 * @param {BastionJson | undefined} value
 * @returns {number | undefined}
 */
function nonNegative(value) {
  const number = finite(value);
  return number === undefined || number < 0 ? undefined : number;
}

/**
 * @param {{ readonly [key: string]: BastionJson }} record
 * @returns {number | undefined}
 */
function optionalPct(record) {
  const value = finite(record.cpuPct);
  return value === undefined || value > 100 ? undefined : value;
}

/**
 * @param {BastionJson | undefined} value
 * @returns {string | undefined}
 */
function groupIdOf(value) {
  const text = textValue(value);
  return GROUP_ORDER.find((id) => id === text);
}

/**
 * @param {BastionJson | undefined} value
 * @returns {GroupSample | undefined}
 */
function parseGroup(value) {
  if (!isRecord(value)) return undefined;
  const id = groupIdOf(value.id);
  const memory = nonNegative(value.memory);
  const processes = nonNegative(value.processes);
  if (id === undefined || memory === undefined || processes === undefined) return undefined;
  const cpuPct = optionalPct(value);
  return cpuPct === undefined ? { id, memory, processes } : { id, memory, processes, cpuPct };
}

/**
 * @param {BastionJson | undefined} value
 * @returns {SystemSample | undefined}
 */
function parseSystem(value) {
  if (!isRecord(value)) return undefined;
  const usedMemory = nonNegative(value.usedMemory);
  const totalMemory = nonNegative(value.totalMemory);
  if (usedMemory === undefined || totalMemory === undefined) return undefined;
  const cpuPct = optionalPct(value);
  return cpuPct === undefined ? { usedMemory, totalMemory } : { usedMemory, totalMemory, cpuPct };
}

/**
 * @param {BastionJson | undefined} value
 * @returns {ResourceSample | undefined}
 */
function parseSample(value) {
  if (!isRecord(value)) return undefined;
  const time = finite(value.time);
  const groups = value.groups;
  if (time === undefined || !Array.isArray(groups)) return undefined;
  /** @type {GroupSample[]} */
  const parsed = [];
  for (const group of groups) {
    const row = parseGroup(group);
    if (row === undefined) return undefined;
    parsed.push(row);
  }
  const system = parseSystem(value.system);
  if (system === undefined) return undefined;
  return { time, groups: parsed, system };
}

/**
 * @param {BastionJson | undefined} value
 * @returns {SubscribeResult | undefined}
 */
function parseSubscribeResult(value) {
  if (!isRecord(value) || !Array.isArray(value.history)) return undefined;
  /** @type {ResourceSample[]} */
  const history = [];
  for (const entry of value.history) {
    const sample = parseSample(entry);
    if (sample === undefined) return undefined;
    history.push(sample);
  }
  if (value.sample === undefined) return { history };
  const sample = parseSample(value.sample);
  return sample === undefined ? undefined : { history, sample };
}

module.exports = { parseSample, parseSubscribeResult };
