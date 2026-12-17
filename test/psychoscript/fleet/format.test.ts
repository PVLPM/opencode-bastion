import { describe, expect, it } from "vitest";

import * as frozen from "../../../src/modules/agent-fleet/model/format";
// SAFETY: the CommonJS module's exports are declared in fixtures.ts and checked here by behavior.
import { format as hand } from "./fixtures";

// The Rune half has no `Intl`, so its formatting is hand-written. These tables prove the numbers a
// user reads are the ones the frozen 2.4/2.5 GUI and the TUI show, by comparing against the frozen
// original itself rather than against literals that could drift with it.

const durations = [0, 1, 999, 1_000, 59_999, 60_000, 61_500, 3_599_999, 3_600_000, 86_400_000];
const tokens = [0, 1, 42, 999, 1_000, 1_500, 999_949, 999_950, 1_000_000, 1_234_567];
// Reported money only: the frozen original can also prefix a figure it estimated, and this half has
// no price source, so an estimate is not a state it can be given.
const monies = [0, 0.004, 0.01, 1.234, 12];

describe("formatDuration", () => {
  it.each(durations)("matches the frozen form for %d ms", (milliseconds) => {
    expect(hand.formatDuration(milliseconds)).toBe(frozen.formatDuration(milliseconds));
  });

  it.each([
    Number.NaN,
    Number.POSITIVE_INFINITY,
    -1_000,
  ])("matches the frozen form for the unusable duration %d", (milliseconds) => {
    expect(hand.formatDuration(milliseconds)).toBe(frozen.formatDuration(milliseconds));
  });
});

describe("formatElapsed", () => {
  const cases: ReadonlyArray<readonly [number | undefined, number | undefined, number, boolean]> = [
    [undefined, undefined, 9_000, true],
    [Number.NaN, undefined, 9_000, true],
    [1_000, undefined, 10_000, true],
    [1_000, undefined, 10_000, false],
    [1_000, 1_000, 10_000, false],
    [1_000, 4_000, 10_000, false],
    [1_000, 999, 10_000, false],
    [1_000, 61_000, 0, false],
  ];

  it.each(
    cases,
  )("matches the frozen form for %s..%s at %d (active %s)", (start, end, now, active) => {
    expect(hand.formatElapsed(start, end, now, active)).toBe(
      frozen.formatElapsed(start, end, now, active),
    );
  });
});

describe("formatMoney", () => {
  it.each(monies)("matches the frozen form for %d USD reported", (usd) => {
    expect(hand.formatMoney({ usd })).toBe(frozen.formatMoney({ usd, estimated: false }));
  });
});

describe("formatTokens", () => {
  it.each(tokens)("matches the frozen form for %d", (count) => {
    expect(hand.formatTokens(count)).toBe(frozen.formatTokens(count));
  });
});

describe("formatTokenMetric", () => {
  it.each(tokens)("matches the frozen form for %d", (count) => {
    expect(hand.formatTokenMetric(count)).toBe(frozen.formatTokenMetric(count));
  });
});

describe("formatClock", () => {
  // The frozen original asks `Intl.DateTimeFormat` with the machine's default locale, so its output
  // is locale-dependent and cannot be reproduced without `Intl`. The hand-written form is fixed at
  // 24-hour; a fixed-locale reference is what proves it.
  const reference = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
  const instants = [
    Date.UTC(2024, 0, 2, 3, 4, 5),
    Date.UTC(2024, 6, 9, 23, 59, 0),
    Date.UTC(2024, 11, 31, 0, 0, 0),
  ];

  it.each(instants)("writes %i as a two-digit 24-hour clock", (instant) => {
    expect(hand.formatClock(instant)).toBe(reference.format(new Date(instant)));
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY])("writes nothing for %d", (instant) => {
    expect(hand.formatClock(instant)).toBe(frozen.formatClock(instant, () => "00:00"));
  });
});
