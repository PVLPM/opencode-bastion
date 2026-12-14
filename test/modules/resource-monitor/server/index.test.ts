import { describe, expect, it, vi } from "vitest";

import type { Collector } from "../../../../src/modules/resource-monitor/collect/types";
import type { ResourceSample } from "../../../../src/modules/resource-monitor/model/types";
import {
  createResourceMonitor,
  createResourceMonitorServer,
  type ResourceMonitorServer,
} from "../../../../src/modules/resource-monitor/server";
import type { ServerIdentity } from "../../../../src/modules/resource-monitor/server/environment";
import { createModuleHost } from "../../../../src/shared/module";
import { processRow, rawSnapshot } from "../fixtures";

const identity: ServerIdentity = { pid: 100, ppid: 50, client: undefined };

const collector: Collector = {
  cores: 8,
  snapshot: () => rawSnapshot([processRow({ pid: 1 })]),
};

const config = { mcp: [], endpoints: [], plugins: [] };

/** Mounts one server's module the way the host does, with its own captured tick. */
function mountServer(server: ResourceMonitorServer, emit: (sample: ResourceSample) => void) {
  let tick: (() => void) | undefined;
  const host = createModuleHost(
    [server.module],
    {
      collector: () => collector,
      listeners: () => new Map(),
      mcp: async () => ({ data: [] }),
      identity,
      emit,
      log: vi.fn(),
      now: () => 1_000,
      schedule: (run: () => void) => {
        tick = run;
        return () => {
          tick = undefined;
        };
      },
    },
    vi.fn(),
  );
  host.apply({ agentFleet: false, resourceMonitor: true });
  return { host, tick: () => tick?.() };
}

describe("resource monitor server", () => {
  it("logs a failing environment read and still starts sampling", async () => {
    const log = vi.fn();
    const schedule = vi.fn<(tick: () => void, everyMs: number) => () => void>(() => () => {});
    const monitor = createResourceMonitor({
      collector: () => collector,
      listeners: () => new Map(),
      mcp: async () => {
        throw new Error("down");
      },
      identity,
      emit: vi.fn<(sample: ResourceSample) => void>(),
      log,
      now: () => 1_000,
      schedule,
    });
    try {
      const answer = await monitor.subscribe("gui", { mcp: [], endpoints: [], plugins: [] });
      expect(answer).toEqual({ history: [] });
      expect(log).toHaveBeenCalledTimes(1);
      expect(schedule).toHaveBeenCalledTimes(1);
    } finally {
      monitor.dispose();
    }
  });

  it("rejects once when the collector fails at subscribe, with no environment log", async () => {
    const log = vi.fn();
    let calls = 0;
    const failing: Collector = {
      cores: 8,
      snapshot: () => {
        calls += 1;
        throw new Error("os down");
      },
    };
    const monitor = createResourceMonitor({
      collector: () => failing,
      listeners: () => new Map(),
      mcp: async () => ({ data: [] }),
      identity,
      emit: vi.fn<(sample: ResourceSample) => void>(),
      log,
      now: () => 1_000,
      schedule: () => () => {},
    });
    try {
      await expect(
        monitor.subscribe("gui", { mcp: [], endpoints: [], plugins: [] }),
      ).rejects.toThrow("os down");
      expect(calls).toBe(1);
      expect(log).not.toHaveBeenCalled();
    } finally {
      monitor.dispose();
    }
  });

  it("samples while the environment read is still pending", async () => {
    const emit = vi.fn<(sample: ResourceSample) => void>();
    let release: (() => void) | undefined;
    let tick: (() => void) | undefined;
    const monitor = createResourceMonitor({
      collector: () => collector,
      listeners: () => new Map(),
      mcp: () =>
        new Promise((resolve) => {
          release = () => resolve({ data: [] });
        }),
      identity,
      emit,
      log: vi.fn(),
      now: () => 1_000,
      schedule: (run: () => void) => {
        tick = run;
        return () => {};
      },
    });
    try {
      const pending = monitor.subscribe("gui", config);
      expect(tick).toBeDefined();
      tick?.();
      expect(emit).toHaveBeenCalledTimes(1);
      release?.();
      await pending;
    } finally {
      monitor.dispose();
    }
  });

  it("gives each setup its own monitor and emit stream", async () => {
    const first = createResourceMonitorServer();
    const second = createResourceMonitorServer();
    const firstEmit = vi.fn<(sample: ResourceSample) => void>();
    const secondEmit = vi.fn<(sample: ResourceSample) => void>();
    const a = mountServer(first, firstEmit);
    const b = mountServer(second, secondEmit);
    try {
      expect(first.current()).toBeDefined();
      expect(first.current()).not.toBe(second.current());
      await first.current()?.subscribe("gui", config);
      await second.current()?.subscribe("gui", config);
      a.tick();
      expect(firstEmit).toHaveBeenCalledTimes(1);
      expect(secondEmit).not.toHaveBeenCalled();
      b.tick();
      expect(secondEmit).toHaveBeenCalledTimes(1);
    } finally {
      a.host.dispose();
      b.host.dispose();
    }
  });

  it("unmounts only its own monitor when the host disables the module", async () => {
    const first = createResourceMonitorServer();
    const second = createResourceMonitorServer();
    const secondEmit = vi.fn<(sample: ResourceSample) => void>();
    const a = mountServer(first, vi.fn());
    const b = mountServer(second, secondEmit);
    try {
      await second.current()?.subscribe("gui", config);
      a.host.apply({ agentFleet: false, resourceMonitor: false });
      expect(first.current()).toBeUndefined();
      expect(second.current()).toBeDefined();
      b.tick();
      expect(secondEmit).toHaveBeenCalledTimes(1);
    } finally {
      a.host.dispose();
      b.host.dispose();
    }
  });
});
