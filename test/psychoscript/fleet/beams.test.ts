import { createRequire } from "node:module";

import { afterEach, describe, expect, it, vi } from "vitest";

import { easeBezier } from "../../../src/modules/agent-fleet/model/easing";
import { handoffPath } from "../../../src/modules/agent-fleet/model/lane-geometry";
import type { LanesGeometry } from "../../../src/modules/agent-fleet/model/lane-geometry";
import type { Beam } from "../../../src/modules/agent-fleet/model/types";
import { flush } from "../stub-host";

const require = createRequire(import.meta.url);

type Curve = "linear" | "standard" | "out" | "beam";
interface ActiveBeam extends Beam {
  readonly elapsed: number;
}
interface FrameLoop {
  readonly active: () => boolean;
  readonly addBeam: (beam: Beam) => boolean;
  readonly beams: () => readonly ActiveBeam[];
  readonly beamProgress: (id: string) => number | undefined;
  readonly start: (key: string, curve: Curve, duration: number, delay?: number) => boolean;
  readonly move: (key: string, curve: Curve, duration: number, from: number, to: number) => boolean;
  readonly progress: (key: string) => number;
  readonly value: (key: string, target: number) => number;
  readonly cancel: (key: string) => void;
  readonly clear: () => void;
  readonly setLanesVisible: (visible: boolean) => void;
  readonly sync: () => void;
  readonly dispose: () => void;
}
interface BeamsModule {
  readonly BEAM_MS: number;
  readonly BLOCK_MS: number;
  readonly CONNECTOR_MS: number;
  readonly FIT_MS: number;
  readonly HEIGHT_MS: number;
  readonly LABEL_MS: number;
  readonly LABEL_DELAY_MS: number;
  readonly LIVE_MS: number;
  readonly positionOn: (points: readonly (readonly number[])[], t: number) => number[] | undefined;
  readonly transitionEase: (progress: number, curve: Curve) => number;
  readonly createFrameLoop: (deps: {
    readonly wait: () => Promise<number>;
    readonly spawn: (run: () => Promise<void>) => void;
    readonly defer: (run: () => void) => void;
    readonly fire: () => void;
    readonly visible: () => boolean;
    readonly reduced: () => boolean;
  }) => FrameLoop;
  readonly beamPoints: (geometry: LanesGeometry, beam: Beam) => number[][];
}

// SAFETY: the Psychoscript view is CommonJS; this is the surface the tests exercise.
const motion = require("../../../gui/lib/fleet/beams.js") as BeamsModule;

interface Harness {
  readonly loop: FrameLoop;
  readonly fire: ReturnType<typeof vi.fn>;
  readonly waits: Array<(seconds: number) => void>;
  readonly runs: Array<() => Promise<void>>;
  readonly defers: Array<() => void>;
  readonly promises: Array<Promise<void>>;
  readonly setVisible: (value: boolean) => void;
  readonly setReduced: (value: boolean) => void;
  readonly runNext: () => Promise<void>;
  readonly resolveNext: (seconds: number) => Promise<void>;
  readonly runDeferred: () => void;
  readonly dispose: () => Promise<void>;
}

let current: Harness | undefined;

function harness(visible = true, reduced = false): Harness {
  const waits: Array<(seconds: number) => void> = [];
  const runs: Array<() => Promise<void>> = [];
  const defers: Array<() => void> = [];
  const promises: Array<Promise<void>> = [];
  const fire = vi.fn();
  let shown = visible;
  let reduce = reduced;
  const loop = motion.createFrameLoop({
    wait: () =>
      new Promise<number>((resolve) => {
        waits.push(resolve);
      }),
    spawn: (run) => {
      runs.push(run);
    },
    defer: (run) => {
      defers.push(run);
    },
    fire,
    visible: () => shown,
    reduced: () => reduce,
  });
  const made: Harness = {
    loop,
    fire,
    waits,
    runs,
    defers,
    promises,
    setVisible: (value) => {
      shown = value;
    },
    setReduced: (value) => {
      reduce = value;
    },
    runNext: async () => {
      const run = runs.shift();
      if (run === undefined) throw new Error("no frame loop was spawned");
      const promise = run();
      promises.push(promise);
      await flush();
    },
    resolveNext: async (seconds) => {
      const resolve = waits.shift();
      if (resolve === undefined) throw new Error("no frame wait is pending");
      resolve(seconds);
      await flush();
    },
    runDeferred: () => {
      const run = defers.shift();
      if (run === undefined) throw new Error("no loop sync was deferred");
      run();
    },
    dispose: async () => {
      loop.dispose();
      for (const resolve of waits.splice(0)) resolve(0);
      await Promise.all(promises);
    },
  };
  current = made;
  return made;
}

afterEach(async () => {
  await current?.dispose();
  current = undefined;
});

const OUT: Beam = { id: "out:ses_child:call-a", sessionID: "ses_child", direction: "out" };

describe("shared frame timing", () => {
  it("keeps the 0.2.2 durations and CSS easing curves", () => {
    expect([
      motion.BEAM_MS,
      motion.BLOCK_MS,
      motion.CONNECTOR_MS,
      motion.FIT_MS,
      motion.HEIGHT_MS,
      motion.LABEL_MS,
      motion.LABEL_DELAY_MS,
      motion.LIVE_MS,
    ]).toEqual([680, 320, 220, 160, 240, 240, 80, 1000]);
    expect(motion.transitionEase(-1, "standard")).toBe(0);
    expect(motion.transitionEase(2, "standard")).toBe(1);
    expect(motion.transitionEase(0.5, "linear")).toBe(0.5);
    expect(motion.transitionEase(0.5, "beam")).toBe(easeBezier(0.5));
    expect(motion.transitionEase(0.5, "out")).toBeGreaterThan(
      motion.transitionEase(0.5, "standard"),
    );
  });

  it("places a beam on the sampled curve at the start, middle and end", () => {
    const points = [
      [0, 0],
      [3, 4],
      [3, 10],
    ];
    expect(motion.positionOn(points, 0)).toEqual([0, 0]);
    expect(motion.positionOn(points, 0.5)).toEqual([3, 4.5]);
    expect(motion.positionOn(points, 1)).toEqual([3, 10]);
  });
});

describe("the one shared frame loop", () => {
  it("does not arm while idle, hidden or reduced", () => {
    const idle = harness();
    idle.loop.sync();
    expect(idle.runs).toHaveLength(0);

    const hidden = harness(false);
    expect(hidden.loop.addBeam(OUT)).toBe(false);
    expect(hidden.loop.start("block", "standard", 320)).toBe(false);
    expect(hidden.runs).toHaveLength(0);

    const reduced = harness(true, true);
    expect(reduced.loop.addBeam(OUT)).toBe(false);
    expect(reduced.loop.start("block", "standard", 320)).toBe(false);
    expect(reduced.runs).toHaveLength(0);
  });

  it("draws 680 ms as the last beam frame and leaves after the next advance", async () => {
    const host = harness();
    expect(host.loop.addBeam(OUT)).toBe(true);
    expect(host.loop.addBeam(OUT)).toBe(false);
    expect(host.fire).toHaveBeenCalledTimes(1);
    expect(host.runs).toHaveLength(1);
    await host.runNext();
    expect(host.waits).toHaveLength(1);

    await host.resolveNext(0.34);
    expect(host.loop.beams()[0]?.elapsed).toBe(340);
    expect(host.loop.beamProgress(OUT.id)).toBe(easeBezier(0.5));
    await host.resolveNext(0.34);
    expect(host.loop.beams()[0]?.elapsed).toBe(680);
    expect(host.loop.beamProgress(OUT.id)).toBe(1);
    expect(host.loop.active()).toBe(true);
    await host.resolveNext(0.01);

    expect(host.loop.beams()).toEqual([]);
    expect(host.loop.active()).toBe(false);
    expect(host.waits).toHaveLength(0);
    expect(host.runs).toHaveLength(0);
    expect(host.fire).toHaveBeenCalledTimes(4);
  });

  it("freezes a pending frame while hidden and resumes the same active work", async () => {
    const host = harness();
    host.loop.addBeam(OUT);
    await host.runNext();
    host.setVisible(false);
    host.loop.sync();
    await host.resolveNext(1);
    expect(host.loop.beams()[0]?.elapsed).toBe(0);
    expect(host.fire).toHaveBeenCalledTimes(1);

    host.setVisible(true);
    host.loop.sync();
    expect(host.runs).toHaveLength(1);
    await host.runNext();
    await host.resolveNext(0.1);
    expect(host.loop.beams()[0]?.elapsed).toBe(100);
  });

  it("clears active work when reduced motion arrives and never rearms it", async () => {
    const host = harness();
    host.loop.addBeam(OUT);
    host.loop.start("block", "standard", 320);
    await host.runNext();
    host.setReduced(true);
    host.loop.sync();

    expect(host.loop.active()).toBe(false);
    expect(host.loop.beams()).toEqual([]);
    expect(host.loop.progress("block")).toBe(1);
    await host.resolveNext(1);
    expect(host.fire).toHaveBeenCalledTimes(1);
    expect(host.loop.addBeam(OUT)).toBe(false);
    expect(host.runs).toHaveLength(0);
  });

  it("shares one wait across every transition and applies delay and duration maths", async () => {
    const host = harness();
    expect(host.loop.start("block", "standard", motion.BLOCK_MS)).toBe(true);
    expect(host.loop.start("connector", "out", motion.CONNECTOR_MS)).toBe(true);
    expect(host.loop.start("label", "out", motion.LABEL_MS, motion.LABEL_DELAY_MS)).toBe(true);
    expect(host.loop.move("height", "out", motion.HEIGHT_MS, 96, 176)).toBe(true);
    expect(host.loop.move("fit", "out", motion.FIT_MS, 10, 20)).toBe(true);
    expect(host.runs).toHaveLength(0);
    expect(host.defers).toHaveLength(5);

    host.runDeferred();
    expect(host.runs).toHaveLength(1);
    expect(host.defers).toHaveLength(4);
    await host.runNext();
    expect(host.waits).toHaveLength(1);
    await host.resolveNext(0.08);
    expect(host.loop.progress("label")).toBe(0);
    expect(host.loop.progress("block")).toBe(motion.transitionEase(0.25, "standard"));
    expect(host.loop.value("height", 176)).toBeCloseTo(
      96 + 80 * motion.transitionEase(80 / 240, "out"),
    );

    await host.resolveNext(0.08);
    expect(host.loop.progress("fit")).toBe(1);
    expect(host.loop.value("fit", 20)).toBe(20);
    expect(host.loop.progress("label")).toBe(motion.transitionEase(80 / 240, "out"));
    expect(host.waits).toHaveLength(1);

    await host.resolveNext(0.06);
    expect(host.loop.progress("connector")).toBe(1);
    await host.resolveNext(0.02);
    expect(host.loop.value("height", 176)).toBe(176);
    await host.resolveNext(0.08);
    expect(host.loop.progress("block")).toBe(1);
    expect(host.loop.progress("label")).toBe(1);
    expect(host.loop.active()).toBe(false);
    expect(host.waits).toHaveLength(0);
  });
  it("freezes canvas work while collapsed but lets the height transition finish", async () => {
    const host = harness();
    host.loop.addBeam(OUT);
    host.loop.move("fit", "out", motion.FIT_MS, 0, 10);
    host.loop.move("height", "out", motion.HEIGHT_MS, 176, 96);
    await host.runNext();

    host.loop.setLanesVisible(false);
    expect(
      host.loop.addBeam({ id: "out:ses_child:other", sessionID: "ses_child", direction: "out" }),
    ).toBe(false);
    expect(host.loop.start("block", "standard", motion.BLOCK_MS)).toBe(false);
    expect(host.loop.move("fit", "out", motion.FIT_MS, 0, 20)).toBe(false);
    await host.resolveNext(0.1);
    expect(host.loop.beams()[0]?.elapsed).toBe(0);
    expect(host.loop.progress("fit")).toBe(0);
    expect(host.loop.value("height", 96)).toBeCloseTo(
      176 - 80 * motion.transitionEase(100 / 240, "out"),
    );

    await host.resolveNext(0.14);
    expect(host.loop.value("height", 96)).toBe(96);
    expect(host.loop.active()).toBe(false);
    expect(host.waits).toHaveLength(0);

    host.loop.setLanesVisible(true);
    expect(host.loop.active()).toBe(true);
    expect(host.runs).toHaveLength(1);
    await host.runNext();
    await host.resolveNext(0.08);
    expect(host.loop.beams()[0]?.elapsed).toBe(80);
    expect(host.loop.progress("fit")).toBe(motion.transitionEase(0.5, "out"));
  });
});

describe("beam paths", () => {
  it("uses the confirmed outgoing tool and the latest session handoff for a result", () => {
    const geometry: LanesGeometry = {
      scale: "detail",
      lanes: [
        {
          sessionID: "ses_child",
          agent: "Fixer",
          title: undefined,
          root: false,
          blocks: [
            {
              id: "block-a",
              x: 20,
              width: 50,
              start: 0,
              end: 10,
              status: "done",
              label: undefined,
              text: undefined,
              labelWidth: 0,
              live: false,
            },
            {
              id: "block-b",
              x: 80,
              width: 50,
              start: 20,
              end: 30,
              status: "done",
              label: undefined,
              text: undefined,
              labelWidth: 0,
              live: false,
            },
          ],
        },
      ],
      ticks: [],
      connectors: [
        {
          id: "call-a",
          from: "root-a",
          to: "block-a",
          kind: "delegate",
          live: false,
          d: handoffPath({ x: 10, y: 36 }, { x: 20, y: 50 }, 200),
        },
        {
          id: "call-b",
          from: "root-b",
          to: "block-b",
          kind: "followup",
          live: false,
          d: handoffPath({ x: 30, y: 36 }, { x: 80, y: 78 }, 200),
        },
      ],
      inbound: new Map(),
      sourceAgent: "Orchestrator",
      width: 200,
      height: 106,
      span: 30_000,
      nowX: undefined,
    };

    const out = motion.beamPoints(geometry, OUT);
    const incoming = motion.beamPoints(geometry, {
      id: "in:ses_child:1",
      sessionID: "ses_child",
      direction: "in",
    });
    expect(out[0]).toEqual([10, 36]);
    expect(out.at(-1)).toEqual([20, 50]);
    expect(incoming[0]).toEqual([80, 78]);
    expect(incoming.at(-1)).toEqual([30, 36]);
  });
});
