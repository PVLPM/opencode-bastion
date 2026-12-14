import { createRoot } from "solid-js";
import { describe, expect, it, vi } from "vitest";

import {
  createResourceClient,
  type ResourceClient,
} from "../../../src/modules/resource-monitor/client";
import type { StoredValue } from "../../../src/shared/settings";
import { emptySample } from "./fixtures";
import { fakeRpc, type FakeRpc } from "./fake-rpc";

interface Mounted {
  readonly client: ResourceClient;
  dispose(): void;
}

function mount(
  fake: FakeRpc,
  options: {
    readonly log?: (message: string, cause: unknown) => void;
    readonly config?: () => Promise<StoredValue | undefined>;
    readonly scheduleOnce?: (run: () => void, ms: number) => () => void;
  } = {},
): Mounted {
  return createRoot((stop) => {
    const client = createResourceClient({
      client: "gui",
      rpc: () => fake.rpc,
      config: options.config ?? (async () => undefined),
      log: options.log ?? vi.fn(),
      scheduleOnce: options.scheduleOnce ?? (() => () => {}),
    });
    return {
      client,
      dispose() {
        client.dispose();
        stop();
      },
    };
  });
}

describe("createResourceClient", () => {
  it("subscribes on mount and backfills the history and the latest sample", async () => {
    const fake = fakeRpc();
    fake.answer([emptySample(1)]);
    const mounted = mount(fake);
    try {
      await vi.waitFor(() => expect(fake.calls.subscribe).toBe(1));
      await vi.waitFor(() => expect(mounted.client.history()).toHaveLength(1));
      expect(mounted.client.sample()?.time).toBe(1);
      expect(mounted.client.connected()).toBe(true);
    } finally {
      mounted.dispose();
    }
  });

  it("sends only the attribution subset of the host config", async () => {
    const fake = fakeRpc();
    const mounted = mount(fake, {
      config: async () => [
        {
          info: {
            plugins: [{ package: "hindsight", options: { url: "http://localhost:9078/" } }],
          },
        },
      ],
    });
    try {
      await vi.waitFor(() => expect(fake.calls.subscribe).toBe(1));
      expect(fake.inputs[0]).toEqual({
        client: "gui",
        config: { mcp: [], endpoints: [{ name: "hindsight", port: 9078 }], plugins: ["hindsight"] },
      });
    } finally {
      mounted.dispose();
    }
  });

  it("sends config URLs as their scheme and host only", async () => {
    const fake = fakeRpc();
    const mounted = mount(fake, {
      config: async () => [
        {
          info: {
            mcp: {
              servers: {
                docs: { type: "remote", url: "https://mcp.example.com/sse?token=secret" },
              },
            },
            plugins: [{ package: "hindsight", options: { url: "http://localhost:9078/" } }],
          },
        },
      ],
    });
    try {
      await vi.waitFor(() => expect(fake.calls.subscribe).toBe(1));
      expect(fake.inputs[0]).toEqual({
        client: "gui",
        config: {
          mcp: [{ name: "docs", url: "https://mcp.example.com" }],
          endpoints: [{ name: "hindsight", port: 9078 }],
          plugins: ["hindsight"],
        },
      });
    } finally {
      mounted.dispose();
    }
  });

  it("re-subscribes after the lease even when no sample arrives", async () => {
    const fake = fakeRpc();
    let fire: (() => void) | undefined;
    const mounted = mount(fake, {
      scheduleOnce: (run) => {
        fire = run;
        return () => {
          fire = undefined;
        };
      },
    });
    try {
      await vi.waitFor(() => expect(fake.calls.subscribe).toBe(1));
      await vi.waitFor(() => expect(fire).toBeDefined());
      fire?.();
      await vi.waitFor(() => expect(fake.calls.subscribe).toBe(2));
    } finally {
      mounted.dispose();
    }
  });

  it("acks every sample and appends it to the window", async () => {
    const fake = fakeRpc();
    const mounted = mount(fake);
    try {
      await vi.waitFor(() => expect(fake.calls.subscribe).toBe(1));
      fake.emit(emptySample(2));
      await vi.waitFor(() => expect(fake.calls.ack).toBe(1));
      expect(mounted.client.sample()?.time).toBe(2);
      expect(mounted.client.history()).toHaveLength(1);
    } finally {
      mounted.dispose();
    }
  });

  it("re-subscribes when the watchdog fires and keeps the stream stale if it fails", async () => {
    const fake = fakeRpc();
    let fire: (() => void) | undefined;
    const log = vi.fn();
    const mounted = mount(fake, {
      log,
      scheduleOnce: (run) => {
        fire = run;
        return () => {
          fire = undefined;
        };
      },
    });
    try {
      await vi.waitFor(() => expect(fake.calls.subscribe).toBe(1));
      fake.emit(emptySample(1));
      await vi.waitFor(() => expect(fire).toBeDefined());
      fake.failSubscribe();
      fire?.();
      await vi.waitFor(() => expect(fake.calls.subscribe).toBe(2));
      await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(1));
      expect(mounted.client.connected()).toBe(false);
      expect(fake.calls.unsubscribe).toBe(1);
    } finally {
      mounted.dispose();
    }
  });

  it("retries a rejected subscribe once the lease expires", async () => {
    const fake = fakeRpc();
    fake.failSubscribe();
    let fire: (() => void) | undefined;
    const mounted = mount(fake, {
      scheduleOnce: (run) => {
        fire = run;
        return () => {
          fire = undefined;
        };
      },
    });
    try {
      await vi.waitFor(() => expect(fake.calls.subscribe).toBe(1));
      await vi.waitFor(() => expect(fire).toBeDefined());
      fire?.();
      await vi.waitFor(() => expect(fake.calls.subscribe).toBe(2));
    } finally {
      mounted.dispose();
    }
  });

  it("retries while the host config read is still pending", async () => {
    const fake = fakeRpc();
    let fire: (() => void) | undefined;
    const mounted = mount(fake, {
      config: () => new Promise<StoredValue | undefined>(() => {}),
      scheduleOnce: (run) => {
        fire = run;
        return () => {
          fire = undefined;
        };
      },
    });
    try {
      await vi.waitFor(() => expect(fire).toBeDefined());
      fire?.();
      await vi.waitFor(() => expect(fake.calls.unsubscribe).toBe(1));
    } finally {
      mounted.dispose();
    }
  });

  it("unsubscribes on dispose", async () => {
    const fake = fakeRpc();
    const mounted = mount(fake);
    await vi.waitFor(() => expect(fake.calls.subscribe).toBe(1));
    mounted.dispose();
    await vi.waitFor(() => expect(fake.calls.unsubscribe).toBe(1));
  });
});
