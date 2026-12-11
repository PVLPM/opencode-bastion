import { createSignal } from "solid-js";
import { describe, expect, it, vi } from "vitest";

import type { Settings } from "../../src/shared/settings";
import { DEFAULT_SETTINGS } from "../../src/shared/settings";
import { watchSettings, type SettingsRpc } from "../../src/shared/settings-client";

interface FakeRpc {
  readonly rpc: SettingsRpc;
  changed(settings: Settings): void;
}

function fakeRpc(get: () => Promise<Settings>): FakeRpc {
  const handlers = new Set<(event: { data: Settings }) => void>();
  const rpc = {
    "settings.get": get,
    "settings.set": () => Promise.resolve(DEFAULT_SETTINGS),
    events: {
      subscribe: () => {
        throw new Error("unused");
      },
      on: (name: string, handler: (event: { data: Settings }) => void) => {
        if (name !== "settings.changed") return () => {};
        handlers.add(handler);
        return () => {
          handlers.delete(handler);
        };
      },
    },
  } as unknown as SettingsRpc;

  return {
    rpc,
    changed(settings) {
      for (const handler of handlers) handler({ data: settings });
    },
  };
}

describe("watchSettings", () => {
  it("delivers the stored settings then each change", async () => {
    const fake = fakeRpc(() => Promise.resolve({ agentFleet: false, resourceMonitor: true }));
    const onSettings = vi.fn<(settings: Settings) => void>();
    const stop = watchSettings(() => fake.rpc, onSettings, vi.fn());

    await vi.waitFor(() => {
      expect(onSettings).toHaveBeenCalledTimes(1);
    });
    expect(onSettings).toHaveBeenLastCalledWith({ agentFleet: false, resourceMonitor: true });

    fake.changed({ agentFleet: true, resourceMonitor: false });

    expect(onSettings).toHaveBeenLastCalledWith({ agentFleet: true, resourceMonitor: false });
    stop();
  });

  it("mounts nothing before the first successful answer", async () => {
    const fake = fakeRpc(() => Promise.reject(new Error("down")));
    const onSettings = vi.fn<(settings: Settings) => void>();
    const log = vi.fn<(message: string, cause: unknown) => void>();
    const stop = watchSettings(() => fake.rpc, onSettings, log);

    await vi.waitFor(() => {
      expect(log).toHaveBeenCalledTimes(1);
    });

    expect(onSettings).not.toHaveBeenCalled();
    stop();
  });

  it("an event before any get answer counts as the first answer", async () => {
    const fake = fakeRpc(() => Promise.reject(new Error("down")));
    const onSettings = vi.fn<(settings: Settings) => void>();
    const log = vi.fn<(message: string, cause: unknown) => void>();
    const stop = watchSettings(() => fake.rpc, onSettings, log);

    await Promise.resolve();
    fake.changed({ agentFleet: false, resourceMonitor: true });

    expect(onSettings).toHaveBeenCalledTimes(1);
    expect(onSettings).toHaveBeenLastCalledWith({ agentFleet: false, resourceMonitor: true });
    expect(log).toHaveBeenCalledTimes(1);
    stop();
  });

  it("a late get answer does not overwrite a newer event", async () => {
    let resolveGet: (settings: Settings) => void = () => {};
    const answer = new Promise<Settings>((resolve) => {
      resolveGet = resolve;
    });
    const fake = fakeRpc(() => answer);
    const onSettings = vi.fn<(settings: Settings) => void>();
    const stop = watchSettings(() => fake.rpc, onSettings, vi.fn());

    await Promise.resolve();
    fake.changed({ agentFleet: true, resourceMonitor: false });
    expect(onSettings).toHaveBeenLastCalledWith({ agentFleet: true, resourceMonitor: false });

    resolveGet({ agentFleet: false, resourceMonitor: true });
    await answer;
    await Promise.resolve();

    expect(onSettings).toHaveBeenCalledTimes(1);
    expect(onSettings).toHaveBeenLastCalledWith({ agentFleet: true, resourceMonitor: false });
    stop();
  });

  it("retries with a new client after a failure", async () => {
    const first = fakeRpc(() => Promise.reject(new Error("down")));
    const second = fakeRpc(() => Promise.resolve({ agentFleet: false, resourceMonitor: true }));
    const [rpc, setRpc] = createSignal<SettingsRpc>(first.rpc);
    const onSettings = vi.fn<(settings: Settings) => void>();
    const log = vi.fn<(message: string, cause: unknown) => void>();
    const stop = watchSettings(rpc, onSettings, log);

    await vi.waitFor(() => {
      expect(log).toHaveBeenCalledTimes(1);
    });
    expect(onSettings).not.toHaveBeenCalled();

    setRpc(second.rpc);

    await vi.waitFor(() => {
      expect(onSettings).toHaveBeenCalledTimes(1);
    });
    expect(onSettings).toHaveBeenLastCalledWith({ agentFleet: false, resourceMonitor: true });
    stop();
  });

  it("cleanup unsubscribes", async () => {
    const fake = fakeRpc(() => Promise.resolve(DEFAULT_SETTINGS));
    const onSettings = vi.fn<(settings: Settings) => void>();
    const stop = watchSettings(() => fake.rpc, onSettings, vi.fn());

    await vi.waitFor(() => {
      expect(onSettings).toHaveBeenCalledTimes(1);
    });

    stop();
    fake.changed({ agentFleet: false, resourceMonitor: false });

    expect(onSettings).toHaveBeenCalledTimes(1);
  });
});
