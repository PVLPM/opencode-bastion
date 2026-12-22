import { createRequire } from "node:module";

import { describe, expect, it } from "vitest";

// The one boundary a render keeps its own errors inside: one log line per streak, one bounded
// retry at a time, and the region's fallback instead of the host's error card.

const require = createRequire(import.meta.url);
interface Recovery {
  readonly guard: <Value>(draw: () => Value, fallback: () => Value) => Value;
  readonly fail: (error: Error) => void;
  readonly blocked: () => boolean;
  readonly failures: () => number;
  readonly dispose: () => void;
}
// SAFETY: gui/ is plain CommonJS; this is the surface the test exercises.
const { createRecovery, MAX_SECONDS } = require("../../gui/lib/recover.js") as {
  readonly createRecovery: (
    options: Readonly<{
      log: (error: Error) => void;
      retry: () => void;
      after: (seconds: number, run: () => void) => number;
      stop: (handle: number) => void;
      maxSeconds?: number;
    }>,
  ) => Recovery;
  readonly MAX_SECONDS: number;
};

/** A recovery with a hand-run timer: the delays it asked for, and how many times it retried. */
function harness() {
  const logged: Error[] = [];
  const delays: number[] = [];
  const timers = new Map<number, () => void>();
  let next = 0;
  let retries = 0;
  const recovery = createRecovery({
    log: (error) => {
      logged.push(error);
    },
    retry: () => {
      retries += 1;
    },
    after: (seconds, run) => {
      next += 1;
      delays.push(seconds);
      timers.set(next, run);
      return next;
    },
    stop: (handle) => {
      timers.delete(handle);
    },
  });
  return {
    recovery,
    logged,
    delays,
    retries: () => retries,
    runLatest: () => {
      const entry = [...timers.entries()].at(-1);
      if (entry === undefined) return;
      timers.delete(entry[0]);
      entry[1]();
    },
  };
}

describe("the render recovery boundary", () => {
  it("passes a good draw through and builds no fallback", () => {
    const at = harness();
    let fallbacks = 0;
    const value = at.recovery.guard(
      () => "drawn",
      () => {
        fallbacks += 1;
        return "fallback";
      },
    );
    expect(value).toBe("drawn");
    expect(fallbacks).toBe(0);
    expect(at.logged).toHaveLength(0);
    expect(at.recovery.blocked()).toBe(false);
  });

  it("logs once per streak and keeps one bounded retry pending", () => {
    const at = harness();
    const boom = new Error("boom");
    const failing = () =>
      at.recovery.guard(
        () => {
          throw boom;
        },
        () => "fallback",
      );

    expect(failing()).toBe("fallback");
    expect(at.logged).toEqual([boom]);
    expect(at.delays).toEqual([1]);
    expect(at.recovery.blocked()).toBe(true);
    // Another failure before the retry runs: no second line, no second timer.
    failing();
    expect(at.logged).toHaveLength(1);
    expect(at.delays).toEqual([1]);
    expect(at.recovery.failures()).toBe(2);
    // The retry runs; a success resets the streak, and the next failure backs off from the start.
    at.runLatest();
    expect(at.retries()).toBe(1);
    expect(at.recovery.blocked()).toBe(false);
    at.recovery.guard(
      () => "ok",
      () => undefined,
    );
    for (const seconds of [1, 2, 4, 8, 16, MAX_SECONDS, MAX_SECONDS]) {
      failing();
      expect(at.delays.at(-1)).toBe(seconds);
      at.runLatest();
    }
  });

  it("starts over after a success: a new streak logs again and retries soon", () => {
    const at = harness();
    const failing = () =>
      at.recovery.guard(
        () => {
          throw new Error("boom");
        },
        () => undefined,
      );
    failing();
    at.runLatest();
    at.recovery.guard(
      () => "ok",
      () => undefined,
    );
    expect(at.recovery.failures()).toBe(0);
    failing();
    expect(at.logged).toHaveLength(2);
    expect(at.delays.at(-1)).toBe(1);
  });

  it("drops its pending retry when the window is withdrawn", () => {
    const at = harness();
    at.recovery.fail(new Error("boom"));
    expect(at.recovery.blocked()).toBe(true);
    at.recovery.dispose();
    expect(at.recovery.blocked()).toBe(false);
    at.runLatest();
    expect(at.retries()).toBe(0);
  });
});
