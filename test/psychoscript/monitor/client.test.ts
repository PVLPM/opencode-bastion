import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

import { HISTORY_LIMIT as frozenHistoryLimit } from "../../../src/modules/resource-monitor/model/history";
import { LEASE_MS as frozenLeaseMs } from "../../../src/modules/resource-monitor/model/lease";

// The Psychoscript plugin folder is plain CommonJS, loaded by the host's Rune runtime rather than by
// a bundler, so the tests load its modules the same way in plain Node. Everything that varies is
// injected: the transport, the one-shot scheduler and the clock are fakes, never a mocked module.
const require = createRequire(import.meta.url);

type BastionJson =
  | null
  | boolean
  | number
  | string
  | readonly BastionJson[]
  | { readonly [key: string]: BastionJson };

interface ParsedSample {
  readonly time: number;
  readonly groups: ReadonlyArray<{
    readonly id: string;
    readonly memory: number;
    readonly processes: number;
    readonly cpuPct?: number;
  }>;
  readonly system: Readonly<{ usedMemory: number; totalMemory: number; cpuPct?: number }>;
  readonly rows?: ReadonlyArray<{
    readonly key: string;
    readonly group: string;
    readonly label: string;
    readonly depth: number;
    readonly memory?: number;
    readonly cpuPct?: number;
    readonly remote?: boolean;
  }>;
}

interface MonitorTransport {
  readonly subscribe: (client: string, config?: BastionJson) => Promise<BastionJson | undefined>;
  readonly ack: (client: string) => Promise<BastionJson | undefined>;
  readonly unsubscribe: (client: string) => Promise<BastionJson | undefined>;
  readonly onSample: (
    handler: (sample: BastionJson | undefined) => void,
  ) => Readonly<{ Disconnect: () => void }>;
}

interface MonitorClient {
  readonly start: () => void;
  readonly stop: () => void;
  readonly reconnect: () => void;
  readonly running: () => boolean;
  readonly sample: () => ParsedSample | undefined;
  readonly history: () => readonly ParsedSample[];
  readonly connected: () => boolean;
}

interface MonitorModule {
  readonly HISTORY_LIMIT: number;
  readonly LEASE_MS: number;
  readonly wanted: (state: {
    committed: boolean;
    enabled: boolean;
    active: boolean | undefined;
  }) => boolean;
  readonly createMonitorClient: (options: {
    client: string;
    transport: MonitorTransport;
    config?: (() => Promise<BastionJson | undefined>) | undefined;
    schedule?: (run: () => void, ms: number) => () => void;
    log: (message: string, cause: unknown) => void;
    onChange: () => void;
  }) => MonitorClient;
}

// SAFETY: gui/lib/monitor/client.js is plain CommonJS, so a runtime require is the only loader; the
// declared shape repeats its module.exports and is checked against behavior by these tests.
const monitor = require("../../../gui/lib/monitor/client.js") as MonitorModule;

/** Lets every settled microtask and the subscribe round trip run, without an arbitrary sleep. */
function settle(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

interface SubscribeCall {
  readonly client: string;
  readonly config: BastionJson | undefined;
}

interface FakeTransport {
  readonly transport: MonitorTransport;
  readonly subscribes: SubscribeCall[];
  readonly acks: string[];
  readonly unsubscribes: string[];
  readonly attached: () => boolean;
  readonly deliver: (sample: BastionJson | undefined) => void;
  readonly answer: (value: BastionJson | undefined) => void;
  /** Holds every subscribe until `resolveSubscribe` names its index, oldest first. */
  readonly holdSubscribes: () => void;
  /** Answers the held subscribe at `index`, oldest first, with what that attempt's server sent. */
  readonly resolveSubscribe: (index: number, value: BastionJson | undefined) => void;
  readonly failSubscribe: () => void;
  readonly failAck: () => void;
}

function fakeTransport(reply: BastionJson = { history: [] }): FakeTransport {
  const subscribes: SubscribeCall[] = [];
  const acks: string[] = [];
  const unsubscribes: string[] = [];
  const held: Array<(value: BastionJson | undefined) => void> = [];
  let handler: ((sample: BastionJson | undefined) => void) | undefined;
  let answer: BastionJson | undefined = reply;
  let holding = false;
  let subscribeFailure: Error | undefined;
  let ackFailure: Error | undefined;
  const transport: MonitorTransport = {
    subscribe: async (client, config) => {
      subscribes.push({ client, config });
      if (subscribeFailure !== undefined) throw subscribeFailure;
      if (!holding) return answer;
      return new Promise<BastionJson | undefined>((resolve) => {
        held.push(resolve);
      });
    },
    ack: async (client) => {
      acks.push(client);
      if (ackFailure !== undefined) throw ackFailure;
      return {};
    },
    unsubscribe: async (client) => {
      unsubscribes.push(client);
      return {};
    },
    onSample: (next) => {
      handler = next;
      return {
        Disconnect: () => {
          handler = undefined;
        },
      };
    },
  };
  return {
    transport,
    subscribes,
    acks,
    unsubscribes,
    attached: () => handler !== undefined,
    deliver: (sample) => {
      handler?.(sample);
    },
    answer: (value) => {
      answer = value;
    },
    holdSubscribes: () => {
      holding = true;
    },
    resolveSubscribe: (index, value) => {
      const settle = held[index];
      if (settle === undefined) throw new Error(`no subscribe is held at index ${index}`);
      held.splice(index, 1);
      settle(value);
    },
    failSubscribe: () => {
      subscribeFailure = new Error("the server did not answer");
    },
    failAck: () => {
      ackFailure = new Error("the server did not answer");
    },
  };
}

interface FakeClock {
  readonly schedule: (run: () => void, ms: number) => () => void;
  readonly delays: () => readonly number[];
  readonly pending: () => number;
  /** Lets the lease lapse: the armed wake runs, and whatever it arms comes after. */
  readonly fire: () => void;
}

function fakeClock(): FakeClock {
  const entries: Array<{ run: () => void; ms: number; live: boolean }> = [];
  const live = () => entries.filter((entry) => entry.live);
  return {
    schedule(run, ms) {
      const entry = { run, ms, live: true };
      entries.push(entry);
      return () => {
        entry.live = false;
      };
    },
    delays: () => entries.map((entry) => entry.ms),
    pending: () => live().length,
    fire() {
      const armed = live();
      const last = armed[armed.length - 1];
      if (last === undefined) throw new Error("no wake was armed");
      last.live = false;
      last.run();
    },
  };
}

interface LogLines {
  readonly lines: () => readonly string[];
  readonly log: (message: string, cause: unknown) => void;
}

function logRecorder(): LogLines {
  const lines: string[] = [];
  return {
    lines: () => lines,
    log: (message) => {
      lines.push(message);
    },
  };
}

/** A sample the server would send: concrete fields, so a test can add one to it. */
type WireSample = Readonly<{
  time: number;
  groups: ReadonlyArray<Readonly<Record<string, string | number>>>;
  system: Readonly<{ usedMemory: number; totalMemory: number }>;
}>;

function wireSample(time: number, cpuPct = 4): WireSample {
  return {
    time,
    groups: [
      { id: "opencode", memory: 512, processes: 2, cpuPct },
      { id: "harness", memory: 0, processes: 0 },
      { id: "mcp", memory: 0, processes: 0 },
      { id: "shared", memory: 0, processes: 0 },
      { id: "unattributed", memory: 0, processes: 0 },
    ],
    system: { usedMemory: 1, totalMemory: 2 },
  };
}

interface Mounted {
  readonly client: MonitorClient;
  readonly transport: FakeTransport;
  readonly clock: FakeClock;
  readonly logs: LogLines;
  readonly changes: () => number;
}

function mount(
  options: {
    readonly reply?: BastionJson;
    readonly config?: (() => Promise<BastionJson | undefined>) | undefined;
  } = {},
): Mounted {
  const transport = fakeTransport(options.reply);
  const clock = fakeClock();
  const logs = logRecorder();
  let changes = 0;
  const client = monitor.createMonitorClient({
    client: "gui-1",
    transport: transport.transport,
    config: options.config,
    schedule: clock.schedule,
    log: logs.log,
    onChange: () => {
      changes += 1;
    },
  });
  return { client, transport, clock, logs, changes: () => changes };
}

describe("createMonitorClient", () => {
  it("subscribes with the client id and no config, and seeds the window from the answer", async () => {
    const mounted = mount({ reply: { history: [wireSample(1, 6)], sample: wireSample(2, 8) } });
    mounted.client.start();
    await settle();

    // The server parses an absent config as no attribution, which is what this half can honestly
    // offer: nothing in the window contract hands it the host's config documents.
    expect(mounted.transport.subscribes).toEqual([{ client: "gui-1", config: undefined }]);
    // The history is the window the server kept; the sample is the newest tick it had.
    expect(mounted.client.history().map((sample) => sample.time)).toEqual([1]);
    expect(mounted.client.sample()?.time).toBe(2);
    expect(mounted.client.connected()).toBe(true);
    expect(mounted.changes()).toBeGreaterThan(0);
  });

  it("sends only the parsed attribution subset and strips URL credentials", async () => {
    const documents: BastionJson = [
      {
        info: {
          mcp: {
            servers: {
              remote: {
                type: "remote",
                url: "https://user:secret@example.com:8443/mcp?token=secret",
              },
              local: { type: "remote", url: "https://localhost:3000/mcp?token=secret" },
              file: { type: "remote", url: "file:///home/alice/.config/opencode.json" },
              broken: { type: "remote", url: "not a url /path?token=secret" },
            },
          },
          plugins: ["@scope/plugin@1.2.3", "https://example.com/plugins/other.git"],
        },
      },
      {
        info: {
          mcp: {
            servers: {
              remote: { type: "remote", url: "https://later.example.com/mcp?token=secret" },
            },
          },
        },
      },
    ];
    const mounted = mount({ config: async () => documents });
    mounted.client.start();
    await settle();

    expect(mounted.transport.subscribes).toEqual([
      {
        client: "gui-1",
        config: {
          mcp: [
            { name: "broken", url: "null" },
            { name: "file", url: "null" },
            { name: "local", url: "https://localhost:3000" },
            { name: "remote", url: "https://later.example.com" },
          ],
          endpoints: [{ name: "local", port: 3000 }],
          plugins: ["@scope/plugin", "other"],
        },
      },
    ]);
  });

  it("logs once when a non-empty config answer parses to nothing", async () => {
    // The route answers documents plus directory entries; a directory holds no MCP servers or
    // plugin list, so this non-empty answer parses to nothing.
    const mounted = mount({
      config: async () => [{ type: "directory", path: "/work" }, { type: "document" }],
    });
    mounted.client.start();
    await settle();

    expect(mounted.logs.lines()).toEqual(["resources.config parsed no attribution"]);
    // It still sends the empty attribution subset: the server's parser expects the fields.
    expect(mounted.transport.subscribes[0]?.config).toEqual({
      mcp: [],
      endpoints: [],
      plugins: [],
    });

    // A later subscribe reads the same shape again; the line is news once, not once per lease.
    mounted.clock.fire();
    await settle();
    expect(mounted.transport.subscribes).toHaveLength(2);
    expect(mounted.logs.lines()).toHaveLength(1);
  });

  it("keeps rows on the latest sample but only totals in history", async () => {
    const mounted = mount({ reply: { history: [] } });
    mounted.client.start();
    await settle();
    mounted.transport.deliver({
      ...wireSample(3),
      rows: [
        {
          key: "process-1",
          group: "opencode",
          label: "Server",
          depth: 0,
          memory: 512,
          cpuPct: 4,
        },
      ],
    });
    await settle();

    expect(mounted.client.sample()?.rows).toHaveLength(1);
    expect(mounted.client.history()).toHaveLength(1);
    expect(mounted.client.history()[0]?.rows).toBeUndefined();
  });

  it("acks every sample and keeps exactly one lease armed", async () => {
    const mounted = mount({ reply: { history: [] } });
    mounted.client.start();
    await settle();
    mounted.transport.deliver(wireSample(3));
    await settle();

    expect(mounted.transport.acks).toEqual(["gui-1"]);
    expect(mounted.client.sample()?.time).toBe(3);
    expect(mounted.clock.pending()).toBe(1);
    // The literal, not the constant: a test that asks the module what its own lease is cannot fail
    // when the lease changes.
    expect(mounted.clock.delays().every((ms) => ms === 3000)).toBe(true);
  });

  it("keeps the 60-sample window, dropping the oldest tick", async () => {
    const mounted = mount({ reply: { history: [] } });
    mounted.client.start();
    await settle();
    for (let time = 1; time <= monitor.HISTORY_LIMIT + 1; time += 1) {
      mounted.transport.deliver(wireSample(time));
    }
    await settle();

    const times = mounted.client.history().map((sample) => sample.time);
    expect(times).toHaveLength(monitor.HISTORY_LIMIT);
    expect(times[0]).toBe(2);
    expect(times[times.length - 1]).toBe(monitor.HISTORY_LIMIT + 1);
  });

  it("re-subscribes when the host goes silent for a lease", async () => {
    const mounted = mount({ reply: { history: [] } });
    mounted.client.start();
    await settle();
    expect(mounted.transport.subscribes).toHaveLength(1);

    mounted.clock.fire();
    await settle();

    expect(mounted.transport.unsubscribes).toEqual(["gui-1"]);
    expect(mounted.transport.subscribes).toHaveLength(2);
    expect(mounted.client.connected()).toBe(true);
  });

  it("recovers a failed subscribe on the next lease instead of leaving the header empty", async () => {
    const mounted = mount({ reply: { history: [] } });
    mounted.transport.failSubscribe();
    mounted.client.start();
    await settle();
    expect(mounted.logs.lines()).toEqual(["resources.subscribe failed"]);
    expect(mounted.client.connected()).toBe(false);
    expect(mounted.clock.pending()).toBe(1);

    mounted.clock.fire();
    await settle();
    expect(mounted.transport.subscribes).toHaveLength(2);
  });

  it("starts the stream over when the host hands out a new connection", async () => {
    const mounted = mount({ reply: { history: [], sample: wireSample(1, 8) } });
    mounted.client.start();
    await settle();
    expect(mounted.client.connected()).toBe(true);

    mounted.client.reconnect();
    await settle();

    // The old subscription and its lease go before the new one is asked for, and exactly one lease
    // is armed afterwards.
    expect(mounted.transport.unsubscribes).toEqual(["gui-1"]);
    expect(mounted.transport.subscribes).toHaveLength(2);
    expect(mounted.clock.pending()).toBe(1);
    expect(mounted.client.connected()).toBe(true);

    // The event path was attached to the new connection: a sample from the new server is read.
    mounted.transport.deliver(wireSample(5, 12));
    await settle();
    expect(mounted.client.sample()?.time).toBe(5);
    expect(mounted.transport.acks).toEqual(["gui-1"]);
  });

  // A reconnect and a lapsed lease both start a subscribe while an older one is still in flight. The
  // older answer describes the server this client has already left, so it may not be drawn as this
  // one's.
  it("drops a subscribe answer that a newer attempt has replaced", async () => {
    const mounted = mount();
    mounted.transport.holdSubscribes();
    mounted.client.start();
    mounted.client.reconnect();
    expect(mounted.transport.subscribes).toHaveLength(2);

    // The replaced attempt answers last, with the figures of the server that is gone.
    mounted.transport.resolveSubscribe(0, {
      history: [wireSample(1, 6)],
      sample: wireSample(2, 8),
    });
    await settle();

    expect(mounted.client.sample()).toBeUndefined();
    expect(mounted.client.history()).toEqual([]);
    expect(mounted.client.connected()).toBe(false);

    // The attempt the client is waiting on now is the one whose answer it adopts.
    mounted.transport.resolveSubscribe(0, {
      history: [wireSample(3, 6)],
      sample: wireSample(4, 8),
    });
    await settle();

    expect(mounted.client.history().map((sample) => sample.time)).toEqual([3]);
    expect(mounted.client.sample()?.time).toBe(4);
    expect(mounted.client.connected()).toBe(true);
  });

  it("calls the stream stale the moment it reconnects, before the new answer lands", async () => {
    const mounted = mount({ reply: { history: [], sample: wireSample(1, 8) } });
    mounted.client.start();
    await settle();

    mounted.transport.failSubscribe();
    mounted.client.reconnect();
    // Not awaited: the frame between the reconnect and the answer is the one that must not keep
    // drawing the server that is gone.
    expect(mounted.client.connected()).toBe(false);
    // A checked value that arrived earlier is kept; it is drawn as stale, not as current.
    expect(mounted.client.sample()?.time).toBe(1);

    await settle();
    expect(mounted.client.connected()).toBe(false);
    expect(mounted.logs.lines()).toEqual(["resources.subscribe failed"]);
  });

  it("ignores a reconnect while it is stopped, arming no lease", () => {
    const mounted = mount({ reply: { history: [] } });
    mounted.client.reconnect();

    expect(mounted.transport.subscribes).toEqual([]);
    expect(mounted.transport.unsubscribes).toEqual([]);
    expect(mounted.clock.pending()).toBe(0);
  });

  it("logs a failed ack once, not once per sample", async () => {
    const mounted = mount({ reply: { history: [] } });
    mounted.transport.failAck();
    mounted.client.start();
    await settle();
    mounted.transport.deliver(wireSample(1));
    await settle();
    mounted.transport.deliver(wireSample(2));
    await settle();

    expect(mounted.transport.acks).toHaveLength(2);
    expect(mounted.logs.lines()).toEqual(["resources.ack failed"]);
  });

  it("keeps the last good sample when an event cannot be read, and acks nothing", async () => {
    const mounted = mount({ reply: { history: [], sample: wireSample(1, 8) } });
    mounted.client.start();
    await settle();

    mounted.transport.deliver({ time: "now", groups: [], system: {} });
    mounted.transport.deliver(undefined);
    await settle();

    expect(mounted.client.sample()?.time).toBe(1);
    expect(mounted.client.history()).toHaveLength(0);
    expect(mounted.transport.acks).toEqual([]);
  });

  it("unsubscribes on stop, disconnects the samples and leaves no timer", async () => {
    const mounted = mount({ reply: { history: [] } });
    mounted.client.start();
    await settle();
    mounted.transport.deliver(wireSample(4));
    await settle();
    expect(mounted.transport.attached()).toBe(true);

    mounted.client.stop();

    expect(mounted.transport.unsubscribes).toEqual(["gui-1"]);
    expect(mounted.transport.attached()).toBe(false);
    expect(mounted.clock.pending()).toBe(0);
    expect(mounted.client.running()).toBe(false);
    // A stopped client has nothing measured to show: the header draws nothing, not an old figure.
    expect(mounted.client.sample()).toBeUndefined();
    expect(mounted.client.history()).toEqual([]);
  });

  it("stops the lease when the module is disabled", async () => {
    const mounted = mount({ reply: { history: [] } });
    mounted.client.start();
    await settle();
    expect(mounted.clock.pending()).toBe(1);

    // What the slot asks on every draw: the module went off, so the answer is stop, not silence.
    expect(monitor.wanted({ committed: true, enabled: false, active: true })).toBe(false);
    mounted.client.stop();

    expect(mounted.clock.pending()).toBe(0);
    expect(mounted.transport.unsubscribes).toEqual(["gui-1"]);
  });
});

describe("wanted", () => {
  const cases: ReadonlyArray<
    readonly [{ committed: boolean; enabled: boolean; active: boolean | undefined }, boolean]
  > = [
    [{ committed: true, enabled: true, active: true }, true],
    // A host that sends no `active` is still showing the timeline.
    [{ committed: true, enabled: true, active: undefined }, true],
    // Nothing samples before the server has answered with the toggles.
    [{ committed: false, enabled: true, active: true }, false],
    [{ committed: true, enabled: false, active: true }, false],
    // The timeline is off screen: the slot keeps its figures and stops its lease.
    [{ committed: true, enabled: true, active: false }, false],
    [{ committed: false, enabled: false, active: false }, false],
  ];

  it.each(cases)("runs the slot for %j as %s", (state, expected) => {
    expect(monitor.wanted(state)).toBe(expected);
  });
});

describe("the constants the protocol is built on", () => {
  it("keeps the frozen lease and window, so both halves agree on the cadence", () => {
    // The server half is the frozen model: it drops a subscription after LEASE_MS of silence and
    // keeps HISTORY_LIMIT samples. A client that disagreed would either lose its lease between two
    // samples or draw a longer window than the server keeps. The literals are here too, because a
    // test that asks the module what its own lease is cannot notice the lease changing.
    expect(monitor.LEASE_MS).toBe(frozenLeaseMs);
    expect(monitor.LEASE_MS).toBe(3_000);
    expect(monitor.HISTORY_LIMIT).toBe(frozenHistoryLimit);
    expect(monitor.HISTORY_LIMIT).toBe(60);
  });
});
