import { describe, expect, it, vi } from "vitest";

import { SAMPLE_INTERVAL_MS } from "../../../../src/modules/resource-monitor/model/lease";
import { createSampler } from "../../../../src/modules/resource-monitor/server/sampler";
import type { GroupId, ResourceSample } from "../../../../src/modules/resource-monitor/model/types";
import { processRow, rawSnapshot } from "../fixtures";

function harness() {
  let now = 1_000_000;
  let run: (() => void) | undefined;
  let scheduled = 0;
  let cost = 0;
  const emit = vi.fn<(sample: ResourceSample) => void>();
  const sampler = createSampler({
    collect: () => {
      now += cost;
      return rawSnapshot([processRow({ pid: 1 })], {}, now);
    },
    attribute: () => ({
      groups: new Map<string, GroupId>([["1:1700000000000", "opencode"]]),
      names: new Map(),
      remote: [],
    }),
    cores: () => 8,
    schedule: (tick) => {
      run = tick;
      scheduled += 1;
      return () => {
        run = undefined;
      };
    },
    emit,
    log: vi.fn(),
  });
  return {
    sampler,
    emit,
    scheduled: () => scheduled,
    tick: () => run?.(),
    slowCollects: (ms: number) => {
      cost = ms;
    },
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("sampler", () => {
  it("starts on the first subscribe and only then", () => {
    const h = harness();
    expect(h.scheduled()).toBe(0);
    h.sampler.subscribe("gui");
    expect(h.scheduled()).toBe(1);
    h.sampler.subscribe("tui");
    expect(h.scheduled()).toBe(1);
    expect(h.sampler.clients()).toBe(2);
  });

  it("emits one sample per tick and clears the window on the last unsubscribe", () => {
    const h = harness();
    h.sampler.subscribe("gui");
    h.advance(SAMPLE_INTERVAL_MS);
    h.tick();
    expect(h.emit).toHaveBeenCalledTimes(1);
    expect(h.sampler.current()).toHaveLength(1);
    h.sampler.unsubscribe("gui");
    expect(h.sampler.current()).toEqual([]);
    expect(h.sampler.latest()).toBeUndefined();
  });

  it("drops a silent client after three unanswered samples and stops the timer", () => {
    const h = harness();
    h.sampler.subscribe("gui");
    for (let index = 0; index < 3; index += 1) {
      h.advance(SAMPLE_INTERVAL_MS);
      h.tick();
    }
    expect(h.sampler.clients()).toBe(1);
    h.advance(SAMPLE_INTERVAL_MS);
    h.tick();
    expect(h.sampler.clients()).toBe(0);
    expect(h.emit).toHaveBeenCalledTimes(3);
    h.tick();
    expect(h.emit).toHaveBeenCalledTimes(3);
  });

  // A stall (a blocked loop, a slow collect, a suspended machine) emits nothing, so it may not
  // count against a client that is still there.
  it("keeps the client and its history across slow collects and clock gaps", () => {
    const h = harness();
    h.sampler.subscribe("gui");
    h.slowCollects(2_500);
    for (const gap of [SAMPLE_INTERVAL_MS, 60_000, 60_000]) {
      h.advance(gap);
      h.tick();
      h.sampler.ack("gui");
    }
    h.advance(60_000);
    h.tick();
    expect(h.sampler.clients()).toBe(1);
    expect(h.sampler.current()).toHaveLength(4);
  });

  it.each(["ack", "subscribe"] as const)("counts again from zero after %s", (renewal) => {
    const h = harness();
    h.sampler.subscribe("gui");
    for (let index = 0; index < 8; index += 1) {
      h.tick();
      if (index % 3 === 2) h.sampler[renewal]("gui");
    }
    expect(h.sampler.clients()).toBe(1);
    expect(h.emit).toHaveBeenCalledTimes(8);
  });

  it("stops sampling and logs once when a tick throws", () => {
    let now = 1_000_000;
    let run: (() => void) | undefined;
    let collected = 0;
    const emit = vi.fn<(sample: ResourceSample) => void>();
    const log = vi.fn();
    const sampler = createSampler({
      collect: () => {
        collected += 1;
        if (collected > 1) throw new Error("os down");
        return rawSnapshot([processRow({ pid: 1 })], {}, now);
      },
      attribute: () => ({ groups: new Map(), names: new Map(), remote: [] }),
      cores: () => 8,
      emit,
      schedule: (tick) => {
        run = tick;
        return () => {
          run = undefined;
        };
      },
      log,
    });
    sampler.subscribe("gui");
    now += SAMPLE_INTERVAL_MS;
    expect(() => run?.()).not.toThrow();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]?.[0]).toBe("sampling stopped");
    expect(run).toBeUndefined();
    expect(sampler.clients()).toBe(0);
    expect(emit).not.toHaveBeenCalled();
  });

  it("measures the first tick over the snapshot interval, not the arm time", () => {
    let now = 1_000_000;
    let run: (() => void) | undefined;
    let cpu = 0;
    const emit = vi.fn<(sample: ResourceSample) => void>();
    const sampler = createSampler({
      collect: () => {
        cpu += 2;
        return rawSnapshot([processRow({ pid: 1, cpuTime: cpu })], {}, now);
      },
      attribute: () => ({
        groups: new Map<string, GroupId>([["1:1700000000000", "opencode"]]),
        names: new Map(),
        remote: [],
      }),
      cores: () => 8,
      emit,
      schedule: (tick) => {
        run = tick;
        return () => {
          run = undefined;
        };
      },
      log: vi.fn(),
    });
    const baseline = rawSnapshot([processRow({ pid: 1, cpuTime: 0 })], {}, 1_000_000);
    now = 1_000_500;
    sampler.subscribe("gui", baseline);
    now = 1_001_500;
    run?.();
    const opencode = emit.mock.calls[0]?.[0].groups.find((group) => group.id === "opencode");
    expect(opencode?.cpuPct).toBeCloseTo((2 / 1.5 / 8) * 100, 4);
  });

  it("keeps a client that acks each sample", () => {
    const h = harness();
    h.sampler.subscribe("gui");
    for (let index = 0; index < 5; index += 1) {
      h.advance(SAMPLE_INTERVAL_MS);
      h.tick();
      h.sampler.ack("gui");
    }
    expect(h.sampler.clients()).toBe(1);
    expect(h.emit).toHaveBeenCalledTimes(5);
  });

  it("keeps one minute of samples at the one-second cadence", () => {
    const h = harness();
    h.sampler.subscribe("gui");
    for (let index = 0; index < 61; index += 1) {
      h.advance(SAMPLE_INTERVAL_MS);
      h.tick();
      h.sampler.ack("gui");
    }
    const history = h.sampler.current();
    expect(history).toHaveLength(60);
    expect(history[0]?.time).toBe(1_002_000);
    expect(history[59]?.time).toBe(1_061_000);
  });

  it("keeps per-process rows on the latest sample, never in the 60 s window", () => {
    const h = harness();
    h.sampler.subscribe("gui");
    h.advance(SAMPLE_INTERVAL_MS);
    h.tick();
    expect(h.sampler.latest()?.rows).toHaveLength(1);
    expect(h.sampler.current()[0]?.rows).toBeUndefined();
  });

  it("stops on dispose and ignores a subscribe that arrives later", () => {
    const h = harness();
    h.sampler.subscribe("gui");
    expect(h.scheduled()).toBe(1);
    h.sampler.dispose();
    expect(h.sampler.clients()).toBe(0);
    expect(h.sampler.current()).toEqual([]);
    h.sampler.subscribe("tui");
    expect(h.scheduled()).toBe(1);
    expect(h.sampler.clients()).toBe(0);
    h.advance(SAMPLE_INTERVAL_MS);
    h.tick();
    expect(h.emit).not.toHaveBeenCalled();
  });
});
