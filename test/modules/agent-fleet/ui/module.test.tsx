import { createSignal } from "solid-js";
import { describe, expect, it, vi } from "vitest";

import type { FleetGuiContext } from "../../../../src/modules/agent-fleet/gui";
import { agentFleetGui } from "../../../../src/modules/agent-fleet/gui";

interface Recording {
  readonly ctx: FleetGuiContext;
  readonly add: ReturnType<typeof vi.fn>;
  readonly disposers: (() => void)[];
}

function recordingContext(failAt?: number, current: () => undefined = () => undefined): Recording {
  const disposers: (() => void)[] = [];
  let calls = 0;
  const add = vi.fn(() => {
    calls += 1;
    if (calls === failAt) throw new Error("boom");
    const dispose = vi.fn();
    disposers.push(dispose);
    return dispose;
  });
  const ctx = {
    add,
    id: "opencode-bastion",
    layout: {},
    sessions: { current },
    tabs: {},
    ui: {},
  } as unknown as FleetGuiContext;
  return { ctx, add, disposers };
}

describe("agentFleetGui", () => {
  it("cleanup withdraws every contribution", () => {
    const recording = recordingContext();

    const cleanup = agentFleetGui.setup(recording.ctx);

    expect(recording.add).toHaveBeenCalledTimes(5);
    expect(recording.disposers).toHaveLength(5);

    cleanup?.();

    for (const dispose of recording.disposers) {
      expect(dispose).toHaveBeenCalledTimes(1);
    }
  });

  it("setup again after cleanup registers exactly 5 more", () => {
    const recording = recordingContext();

    agentFleetGui.setup(recording.ctx)?.();
    agentFleetGui.setup(recording.ctx)?.();

    expect(recording.add).toHaveBeenCalledTimes(10);
    expect(recording.disposers).toHaveLength(10);
  });

  it("cleanup disposes the Solid root", async () => {
    const [tick, setTick] = createSignal(0);
    const current = vi.fn(() => {
      tick();
      return undefined;
    });
    const recording = recordingContext(undefined, current);

    const cleanup = agentFleetGui.setup(recording.ctx);

    expect(current).toHaveBeenCalled();
    const reads = current.mock.calls.length;

    cleanup?.();
    setTick(1);
    await Promise.resolve();

    expect(current).toHaveBeenCalledTimes(reads);
  });

  it("a registration that throws partway leaves nothing registered", () => {
    const recording = recordingContext(3);

    expect(() => agentFleetGui.setup(recording.ctx)).toThrow("boom");

    expect(recording.add).toHaveBeenCalledTimes(3);
    expect(recording.disposers).toHaveLength(2);
    for (const dispose of recording.disposers) {
      expect(dispose).toHaveBeenCalledTimes(1);
    }
  });
});
