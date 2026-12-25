import { describe, expect, it } from "vitest";

import {
  type ClockFormatter,
  formatClock,
  formatDuration,
  formatElapsed,
  formatMoney,
  formatTokenMetric,
  formatTokens,
  padClockHour,
} from "../../../../src/modules/agent-fleet/model/format";
import type { Money } from "../../../../src/modules/agent-fleet/model/types";

const durationCases: readonly (readonly [number, string])[] = [
  [0, "0s"],
  [12_000, "12s"],
  [59_900, "59s"],
  [245_000, "4m 05s"],
  [3_720_000, "1h 02m"],
  [7_500_000, "2h 05m"],
];

const moneyCases: readonly (readonly [Money, string])[] = [
  [{ usd: 0.29, estimated: false }, "$0.29"],
  [{ usd: 0.29, estimated: true }, "~$0.29"],
  [{ usd: 0, estimated: false }, "$0.00"],
  [{ usd: 0.004, estimated: false }, "<$0.01"],
  [{ usd: 0.004, estimated: true }, "~<$0.01"],
];

const tokenCases: readonly (readonly [number, string])[] = [
  [0, "0"],
  [999, "999"],
  [1_000, "1.0k"],
  [12_400, "12.4k"],
  [999_949, "999.9k"],
  [999_950, "1.0M"],
  [1_200_000, "1.2M"],
];

interface ElapsedCase {
  readonly name: string;
  readonly startedAt: number | undefined;
  readonly endedAt: number | undefined;
  readonly now: number;
  readonly active: boolean;
  readonly expected: string | undefined;
}

const elapsedCases: readonly ElapsedCase[] = [
  {
    name: "an active member without an end uses now",
    startedAt: 1_000,
    endedAt: undefined,
    now: 13_000,
    active: true,
    expected: "12s",
  },
  {
    name: "an inactive member without an end has no duration",
    startedAt: 1_000,
    endedAt: undefined,
    now: 13_000,
    active: false,
    expected: undefined,
  },
  {
    name: "an ended member uses its end",
    startedAt: 1_000,
    endedAt: 6_000,
    now: 99_000,
    active: false,
    expected: "5s",
  },
  {
    name: "a missing start has no duration",
    startedAt: undefined,
    endedAt: 6_000,
    now: 99_000,
    active: true,
    expected: undefined,
  },
  {
    name: "an end before the start has no duration",
    startedAt: 6_000,
    endedAt: 5_000,
    now: 99_000,
    active: false,
    expected: undefined,
  },
  {
    name: "a non-finite now has no duration",
    startedAt: 1_000,
    endedAt: undefined,
    now: Number.POSITIVE_INFINITY,
    active: true,
    expected: undefined,
  },
];

describe("formatDuration", () => {
  it.each(durationCases)("formats %i ms as %s", (milliseconds, expected) => {
    expect(formatDuration(milliseconds)).toBe(expected);
  });
});

describe("formatElapsed", () => {
  it.each(elapsedCases)("$name", ({ startedAt, endedAt, now, active, expected }) => {
    expect(formatElapsed(startedAt, endedAt, now, active)).toBe(expected);
  });
});

describe("formatMoney", () => {
  it.each(moneyCases)("formats %o as %s", (money, expected) => {
    expect(formatMoney(money)).toBe(expected);
  });
});

describe("formatTokens", () => {
  it.each(tokenCases)("formats %i as %s", (count, expected) => {
    expect(formatTokens(count)).toBe(expected);
  });
});

describe("formatTokenMetric", () => {
  const metricCases: readonly (readonly [number, string])[] = [
    [0, "0 tok"],
    [12_400, "12.4k tok"],
    [1_200_000, "1.2M tok"],
  ];

  it.each(metricCases)("formats %i as %s", (count, expected) => {
    expect(formatTokenMetric(count)).toBe(expected);
  });
});

// 0.2.2's own constructor, which is the oracle: the model is a passthrough, so asking it with this
// formatter must yield byte for byte what 0.2.2's `formatClock` wrote for the same instant.
const reference = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const referenceClock: ClockFormatter = (timestamp) => reference.format(new Date(timestamp));

describe("formatClock", () => {
  const instants = [
    Date.UTC(2024, 0, 2, 0, 0, 0),
    Date.UTC(2024, 0, 2, 13, 7, 0),
    // The spring-forward hour and its fold, both sides of the same local hour.
    Date.UTC(2024, 2, 31, 1, 30, 0),
    Date.UTC(2024, 9, 27, 0, 30, 0),
    Date.UTC(2024, 1, 29, 23, 59, 0),
  ];

  it.each(instants)("writes %i exactly as the host formatter does", (instant) => {
    expect(formatClock(instant, referenceClock)).toBe(referenceClock(instant));
  });

  it.each([
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ])("writes nothing for %d without asking the formatter", (instant) => {
    let asked = 0;
    const counted: ClockFormatter = () => {
      asked += 1;
      return "00:00";
    };
    expect(formatClock(instant, counted)).toBe("");
    expect(asked).toBe(0);
  });
});

describe("padClockHour", () => {
  // Each row is one language's own text, the hour readings the host hands over as German, Japanese
  // and Arabic-Indic digits, that language's zero, and 0.2.2's string for the same instant (U3).
  const cases: readonly (readonly [string, string, readonly string[], string, string])[] = [
    ["en-US 15:45", "3:45 PM", ["3", "15"], "0", "03:45 PM"],
    ["de-DE 15:45", "15:45", ["3", "15"], "0", "15:45"],
    ["de-DE 03:05", "03:05", ["3", "3"], "0", "03:05"],
    ["ja-JP 09:05", "9:05", ["9", "9"], "0", "09:05"],
    ["ar-EG 03:45", "٣:٤٥ م", ["٣", "٣"], "٠", "٠٣:٤٥ م"],
  ];

  it.each(cases)("spells %s as %s", (_name, text, hours, zeroDigit, expected) => {
    expect(padClockHour(text, hours, zeroDigit)).toBe(expected);
  });

  // 0.2.2's own string is already padded, so a second pass must not double the hour.
  it.each(
    cases,
  )("leaves the 0.2.2 string for %s alone", (_name, _text, hours, zeroDigit, padded) => {
    expect(padClockHour(padded, hours, zeroDigit)).toBe(padded);
  });
});
