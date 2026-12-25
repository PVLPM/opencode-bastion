import { createRequire } from "node:module";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { Beam } from "../../../src/modules/agent-fleet/model/types";
import { flush } from "../stub-host";

const require = createRequire(import.meta.url);

type Curve = "linear" | "standard" | "out" | "move" | "beam";
interface ActiveBeam extends Beam {
  readonly elapsed: number;
}
interface FrameLoop {
  readonly active: () => boolean;
  readonly addBeam: (beam: Beam) => boolean;
  readonly beams: () => readonly ActiveBeam[];
  readonly beamProgress: (id: string) => number | undefined;
  readonly beamOpacity: (id: string) => number | undefined;
  readonly start: (key: string, curve: Curve, duration: number, delay?: number) => boolean;
  readonly move: (
    key: string,
    curve: Curve,
    duration: number,
    from: number,
    to: number,
    delay?: number,
  ) => boolean;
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
  readonly BEAM_EXPIRY_MS: number;
  readonly BLOCK_MS: number;
  readonly CARD_ENTER_MS: number;
  readonly CARD_MOVE_MS: number;
  readonly CARD_STAGGER_MAX_MS: number;
  readonly CARD_STAGGER_MS: number;
  readonly CONNECTOR_MS: number;
  readonly DETAILS_CLOSE_MS: number;
  readonly DETAILS_OPEN_MS: number;
  readonly DETAILS_ROTATE_MS: number;
  readonly FIT_MS: number;
  readonly HEIGHT_MS: number;
  readonly LABEL_MS: number;
  readonly LABEL_DELAY_MS: number;
  readonly LIVE_MS: number;
  readonly MARK_STEP_SECONDS: number;
  readonly transitionEase: (progress: number, curve: Curve) => number;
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
  readonly createMarkLoop: (deps: {
    readonly after: (seconds: number, run: () => void) => number;
    readonly stop: (handle: number) => void;
    readonly fire: () => void;
    readonly visible: () => boolean;
    readonly reduced: () => boolean;
    readonly marks: () => boolean;
  }) => MarkLoop;
}

interface MarkLoop {
  readonly sync: () => void;
  readonly running: () => boolean;
  readonly dispose: () => void;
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
  readonly setNow: (value: number) => void;
  readonly runNext: () => Promise<void>;
  readonly resolveNext: (seconds: number) => Promise<void>;
  readonly runDeferred: () => void;
  readonly expirySeconds: () => number[];
  readonly runExpiries: () => void;
  readonly dispose: () => Promise<void>;
}

let current: Harness | undefined;

function harness(visible = true, reduced = false): Harness {
  const waits: Array<(seconds: number) => void> = [];
  const runs: Array<() => Promise<void>> = [];
  const defers: Array<() => void> = [];
  const promises: Array<Promise<void>> = [];
  const fire = vi.fn();
  const expiries = new Map<number, { readonly seconds: number; readonly run: () => void }>();
  let nextExpiry = 1;
  let shown = visible;
  let reduce = reduced;
  let nowMs = 0;
  const loop = motion.createFrameLoop({
    wait: () =>
      new Promise<number>((resolve) => {
        waits.push(resolve);
      }),
    now: () => nowMs,
    spawn: (run) => {
      runs.push(run);
    },
    defer: (run) => {
      defers.push(run);
    },
    fire,
    visible: () => shown,
    reduced: () => reduce,
    after: (seconds, run) => {
      const id = nextExpiry;
      nextExpiry += 1;
      expiries.set(id, { seconds, run });
      return id;
    },
    stop: (handle) => {
      expiries.delete(handle);
    },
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
    setNow: (value) => {
      nowMs = value;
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
    expirySeconds: () => [...expiries.values()].map((entry) => entry.seconds),
    runExpiries: () => {
      const due = [...expiries.values()];
      expiries.clear();
      for (const entry of due) entry.run();
    },
    dispose: async () => {
      loop.dispose();
      expiries.clear();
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
    expect(host.expirySeconds()).toEqual([]);
    await host.resolveNext(1);
    expect(host.fire).toHaveBeenCalledTimes(1);
    expect(host.loop.addBeam(OUT)).toBe(false);
    expect(host.runs).toHaveLength(0);
  });

  it("expires a transition after its real duration even when frames report little time", async () => {
    const host = harness();
    host.loop.start("block", "standard", motion.BLOCK_MS);
    host.runDeferred();
    await host.runNext();
    // A scarce frame: the host reports 5 ms of work, but 400 ms of wall time passed.
    host.setNow(400);
    await host.resolveNext(0.005);
    expect(host.loop.progress("block")).toBe(1);
    expect(host.loop.active()).toBe(false);
  });

  it("keeps card beams running while collapsed but freezes lane transitions", async () => {
    const host = harness();
    host.loop.addBeam(OUT);
    host.loop.move("fit", "out", motion.FIT_MS, 0, 10);
    host.loop.move("height", "out", motion.HEIGHT_MS, 176, 96);
    await host.runNext();

    host.loop.setLanesVisible(false);
    // A delegation marker belongs to the card list, so collapsing the lanes does not reject it.
    expect(
      host.loop.addBeam({ id: "out:ses_child:other", sessionID: "ses_child", direction: "out" }),
    ).toBe(true);
    expect(host.loop.start("block", "standard", motion.BLOCK_MS)).toBe(false);
    expect(host.loop.move("fit", "out", motion.FIT_MS, 0, 20)).toBe(false);
    await host.resolveNext(0.1);
    expect(host.loop.beams()[0]?.elapsed).toBe(100);
    expect(host.loop.progress("fit")).toBe(0);
    expect(host.loop.value("height", 96)).toBeCloseTo(
      176 - 80 * motion.transitionEase(100 / 240, "out"),
    );

    await host.resolveNext(0.14);
    expect(host.loop.value("height", 96)).toBe(96);
    // The card beams are still travelling, so the one shared loop stays armed.
    expect(host.loop.active()).toBe(true);
    expect(host.waits).toHaveLength(1);
    await host.resolveNext(0.44);
    expect(host.loop.active()).toBe(false);
    expect(host.waits).toHaveLength(0);
  });

  it("runs a card's details and row transitions while the lanes are collapsed", async () => {
    const host = harness();
    host.loop.setLanesVisible(false);
    expect(host.loop.move("details:ses_child", "out", motion.DETAILS_OPEN_MS, 0, 1)).toBe(true);
    expect(
      host.loop.move("details-rotate:ses_child", "standard", motion.DETAILS_ROTATE_MS, 0, 1),
    ).toBe(true);
    expect(host.loop.move("card:move:ses_child", "move", motion.CARD_MOVE_MS, 79, 0, 40)).toBe(
      true,
    );
    host.runDeferred();
    await host.runNext();

    await host.resolveNext(0.13);
    expect(host.loop.value("details:ses_child", 1)).toBeCloseTo(motion.transitionEase(0.5, "out"));
    // The delayed move is partway from 79 to 0, never starting from the new place.
    const cardAt130 = host.loop.value("card:move:ses_child", 0);
    expect(cardAt130).toBeGreaterThan(0);
    expect(cardAt130).toBeLessThan(79);
    expect(host.loop.active()).toBe(true);

    // The chevron's 160 ms runs out first; the move and height keep the loop armed.
    await host.resolveNext(0.02);
    expect(host.loop.value("details-rotate:ses_child", 1)).toBeCloseTo(
      motion.transitionEase(150 / 160, "standard"),
    );
    expect(host.loop.value("card:move:ses_child", 0)).toBeLessThan(cardAt130);
    await host.resolveNext(0.02);
    expect(host.loop.value("details-rotate:ses_child", 1)).toBe(1);
    // At 270 ms the height has settled but the delayed move is still just short of 0.
    await host.resolveNext(0.1);
    expect(host.loop.value("details:ses_child", 1)).toBe(1);
    expect(host.loop.value("card:move:ses_child", 0)).toBeGreaterThan(0);
    expect(host.loop.active()).toBe(true);

    await host.resolveNext(0.02);
    expect(host.loop.value("card:move:ses_child", 0)).toBe(0);
    expect(host.loop.active()).toBe(false);
    expect(motion.DETAILS_CLOSE_MS).toBe(240);
  });

  it("keeps one shared 30 Hz wake for every running mark, only while wanted", () => {
    const timers = new Map<number, { readonly seconds: number; readonly run: () => void }>();
    const fire = vi.fn();
    let next = 1;
    let shown = true;
    let reduce = false;
    let marks = false;
    const loop = motion.createMarkLoop({
      after: (seconds, run) => {
        const id = next;
        next += 1;
        timers.set(id, { seconds, run });
        return id;
      },
      stop: (handle) => {
        timers.delete(handle);
      },
      fire,
      visible: () => shown,
      reduced: () => reduce,
      marks: () => marks,
    });
    const runDue = () => {
      const due = [...timers.entries()];
      timers.clear();
      for (const [, entry] of due) entry.run();
    };

    // Nothing running, hidden or reduced: no wake at all.
    loop.sync();
    expect(timers.size).toBe(0);
    marks = true;
    shown = false;
    loop.sync();
    expect(timers.size).toBe(0);
    shown = true;
    reduce = true;
    loop.sync();
    expect(timers.size).toBe(0);

    // Wanted: one wake at about 30 steps a second, however many marks read it.
    reduce = false;
    loop.sync();
    loop.sync();
    expect(timers.size).toBe(1);
    expect([...timers.values()][0]?.seconds).toBeCloseTo(1 / 30, 10);
    expect(motion.MARK_STEP_SECONDS).toBeCloseTo(1 / 30, 10);
    expect(loop.running()).toBe(true);

    runDue();
    expect(fire).toHaveBeenCalledTimes(1);
    expect(timers.size).toBe(1);
    runDue();
    expect(fire).toHaveBeenCalledTimes(2);
    expect(timers.size).toBe(1);

    // Hiding, reduced motion, nothing running and disposal each stop the wake.
    shown = false;
    loop.sync();
    expect(timers.size).toBe(0);
    expect(loop.running()).toBe(false);
    shown = true;
    loop.sync();
    expect(timers.size).toBe(1);
    reduce = true;
    loop.sync();
    expect(timers.size).toBe(0);
    reduce = false;
    marks = false;
    loop.sync();
    expect(timers.size).toBe(0);
    marks = true;
    loop.sync();
    expect(timers.size).toBe(1);
    loop.dispose();
    expect(timers.size).toBe(0);
    loop.sync();
    expect(timers.size).toBe(0);
  });
});
