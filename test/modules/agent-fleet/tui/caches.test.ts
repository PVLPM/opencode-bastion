import { createRoot } from "solid-js";
import { describe, expect, it, vi } from "vitest";

import { createTuiFleetCaches } from "../../../../src/modules/agent-fleet/tui/caches";
import { createTuiFleetSource } from "../../../../src/modules/agent-fleet/tui/source";
import { createFakeHost } from "../data/fake-host";
import {
  makeAssistant,
  makeModel,
  makeProvider,
  makeSession,
  makeTokens,
  makeUser,
} from "../fixtures";

const settle = async (): Promise<void> => {
  for (let tick = 0; tick < 5; tick += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
};

describe("createTuiFleetCaches", () => {
  it("reuses the diff and the price catalog across panel mounts", async () => {
    const tokens = makeTokens({ input: 1_000_000 });
    const fake = createFakeHost({
      routed: "ses-root",
      sessions: [
        {
          info: makeSession({ id: "ses-root", agent: "orchestrator", cost: 0, tokens }),
          messages: [makeUser(10), makeAssistant({ created: 20, completed: 30, tokens, cost: 0 })],
        },
      ],
      models: [makeModel({ cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }] })],
      providers: [makeProvider()],
      prices: () =>
        Promise.resolve({ anthropic: { models: { claude: { cost: { input: 10, output: 0 } } } } }),
      diff: () =>
        Promise.resolve([
          { file: "src/a.ts", patch: "", additions: 2, deletions: 0, status: "modified" },
        ]),
    });
    const shared = createRoot((dispose) => ({
      caches: createTuiFleetCaches(
        {
          session: { diff: (input) => fake.client.session.diff(input) },
          message: { list: async () => ({ data: [], cursor: {} }) },
        },
        () => fake.host.fetchPrices(),
        () => undefined,
      ),
      dispose,
    }));
    const mountSource = () =>
      createRoot((dispose) => ({
        ...createTuiFleetSource(fake.data, () => "ses-root", {
          lineRefresh: shared.caches.lineRefresh,
          firstUser: shared.caches.firstUser,
          usageHistory: shared.caches.usageHistory,
          fetchPrices: shared.caches.fetchPrices,
          log: () => undefined,
        }),
        dispose,
      }));

    const first = mountSource();
    await vi.waitFor(() =>
      expect(first.fleet()?.root.lines).toStrictEqual({
        added: 2,
        removed: 0,
        files: 1,
        truncated: false,
      }),
    );
    expect(fake.calls.priceFetches()).toBe(1);
    first.dispose();

    const second = mountSource();
    try {
      await settle();
      expect(second.fleet()?.root.lines).toStrictEqual({
        added: 2,
        removed: 0,
        files: 1,
        truncated: false,
      });
      expect(second.fleet()?.root.cost).toStrictEqual({ usd: 10, estimated: true });
      expect(fake.calls.diffRanges).toHaveLength(1);
      expect(fake.calls.priceFetches()).toBe(1);
    } finally {
      second.dispose();
      shared.dispose();
    }
  });
});
