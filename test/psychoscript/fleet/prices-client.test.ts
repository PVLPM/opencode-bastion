import { createRequire } from "node:module";

import { describe, expect, it } from "vitest";

import type { FleetReadData } from "../../../src/modules/agent-fleet/data/read";
import { resolveTariff, type PriceTable } from "../../../src/modules/agent-fleet/model/pricing";
import { BastionRpc } from "../../../src/rpc";
import type { ModelInfo, SessionInfo, SessionMessageInfo } from "@opencode/client/promise";
import {
  makeAssistant,
  makeModel,
  makeSession,
  makeTokens,
} from "../../modules/agent-fleet/fixtures";
import type { Json } from "../stub-host";

// Agent Fleet's price estimate, window half: the provider set one family asks for, the one answer
// every window reads back, and what a render does while an attempt is out or after one failed. The
// transport, the shared store value and the redraw are fakes, never a mocked module.

const require = createRequire(import.meta.url);

interface StoreValueStub<Value> {
  readonly Get: () => Value;
  readonly Set: (value: Value) => void;
}

/**
 * The one `Store` method this module calls, holding the same value for every window: one decoded
 * body per provider id, and nothing else.
 */
interface StoreStub {
  readonly Memory: (name: string, initial: PriceTable) => StoreValueStub<PriceTable>;
}

interface PriceTransport {
  readonly getPrices: (providers: readonly string[]) => Promise<Json | undefined>;
}

interface FleetPrices {
  readonly prices: (data: FleetReadData, members: readonly SessionInfo[]) => PriceTable | undefined;
}

interface PricesModule {
  readonly MAX_PROVIDER_ID_LENGTH: number;
  readonly MAX_PROVIDERS: number;
  readonly wantedProviders: (data: FleetReadData, members: readonly SessionInfo[]) => string[];
  readonly createFleetPrices: (options: {
    readonly store: StoreStub;
    readonly transport: PriceTransport;
    readonly onChange: () => void;
  }) => FleetPrices;
}

// SAFETY: gui/lib/fleet/prices.js is plain CommonJS, so a runtime require is the only loader; the
// declared shape repeats its `module.exports`, and every test below checks it by behavior.
const prices = require("../../../gui/lib/fleet/prices.js") as PricesModule;

/** Lets every settled microtask and the answering call run, without an arbitrary sleep. */
function settle(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

/** One `Store.Memory` value per name, as every window of the app shares it. */
function fakeStore(): StoreStub {
  const values = new Map<string, { value: PriceTable }>();
  return {
    Memory: (name, initial) => {
      const slot = values.get(name) ?? { value: initial };
      values.set(name, slot);
      return {
        Get: () => slot.value,
        Set: (value) => {
          slot.value = value;
        },
      };
    },
  };
}

interface HeldCall {
  readonly resolve: (answer: Json | undefined) => void;
  readonly reject: (cause: Error) => void;
}

interface FakeTransport {
  readonly transport: PriceTransport;
  /** Every call's provider list, in order. */
  readonly calls: () => ReadonlyArray<readonly string[]>;
  /** Answers every call from now on with this, without holding it. */
  readonly answer: (answer: Json | undefined) => void;
  /** Holds every call from now on until the test ends it, oldest first. */
  readonly hold: () => void;
  readonly resolve: (index: number, answer: Json | undefined) => void;
  readonly reject: (index: number, cause: Error) => void;
}

function fakeTransport(): FakeTransport {
  const calls: Array<readonly string[]> = [];
  const held: HeldCall[] = [];
  let reply: Json | undefined;
  let holding = false;
  const transport: PriceTransport = {
    getPrices: async (providers) => {
      calls.push([...providers]);
      if (!holding) return reply;
      return new Promise<Json | undefined>((resolve, reject) => {
        held.push({ resolve, reject });
      });
    },
  };
  /** The held call at `index`, taken out of the queue so each one is settled once. */
  function take(index: number): HeldCall {
    const call = held[index];
    if (call === undefined) throw new Error(`no call is held at index ${index}`);
    held.splice(index, 1);
    return call;
  }
  return {
    transport,
    calls: () => calls,
    answer: (answer) => {
      reply = answer;
    },
    hold: () => {
      holding = true;
    },
    resolve: (index, answer) => take(index).resolve(answer),
    reject: (index, cause) => take(index).reject(cause),
  };
}

/**
 * The read slice `needsEstimate` opens — the loaded messages, empty unless a test switched models
 * mid-run — and the location's model records, which is where a route's canonical provider comes from.
 */
function fakeData(
  models: ModelInfo[] = [],
  messages: readonly SessionMessageInfo[] = [],
): FleetReadData {
  return {
    session: {
      get: () => undefined,
      root: (sessionID) => sessionID,
      family: () => [],
      cost: () => 0,
      status: () => "idle",
      message: { list: () => messages },
      permission: { list: () => undefined },
      form: { list: () => undefined },
    },
    location: {
      agent: { list: () => undefined },
      model: { list: () => models },
      provider: { list: () => undefined },
    },
  };
}

function createClient(
  network: FakeTransport,
  store: StoreStub = fakeStore(),
  onChange: () => void = () => undefined,
): FleetPrices {
  return prices.createFleetPrices({ store, transport: network.transport, onChange });
}

/** A member whose usage the host did not price: cost 0 with tokens is what asks for an estimate. */
function needingEstimate(id: string, providerID?: string): SessionInfo {
  const info = makeSession({ id, cost: 0, tokens: makeTokens({ input: 1_000 }) });
  if (providerID !== undefined) info.model = { id: "model", providerID };
  return info;
}

/** A member the host priced itself: nothing about it asks for an estimate. */
function pricedMember(id: string): SessionInfo {
  return makeSession({ id, cost: 0.5, tokens: makeTokens({ input: 1_000 }) });
}

/** 31 plain providers, so the aliases' canonical ids take the family past one call's worth. */
const PROVIDERS = Array.from(
  { length: 31 },
  (_, index) => `p${String(index + 1).padStart(2, "0")}`,
);

/** Every id that family names, sorted: the two billing aliases bill as `anthropic`. */
const WIDE = ["anthropic", "claude-agent", "google-vertex-anthropic", ...PROVIDERS];

const WIDE_FAMILY = [
  ...PROVIDERS.map((providerID) => needingEstimate(`ses_${providerID}`, providerID)),
  needingEstimate("ses_claude_agent", "claude-agent"),
  needingEstimate("ses_vertex_anthropic", "google-vertex-anthropic"),
];

describe("wantedProviders and the call it decides", () => {
  it("asks for every wanted provider at once, in consecutive calls the RPC accepts", () => {
    // The bound is the RPC's: a longer list is refused before models.dev is ever asked.
    expect(prices.MAX_PROVIDERS).toBe(
      BastionRpc.methods["prices.table"].input.properties.providers.maxItems,
    );
    expect(WIDE.length).toBeGreaterThan(prices.MAX_PROVIDERS);

    const network = fakeTransport();
    createClient(network).prices(fakeData(), WIDE_FAMILY);

    // Sorted chunks of at most that bound, together the family's whole set: an id past the first call
    // is asked for in the second rather than dropped, which is what would price its route through the
    // canonical fallback instead of its own body.
    expect(network.calls()).toEqual([
      WIDE.slice(0, prices.MAX_PROVIDERS),
      WIDE.slice(prices.MAX_PROVIDERS),
    ]);
  });

  const NOTHING_TO_NAME = [
    { name: "a family the host priced in full", members: [pricedMember("ses_root")] },
    { name: "a family whose members name no provider", members: [needingEstimate("ses_root")] },
  ] as const;

  it.each(NOTHING_TO_NAME)("sends no call for $name", (row) => {
    const network = fakeTransport();
    const client = createClient(network);

    expect(client.prices(fakeData(), row.members)).toBeUndefined();
    expect(network.calls()).toEqual([]);
  });

  it("names the provider a gateway member's model resolves to, as the tariff reads it", () => {
    // A zero-cost gateway route bills through the provider its model resolves to, and the estimate
    // is that provider's list price: both ids, or the member is asked about but never priced.
    const data = fakeData([
      makeModel({ providerID: "openrouter", id: "model", canonical: "anthropic" }),
    ]);

    const network = fakeTransport();
    createClient(network).prices(data, [needingEstimate("ses_root", "openrouter")]);

    expect(network.calls()).toEqual([["anthropic", "openrouter"]]);
  });

  it("names no id the RPC would refuse, so the rest of the set is still priced", () => {
    expect(prices.MAX_PROVIDER_ID_LENGTH).toBe(
      BastionRpc.methods["prices.table"].input.properties.providers.items.maxLength,
    );

    const network = fakeTransport();
    const family = [
      needingEstimate("ses_long", "p".repeat(prices.MAX_PROVIDER_ID_LENGTH + 1)),
      needingEstimate("ses_empty", ""),
      needingEstimate("ses_openai", "openai"),
    ];
    createClient(network).prices(fakeData(), family);

    // One id the schema rejects fails the whole call; those members simply have no estimate.
    expect(network.calls()).toEqual([["openai"]]);
  });

  it("names the provider a switched session's usage records were billed on", () => {
    // The estimate prices each record's own route, not the one the member's info names now: a
    // family that moved to another provider is only priced if that provider is asked for too.
    const data = fakeData(
      [],
      [
        makeAssistant({
          id: "msg_switched",
          completed: 2,
          cost: 0,
          tokens: makeTokens({ input: 1_000 }),
          model: { id: "claude", providerID: "anthropic" },
        }),
      ],
    );

    const network = fakeTransport();
    createClient(network).prices(data, [needingEstimate("ses_root", "openai")]);

    expect(network.calls()).toEqual([["anthropic", "openai"]]);
  });
});

describe("createFleetPrices", () => {
  /** The models.dev body the server serves: what the model's decoder reads. */
  const BODY = {
    openai: { models: { "gpt-5": { cost: { input: 1.25, output: 10, cache_read: 0.125 } } } },
  };
  /** One provider's entry, decoded the way a card prices from it. */
  const ENTRY: PriceTable[string] = {
    models: { "gpt-5": { cost: { input: 1.25, output: 10, cacheRead: 0.125 } } },
  };
  /** The same body decoded, which is what a card can be priced from. */
  const PRICED: PriceTable = { openai: ENTRY };

  /** The canonical provider's listing of the gateway's model: the rate a fallback would draw. */
  const CANONICAL_BODY = { models: { model: { cost: { input: 3, output: 15 } } } };
  /** The gateway's own listing of it: the rate its route is priced at when its body is asked for. */
  const GATEWAY_BODY = { models: { model: { cost: { input: 0.5, output: 1 } } } };

  /** The server's answer for exactly `providers`: the one body above, pruned to what was asked. */
  function answerFor(providers: readonly string[]): Json {
    const table: Record<string, Json> = {};
    for (const providerID of providers) table[providerID] = BODY.openai;
    return { table };
  }

  it("answers a set it already holds, here and in another window, without asking again", async () => {
    const network = fakeTransport();
    network.answer({ table: BODY });
    const store = fakeStore();
    const client = createClient(network, store);
    const family = [needingEstimate("ses_root", "openai")];

    expect(client.prices(fakeData(), family)).toBeUndefined();
    await settle();
    expect(client.prices(fakeData(), family)).toEqual(PRICED);
    expect(network.calls()).toEqual([["openai"]]);

    // Another window shares the value, so it paints the answer this one asked for.
    const other = createClient(network, store);
    expect(other.prices(fakeData(), family)).toEqual(PRICED);
    expect(network.calls()).toEqual([["openai"]]);
  });

  it("asks only for the missing provider, and draws nothing until it answers", async () => {
    const network = fakeTransport();
    network.answer(answerFor(["anthropic", "openai"]));
    const client = createClient(network);
    const openaiAndAnthropic = [
      needingEstimate("ses_openai", "openai"),
      needingEstimate("ses_anthropic", "anthropic"),
    ];

    expect(client.prices(fakeData(), openaiAndAnthropic)).toBeUndefined();
    await settle();
    expect(client.prices(fakeData(), openaiAndAnthropic)).toEqual({
      anthropic: ENTRY,
      openai: ENTRY,
    });

    // A family that overlaps in one provider asks for the entry it is missing, not for its set, and
    // draws nothing while that call is out: the shared provider alone would price the route whose own
    // body is missing through the canonical fallback, at a rate the whole table never gives it.
    network.answer(answerFor(["mistral"]));
    const anthropicAndMistral = [
      needingEstimate("ses_anthropic", "anthropic"),
      needingEstimate("ses_mistral", "mistral"),
    ];
    expect(client.prices(fakeData(), anthropicAndMistral)).toBeUndefined();
    await settle();

    expect(network.calls()).toEqual([["anthropic", "openai"], ["mistral"]]);
    expect(client.prices(fakeData(), anthropicAndMistral)).toEqual({
      anthropic: ENTRY,
      mistral: ENTRY,
    });
  });

  it("prices a route past the first call from its own body, never the provider it bills as", async () => {
    // The gateway sorts past the RPC's bound, so its body arrives in a second call. Were it dropped,
    // the table would lack it and `resolveTariff` would fall through to the canonical provider it
    // bills as, drawing that provider's {3, 15} where the whole table gives the gateway {0.5, 1}.
    const gateway = makeModel({ providerID: "zz-gateway", id: "model", canonical: "anthropic" });
    const data = fakeData([gateway]);
    const family = [
      ...PROVIDERS.map((providerID) => needingEstimate(`ses_${providerID}`, providerID)),
      needingEstimate("ses_anthropic", "anthropic"),
      needingEstimate("ses_gateway", "zz-gateway"),
    ];
    const network = fakeTransport();
    network.hold();
    const client = createClient(network);

    expect(client.prices(data, family)).toBeUndefined();
    // Each call is answered with the body pruned to what it asked, as the server serves it.
    network.resolve(1, { table: { "zz-gateway": GATEWAY_BODY } });
    // One call answered, the other still out: the attempt is not over, so there is no table yet.
    expect(client.prices(data, family)).toBeUndefined();
    network.resolve(0, { table: { anthropic: CANONICAL_BODY } });
    await settle();

    expect(network.calls()).toEqual([["anthropic", ...PROVIDERS], ["zz-gateway"]]);
    const table = client.prices(data, family);
    // The route bills through anthropic, and its own body is what prices it.
    expect(
      resolveTariff({ table, ref: { id: "model", providerID: "zz-gateway" }, native: gateway }),
    ).toEqual({ base: { input: 0.5, output: 1 }, tiers: [] });
  });

  const FAILURES = [
    {
      name: "the server rejects the call",
      end: (network: FakeTransport) => network.reject(0, new Error("prices.unavailable")),
    },
    {
      name: "the answer carries no table",
      end: (network: FakeTransport) => network.resolve(0, {}),
    },
    {
      name: "the body is not a table",
      end: (network: FakeTransport) => network.resolve(0, { table: [] }),
    },
  ] as const;

  it.each(FAILURES)("draws no estimate when $name, and asks no second time", async (row) => {
    const network = fakeTransport();
    network.hold();
    const client = createClient(network);
    const family = [needingEstimate("ses_root", "openai")];

    expect(client.prices(fakeData(), family)).toBeUndefined();
    row.end(network);
    await settle();

    expect(client.prices(fakeData(), family)).toBeUndefined();
    expect(client.prices(fakeData(), family)).toBeUndefined();
    expect(network.calls()).toEqual([["openai"]]);
  });

  it("draws no table for the family when one of an attempt's calls fails", async () => {
    const network = fakeTransport();
    network.hold();
    let redraws = 0;
    const client = createClient(network, fakeStore(), () => {
      redraws += 1;
    });

    expect(client.prices(fakeData(), WIDE_FAMILY)).toBeUndefined();
    // A call that fails answers nothing and does not end the attempt: its sibling is still out.
    network.reject(1, new Error("prices.unavailable"));
    await settle();
    expect(redraws).toBe(0);
    expect(client.prices(fakeData(), WIDE_FAMILY)).toBeUndefined();

    network.resolve(0, answerFor(WIDE.slice(0, prices.MAX_PROVIDERS)));
    await settle();

    // One attempt, ended by its last call: the call that answered filed what it holds, and nothing
    // answered the ids the failed one named, so the family has no table on this mount and this client
    // does not put its own failed call out again.
    expect(redraws).toBe(1);
    expect(client.prices(fakeData(), WIDE_FAMILY)).toBeUndefined();
    expect(client.prices(fakeData(), WIDE_FAMILY)).toBeUndefined();
    expect(network.calls()).toEqual([
      WIDE.slice(0, prices.MAX_PROVIDERS),
      WIDE.slice(prices.MAX_PROVIDERS),
    ]);
  });

  it("asks a failed set again for the next client, and not again for the same one", async () => {
    const network = fakeTransport();
    network.hold();
    const store = fakeStore();
    const client = createClient(network, store);
    const family = [needingEstimate("ses_root", "openai")];

    expect(client.prices(fakeData(), family)).toBeUndefined();
    network.reject(0, new Error("prices.unavailable"));
    await settle();

    // This client's own redraws stay off the wire: one failed set is remembered, not re-asked.
    expect(client.prices(fakeData(), family)).toBeUndefined();
    expect(client.prices(fakeData(), family)).toBeUndefined();
    expect(network.calls()).toEqual([["openai"]]);

    // The next mount is a new client, and it asks again, as a cleared server cache let 0.2.2 do.
    const remounted = createClient(network, store);
    expect(remounted.prices(fakeData(), family)).toBeUndefined();
    expect(network.calls()).toEqual([["openai"], ["openai"]]);
  });

  it("does not ask again on the same client for a provider the server answered without", async () => {
    const network = fakeTransport();
    // models.dev does not list "mystery", so the server answers without an entry for it.
    network.answer(answerFor(["openai"]));
    const store = fakeStore();
    const client = createClient(network, store);
    const family = [
      needingEstimate("ses_mystery", "mystery"),
      needingEstimate("ses_openai", "openai"),
    ];

    expect(client.prices(fakeData(), family)).toBeUndefined();
    await settle();

    // The entry that answered is drawn for the family: a provider the server answered without is
    // models.dev not listing it, not an unanswered one, and is no reason to put the call out again.
    expect(client.prices(fakeData(), family)).toEqual({ openai: ENTRY });
    expect(client.prices(fakeData(), family)).toEqual({ openai: ENTRY });
    expect(network.calls()).toEqual([["mystery", "openai"]]);

    // The next mount is a new client, and it asks for the entry it still does not hold.
    expect(createClient(network, store).prices(fakeData(), family)).toBeUndefined();
    expect(network.calls()).toEqual([["mystery", "openai"], ["mystery"]]);
  });

  it("prices the providers models.dev lists, and leaves the one it does not unpriced", async () => {
    const network = fakeTransport();
    network.answer(answerFor(["anthropic", "openai"]));
    const client = createClient(network);
    const family = [
      needingEstimate("ses_mystery", "mystery"),
      needingEstimate("ses_anthropic", "anthropic"),
      needingEstimate("ses_openai", "openai"),
    ];

    expect(client.prices(fakeData(), family)).toBeUndefined();
    await settle();

    // The member whose provider models.dev leaves unlisted has no estimate of its own; the family's
    // others are priced from the answer, as 0.2.2 priced them from its whole table.
    expect(client.prices(fakeData(), family)).toEqual({ anthropic: ENTRY, openai: ENTRY });
    expect(network.calls()).toEqual([["anthropic", "mystery", "openai"]]);
  });

  it("asks only for the provider a family gains, not the ids an earlier attempt covered", async () => {
    const network = fakeTransport();
    network.hold();
    const client = createClient(network);
    const openai = [needingEstimate("ses_openai", "openai")];

    expect(client.prices(fakeData(), openai)).toBeUndefined();
    network.reject(0, new Error("prices.unavailable"));
    await settle();
    expect(network.calls()).toEqual([["openai"]]);

    // The family gained a provider. What this client remembers is the id it sent, so only the id it
    // never sent goes on the wire — the failed one is not put out again by the mounted panel.
    const both = [...openai, needingEstimate("ses_anthropic", "anthropic")];
    expect(client.prices(fakeData(), both)).toBeUndefined();
    expect(network.calls()).toEqual([["openai"], ["anthropic"]]);
  });

  it("draws nothing when the call that would answer a gained provider failed", async () => {
    const network = fakeTransport();
    network.answer(answerFor(["openai"]));
    const client = createClient(network);
    const openai = [needingEstimate("ses_openai", "openai")];

    expect(client.prices(fakeData(), openai)).toBeUndefined();
    await settle();
    expect(client.prices(fakeData(), openai)).toEqual({ openai: ENTRY });

    // The family gains a provider and that call fails: unanswered is not the same as unlisted, so the
    // entry this client holds does not add up to a table for the family it would price.
    network.hold();
    const both = [...openai, needingEstimate("ses_anthropic", "anthropic")];
    expect(client.prices(fakeData(), both)).toBeUndefined();
    network.reject(0, new Error("prices.unavailable"));
    await settle();

    expect(client.prices(fakeData(), both)).toBeUndefined();
    expect(network.calls()).toEqual([["openai"], ["anthropic"]]);
  });

  it("asks for a provider the family gains after this client's attempt failed", async () => {
    const network = fakeTransport();
    network.hold();
    const client = createClient(network);
    const openai = [needingEstimate("ses_root", "openai")];
    const switched = [needingEstimate("ses_root", "anthropic")];

    expect(client.prices(fakeData(), openai)).toBeUndefined();
    network.reject(0, new Error("prices.unavailable"));
    await settle();

    // The failed id stays this client's own and off the wire; one it never sent is not covered by that
    // failure, so the mounted panel still asks for the model a session switched to.
    expect(client.prices(fakeData(), openai)).toBeUndefined();
    expect(client.prices(fakeData(), switched)).toBeUndefined();
    expect(network.calls()).toEqual([["openai"], ["anthropic"]]);
  });

  it("prices from its own answer when the shared write is lost", async () => {
    const network = fakeTransport();
    network.answer({ table: BODY });
    // The value never keeps what this client files: writing it is a read then set, and another
    // window's write landing in between loses this one's.
    const lost: StoreStub = {
      Memory: () => ({ Get: () => ({}), Set: () => undefined }),
    };
    const client = createClient(network, lost);
    const family = [needingEstimate("ses_root", "openai")];

    expect(client.prices(fakeData(), family)).toBeUndefined();
    await settle();

    // The provider was asked and answered, and this client remembers its own answer even though the
    // shared value never took it.
    expect(client.prices(fakeData(), family)).toEqual(PRICED);
    expect(network.calls()).toEqual([["openai"]]);
  });

  it("releases the attempt and redraws when filing an answer throws", async () => {
    const network = fakeTransport();
    network.answer({ table: BODY });
    let redraws = 0;
    const client = createClient(
      network,
      {
        Memory: () => ({
          Get: () => ({}),
          Set: () => {
            throw new Error("write failed");
          },
        }),
      },
      () => {
        redraws += 1;
      },
    );
    const family = [needingEstimate("ses_root", "openai")];

    expect(client.prices(fakeData(), family)).toBeUndefined();
    await settle();

    // The shared write threw after the answer was filed locally, and the attempt still ends: a
    // stuck guard would keep every later render off the wire and table-less.
    expect(redraws).toBe(1);
    expect(client.prices(fakeData(), family)).toEqual(PRICED);
  });

  it("keeps the body another window stored when this client's attempt fails later", async () => {
    const network = fakeTransport();
    network.hold();
    const store = fakeStore();
    const client = createClient(network, store);
    const other = createClient(network, store);
    const family = [needingEstimate("ses_root", "openai")];

    // Two windows can have one set on the wire at once: the guard is per client.
    expect(client.prices(fakeData(), family)).toBeUndefined();
    expect(other.prices(fakeData(), family)).toBeUndefined();
    network.resolve(1, { table: BODY });
    await settle();
    // This client's own call is still out, so nothing is drawn yet even though the value holds it.
    expect(client.prices(fakeData(), family)).toBeUndefined();

    // The straggler's failure arrives after the body is filed, and must not erase it.
    network.reject(0, new Error("prices.unavailable"));
    await settle();

    expect(client.prices(fakeData(), family)).toEqual(PRICED);
    expect(other.prices(fakeData(), family)).toEqual(PRICED);
    expect(network.calls()).toEqual([["openai"], ["openai"]]);
  });

  it("keeps the entry another window filed before this client's answer arrives", async () => {
    const network = fakeTransport();
    network.hold();
    const store = fakeStore();
    const client = createClient(network, store);
    const other = createClient(network, store);
    const family = [needingEstimate("ses_root", "openai")];

    // The guard is per client, so both windows can have the same provider on the wire.
    expect(client.prices(fakeData(), family)).toBeUndefined();
    expect(other.prices(fakeData(), family)).toBeUndefined();
    network.resolve(1, { table: BODY });
    await settle();

    // The straggler answers for an entry another window already filed, and does not replace it.
    network.resolve(0, {
      table: { openai: { models: { "gpt-5": { cost: { input: 9, output: 9 } } } } },
    });
    await settle();

    expect(client.prices(fakeData(), family)).toEqual(PRICED);
    expect(other.prices(fakeData(), family)).toEqual(PRICED);
  });

  it("sends no second request for a set already on the wire", () => {
    const network = fakeTransport();
    network.hold();
    const client = createClient(network);
    const family = [needingEstimate("ses_root", "openai")];

    expect(client.prices(fakeData(), family)).toBeUndefined();
    expect(client.prices(fakeData(), family)).toBeUndefined();
    expect(network.calls()).toEqual([["openai"]]);
  });

  it("never draws one set's answer as another's prices", async () => {
    const network = fakeTransport();
    network.hold();
    let redraws = 0;
    const client = createClient(network, fakeStore(), () => {
      redraws += 1;
    });
    const data = fakeData();
    const openai = [needingEstimate("ses_openai", "openai")];
    const anthropic = [needingEstimate("ses_anthropic", "anthropic")];

    expect(client.prices(data, openai)).toBeUndefined();
    // One attempt at a time: the second set waits for the wire instead of racing the first.
    expect(client.prices(data, anthropic)).toBeUndefined();
    expect(network.calls()).toEqual([["openai"]]);

    network.resolve(0, { table: BODY });
    await settle();

    // The settled attempt redraws once, which is what gives the waiting set its turn.
    expect(redraws).toBe(1);
    // The answer stays under the set it answered; the redraw asks the set that waited.
    expect(client.prices(data, anthropic)).toBeUndefined();
    expect(network.calls()).toEqual([["openai"], ["anthropic"]]);
  });
});
