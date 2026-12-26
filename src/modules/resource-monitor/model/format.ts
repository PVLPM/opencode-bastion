import type { ResourceSample } from "./types";

const SPARK = "▁▂▃▄▅▆▇█";
const UNITS = ["kB", "MB", "GB", "TB"];

export function formatCpu(pct: number | undefined): string {
  if (pct === undefined) return "—";
  if (pct > 0 && pct < 10) return `${(Math.round(pct * 10) / 10).toFixed(1)}%`;
  return `${Math.round(pct)}%`;
}

export function formatMemory(bytes: number): string {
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
 * A process row's label with its ` · pid N` suffix split off, so a view can set
 * the pid as secondary text. A label without one comes back whole.
 */
export function splitPid(label: string): readonly [string, string | undefined] {
  const at = label.lastIndexOf(" · pid ");
  return at < 0 ? [label, undefined] : [label.slice(0, at), label.slice(at)];
}

function gigabytes(bytes: number): string {
  return (bytes / 1024 ** 3).toFixed(1);
}

/** Absent when no group has two consecutive samples yet. */
export function totalCpu(sample: ResourceSample): number | undefined {
  let sum: number | undefined;
  for (const group of sample.groups) {
    if (group.cpuPct === undefined) continue;
    sum = (sum ?? 0) + group.cpuPct;
  }
  return sum;
}

export function totalMemory(sample: ResourceSample): number {
  let sum = 0;
  for (const group of sample.groups) sum += group.memory;
  return sum;
}

export function formatSystem(sample: ResourceSample): string {
  const cpu = sample.system.cpuPct === undefined ? "" : `${formatCpu(sample.system.cpuPct)} · `;
  const used = gigabytes(sample.system.usedMemory);
  const total = gigabytes(sample.system.totalMemory);
  return `System ${cpu}${used}/${total} GB`;
}

/** The history window as one total-CPU series; unknown samples stay gaps. */
export function windowSeries(history: readonly ResourceSample[]): readonly (number | undefined)[] {
  const series: (number | undefined)[] = [];
  for (const sample of history) series.push(totalCpu(sample));
  return series;
}

/** The same window's private-memory total; every sample carries a known value. */
export function memorySeries(history: readonly ResourceSample[]): readonly number[] {
  const series: number[] = [];
  for (const sample of history) series.push(totalMemory(sample));
  return series;
}

/**
 * The chart and the sparkline scale to their window's own peak so a small,
 * steady load still has a readable shape; the numbers stay machine-normalized
 * (D17) and the peak is labelled, so the axis is never implied.
 */
export function seriesPeak(values: readonly (number | undefined)[]): number {
  let peak = 0;
  for (const value of values) if (value !== undefined && value > peak) peak = value;
  return peak;
}

/** The CPU peak's value alone, for a scale that labels only the number. */
export function peakValue(values: readonly (number | undefined)[]): string {
  return formatCpu(seriesPeak(values));
}

/** The CPU scale caption both UIs show; a zero peak says so instead of inventing a range. */
export function peakLabel(values: readonly (number | undefined)[]): string {
  return `peak ${peakValue(values)}`;
}

/** The RAM peak's value alone; bytes are formatted like every other memory value. */
export function memoryPeakValue(values: readonly (number | undefined)[]): string {
  return formatMemory(seriesPeak(values));
}

/** The RAM scale caption; bytes are formatted like every other memory value. */
export function memoryPeakLabel(values: readonly (number | undefined)[]): string {
  return `peak ${memoryPeakValue(values)}`;
}

/** One SVG path per run of known values; an unknown sample breaks the line. */
export function chartSegments(
  values: readonly (number | undefined)[],
  width: number,
  height: number,
): readonly string[] {
  const peak = seriesPeak(values);
  // A window with no known value above zero draws its floor, labelled "peak 0%".
  if (peak === 0) return [`M 0 ${height} L ${width} ${height}`];
  const segments: string[] = [];
  let current: string[] = [];
  const step = values.length <= 1 ? 0 : width / (values.length - 1);
  values.forEach((value, index) => {
    if (value === undefined) {
      if (current.length > 0) segments.push(current.join(" "));
      current = [];
      return;
    }
    const x = Math.round(index * step);
    const y = Math.round(height - (Math.min(peak, Math.max(0, value)) / peak) * height);
    current.push(current.length === 0 ? `M ${x} ${y}` : `L ${x} ${y}`);
  });
  if (current.length > 0) segments.push(current.join(" "));
  return segments;
}

export function sparkline(values: readonly (number | undefined)[]): string {
  const peak = seriesPeak(values);
  let text = "";
  for (const value of values) {
    if (value === undefined) {
      text += " ";
      continue;
    }
    const level =
      peak === 0
        ? 0
        : Math.min(
            SPARK.length - 1,
            Math.max(
              0,
              Math.round((Math.min(peak, Math.max(0, value)) / peak) * (SPARK.length - 1)),
            ),
          );
    text += SPARK.charAt(level);
  }
  return text;
}

/** The TUI footer's two readings, kept whole; absent until the first sample. */
export function footerParts(
  sample: ResourceSample | undefined,
): readonly [string, string] | undefined {
  if (sample === undefined) return undefined;
  return [`CPU ${formatCpu(totalCpu(sample))}`, ` · RAM ${formatMemory(totalMemory(sample))}`];
}
