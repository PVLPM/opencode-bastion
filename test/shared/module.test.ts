import { describe, expect, it, vi } from "vitest";

import {
  createModuleHost,
  withdrawAll,
  type Cleanup,
  type Module,
  type ModuleId,
} from "../../src/shared/module";

interface Ctx {
  readonly marker: string;
}

const ctx: Ctx = { marker: "ctx" };

function moduleOf(id: ModuleId, setup: (ctx: Ctx) => Cleanup | void): Module<Ctx> {
  return { id, setup };
}

describe("createModuleHost", () => {
  it("mounts only enabled modules", () => {
    const fleet = vi.fn();
    const monitor = vi.fn();
    const host = createModuleHost(
      [moduleOf("agentFleet", fleet), moduleOf("resourceMonitor", monitor)],
      ctx,
      vi.fn(),
    );

    host.apply({ agentFleet: true, resourceMonitor: false });

    expect(fleet).toHaveBeenCalledTimes(1);
    expect(monitor).not.toHaveBeenCalled();
  });

  it("a throwing setup does not stop the other module", () => {
    const log = vi.fn();
    const monitor = vi.fn();
    const host = createModuleHost(
      [
        moduleOf("agentFleet", () => {
          throw new Error("boom");
        }),
        moduleOf("resourceMonitor", monitor),
      ],
      ctx,
      log,
    );

    host.apply({ agentFleet: true, resourceMonitor: true });

    expect(monitor).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]?.[0]).toContain("agentFleet");
  });

  it("a module whose setup threw is retried by a later apply", () => {
    let attempts = 0;
    const host = createModuleHost(
      [
        moduleOf("agentFleet", () => {
          attempts += 1;
          if (attempts === 1) throw new Error("boom");
        }),
      ],
      ctx,
      vi.fn(),
    );

    host.apply({ agentFleet: true, resourceMonitor: false });
    host.apply({ agentFleet: true, resourceMonitor: false });

    expect(attempts).toBe(2);
  });

  it("disabling runs cleanup once and re-enabling mounts again", () => {
    let cleanups = 0;
    const setup = vi.fn(() => () => {
      cleanups += 1;
    });
    const host = createModuleHost([moduleOf("agentFleet", setup)], ctx, vi.fn());

    host.apply({ agentFleet: true, resourceMonitor: false });
    host.apply({ agentFleet: false, resourceMonitor: false });
    host.apply({ agentFleet: false, resourceMonitor: false });

    expect(cleanups).toBe(1);

    host.apply({ agentFleet: true, resourceMonitor: false });
    host.apply({ agentFleet: true, resourceMonitor: false });

    expect(setup).toHaveBeenCalledTimes(2);
  });

  it("a throwing cleanup does not stop the others", () => {
    const log = vi.fn();
    const monitorCleanup = vi.fn();
    const host = createModuleHost(
      [
        moduleOf("agentFleet", () => () => {
          throw new Error("boom");
        }),
        moduleOf("resourceMonitor", () => monitorCleanup),
      ],
      ctx,
      log,
    );

    host.apply({ agentFleet: true, resourceMonitor: true });
    host.dispose();

    expect(monitorCleanup).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]?.[0]).toContain("agentFleet");
  });

  it("a rejected cleanup is logged and does not stop the others", async () => {
    const log = vi.fn();
    const monitorCleanup = vi.fn();
    const host = createModuleHost(
      [
        moduleOf("agentFleet", () => () => Promise.reject(new Error("boom"))),
        moduleOf("resourceMonitor", () => monitorCleanup),
      ],
      ctx,
      log,
    );

    host.apply({ agentFleet: true, resourceMonitor: true });
    host.dispose();

    expect(monitorCleanup).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => {
      expect(log).toHaveBeenCalledTimes(1);
    });
    expect(log.mock.calls[0]?.[0]).toContain("agentFleet");
  });

  it("dispose runs every mounted cleanup and later apply is ignored", () => {
    const fleetCleanup = vi.fn();
    const monitorCleanup = vi.fn();
    const fleetSetup = vi.fn(() => fleetCleanup);
    const host = createModuleHost(
      [moduleOf("agentFleet", fleetSetup), moduleOf("resourceMonitor", () => monitorCleanup)],
      ctx,
      vi.fn(),
    );

    host.apply({ agentFleet: true, resourceMonitor: true });
    host.dispose();

    expect(fleetCleanup).toHaveBeenCalledTimes(1);
    expect(monitorCleanup).toHaveBeenCalledTimes(1);

    host.apply({ agentFleet: true, resourceMonitor: true });

    expect(fleetSetup).toHaveBeenCalledTimes(1);
    expect(fleetCleanup).toHaveBeenCalledTimes(1);
    expect(monitorCleanup).toHaveBeenCalledTimes(1);
  });
});

describe("withdrawAll", () => {
  it("runs every cleanup, then disposes, even when one throws", async () => {
    const order: string[] = [];
    const withdrawal = withdrawAll(
      [
        () => {
          order.push("first");
        },
        () => {
          order.push("broken");
          throw new Error("boom");
        },
        () => {
          order.push("last");
          return Promise.resolve();
        },
      ],
      () => order.push("dispose"),
    );

    await expect(withdrawal).rejects.toThrow("boom");
    expect(order).toStrictEqual(["first", "broken", "last", "dispose"]);
  });

  it("waits for asynchronous cleanups before settling", async () => {
    const order: string[] = [];
    await withdrawAll(
      [
        () =>
          Promise.resolve().then(() => {
            order.push("cleanup");
          }),
      ],
      () => order.push("dispose"),
    );
    expect(order).toStrictEqual(["dispose", "cleanup"]);
  });
});
