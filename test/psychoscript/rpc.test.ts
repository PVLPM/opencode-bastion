import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

import { parsePriceTable } from "../../src/modules/agent-fleet/model/pricing";
import { BastionRpc } from "../../src/rpc";

// gui/lib/rpc.js is plain CommonJS, loaded by the host's Rune runtime, so the tests load it the
// same way in plain Node.
const require = createRequire(import.meta.url);

type BastionJson =
  | null
  | boolean
  | number
  | string
  | readonly BastionJson[]
  | { readonly [key: string]: BastionJson };

interface Patch {
  agentFleet?: boolean;
  resourceMonitor?: boolean;
}

interface Answer {
  readonly ok: boolean;
  readonly status: number;
  readonly json?: BastionJson;
}

interface ServerEvent {
  readonly type: string;
  readonly data?: BastionJson;
}

// One connection to a host signal, as the host's own `Connection` reports it.
interface Connection {
  readonly Connected: boolean;
}

interface Rpc {
  readonly getSettings: () => Promise<BastionJson | undefined>;
  readonly setSettings: (patch: Patch) => Promise<BastionJson | undefined>;
  readonly subscribeResources: (
    client: string,
    config?: BastionJson,
  ) => Promise<BastionJson | undefined>;
  readonly ackResources: (client: string) => Promise<BastionJson | undefined>;
  readonly unsubscribeResources: (client: string) => Promise<BastionJson | undefined>;
  readonly getPrices: (providers: readonly string[]) => Promise<BastionJson | undefined>;
  readonly onSettingsChanged: (handler: (settings: BastionJson | undefined) => void) => Connection;
  readonly onResourcesSample: (handler: (sample: BastionJson | undefined) => void) => Connection;
}

interface RpcModule {
  readonly createRpc: (server: FakeServer) => Rpc;
}

interface Call {
  readonly rpcId: string;
  readonly method: string;
  readonly input: BastionJson | undefined;
}

interface FakeServer {
  readonly calls: Call[];
  readonly prefixes: string[];
  readonly RpcAsync: (rpcId: string, method: string, input?: BastionJson) => Promise<Answer>;
  readonly OnEvent: (prefix: string) => {
    Connect: (callback: (event: ServerEvent) => void) => Connection;
  };
  readonly emit: (event: ServerEvent) => void;
}

// SAFETY: gui/lib/rpc.js is plain CommonJS, so a runtime require is the only loader; the declared
// shape repeats its module.exports and is checked against behavior by these tests.
const rpc = require("../../gui/lib/rpc.js") as RpcModule;

function fakeServer(answer: Answer = { ok: true, status: 200, json: {} }): FakeServer {
  const calls: Call[] = [];
  const prefixes: string[] = [];
  const listeners: Array<(event: ServerEvent) => void> = [];
  return {
    calls,
    prefixes,
    RpcAsync: async (rpcId, method, input) => {
      calls.push({ rpcId, method, input });
      return answer;
    },
    OnEvent: (prefix) => {
      prefixes.push(prefix);
      return {
        Connect: (callback) => {
          listeners.push((event) => {
            if (event.type.startsWith(prefix)) callback(event);
          });
          return { Connected: true };
        },
      };
    },
    emit: (event) => {
      for (const listener of listeners) listener(event);
    },
  };
}

describe("createRpc", () => {
  it("calls the main package's methods with their inputs", async () => {
    const server = fakeServer({ ok: true, status: 200, json: { agentFleet: false } });
    const call = rpc.createRpc(server);
    const settings = await call.getSettings();
    const patch: Patch = { agentFleet: false };
    await call.setSettings(patch);
    await call.subscribeResources("gui-1");
    await call.ackResources("gui-1");
    await call.unsubscribeResources("gui-1");
    await call.getPrices(["openai", "anthropic"]);

    expect(settings).toEqual({ agentFleet: false });
    expect(server.calls).toEqual([
      { rpcId: "opencode-bastion", method: "settings.get", input: {} },
      { rpcId: "opencode-bastion", method: "settings.set", input: { agentFleet: false } },
      { rpcId: "opencode-bastion", method: "resources.subscribe", input: { client: "gui-1" } },
      { rpcId: "opencode-bastion", method: "resources.ack", input: { client: "gui-1" } },
      { rpcId: "opencode-bastion", method: "resources.unsubscribe", input: { client: "gui-1" } },
      {
        rpcId: "opencode-bastion",
        method: "prices.table",
        input: { providers: ["openai", "anthropic"] },
      },
    ]);
  });

  it("sends the subscription's config only when it has one", async () => {
    const server = fakeServer();
    const call = rpc.createRpc(server);
    await call.subscribeResources("gui-1", { mcp: [], endpoints: [] });
    expect(server.calls).toEqual([
      {
        rpcId: "opencode-bastion",
        method: "resources.subscribe",
        input: { client: "gui-1", config: { mcp: [], endpoints: [] } },
      },
    ]);
  });

  it("rejects with the status when the server does not answer with a 2xx", async () => {
    const server = fakeServer({ ok: false, status: 404 });
    const call = rpc.createRpc(server);
    await expect(call.getSettings()).rejects.toThrow("opencode-bastion settings.get answered 404");
  });

  it("hands the settings event's payload to the handler", () => {
    const server = fakeServer();
    const seen: Array<BastionJson | undefined> = [];
    rpc.createRpc(server).onSettingsChanged((value) => {
      seen.push(value);
    });

    server.emit({ type: "rpc.opencode-bastion.settings.changed", data: { agentFleet: false } });
    server.emit({ type: "rpc.opencode-bastion.resources.sample", data: { time: 1 } });

    expect(server.prefixes).toEqual(["rpc.opencode-bastion.settings.changed"]);
    expect(seen).toEqual([{ agentFleet: false }]);
  });

  it("hands the resource sample event's payload to the handler", () => {
    const server = fakeServer();
    const seen: Array<BastionJson | undefined> = [];
    rpc.createRpc(server).onResourcesSample((sample) => {
      seen.push(sample);
    });

    server.emit({ type: "rpc.opencode-bastion.resources.sample", data: { time: 2 } });
    server.emit({ type: "rpc.opencode-bastion.settings.changed", data: { agentFleet: false } });

    expect(server.prefixes).toEqual(["rpc.opencode-bastion.resources.sample"]);
    expect(seen).toEqual([{ time: 2 }]);
  });
});

describe("the prices.table method", () => {
  it("declares the one error a window treats as a missing table", () => {
    expect(BastionRpc.methods["prices.table"].errors).toEqual({
      "prices.unavailable": { type: "object", properties: {}, additionalProperties: false },
    });
  });

  it("bounds a provider id by length only, so no real id is refused", () => {
    // `amazon-bedrock`, `google-vertex` and a provider another plugin contributes are opaque here.
    // One id a pattern rejected would fail the whole call, and with it every estimate on the panel.
    expect(BastionRpc.methods["prices.table"].input.properties.providers.items).not.toHaveProperty(
      "pattern",
    );
  });

  it("answers with a table the window's own decoder reads as list prices", async () => {
    // `prices.table` answers `{ table }` pruned to the providers it was asked for, and the window
    // hands that table to the model's decoder, which is the only thing that turns a models.dev body
    // into a price. An answer shape or a decoder that drifted from the other would leave every
    // estimate silently absent, so the round trip runs through the GUI decode here.
    const table: BastionJson = {
      openai: { models: { "gpt-5": { cost: { input: 1.25, output: 10, cache_read: 0.125 } } } },
    };
    const server = fakeServer({ ok: true, status: 200, json: { table } });
    const answer = await rpc.createRpc(server).getPrices(["openai"]);

    // The decode hands the answer through untouched, `table` and all.
    expect(answer).toEqual({ table });
    // And what it carries is what a card is priced from: the very same body, decoded.
    expect(parsePriceTable(table)).toEqual({
      openai: { models: { "gpt-5": { cost: { input: 1.25, output: 10, cacheRead: 0.125 } } } },
    });
  });
});
