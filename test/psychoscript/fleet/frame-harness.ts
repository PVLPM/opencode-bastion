import { createRequire } from "node:module";

import { flush } from "../stub-host";

const require = createRequire(import.meta.url);

type Curve = "linear" | "standard" | "out" | "move" | "beam";

export interface FrameLoop {
  readonly active: () => boolean;
  readonly value: (key: string, target: number) => number;
  readonly cancel: (key: string) => void;
  readonly dispose: () => void;
}

export interface BeamsModule {
  readonly CARD_ENTER_MS: number;
  readonly CARD_MOVE_MS: number;
  readonly RAIL_HOLD_MS: number;
  readonly CARD_STAGGER_MAX_MS: number;
  readonly CARD_STAGGER_MS: number;
  readonly ROLL_MS: number;
  readonly TICKER_MS: number;
  readonly createFrameLoop: (deps: {
    readonly wait: () => Promise<number>;
    readonly now: () => number;
    readonly spawn: (run: () => Promise<void>) => void;
    readonly defer: (run: () => void) => void;
    readonly fire: () => void;
    readonly visible: () => boolean;
    readonly reduced: () => boolean;
    readonly after: (seconds: number, run: () => void) => number;
    readonly stop: (handle: number) => void;
  }) => FrameLoop;
  readonly transitionEase: (progress: number, curve: Curve) => number;
}

// SAFETY: the shared frame loop is a plain CommonJS view module.
export const beams = require("../../../gui/lib/fleet/beams.js") as BeamsModule;

export interface FrameHarness {
  readonly loop: FrameLoop;
  /** Runs one frame that lasts `ms`, after letting the loop arm itself. */
  readonly run: (ms: number) => Promise<void>;
  readonly pendingFrames: () => number;
  readonly dispose: () => void;
}

/** The real frame loop on a hand-cranked clock. */
export function frameHarness(): FrameHarness {
  let now = 0;
  const waits: Array<(seconds: number) => void> = [];
  const runs: Array<() => Promise<void>> = [];
  const defers: Array<() => void> = [];
  const loop = beams.createFrameLoop({
    wait: () =>
      new Promise<number>((resolve) => {
        waits.push(resolve);
      }),
    now: () => now,
    spawn: (run) => {
      runs.push(run);
    },
    defer: (run) => {
      defers.push(run);
    },
    fire: () => {},
    visible: () => true,
    reduced: () => false,
    after: () => 0,
    stop: () => {},
  });
  return {
    loop,
    pendingFrames: () => waits.length,
    run: async (ms) => {
      for (const defer of defers.splice(0)) defer();
      await flush();
      const run = runs.shift();
      if (run !== undefined) {
        void run();
        await flush();
      }
      if (waits.length === 0) return;
      now += ms;
      for (const resolve of waits.splice(0)) resolve(ms / 1000);
      await flush();
    },
    dispose: () => {
      loop.dispose();
      for (const resolve of waits.splice(0)) resolve(0);
    },
  };
}
