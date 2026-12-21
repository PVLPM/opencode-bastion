import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

// The one-second clock's own contract, apart from the panel that feeds it: what it wants, and the
// one wake it keeps. The scheduler is a fake, so nothing here waits on a real second.

const require = createRequire(import.meta.url);

interface ClockState {
  readonly enabled: boolean;
  readonly drawing: boolean;
  readonly visible: boolean;
  readonly live: number;
}

interface Clock {
  readonly sync: (wanted: boolean) => void;
  readonly running: () => boolean;
  readonly dispose: () => void;
}

interface ClockModule {
  readonly clockWanted: (state: ClockState) => boolean;
  /**
   * The scheduler is injected, so this test declares the handle its fake scheduler hands back: a
   * wake's number. The module only ever gives it back to `stop`.
   */
  readonly createFleetClock: (deps: {
    readonly after: (seconds: number, run: () => void) => number;
    readonly stop: (handle: number) => void;
    readonly fire: () => void;
  }) => Clock;
}

// SAFETY: gui/lib/fleet-view/clock.js is plain CommonJS, so a runtime require is the only loader;
// the declared shape repeats its `module.exports`, and these tests check it by behavior.
const { clockWanted, createFleetClock } =
  require("../../../gui/lib/fleet-view/clock.js") as ClockModule;

interface Wake {
  readonly seconds: number;
  readonly run: () => void;
}

interface Scheduler {
  readonly after: (seconds: number, run: () => void) => number;
  readonly stop: (handle: number) => void;
  readonly pending: () => number;
  readonly seconds: () => ReadonlyArray<number>;
  /** Runs the armed wake, if one is armed, as that second passing would. */
  readonly run: () => void;
}

function scheduler(): Scheduler {
  const live = new Map<number, Wake>();
  let next = 1;
  return {
    after: (seconds, run) => {
      const id = next;
      next += 1;
      live.set(id, { seconds, run });
      return id;
    },
    stop: (handle) => {
      live.delete(handle);
    },
    pending: () => live.size,
    seconds: () => [...live.values()].map((wake) => wake.seconds),
    run: () => {
      const due = [...live.entries()];
      live.clear();
      for (const [, wake] of due) wake.run();
    },
  };
}

describe("the clock's rule", () => {
  const cases: ReadonlyArray<{
    readonly name: string;
    readonly state: ClockState;
    readonly wants: boolean;
  }> = [
    {
      name: "everything on",
      state: { enabled: true, drawing: true, visible: true, live: 1 },
      wants: true,
    },
    {
      name: "the module is off",
      state: { enabled: false, drawing: true, visible: true, live: 2 },
      wants: false,
    },
    {
      name: "the tab is not selected",
      state: { enabled: true, drawing: false, visible: true, live: 2 },
      wants: false,
    },
    {
      name: "the window is hidden",
      state: { enabled: true, drawing: true, visible: false, live: 2 },
      wants: false,
    },
    {
      name: "nothing is running or waiting",
      state: { enabled: true, drawing: true, visible: true, live: 0 },
      wants: false,
    },
    {
      name: "the panel is closed and nothing waits",
      state: { enabled: false, drawing: false, visible: false, live: 0 },
      wants: false,
    },
  ];

  for (const example of cases) {
    it(`${example.wants ? "wants" : "refuses"} a wake when ${example.name}`, () => {
      expect(clockWanted(example.state)).toBe(example.wants);
    });
  }
});

describe("the clock's wake", () => {
  it("keeps exactly one wake armed, a second long", () => {
    const ticks = scheduler();
    const clock = createFleetClock({ ...ticks, fire: () => undefined });

    clock.sync(true);
    clock.sync(true);

    expect(ticks.pending()).toBe(1);
    expect(ticks.seconds()).toEqual([1]);
    expect(clock.running()).toBe(true);
  });

  it("fires the redraw and arms nothing itself, leaving the next second to the frame", () => {
    const ticks = scheduler();
    let fired = 0;
    const clock = createFleetClock({ ...ticks, fire: () => (fired += 1) });

    clock.sync(true);
    ticks.run();

    // The beat only redraws. A panel that stopped being drawn never calls `sync` again, and it must
    // not keep re-running the plugin's script surface once a second.
    expect(fired).toBe(1);
    expect(ticks.pending()).toBe(0);
    expect(clock.running()).toBe(false);

    // The frame the redraw builds states what it now wants, and that is what arms the next second.
    clock.sync(true);
    expect(ticks.pending()).toBe(1);
  });

  it("leaves no wake when the redraw it fired stops the clock", () => {
    const ticks = scheduler();
    const clock: Clock = createFleetClock({
      ...ticks,
      fire: () => {
        // The frame that ran found the run finished and said so.
        clock.sync(false);
      },
    });

    clock.sync(true);
    ticks.run();

    expect(ticks.pending()).toBe(0);
    expect(clock.running()).toBe(false);
  });

  it("drops a pending wake when the frame stops wanting one, and on dispose", () => {
    const ticks = scheduler();
    const clock = createFleetClock({ ...ticks, fire: () => undefined });

    clock.sync(true);
    expect(ticks.pending()).toBe(1);

    clock.sync(false);
    expect(ticks.pending()).toBe(0);

    clock.sync(true);
    clock.dispose();
    expect(ticks.pending()).toBe(0);
    expect(clock.running()).toBe(false);
  });
});
