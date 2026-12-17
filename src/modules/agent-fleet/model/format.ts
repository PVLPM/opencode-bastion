import type { Money } from "./types";

/** Formats one instant as the host writes times. The model owns no locale and no calendar. */
export type ClockFormatter = (timestamp: number) => string;

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export function formatDuration(milliseconds: number): string {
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
 * Elapsed time of a member. `now` is only a valid end while the member is live:
 * an inactive member without an idle timestamp has no known duration.
 */
export function formatElapsed(
  startedAt: number | undefined,
  endedAt: number | undefined,
  now: number,
  active: boolean,
): string | undefined {
  if (startedAt === undefined || !Number.isFinite(startedAt)) return undefined;
  const end = endedAt ?? (active ? now : undefined);
  if (end === undefined || !Number.isFinite(end) || end < startedAt) return undefined;
  return formatDuration(end - startedAt);
}

export function formatMoney(money: Money): string {
  const prefix = money.estimated ? "~" : "";
  if (money.usd > 0 && money.usd < 0.01) return `${prefix}<$0.01`;
  return `${prefix}$${money.usd.toFixed(2)}`;
}

export function formatTokens(count: number): string {
  // Rounding at one decimal makes 999_950 render as 1000.0k; promote it to M.
  if (count >= 999_950) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return String(count);
}

/** The compact metric form; `formatTokens` stays for the context ring's tooltip. */
export function formatTokenMetric(count: number): string {
  return `${formatTokens(count)} tok`;
}

export function formatClock(timestamp: number, formatter: ClockFormatter): string {
  if (!Number.isFinite(timestamp)) return "";
  return formatter(timestamp);
}

/** The runs of the locale's own digits, as half-open index pairs. */
function digitRuns(
  chars: readonly string[],
  zeroDigit: string,
): readonly (readonly [number, number])[] {
  const zero = zeroDigit.length === 1 ? zeroDigit.codePointAt(0) : undefined;
  const runs: [number, number][] = [];
  if (zero === undefined) return runs;
  let start = -1;
  for (const [index, char] of chars.entries()) {
    // ICU keeps a locale's ten digits contiguous from its zero, so one offset bounds them all.
    const offset = (char.codePointAt(0) ?? Number.NaN) - zero;
    const digit = offset >= 0 && offset < 10;
    if (digit && start === -1) start = index;
    if (!digit && start !== -1) {
      runs.push([start, index]);
      start = -1;
    }
  }
  if (start !== -1) runs.push([start, chars.length]);
  return runs;
}

/**
 * Pads the hour `I18n.Date` writes unpadded, so the clock spells a time the way
 * 0.2.2 did in every language (U3). `hours` holds the one-digit readings of the
 * instant's hour in the language's own digits, the 12-hour one first; `zeroDigit`
 * is that language's zero. The hour is the first field a short-time pattern
 * writes, so the first digit run decides: a longer run is already padded, and a
 * run that is not one of the readings leaves the text alone rather than guess.
 */
export function padClockHour(text: string, hours: readonly string[], zeroDigit: string): string {
  const singles = hours.filter((hour) => hour.length === 1);
  if (singles.length === 0) return text;
  const chars = [...text];
  for (const [start, end] of digitRuns(chars, zeroDigit)) {
    if (end - start !== 1) continue;
    const run = chars[start] ?? "";
    if (!singles.includes(run)) return text;
    return `${chars.slice(0, start).join("")}${zeroDigit}${chars.slice(start).join("")}`;
  }
  return text;
}
