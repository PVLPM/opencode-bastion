import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

import { createSampler } from "../../../src/modules/resource-monitor/server/sampler";
import { rawSnapshot } from "../../modules/resource-monitor/fixtures";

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
  /** Holds every unsubscribe until `releaseUnsubscribe`. */
  readonly holdUnsubscribes: () => void;
  readonly releaseUnsubscribe: () => void;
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
  let holdingLeave = false;
  const leaving: Array<() => void> = [];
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
      if (holdingLeave) {
        await new Promise<void>((resolve) => {
          leaving.push(resolve);
        });
      }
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
    holdUnsubscribes: () => {
      holdingLeave = true;
    },
    releaseUnsubscribe: () => {
      for (const resolve of leaving.splice(0)) resolve();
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

  it("re-subscribes when the host goes silent for a lease", async () => {
    const mounted = mount({ reply: { history: [] } });
    mounted.client.start();
    await settle();
    expect(mounted.transport.subscribes).toHaveLength(1);

    mounted.clock.fire();
    await settle();

    // The same id renews the lease on the server; an unsubscribe would only race it.
    expect(mounted.transport.unsubscribes).toEqual([]);
    expect(mounted.transport.subscribes).toHaveLength(2);
    expect(mounted.client.connected()).toBe(true);
  });

  it("starts the stream over when the host hands out a new connection", async () => {
    const mounted = mount({ reply: { history: [], sample: wireSample(1, 8) } });
    mounted.client.start();
    await settle();
    expect(mounted.client.connected()).toBe(true);

    mounted.client.reconnect();
    await settle();

    // The reconnect may reach the same server, so it sends no unsubscribe, and exactly one lease is
    // armed afterwards.
    expect(mounted.transport.unsubscribes).toEqual([]);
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

  const documents: BastionJson = [{ info: { plugins: ["hindsight"] } }];
  const attributed: BastionJson = { mcp: [], endpoints: [], plugins: ["hindsight"] };

  /** A config read that stays pending until the test settles it. */
  function heldConfig() {
    const reads: Array<{ resolve: () => void; reject: () => void }> = [];
    const config = () =>
      new Promise<BastionJson>((resolve, reject) => {
        reads.push({
          resolve: () => resolve(documents),
          reject: () => reject(new Error("down")),
        });
      });
    return { config, reads };
  }

  it("subscribes without the config after a lease, and sends it once when it lands", async () => {
    const held = heldConfig();
    const mounted = mount({ config: held.config });
    mounted.client.start();
    mounted.clock.fire();
    mounted.clock.fire();
    await settle();
    expect(mounted.transport.subscribes.map((call) => call.config)).toEqual([undefined, undefined]);
    expect(held.reads).toHaveLength(1);

    held.reads[0]?.resolve();
    await settle();
    expect(mounted.transport.subscribes.map((call) => call.config)).toEqual([
      undefined,
      undefined,
      attributed,
    ]);

    // A retry carries what was parsed last without waiting, and an unchanged read adds no call.
    mounted.clock.fire();
    held.reads[1]?.resolve();
    await settle();
    expect(mounted.transport.subscribes).toHaveLength(4);
    expect(mounted.transport.subscribes[3]?.config).toEqual(attributed);
  });

  it("subscribes at once when the config read is rejected", async () => {
    const held = heldConfig();
    const mounted = mount({ config: held.config });
    mounted.client.start();
    held.reads[0]?.reject();
    await settle();

    expect(mounted.transport.subscribes).toEqual([{ client: "gui-1", config: undefined }]);
    expect(mounted.logs.lines()).toEqual(["resources.config failed"]);
    expect(mounted.client.connected()).toBe(true);
  });

  it("accepts an answer that arrives after the lease already retried", async () => {
    const mounted = mount();
    mounted.transport.holdSubscribes();
    mounted.client.start();
    mounted.clock.fire();

    mounted.transport.resolveSubscribe(0, { history: [], sample: wireSample(2) });
    await settle();

    expect(mounted.client.sample()?.time).toBe(2);
    expect(mounted.client.connected()).toBe(true);
  });

  it("never lets an older answer replace a newer one", async () => {
    const mounted = mount();
    mounted.transport.holdSubscribes();
    mounted.client.start();
    mounted.clock.fire();

    mounted.transport.resolveSubscribe(1, { history: [], sample: wireSample(4) });
    await settle();
    mounted.transport.resolveSubscribe(0, { history: [], sample: wireSample(2) });
    await settle();

    expect(mounted.client.sample()?.time).toBe(4);
  });

  it("keeps the samples the stream delivered while the answer was on its way", async () => {
    const mounted = mount();
    mounted.transport.holdSubscribes();
    mounted.client.start();
    mounted.transport.deliver(wireSample(3));
    mounted.transport.deliver(wireSample(4));

    mounted.transport.resolveSubscribe(0, {
      history: [wireSample(1), wireSample(2), wireSample(3)],
      sample: wireSample(3),
    });
    await settle();

    expect(mounted.client.history().map((sample) => sample.time)).toEqual([1, 2, 3, 4]);
    expect(mounted.client.sample()?.time).toBe(4);
  });

  it("does not call an old figure fresh on an answer that carries no sample", async () => {
    const mounted = mount({ reply: { history: [], sample: wireSample(1) } });
    mounted.client.start();
    await settle();
    mounted.transport.answer({ history: [] });

    mounted.clock.fire();
    await settle();

    expect(mounted.client.connected()).toBe(false);
  });

  // Three answers may be nine seconds late; past that, more calls only load a busy host. One probe
  // every fifth lease still gets past calls that never settle.
  it("bounds the unanswered subscribes and still probes past hung ones", async () => {
    const mounted = mount();
    mounted.transport.holdSubscribes();
    mounted.client.start();
    for (let lease = 0; lease < 12; lease += 1) mounted.clock.fire();
    expect(mounted.transport.subscribes).toHaveLength(5);

    mounted.transport.resolveSubscribe(4, { history: [], sample: wireSample(9) });
    await settle();
    expect(mounted.client.sample()?.time).toBe(9);
    mounted.clock.fire();
    expect(mounted.transport.subscribes).toHaveLength(6);
  });

  /** The real sampler behind the transport, with unsubscribes delivered only on `release`. */
  function samplerBehind() {
    const sampler = createSampler({
      collect: () => rawSnapshot([]),
      attribute: () => ({ groups: new Map(), names: new Map(), remote: [] }),
      cores: () => 8,
      emit: () => {},
      schedule: () => () => {},
      log: () => {},
    });
    const late: Array<() => void> = [];
    const clock = fakeClock();
    const client = monitor.createMonitorClient({
      client: "gui-1",
      transport: {
        subscribe: async (id) => {
          sampler.subscribe(id);
          return { history: [] };
        },
        ack: async () => ({}),
        unsubscribe: (id) =>
          new Promise((resolve) => {
            late.push(() => {
              sampler.unsubscribe(id);
              resolve({});
            });
          }),
        onSample: () => ({ Disconnect: () => {} }),
      },
      schedule: clock.schedule,
      log: () => {},
      onChange: () => {},
    });
    return {
      sampler,
      client,
      clock,
      release: () => {
        for (const run of late.splice(0)) run();
      },
    };
  }

  it.each([
    ["a lapsed lease", (run: ReturnType<typeof samplerBehind>) => run.clock.fire()],
    ["a reconnect", (run: ReturnType<typeof samplerBehind>) => run.client.reconnect()],
    [
      "a stop and a start",
      (run: ReturnType<typeof samplerBehind>) => {
        run.client.stop();
        run.client.start();
      },
    ],
    [
      "a stop, a start and a lease",
      (run: ReturnType<typeof samplerBehind>) => {
        run.client.stop();
        run.client.start();
        run.clock.fire();
      },
    ],
  ])("stays subscribed when the server is late with an unsubscribe: %s", async (_name, act) => {
    const run = samplerBehind();
    run.client.start();
    await settle();
    act(run);
    await settle();
    run.release();
    await settle();

    expect(run.sampler.clients()).toBe(1);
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
