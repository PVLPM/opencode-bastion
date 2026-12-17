// Resource Monitor's numbers for the Rune half. The engine has no `Intl`, so these are hand-written,
// and `test/psychoscript/monitor/format.test.ts` proves them equal to the frozen GUI's
// `src/modules/resource-monitor/model/format.ts` for the same inputs: the numbers a user reads are
// the same ones the 2.4/2.5 GUI and the TUI show.

/**
 * @typedef {Readonly<{ id: string, memory: number, processes: number, cpuPct?: number }>} GroupSample
 * @typedef {Readonly<{ usedMemory: number, totalMemory: number, cpuPct?: number }>} SystemSample
 * @typedef {Readonly<{ time: number, groups: readonly GroupSample[], system: SystemSample }>} ResourceSample
 */

/** The frozen ladder, unit for unit: bytes climb one unit per 1024. */
const UNITS = ["kB", "MB", "GB", "TB"];

/**
 * A CPU percentage: one decimal below ten, whole numbers above it, and a dash for a reading no
 * sample supports yet.
 *
 * @param {number | undefined} pct
 * @returns {string}
 */
function formatCpu(pct) {
  if (pct === undefined) return "—";
  if (pct > 0 && pct < 10) return `${(Math.round(pct * 10) / 10).toFixed(1)}%`;
  return `${Math.round(pct)}%`;
}

/**
 * Byte counts as the frozen header writes them: no decimal for bytes or for ten and above, one
 * below that.
 *
 * @param {number} bytes
 * @returns {string}
 */
function formatMemory(bytes) {
  let value = bytes;
  let unit = "B";
  for (const next of UNITS) {
    if (value < 1024) break;
    value /= 1024;
    unit = next;
  }
  const digits = unit === "B" || value >= 10 ? 0 : 1;
  return `${value.toFixed(digits)} ${unit}`;
}

/**
 * The measured footprint of one sample: every group's CPU, summed. Absent while no group has two
 * consecutive samples, so the header shows a dash instead of an invented zero.
 *
 * @param {ResourceSample} sample
 * @returns {number | undefined}
 */
function totalCpu(sample) {
  let sum;
  for (const group of sample.groups) {
    if (group.cpuPct === undefined) continue;
    sum = (sum ?? 0) + group.cpuPct;
  }
  return sum;
}

/**
 * @param {ResourceSample} sample
 * @returns {number}
 */
function totalMemory(sample) {
  let sum = 0;
  for (const group of sample.groups) sum += group.memory;
  return sum;
}

/**
 * The history's total-CPU series; a sample without a reading stays a gap.
 *
 * @param {readonly ResourceSample[]} history
 * @returns {readonly (number | undefined)[]}
 */
function windowSeries(history) {
  const series = [];
  for (const sample of history) series.push(totalCpu(sample));
  return series;
}

/**
 * The trend scales to its own window's peak, as the frozen chart does, so a small steady load still
 * has a readable shape; the peak is named beside the figures and never implied by the drawing.
 *
 * @param {readonly (number | undefined)[]} values
 * @returns {number}
 */
function seriesPeak(values) {
  let peak = 0;
  for (const value of values) {
    if (value !== undefined && value > peak) peak = value;
  }
  return peak;
}

/**
 * The trend's caption: a zero peak says so instead of inventing a range.
 *
 * @param {readonly (number | undefined)[]} values
 * @returns {string}
 */
function peakLabel(values) {
  return `peak ${formatCpu(seriesPeak(values))}`;
}

/**
 * One bar per sample, in points, bottom-aligned by the rows that draw them. `undefined` is a sample
 * with no reading: it draws nothing rather than a zero the collector never measured.
 *
 * There is no visible minimum. The trend is drawn beside the exact figure and captioned with the
 * window's peak, so a bar has one job: show the shape at the scale the caption names. A reading that
 * rounds to zero points draws nothing, as it does in the frozen chart, where a value under half a
 * point sits on the floor; lifting it to one point would claim about 7% of a 14-point peak for a
 * reading of 0.5% at a 30% peak, which is the sort of number the module must not invent.
 *
 * @param {readonly (number | undefined)[]} values
 * @param {number} height
 * @returns {readonly (number | undefined)[]}
 */
function barHeights(values, height) {
  const peak = seriesPeak(values);
  const heights = [];
  for (const value of values) {
    if (value === undefined) {
      heights.push(undefined);
      continue;
    }
    if (peak === 0) {
      heights.push(0);
      continue;
    }
    heights.push(Math.round((Math.min(peak, Math.max(0, value)) / peak) * height));
  }
  return heights;
}

module.exports = {
  barHeights,
  formatCpu,
  formatMemory,
  peakLabel,
  totalCpu,
  totalMemory,
  windowSeries,
};
