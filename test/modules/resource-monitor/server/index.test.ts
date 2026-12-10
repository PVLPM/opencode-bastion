import { describe, expect, it, vi } from "vitest";

import type { Collector } from "../../../../src/modules/resource-monitor/collect/types";
import type { ResourceSample } from "../../../../src/modules/resource-monitor/model/types";
import {
  createResourceMonitor,
  currentResourceMonitor,
  resourceMonitorServer,
} from "../../../../src/modules/resource-monitor/server";
import type { ServerIdentity } from "../../../../src/modules/resource-monitor/server/environment";
import { createModuleHost } from "../../../../src/shared/module";
import { processRow, rawSnapshot } from "../fixtures";

const identity: ServerIdentity = { pid: 100, ppid: 50, client: undefined };

const collector: Collector = {
  cores: 8,
  snapshot: () => rawSnapshot([processRow({ pid: 1 })]),
};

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

  it("mounts through the module host and unmounts on disable", () => {
    const host = createModuleHost(
      [resourceMonitorServer],
      {
        collector: () => collector,
        listeners: () => new Map(),
        mcp: async () => ({ data: [] }),
        identity,
        emit: vi.fn<(sample: ResourceSample) => void>(),
        log: vi.fn(),
      },
      vi.fn(),
    );
    try {
      host.apply({ agentFleet: false, resourceMonitor: true });
      expect(currentResourceMonitor()).toBeDefined();
      host.apply({ agentFleet: false, resourceMonitor: false });
      expect(currentResourceMonitor()).toBeUndefined();
    } finally {
      host.dispose();
    }
  });
});
