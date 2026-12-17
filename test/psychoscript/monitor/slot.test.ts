import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";

// gui/features/monitor.js is plain CommonJS, loaded by the host's Rune runtime, so the tests load it
// the same way in plain Node. Everything that varies is injected: the window context, the host's
// `ui` nodes and the settings view are stubs, and `task` — the window half's documented scheduler
// global — is installed for the duration of a test. Nothing is mocked by module name.
const require = createRequire(import.meta.url);

type BastionJson =
  | null
  | boolean
  | number
  | string
  | readonly BastionJson[]
  | { readonly [key: string]: BastionJson };

type Settings = Readonly<{ agentFleet: boolean; resourceMonitor: boolean }>;

interface Node {
  readonly kind: string;
  readonly props: Readonly<Record<string, string | number | boolean | undefined>>;
  readonly children: ReadonlyArray<Node>;
  readonly content: string | undefined;
}

interface SettingsView {
  readonly values: () => Settings;
  readonly committed: () => boolean;
  readonly apply: (settings: BastionJson | undefined) => void;
}

interface SlotProps {
  readonly sessionId?: string;
  readonly directory?: string;
  readonly active?: boolean;
  readonly compact?: boolean;
}

interface SlotSpec {
  readonly id: string;
  readonly at: string;
  readonly render: (view: View, props: SlotProps) => Node | null;
}

type MemoVersion = string | number | boolean | null | undefined;

interface View {
  readonly Memo: (key: string, version: MemoVersion, build: () => Node | null) => Node | null;
}

interface ScriptSignal {
  readonly Fire: () => void;
  readonly Version: () => number;
}

interface Connection {
  readonly Connected: boolean;
  readonly Disconnect: () => void;
}

interface RpcAnswer {
  readonly ok: boolean;
  readonly status: number;
  readonly json?: BastionJson;
}

interface ServerEvent {
  readonly type: string;
  readonly data?: BastionJson;
}

interface ServerService {
  readonly Connected: StubSignal<boolean>;
  readonly RpcAsync: (rpcId: string, method: string, input?: BastionJson) => Promise<RpcAnswer>;
  readonly OnEvent: (
    prefix: string,
  ) => Readonly<{ Connect: (callback: (event: ServerEvent) => void) => Connection }>;
}

interface StubSignal<Arg> {
  readonly Connect: (callback: (arg: Arg) => void) => Connection;
  readonly fire: (arg: Arg) => void;
}

function stubSignal<Arg>(): StubSignal<Arg> {
  const callbacks: Array<(arg: Arg) => void> = [];
  return {
    Connect: (callback) => {
      callbacks.push(callback);
      return {
        Connected: true,
        Disconnect: () => {
          const at = callbacks.indexOf(callback);
          if (at >= 0) callbacks.splice(at, 1);
        },
      };
    },
    fire: (arg) => {
      for (const callback of callbacks) callback(arg);
    },
  };
}

interface ConsoleService {
  readonly Warn: (message: string, cause?: unknown) => void;
}

/** A routed session, as far as the slot's stop decision reads one: whether any is shown. */
interface HostSession {
  readonly id: string;
}

/** The two members of the host's `Sessions` service the slot reads. */
interface SessionsService {
  readonly Routed: () => HostSession | null;
  readonly RoutedChanged: StubSignal<HostSession | undefined>;
}

type Service = ServerService | ConsoleService | SessionsService;

interface StubContext {
  readonly CreateSignal: () => ScriptSignal;
  readonly GetService: (name: string) => Service;
  readonly Disposing: { readonly Connect: (callback: () => void) => { Connected: boolean } };
  readonly AddSlot: (spec: SlotSpec) => { readonly Withdraw: () => void };
}

interface SlotDeps {
  readonly ui?: RecordedUi;
  readonly settings?: SettingsView;
  /** The window's redraw signal: a version to key a memo on, and a fire to answer without one. */
  readonly changed?: Readonly<{
    Version: () => number;
    Connect: (callback: () => void) => Connection;
  }>;
}

interface SlotModule {
  readonly register: (ctx: StubContext, deps?: SlotDeps) => { readonly Withdraw: () => void };
}

// SAFETY: gui/features/monitor.js is plain CommonJS, so a runtime require is the only loader; the
// declared shape repeats what the module hands the host, and these tests check it by behavior.
const monitor = require("../../../gui/features/monitor.js") as SlotModule;
const settingsModule = require("../../../gui/lib/settings.js") as {
  readonly createSettingsView: (
    transport: {
      readonly get: () => Promise<BastionJson | undefined>;
      readonly set: () => Promise<BastionJson | undefined>;
    },
    notify: () => void,
  ) => SettingsView;
};

const BOTH_ON: Settings = { agentFleet: true, resourceMonitor: true };
const ONLY_FLEET: Settings = { agentFleet: true, resourceMonitor: false };

/** Records every node a render built, its children included, so a test reads the drawn tree. */
interface RecordedUi {
  readonly row: (props: Node["props"], children?: ReadonlyArray<Node>) => Node;
  readonly box: (props: Node["props"], children?: ReadonlyArray<Node>) => Node;
  readonly text: (content: string, props?: Node["props"]) => Node;
}

/** `Array.isArray` narrows neither side cleanly on a readonly array, so the stub says which it is. */
function isChildren(
  value: Node["props"] | ReadonlyArray<Node> | undefined,
): value is ReadonlyArray<Node> | undefined {
  return value === undefined || Array.isArray(value);
}

function recordingUi(): RecordedUi {
  // `ui.row` and `ui.box` take either `(props, children)` or `(style, props, children)`, as the
  // contract declares them; the module uses the second form for a frozen style plus its own `key`.
  function container(kind: string) {
    return (
      first: Node["props"],
      second?: Node["props"] | ReadonlyArray<Node>,
      third?: ReadonlyArray<Node>,
    ): Node => {
      if (isChildren(second)) {
        return { kind, props: first, children: second ?? [], content: undefined };
      }
      return { kind, props: { ...first, ...second }, children: third ?? [], content: undefined };
    };
  }
  return {
    row: container("row"),
    box: container("box"),
    text: (content, props = {}) => ({ kind: "text", props, children: [], content }),
  };
}

interface TaskEntry {
  readonly seconds: number;
  readonly run: () => void;
}

interface FakeTasks {
  readonly pending: () => number;
  /** Runs the wakes armed for exactly `seconds`, leaving the rest of the schedule alone. */
  readonly run: (seconds: number) => void;
  readonly remove: () => void;
}

function fakeTasks(): FakeTasks {
  const live = new Map<number, TaskEntry>();
  let next = 1;
  // SAFETY: `task` is the window half's documented global (api.md:45-55); this supplies it for the
  // duration of a test instead of waiting on a real frame clock.
  (globalThis as unknown as { task: unknown }).task = {
    delay: (seconds: number, run: () => void) => {
      const id = next;
      next += 1;
      live.set(id, { seconds, run });
      return id;
    },
    cancel: (id: number) => {
      live.delete(id);
    },
  };
  return {
    pending: () => live.size,
    run(seconds) {
      const due: TaskEntry[] = [];
      live.forEach((entry, id) => {
        if (entry.seconds !== seconds) return;
        due.push(entry);
        live.delete(id);
      });
      for (const entry of due) entry.run();
    },
    remove() {
      // SAFETY: the same global this test installed, removed again so it cannot leak into another.
      delete (globalThis as unknown as { task?: unknown }).task;
    },
  };
}

/** Resolves after the subscribe round trip's promises have run. */
function flush(): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

function wireSample(time: number, cpuPct: number, memory = 512 * 1024 * 1024): BastionJson {
  return {
    time,
    groups: [
      { id: "opencode", memory, processes: 2, cpuPct },
      { id: "harness", memory: 0, processes: 0 },
      { id: "mcp", memory: 0, processes: 0 },
      { id: "shared", memory: 0, processes: 0 },
      { id: "unattributed", memory: 0, processes: 0 },
    ],
    system: { usedMemory: 1, totalMemory: 2 },
  };
}

function texts(node: Node | null): ReadonlyArray<string> {
  if (node === null) return [];
  const found: string[] = node.content === undefined ? [] : [node.content];
  for (const child of node.children) found.push(...texts(child));
  return found;
}

function ofKind(node: Node | null, kind: string): ReadonlyArray<Node> {
  if (node === null) return [];
  const found: Node[] = node.kind === kind ? [node] : [];
  for (const child of node.children) found.push(...ofKind(child, kind));
  return found;
}

interface Harness {
  readonly settings: SettingsView;
  readonly tasks: FakeTasks;
  readonly subscribes: () => number;
  readonly unsubscribes: () => number;
  readonly logs: () => ReadonlyArray<string>;
  readonly emit: (sample: BastionJson) => void;
  /** The host's connection signal, as a server switch or a restart would fire it. */
  readonly connected: (on: boolean) => void;
  /** Routes another session, or none, as the window does: `RoutedChanged` fires with the same. */
  readonly routeTo: (session: HostSession | null) => void;
  readonly render: (props: SlotProps) => Node | null;
  readonly failSubscribe: () => void;
  readonly dispose: () => void;
}

interface HarnessOptions {
  readonly settings?: Settings;
  readonly history?: readonly BastionJson[];
  /** False models the frames before the server has answered the settings read. */
  readonly settingsAnswered?: boolean;
}

function harness(options: HarnessOptions = {}): Harness {
  const tasks = fakeTasks();
  const disposers: Array<() => void> = [];
  const logs: string[] = [];
  const listeners: EventEntry[] = [];
  const slots: SlotSpec[] = [];
  const answers = new Map<string, BastionJson>([
    ["resources.subscribe", { history: options.history ?? [] }],
    ["resources.ack", {}],
    ["resources.unsubscribe", {}],
  ]);
  let failing = false;
  let subscribes = 0;
  let unsubscribes = 0;
  const connection = stubSignal<boolean>();
  const routedChanged = stubSignal<HostSession | undefined>();
  let routed: HostSession | null = { id: "ses_root" };

  const server = {
    Connected: connection,
    RpcAsync: async (_rpcId: string, method: string) => {
      // Every call the window makes is counted, refused or not: the question these tests ask is
      // whether the subscribes went out, not which of them the server answered.
      if (method === "resources.subscribe") subscribes += 1;
      if (method === "resources.unsubscribe") unsubscribes += 1;
      if (failing && method === "resources.subscribe") return { ok: false, status: 500 };
      return { ok: true, status: 200, json: answers.get(method) ?? {} };
    },
    OnEvent: (prefix: string) => ({
      Connect: (callback: (event: ServerEvent) => void) => {
        listeners.push({ prefix, callback });
        return {
          Connected: true,
          Disconnect: () => {
            for (const entry of listeners) {
              if (entry.callback === callback) listeners.splice(listeners.indexOf(entry), 1);
            }
          },
        };
      },
    }),
  };
  const sessions: SessionsService = {
    Routed: () => routed,
    RoutedChanged: routedChanged,
  };
  const ctx: StubContext & { AddSlot: (spec: SlotSpec) => { Withdraw: () => void } } = {
    CreateSignal: () => {
      let version = 0;
      return {
        Fire: () => {
          version += 1;
        },
        Version: () => version,
      };
    },
    GetService: (name: string) => {
      if (name === "Console") {
        return {
          Warn: (message: string) => {
            logs.push(message);
          },
        };
      }
      if (name === "Sessions") return sessions;
      return server;
    },
    Disposing: {
      Connect: (callback: () => void) => {
        disposers.push(callback);
        return { Connected: true };
      },
    },
    AddSlot: (spec) => {
      slots.push(spec);
      return { Withdraw: () => undefined };
    },
  };

  let changedVersion = 0;
  /** What `shared.changed` fires: the wiring's own signal is a script signal the page can connect. */
  const changedCallbacks: Array<() => void> = [];
  const changed: SlotDeps["changed"] = {
    Version: () => changedVersion,
    Connect: (callback) => {
      changedCallbacks.push(callback);
      return { Connected: true, Disconnect: () => undefined };
    },
  };
  const stored = options.settings ?? BOTH_ON;
  // The real settings model, committed by an answer as the window wiring commits it after a read.
  const settings = settingsModule.createSettingsView(
    { get: async () => stored, set: async () => stored },
    () => {
      changedVersion += 1;
      for (const callback of changedCallbacks) callback();
    },
  );
  // A read that has not answered yet is the state every frame before it sees, and one the harness
  // has to be able to model: the wiring applies the answer, a test that skips it never does.
  if (options.settingsAnswered !== false) settings.apply(stored);

  monitor.register(ctx, { ui: recordingUi(), settings, changed } as SlotDeps);
  const spec = slots[0];
  if (spec === undefined) throw new Error("the slot was not registered");
  // The stub always builds: these tests read what a draw produces, not when the host skips one.
  const view: View = { Memo: (_key, _version, build) => build() };
  return {
    settings,
    tasks,
    subscribes: () => subscribes,
    unsubscribes: () => unsubscribes,
    logs: () => logs,
    emit: (sample) => {
      for (const entry of listeners) entry.callback({ type: entry.prefix, data: sample });
    },
    connected: (on) => {
      connection.fire(on);
    },
    routeTo: (session) => {
      routed = session;
      routedChanged.fire(session ?? undefined);
    },
    render: (props) => spec.render(view, props),
    failSubscribe: () => {
      failing = true;
    },
    dispose: () => {
      for (const disposer of disposers) disposer();
    },
  };
}

interface EventEntry {
  readonly prefix: string;
  readonly callback: (event: ServerEvent) => void;
}

describe("the session header slot", () => {
  let mounted: FakeTasks | undefined;

  afterEach(() => {
    mounted?.remove();
    mounted = undefined;
  });

  it("draws nothing before the first sample arrives", async () => {
    const page = harness({ history: [wireSample(1, 8)] });
    mounted = page.tasks;
    page.render({ active: true });
    page.tasks.run(0);
    await flush();

    // The subscription exists, but a header with no sample has nothing true to say about it.
    expect(page.subscribes()).toBe(1);
    expect(page.render({ active: true })).toBeNull();
  });

  it("draws the CPU and the memory used, with the minute's trend beside them", async () => {
    const page = harness({ history: [wireSample(1, 8)] });
    mounted = page.tasks;
    page.render({ active: true });
    page.tasks.run(0);
    await flush();
    page.emit(wireSample(2, 30));
    const drawn = page.render({ active: true });

    expect(texts(drawn)).toEqual(["CPU", "30%", "RAM", "512 MB"]);
    // Two samples scaled to the window's own peak of 30% at the readout's 14 points.
    expect(ofKind(drawn, "box").map((bar) => bar.props.h)).toEqual([4, 14]);
    // Two samples are two seconds: the minute is named only once a minute of samples backs it.
    expect(drawn?.props.label).toBe("Resource Monitor: CPU 30%, RAM 512 MB, peak 30%");
  });

  it("names the minute once the window holds a minute of samples", async () => {
    // The full window, as the server hands it back on a subscribe: 60 ticks at the one-second cadence.
    const full = Array.from({ length: 60 }, (_unused, index) => wireSample(index + 1, 30));
    const page = harness({ history: full });
    mounted = page.tasks;
    page.render({ active: true });
    page.tasks.run(0);
    await flush();
    // The newest tick: the window keeps its 60 samples and drops the oldest.
    page.emit(wireSample(61, 30));
    const drawn = page.render({ active: true });

    expect(ofKind(drawn, "box")).toHaveLength(60);
    expect(drawn?.props.label).toBe(
      "Resource Monitor: CPU 30%, RAM 512 MB, peak 30% over the last 60 seconds",
    );
  });

  it("drops the memory figure in the compact form, keeping the CPU one", async () => {
    const page = harness({ history: [wireSample(1, 8)] });
    mounted = page.tasks;
    page.render({ active: true, compact: true });
    page.tasks.run(0);
    await flush();
    page.emit(wireSample(2, 30));
    const drawn = page.render({ active: true, compact: true });

    expect(texts(drawn)).toEqual(["CPU", "30%"]);
    expect(drawn?.props.label).toBe("Resource Monitor: CPU 30%, peak 30%");
  });

  it("shows dashes once the stream goes stale instead of the last numbers", async () => {
    const page = harness({ history: [wireSample(1, 8)] });
    mounted = page.tasks;
    page.render({ active: true });
    page.tasks.run(0);
    await flush();
    page.emit(wireSample(2, 30));

    // The host went silent: the lease lapses and the resubscribe that follows fails.
    page.failSubscribe();
    page.tasks.run(3);
    await flush();
    const drawn = page.render({ active: true });

    expect(texts(drawn)).toEqual(["CPU", "—", "RAM", "—"]);
    expect(page.logs()).toEqual(["[bastion] resources.subscribe failed"]);
  });

  it("samples only while the module is on, and stops its lease when it goes off", async () => {
    const page = harness({ settings: ONLY_FLEET, history: [wireSample(1, 8)] });
    mounted = page.tasks;
    page.render({ active: true });
    page.tasks.run(0);
    await flush();
    // The module is off: no subscription, so the collector never starts for this window.
    expect(page.subscribes()).toBe(0);

    page.settings.apply(BOTH_ON);
    page.render({ active: true });
    page.tasks.run(0);
    await flush();
    expect(page.subscribes()).toBe(1);

    page.settings.apply(ONLY_FLEET);
    page.render({ active: true });
    page.tasks.run(0);
    expect(page.unsubscribes()).toBe(1);
    // No lease is left armed, and nothing measured is left to draw.
    expect(page.tasks.pending()).toBe(0);
    expect(page.render({ active: true })).toBeNull();
  });

  it("stops sampling when the timeline leaves the screen, and unsubscribes on dispose", async () => {
    const page = harness({ history: [wireSample(1, 8)] });
    mounted = page.tasks;
    page.render({ active: true });
    page.tasks.run(0);
    await flush();

    page.render({ active: false });
    page.tasks.run(0);
    expect(page.unsubscribes()).toBe(1);
    expect(page.tasks.pending()).toBe(0);

    page.render({ active: true });
    page.tasks.run(0);
    await flush();
    page.dispose();
    expect(page.unsubscribes()).toBe(2);
    expect(page.tasks.pending()).toBe(0);
  });

  // The settings and route handlers run outside any frame, so a withdrawn half must close itself to
  // them as it does to a late frame: starting again would subscribe a server nothing reads.
  it("keeps a withdrawn half closed when the settings change afterwards", async () => {
    const page = harness({ history: [wireSample(1, 8)] });
    mounted = page.tasks;
    page.render({ active: true });
    page.tasks.run(0);
    await flush();
    expect(page.subscribes()).toBe(1);

    page.dispose();
    expect(page.unsubscribes()).toBe(1);

    page.settings.apply(BOTH_ON);
    page.tasks.run(0);
    await flush();

    expect(page.subscribes()).toBe(1);
    expect(page.tasks.pending()).toBe(0);
  });

  it("keeps sampling while any mounted header's timeline is on screen", async () => {
    const page = harness({ history: [wireSample(1, 8)] });
    mounted = page.tasks;
    page.render({ sessionId: "ses_a", active: true });
    page.tasks.run(0);
    await flush();
    expect(page.subscribes()).toBe(1);

    // A second session's header, drawn with its timeline away. Its frame is the last one written and
    // it must not stop sampling for the header that is on screen.
    page.render({ sessionId: "ses_b", active: false });
    page.tasks.run(0);
    expect(page.unsubscribes()).toBe(0);

    // The other order proves the same thing from the other side.
    page.render({ sessionId: "ses_b", active: true });
    page.render({ sessionId: "ses_a", active: false });
    page.tasks.run(0);
    expect(page.unsubscribes()).toBe(0);

    // With every mounted header away, the server stops sampling for this window.
    page.render({ sessionId: "ses_b", active: false });
    page.tasks.run(0);
    expect(page.unsubscribes()).toBe(1);
  });

  // The module can be turned off from the TUI while this window draws no header at all, so no frame
  // follows the change. Without an answer for that, the lease would resubscribe forever for a module
  // that is off: the server answers `{history: []}` and sends no sample to renew it.
  it("stops its lease for a settings change that no frame follows", async () => {
    const page = harness({ history: [wireSample(1, 8)] });
    mounted = page.tasks;
    page.render({ active: true });
    page.tasks.run(0);
    await flush();
    expect(page.subscribes()).toBe(1);

    // Nothing renders after this: the window shows no header to render.
    page.settings.apply(ONLY_FLEET);
    page.tasks.run(0);
    await flush();

    expect(page.unsubscribes()).toBe(1);
    expect(page.tasks.pending()).toBe(0);
    expect(page.subscribes()).toBe(1);
  });

  // Home draws no header, so the entry the mounted one wrote is stale and no frame will say so.
  it("stops sampling when the window routes no session", async () => {
    const page = harness({ history: [wireSample(1, 8)] });
    mounted = page.tasks;
    page.render({ sessionId: "ses_a", active: true });
    page.tasks.run(0);
    await flush();
    expect(page.subscribes()).toBe(1);

    // Another session's route keeps every entry: several tabs' headers can be mounted at once, and
    // one of them is still on screen.
    page.routeTo({ id: "ses_b" });
    page.tasks.run(0);
    expect(page.unsubscribes()).toBe(0);

    page.routeTo(null);
    page.tasks.run(0);
    await flush();

    expect(page.unsubscribes()).toBe(1);
    expect(page.tasks.pending()).toBe(0);
  });

  // The control for both: an answer with nothing to change leaves the subscription and its lease.
  it("keeps sampling for a settings answer while the module is on and a session is shown", async () => {
    const page = harness({ history: [wireSample(1, 8)] });
    mounted = page.tasks;
    page.render({ active: true });
    page.tasks.run(0);
    await flush();
    expect(page.subscribes()).toBe(1);

    page.settings.apply(BOTH_ON);
    page.tasks.run(0);
    await flush();

    expect(page.subscribes()).toBe(1);
    expect(page.unsubscribes()).toBe(0);
    expect(page.tasks.pending()).toBe(1);
  });

  it("starts over at once when the host reports a new connection", async () => {
    const page = harness({ history: [wireSample(1, 8)] });
    mounted = page.tasks;
    page.render({ active: true });
    page.tasks.run(0);
    await flush();
    page.emit(wireSample(2, 30));
    expect(page.subscribes()).toBe(1);

    // A new server, as the frozen client's effect re-ran on the new rpc: the figures on screen are
    // the old server's, so the readout goes to dashes and the subscription is sent again at once —
    // no three seconds of silence wait.
    page.failSubscribe();
    page.connected(true);
    await flush();
    const drawn = page.render({ active: true });

    expect(page.subscribes()).toBe(2);
    expect(page.unsubscribes()).toBe(1);
    expect(texts(drawn)).toEqual(["CPU", "—", "RAM", "—"]);

    // The new server's samples are read: the event path was attached to this connection.
    page.emit(wireSample(4, 45));
    expect(texts(page.render({ active: true }))).toEqual(["CPU", "45%", "RAM", "512 MB"]);
  });

  it("keeps the subscription closed until the server has answered with its settings", async () => {
    const page = harness({ settingsAnswered: false });
    mounted = page.tasks;
    expect(page.render({ active: true })).toBeNull();
    page.tasks.run(0);
    await flush();

    // Nothing is known about the module yet: no subscribe, no lease, and no frame to draw.
    expect(page.subscribes()).toBe(0);
    expect(page.tasks.pending()).toBe(0);
    expect(page.render({ active: true })).toBeNull();

    // The wiring applies the answer it reads; the next frame starts the one subscription.
    page.settings.apply(BOTH_ON);
    page.render({ active: true });
    page.tasks.run(0);
    await flush();
    expect(page.subscribes()).toBe(1);
  });

  it("draws nothing when the wiring has handed it only part of what it needs", () => {
    const tasks = fakeTasks();
    mounted = tasks;
    const specs: SlotSpec[] = [];
    const ctx: StubContext = {
      CreateSignal: () => ({ Fire: () => undefined, Version: () => 0 }),
      GetService: (name: string) => {
        if (name === "Console") return { Warn: () => undefined };
        if (name === "Sessions") {
          return { Routed: () => null, RoutedChanged: stubSignal<HostSession | undefined>() };
        }
        return {
          Connected: stubSignal<boolean>(),
          RpcAsync: async () => {
            throw new Error("an inert slot must not call the server");
          },
          OnEvent: () => ({
            Connect: () => ({ Connected: true, Disconnect: () => undefined }),
          }),
        };
      },
      Disposing: { Connect: () => ({ Connected: true }) },
      AddSlot: (spec) => {
        specs.push(spec);
        return { Withdraw: () => undefined };
      },
    };
    const view: View = { Memo: (_key, _version, build) => build() };
    const shared = settingsModule.createSettingsView(
      { get: async () => BOTH_ON, set: async () => BOTH_ON },
      () => undefined,
    );
    shared.apply(BOTH_ON);
    // Both shapes a partial hand-over takes: the nodes without the shared view, and the shared view
    // without the nodes — the hand-over the wiring made before it passed `ui` along. Neither may
    // require a host module, call the server, or read a version off a view it was not handed.
    const partials: ReadonlyArray<SlotDeps> = [
      { ui: recordingUi() },
      {
        settings: shared,
        changed: {
          Version: () => 0,
          Connect: () => ({ Connected: true, Disconnect: () => undefined }),
        },
      },
    ];

    for (const deps of partials) {
      specs.length = 0;
      monitor.register(ctx, deps);

      // The slot exists for the host, so the readout appears once the rest of the hand-over does;
      // until then it draws nothing at all.
      expect(specs).toHaveLength(1);
      expect(specs[0]?.at).toBe("session.header");
      expect(specs[0]?.render(view, { active: true })).toBeNull();
      expect(tasks.pending()).toBe(0);
    }
  });
});
