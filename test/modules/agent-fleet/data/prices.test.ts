import { describe, expect, it } from "vitest";

import { createPriceCache } from "../../../../src/modules/agent-fleet/data/prices";

/** A models.dev body, reduced to what pricing reads. */
const BODY = {
  openai: {
    id: "openai",
    models: { "gpt-5": { cost: { input: 1.25, output: 10, cache_read: 0.125 } } },
  },
  anthropic: { id: "anthropic", models: { "claude-4": { cost: { input: 3, output: 15 } } } },
  "google-vertex": { id: "google-vertex", models: {} },
};

interface Answer {
  readonly status: number;
  readonly body: unknown;
}

const OK: Answer = { status: 200, body: BODY };

/** The network, answered in order: one entry per request the cache makes. */
function fakeFetch(answers: readonly Answer[]) {
  let calls = 0;
  const request: typeof fetch = async () => {
    const answer = answers[calls];
    calls += 1;
    if (answer === undefined)
      throw new Error("prices: the network was asked more often than planned");
    return new Response(JSON.stringify(answer.body), { status: answer.status });
  };
  return { request, calls: () => calls };
}

describe("createPriceCache", () => {
  it("asks models.dev once and prunes the body to the requested providers", async () => {
    const network = fakeFetch([OK, OK]);
    const cache = createPriceCache(network.request);

    // Nothing leaves the process until a reader needs a price.
    expect(network.calls()).toBe(0);
    expect(await cache.priceTable(["openai"])).toEqual({ openai: BODY.openai });
    // A second set is answered from the one body; an id models.dev does not list is absent.
    expect(await cache.priceTable(["anthropic", "missing"])).toEqual({ anthropic: BODY.anthropic });
    expect(network.calls()).toBe(1);
  });

  it("decodes the same body for the parts that read prices in this process", async () => {
    const network = fakeFetch([OK, OK]);
    const cache = createPriceCache(network.request);

    await cache.priceTable(["openai"]);
    const table = await cache.fetchPrices();

    expect(table["openai"]?.models?.["gpt-5"]?.cost).toEqual({
      input: 1.25,
      output: 10,
      cacheRead: 0.125,
    });
    expect(network.calls()).toBe(1);
  });

  const FAILURES = [
    { name: "a failing response", answer: { status: 503, body: {} }, error: "models.dev 503" },
    {
      name: "a body that is not a price table",
      answer: { status: 200, body: [] },
      error: "models.dev returned an unexpected body",
    },
  ] as const;

  it.each(FAILURES)("keeps no cache after $name, so the next reader asks again", async (row) => {
    const network = fakeFetch([row.answer, OK]);
    const cache = createPriceCache(network.request);

    await expect(cache.priceTable(["openai"])).rejects.toThrow(row.error);
    expect(await cache.priceTable(["openai"])).toEqual({ openai: BODY.openai });
    expect(network.calls()).toBe(2);
  });
});
