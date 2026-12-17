import { createRequire } from "node:module";

import { describe, expect, it } from "vitest";

import type { FleetReadData } from "../../../src/modules/agent-fleet/data/read";
import type { PriceTable } from "../../../src/modules/agent-fleet/model/pricing";
import { BastionRpc } from "../../../src/rpc";
import type { ModelInfo, SessionInfo } from "@opencode/client/promise";
import { makeModel, makeSession, makeTokens } from "../../modules/agent-fleet/fixtures";
import type { Json } from "../stub-host";

// Agent Fleet's price estimate, window half: the provider set one family asks for, the one answer
// every window reads back, and what a render does while an attempt is out or after one failed. The
// transport, the shared store value and the redraw are fakes, never a mocked module.

const require = createRequire(import.meta.url);

/**
 * What the client keeps in `Store.Memory`: one entry per asked set — the body that answered it, or
 * `null` where the server could not answer it.
 */
type Entries = Record<string, PriceTable | null>;

interface StoreValueStub<Value> {
  readonly Get: () => Value;
  readonly Set: (value: Value) => void;
}

/** The one `Store` method this module calls, holding the same value for every window. */
interface StoreStub {
  readonly Memory: (name: string, initial: Entries) => StoreValueStub<Entries>;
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
  const values = new Map<string, { value: Entries }>();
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
 * The read slice `needsEstimate` opens — the loaded messages, which are empty in every test here —
 * and the location's model records, which is where a member's canonical provider comes from.
 */
function fakeData(models: ModelInfo[] = []): FleetReadData {
  return {
    session: {
      get: () => undefined,
      root: (sessionID) => sessionID,
      family: () => [],
      cost: () => 0,
      status: () => "idle",
      message: { list: () => [] },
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
  it("names 32 sorted ids in one call when a family needs more providers than that", () => {
    // The bound is the RPC's: a longer list is refused before models.dev is ever asked.
    expect(prices.MAX_PROVIDERS).toBe(
      BastionRpc.methods["prices.table"].input.properties.providers.maxItems,
    );
    expect(WIDE.length).toBeGreaterThan(prices.MAX_PROVIDERS);

    const network = fakeTransport();
    createClient(network).prices(fakeData(), WIDE_FAMILY);

    expect(network.calls()).toEqual([WIDE.slice(0, prices.MAX_PROVIDERS)]);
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
});

describe("createFleetPrices", () => {
  /** The models.dev body the server serves: what the model's decoder reads. */
  const BODY = {
    openai: { models: { "gpt-5": { cost: { input: 1.25, output: 10, cache_read: 0.125 } } } },
  };
  /** The same body decoded, which is what a card can be priced from. */
  const PRICED: PriceTable = {
    openai: { models: { "gpt-5": { cost: { input: 1.25, output: 10, cacheRead: 0.125 } } } },
  };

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

  it("records a failure where every window reads it, so no other window asks again", async () => {
    const network = fakeTransport();
    network.hold();
    const store = fakeStore();
    const client = createClient(network, store);
    const family = [needingEstimate("ses_root", "openai")];

    expect(client.prices(fakeData(), family)).toBeUndefined();
    network.reject(0, new Error("prices.unavailable"));
    await settle();

    // A window that asks after the failure reads the shared entry and stays off the wire.
    const other = createClient(network, store);
    expect(other.prices(fakeData(), family)).toBeUndefined();
    expect(network.calls()).toEqual([["openai"]]);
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
