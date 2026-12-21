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

type Handler = (...args: never[]) => void;
/** A host event as a test delivers it: a flat record of primitives. */
type HostEvent = Readonly<Record<string, string | number | boolean | undefined>>;
/** One canvas draw command, as much as these tests read back. */
interface CanvasCommand {
  readonly kind: string;
  readonly from?: readonly number[];
  readonly to?: readonly number[];
  readonly d?: string;
  readonly color?: string;
  readonly stroke?: string;
  readonly width?: number;
  readonly strokeWidth?: number;
  readonly join?: string;
  readonly cap?: string;
}
/** Anything a recorded node's props hold: primitives, handlers and the contract's small values. */
type PropValue =
  | string
  | number
  | boolean
  | undefined
  | Handler
  | HostEvent
  | ReadonlyArray<number>
  | ReadonlyArray<string>
  | ReadonlyArray<CanvasCommand>;

interface Node {
  readonly kind: string;
  readonly props: Readonly<Record<string, PropValue>>;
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
  readonly RequestAsync: (method: string, path: string) => Promise<RpcAnswer>;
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

interface SystemService {
  readonly RandomId: () => string;
}

interface PopoverOpenSpec {
  readonly id: string;
  readonly anchorKey?: string;
  readonly triggerKey?: string;
  readonly side?: string;
  readonly align?: string;
  readonly gap?: number;
}

interface PopoverService {
  readonly Open: (spec: PopoverOpenSpec) => void;
  readonly Close: () => void;
  readonly IsOpen: (id: string) => boolean;
}

interface StoreValue<T> {
  readonly Get: () => T;
  readonly Set: (value: T) => void;
  readonly Version: () => number;
  readonly Changed: StubSignal<T>;
}

interface StoreService {
  readonly Value: (name: string, initial: readonly string[]) => StoreValue<readonly string[]>;
}

interface PopoverSpec {
  readonly id: string;
  readonly title?: string;
  readonly width?: number;
  readonly render: (view: View, props: { readonly data?: BastionJson }) => Node | null;
}

type Service =
  | ServerService
  | ConsoleService
  | SessionsService
  | SystemService
  | PopoverService
  | StoreService;

interface StubContext {
  readonly CreateSignal: () => ScriptSignal;
  readonly GetService: (name: string) => Service;
  readonly Disposing: { readonly Connect: (callback: () => void) => { Connected: boolean } };
  readonly AddSlot: (spec: SlotSpec) => { readonly Withdraw: () => void };
  readonly AddPopover: (spec: PopoverSpec) => { readonly Withdraw: () => void };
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
  readonly row: (
    first: Node["props"],
    second?: Node["props"] | ReadonlyArray<Node>,
    third?: ReadonlyArray<Node>,
  ) => Node;
  readonly col: (
    first: Node["props"],
    second?: Node["props"] | ReadonlyArray<Node>,
    third?: ReadonlyArray<Node>,
  ) => Node;
  readonly box: (
    first: Node["props"],
    second?: Node["props"] | ReadonlyArray<Node>,
    third?: ReadonlyArray<Node>,
  ) => Node;
  readonly frame: (
    first: Node["props"],
    second?: Node["props"] | ReadonlyArray<Node>,
    third?: ReadonlyArray<Node>,
  ) => Node;
  readonly text: (content: string, style?: Node["props"], props?: Node["props"]) => Node;
  readonly icon: (name: string, style?: Node["props"], props?: Node["props"]) => Node;
  readonly iconButton: (props: Node["props"]) => Node;
  readonly metric: (props: Node["props"]) => Node;
  readonly canvas: (props: Node["props"], children?: ReadonlyArray<Node>) => Node;
  readonly progressBar: (props: Node["props"]) => Node;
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
  function leaf(kind: string) {
    return (props: Node["props"], children: ReadonlyArray<Node> = []): Node => ({
      kind,
      props,
      children,
      content: undefined,
    });
  }
  return {
    row: container("row"),
    col: container("col"),
    box: container("box"),
    frame: container("frame"),
    text: (content, style = {}, props = {}) => ({
      kind: "text",
      props: { ...style, ...props },
      children: [],
      content,
    }),
    icon: (name, style = {}, props = {}) => ({
      kind: "icon",
      props: { ...style, ...props, name },
      children: [],
      content: undefined,
    }),
    iconButton: leaf("iconButton"),
    metric: leaf("metric"),
    canvas: leaf("canvas"),
    progressBar: leaf("progressBar"),
  };
}

interface TaskEntry {
  readonly seconds: number;
  readonly run: () => void;
}

interface FakeTasks {
  readonly pending: (seconds?: number) => number;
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
    pending: (seconds) => {
      if (seconds === undefined) return live.size;
      let count = 0;
      live.forEach((entry) => {
        if (entry.seconds === seconds) count += 1;
      });
      return count;
    },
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

function wireSample(
  time: number,
  cpuPct: number,
  memory = 512 * 1024 * 1024,
  rows?: readonly BastionJson[],
): BastionJson {
  const base = {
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
  return rows === undefined ? base : { ...base, rows };
}

/** Two OpenCode rows (one with a detail line) and one configured remote MCP row. */
function wireRows(cpu1: number, cpu2: number): readonly BastionJson[] {
  return [
    {
      key: "process-1",
      group: "opencode",
      label: "Server · pid 101",
      depth: 0,
      memory: 256 * 1024 * 1024,
      cpuPct: cpu1,
    },
    {
      key: "process-2",
      group: "opencode",
      label: "Server + JS plugins (shared runtime)",
      depth: 1,
      memory: 64 * 1024 * 1024,
      cpuPct: cpu2,
      detail: "opencode-bastion",
    },
    { key: "process-3", group: "mcp", label: "remote-mcp", depth: 0, remote: true },
  ];
}

const WIRE_ROWS = wireRows(12, 3);

/**
 * The shape `GET /api/config` answers: configuration documents, each with an `info` object, plus
 * directory entries that carry no config. The host's own `config.get` route returns exactly this
 * list, lowest priority first.
 */
const CONFIG_DOCUMENTS: BastionJson = [
  {
    type: "document",
    path: "opencode.json",
    info: {
      mcp: { servers: { docs: { type: "remote", url: "https://mcp.example.com/sse" } } },
      plugins: [{ package: "opencode-bastion", options: { url: "http://localhost:9078/" } }],
    },
  },
  { type: "directory", path: "/work" },
];

/** What a drawn tree reads: text content, and the text a metric shows. */
function texts(node: Node | null): ReadonlyArray<string> {
  if (node === null) return [];
  const shown =
    node.content !== undefined
      ? [node.content]
      : Object.prototype.toString.call(node.props.text) === "[object String]"
        ? [String(node.props.text)]
        : [];
  const found: string[] = [...shown];
  for (const child of node.children) found.push(...texts(child));
  return found;
}

function ofKind(node: Node | null, kind: string): ReadonlyArray<Node> {
  if (node === null) return [];
  const found: Node[] = node.kind === kind ? [node] : [];
  for (const child of node.children) found.push(...ofKind(child, kind));
  return found;
}

/** Every node of a drawn tree, in creation order. */
function walk(node: Node | null): ReadonlyArray<Node> {
  if (node === null) return [];
  const found: Node[] = [node];
  for (const child of node.children) found.push(...walk(child));
  return found;
}

/** The one node carrying `key`, whatever its kind. */
function atKey(node: Node | null, key: string): Node | undefined {
  return walk(node).find((entry) => entry.props.key === key);
}

/** The readout's key for one session: the host draws a header per session it shows. */
function readoutKey(sessionId = ""): string {
  return `resource-monitor-readout:${sessionId}`;
}

/** Runs the handler a recorded node carries under `name`, as the host would. */
function fire(node: Node | null | undefined, name: string, event: HostEvent): void {
  const handler = node?.props[name];
  if (Object.prototype.toString.call(handler) !== "[object Function]") {
    throw new Error(`the node has no ${name} handler`);
  }
  (handler as (delivered: HostEvent) => void)(event);
}

/** One field of an unparsed JSON object, or undefined for anything that is not an object. */
function fieldOf(value: BastionJson | undefined, key: string): BastionJson | undefined {
  if (Object.prototype.toString.call(value) !== "[object Object]") return undefined;
  const record = value as { readonly [key: string]: BastionJson };
  return record[key];
}

interface Harness {
  readonly settings: SettingsView;
  readonly tasks: FakeTasks;
  readonly subscribes: () => number;
  readonly unsubscribes: () => number;
  readonly configReads: () => number;
  readonly configs: () => ReadonlyArray<BastionJson>;
  readonly clientIds: () => ReadonlyArray<string>;
  readonly logs: () => ReadonlyArray<string>;
  readonly emit: (sample: BastionJson) => void;
  /** The host's connection signal, as a server switch or a restart would fire it. */
  readonly connected: (on: boolean) => void;
  /** Routes another session, or none, as the window does: `RoutedChanged` fires with the same. */
  readonly routeTo: (session: HostSession | null) => void;
  readonly render: (props: SlotProps) => Node | null;
  /** The popover's body, as the host would draw it while it is open. */
  readonly renderPopover: () => Node | null;
  readonly popoverOpens: () => ReadonlyArray<PopoverOpenSpec>;
  readonly popoverCloses: () => number;
  readonly isPopoverOpen: () => boolean;
  readonly storedGroups: () => readonly string[];
  /** How many times the host stub built the memo at `key`. */
  readonly memoBuilds: (key: string) => number;
  readonly failSubscribe: () => void;
  readonly dispose: () => void;
}

interface HarnessOptions {
  readonly settings?: Settings;
  readonly history?: readonly BastionJson[];
  /** False models the frames before the server has answered the settings read. */
  readonly settingsAnswered?: boolean;
  /** The groups the window's store already holds. */
  readonly groups?: readonly string[];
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
  let configReads = 0;
  const clientIds: string[] = [];
  const configs: BastionJson[] = [];
  const connection = stubSignal<boolean>();
  const routedChanged = stubSignal<HostSession | undefined>();
  let routed: HostSession | null = { id: "ses_root" };

  let popoverOpen = false;
  let popoverCloses = 0;
  const popoverOpens: PopoverOpenSpec[] = [];
  const popoverSpecs: PopoverSpec[] = [];
  const popover: PopoverService = {
    Open: (opened) => {
      popoverOpen = true;
      popoverOpens.push(opened);
    },
    Close: () => {
      if (!popoverOpen) return;
      popoverOpen = false;
      popoverCloses += 1;
    },
    IsOpen: (id) => id === "resource-monitor" && popoverOpen,
  };
  let storedGroups: readonly string[] | undefined = options.groups;
  const groupChanges = stubSignal<readonly string[]>();
  const store: StoreService = {
    Value: (_name, initial) => ({
      Get: () => storedGroups ?? initial,
      Set: (next) => {
        storedGroups = next;
        groupChanges.fire(next);
      },
      Version: () => 0,
      Changed: groupChanges,
    }),
  };

  const server = {
    Connected: connection,
    RpcAsync: async (_rpcId: string, method: string, input?: BastionJson) => {
      // Every call the window makes is counted, refused or not: the question these tests ask is
      // whether the subscribes went out, not which of them the server answered.
      if (method === "resources.subscribe") {
        subscribes += 1;
        const client = fieldOf(input, "client");
        if (Object.prototype.toString.call(client) === "[object String]") {
          clientIds.push(client as string);
        }
        const config = fieldOf(input, "config");
        if (config !== undefined) configs.push(config);
      }
      if (method === "resources.unsubscribe") unsubscribes += 1;
      if (failing && method === "resources.subscribe") return { ok: false, status: 500 };
      return { ok: true, status: 200, json: answers.get(method) ?? {} };
    },
    RequestAsync: async (method: string, path: string) => {
      if (method === "GET" && path === "/api/config") {
        configReads += 1;
        return { ok: true, status: 200, json: CONFIG_DOCUMENTS };
      }
      return { ok: false, status: 404 };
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
  const ctx: StubContext = {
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
      if (name === "System") return { RandomId: () => "random-client-id" };
      if (name === "Popover") return popover;
      if (name === "Store") return store;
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
    AddPopover: (spec) => {
      popoverSpecs.push(spec);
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
  const popoverSpec = popoverSpecs[0];
  if (popoverSpec === undefined) throw new Error("the popover was not registered");
  // The stub caches like the host: a memo rebuilds only when its version changes, and the test can
  // count those builds.
  const memoCache = new Map<
    string,
    { readonly version: MemoVersion; readonly node: Node | null }
  >();
  const memoBuilds = new Map<string, number>();
  const view: View = {
    Memo: (key, version, build) => {
      const known = memoCache.get(key);
      if (known !== undefined && known.version === version) return known.node;
      memoBuilds.set(key, (memoBuilds.get(key) ?? 0) + 1);
      const node = build();
      memoCache.set(key, { version, node });
      return node;
    },
  };
  return {
    settings,
    tasks,
    subscribes: () => subscribes,
    unsubscribes: () => unsubscribes,
    configReads: () => configReads,
    configs: () => configs,
    clientIds: () => clientIds,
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
    renderPopover: () => popoverSpec.render(view, {}),
    popoverOpens: () => popoverOpens,
    popoverCloses: () => popoverCloses,
    isPopoverOpen: () => popoverOpen,
    storedGroups: () => storedGroups ?? [],
    memoBuilds: (key) => memoBuilds.get(key) ?? 0,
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

  it("uses the host's random id and reads config once for the subscription", async () => {
    const page = harness({ history: [wireSample(1, 8)] });
    mounted = page.tasks;
    page.render({ active: true });
    page.tasks.run(0);
    await flush();

    expect(page.subscribes()).toBe(1);
    expect(page.configReads()).toBe(1);
    expect(page.clientIds()).toEqual(["random-client-id"]);
  });

  it("reads the config documents from GET /api/config and sends their attribution subset", async () => {
    const page = harness({ history: [wireSample(1, 8)] });
    mounted = page.tasks;
    page.render({ active: true });
    page.tasks.run(0);
    await flush();

    expect(page.configReads()).toBe(1);
    const config = page.configs()[0];
    // Only the attribution subset crosses the RPC, and only a URL's origin: the document's path
    // and the plugin option's path never do.
    expect(fieldOf(config, "mcp")).toEqual([{ name: "docs", url: "https://mcp.example.com" }]);
    expect(fieldOf(config, "endpoints")).toEqual([{ name: "opencode-bastion", port: 9078 }]);
    expect(fieldOf(config, "plugins")).toEqual(["opencode-bastion"]);
  });

  it("draws the CPU and the memory used with their marks, and no trend in the header", async () => {
    const page = harness({ history: [wireSample(1, 8)] });
    mounted = page.tasks;
    page.render({ active: true });
    page.tasks.run(0);
    await flush();
    page.emit(wireSample(2, 30));
    const drawn = page.render({ active: true });

    expect(texts(drawn)).toEqual(["CPU", "30%", "RAM", "512 MB"]);
    // P101: the marks are the host's, and it has no CPU or memory one, so the names stand in; the
    // trend lives in the popover's plots, not beside the figures.
    expect(ofKind(drawn, "canvas")).toHaveLength(0);
    // P115: each number carries the raw value it was formatted from beside its text.
    expect(ofKind(drawn, "metric").map((node) => [node.props.value, node.props.text])).toEqual([
      [30, "30%"],
      [512 * 1024 * 1024, "512 MB"],
    ]);
    // P103: the button's name repeats exactly the figures the line shows.
    expect(drawn?.props.label).toBe("Resource Monitor: CPU 30%, RAM 512 MB");
    expect(drawn?.props.role).toBe("button");
    // DESIGN.md:443-447: RAM follows the CPU by 7 pt, in the muted token, not a second gap.
    expect(drawn?.props.gap).toBe(7);
    const ram = atKey(drawn, "ram");
    expect(ram?.props.ml).toBeUndefined();
    expect(ram?.children[0]?.props.color).toBe("text-muted");
    expect(ram?.children[1]?.props.color).toBe("text-muted");
    expect(atKey(drawn, "cpu")?.children[1]?.props.color).toBe("text-base");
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
    expect(drawn?.props.label).toBe("Resource Monitor: CPU 30%");
  });

  /** A page with two samples on screen, the second carrying rows, and its readout drawn. */
  async function sampledPage(options: HarnessOptions = {}): Promise<Harness> {
    const page = harness({ history: [wireSample(1, 8)], ...options });
    mounted = page.tasks;
    page.render({ active: true });
    page.tasks.run(0);
    await flush();
    page.emit(wireSample(2, 30, 512 * 1024 * 1024, WIRE_ROWS));
    return page;
  }

  it("opens the popover on pointer enter and closes it 250 ms after leaving", async () => {
    const page = await sampledPage();
    const readout = atKey(page.render({ active: true }), readoutKey());
    expect(readout?.props.role).toBe("button");
    expect(page.isPopoverOpen()).toBe(false);

    fire(readout, "onHover", { entered: true });
    expect(page.isPopoverOpen()).toBe(true);
    // The readout reports its state, as aria-expanded did: the host has no `pressed` on a frame.
    expect(atKey(page.render({ active: true }), readoutKey())?.props.selected).toBe(true);
    expect(page.popoverOpens()[0]).toMatchObject({
      id: "resource-monitor",
      anchorKey: readoutKey(),
      triggerKey: readoutKey(),
      side: "bottom",
      align: "end",
      gap: 4,
    });

    fire(readout, "onHover", { entered: false });
    expect(page.tasks.pending(0.25)).toBe(1);
    // Re-entering cancels the grace: the popover stays.
    fire(readout, "onHover", { entered: true });
    expect(page.tasks.pending(0.25)).toBe(0);
    expect(page.isPopoverOpen()).toBe(true);

    fire(readout, "onHover", { entered: false });
    page.tasks.run(0.25);
    expect(page.isPopoverOpen()).toBe(false);
    expect(page.popoverCloses()).toBe(1);
  });

  it("anchors the popover to the readout of the session that opened it", async () => {
    const page = await sampledPage();
    const a = atKey(page.render({ sessionId: "ses_a", active: true }), readoutKey("ses_a"));
    const b = atKey(page.render({ sessionId: "ses_b", active: true }), readoutKey("ses_b"));
    expect(a).toBeDefined();
    expect(b).toBeDefined();

    fire(a, "onHover", { entered: true });
    expect(page.popoverOpens()[0]).toMatchObject({
      anchorKey: readoutKey("ses_a"),
      triggerKey: readoutKey("ses_a"),
    });

    fire(page.renderPopover(), "onKey", { keyName: "Escape" });
    fire(b, "onHover", { entered: true });
    expect(page.popoverOpens()[1]).toMatchObject({ anchorKey: readoutKey("ses_b") });
  });

  it("replaces the leave grace instead of adding a second timer", async () => {
    const page = await sampledPage();
    const readout = atKey(page.render({ active: true }), readoutKey());

    fire(readout, "onHover", { entered: true });
    fire(readout, "onHover", { entered: false });
    fire(readout, "onHover", { entered: false });

    expect(page.tasks.pending(0.25)).toBe(1);
    page.tasks.run(0.25);
    expect(page.popoverCloses()).toBe(1);
  });

  it("opens on a press, and Escape closes it without a grace", async () => {
    const page = await sampledPage();
    const readout = atKey(page.render({ active: true }), readoutKey());

    fire(readout, "onPress", { kind: "press" });
    expect(page.isPopoverOpen()).toBe(true);

    fire(page.renderPopover(), "onKey", { keyName: "Escape" });
    expect(page.isPopoverOpen()).toBe(false);
    expect(page.tasks.pending(0.25)).toBe(0);
  });

  it("draws two 34 pt canvas plots over the shared 60 s axis, each labelled with its peak", async () => {
    const page = await sampledPage();
    const body = page.renderPopover();

    expect(texts(body)).toEqual(
      expect.arrayContaining(["Resource Monitor", "CPU", "RAM", "60s", "now", "Groups"]),
    );
    expect(atKey(body, "rm-region")?.props).toMatchObject({
      role: "region",
      label: "Resource Monitor details",
    });
    const charts = ofKind(body, "canvas");
    expect(charts).toHaveLength(2);
    for (const chart of charts) {
      expect(chart.props).toMatchObject({ role: "img", h: 34, viewBox: [200, 34] });
      expect(String(chart.props.label)).toMatch(/over the last 60 seconds, peak /u);
    }
    interface CanvasCommand {
      readonly kind: string;
      readonly from?: readonly number[];
      readonly to?: readonly number[];
      readonly stroke?: string;
    }
    const ops = charts[0]?.props.shapes as ReadonlyArray<CanvasCommand>;
    // Two horizontal rules and three interior vertical ones, then the line.
    expect(ops.filter((op) => op.kind === "line")).toHaveLength(5);
    expect(
      ops
        .filter((op) => op.kind === "line" && op.from?.[0] === op.to?.[0])
        .map((op) => op.from?.[0]),
    ).toEqual([50, 100, 150]);
    expect(ops.filter((op) => op.kind === "path")).toHaveLength(1);
    expect(ops.find((op) => op.kind === "path")?.stroke).toBe("accent");
    // 0.2.2 drew text only around the plots: no progress bar belongs in this view.
    expect(ofKind(body, "progressBar")).toHaveLength(0);
  });

  it("shares one scale column across the plots and indents the axis by it", async () => {
    const page = await sampledPage();
    const body = page.renderPopover();
    const cpu = atKey(body, "scale-CPU");
    const ram = atKey(body, "scale-RAM");

    // One column for both plots, as 0.2.2's max-content grid column was, on the 34 pt row only.
    expect(cpu?.props.w).toBe(ram?.props.w);
    expect(cpu?.props.h).toBe(34);
    expect(atKey(body, "axis")?.props.pl).toBe(Number(cpu?.props.w) + 6);
    expect(atKey(body, "caption-CPU")?.children.some((node) => node.props.key === "title")).toBe(
      true,
    );
  });

  it("right-aligns the scale labels inside their column", async () => {
    const page = await sampledPage();
    const labels = walk(atKey(page.renderPopover(), "scale-CPU") ?? null)
      .filter((node) => node.kind === "text")
      .map((node) => node.props.textAlign);

    // 0.2.2's .bn-rm__scale is text-align: right, so the peak and the zero end on one edge.
    expect(labels).toEqual(["end", "end"]);
  });

  it("widens the scale column for a longer peak label", async () => {
    const zero = harness({ history: [wireSample(1, 0, 0)] });
    mounted = zero.tasks;
    zero.render({ active: true });
    zero.tasks.run(0);
    await flush();
    zero.emit(wireSample(2, 0, 0));
    const zeroWidth = Number(atKey(zero.renderPopover(), "scale-CPU")?.props.w);

    const page = await sampledPage();
    const bigWidth = Number(atKey(page.renderPopover(), "scale-CPU")?.props.w);

    // `peak 512 MB` needs more room than `peak 0%`: the column follows the longest label.
    expect(bigWidth).toBeGreaterThan(zeroWidth);
  });

  it("breaks the line into one run per stretch of known samples", async () => {
    // The middle sample has no CPU figure: a hole in the window, never a line through it.
    const page = harness({
      history: [
        wireSample(1, 8),
        {
          time: 2,
          groups: [
            { id: "opencode", memory: 0, processes: 0 },
            { id: "harness", memory: 0, processes: 0 },
            { id: "mcp", memory: 0, processes: 0 },
            { id: "shared", memory: 0, processes: 0 },
            { id: "unattributed", memory: 0, processes: 0 },
          ],
          system: { usedMemory: 1, totalMemory: 2 },
        },
        wireSample(3, 8),
      ],
    });
    mounted = page.tasks;
    page.render({ active: true });
    page.tasks.run(0);
    await flush();
    page.emit(wireSample(4, 8));

    const chart = ofKind(page.renderPopover(), "canvas")[0];
    const ops = chart?.props.shapes as ReadonlyArray<{ readonly kind: string }>;
    expect(ops.filter((op) => op.kind === "path")).toHaveLength(2);
  });

  it("keeps groups collapsed, opens one on its row, and opens every non-empty one at once", async () => {
    const page = await sampledPage({ groups: ["mcp"] });
    const body = page.renderPopover();

    // The OpenCode group starts closed even though it has rows; the stored MCP one is open.
    expect(texts(body)).not.toContain("Server · pid 101");
    expect(texts(body)).toContain("remote-mcp");

    fire(atKey(body, "group-opencode"), "onPress", { kind: "press" });
    expect(page.storedGroups()).toEqual(["mcp", "opencode"]);
    const opened = page.renderPopover();
    expect(texts(opened)).toEqual(
      expect.arrayContaining(["Server", " · pid 101", "opencode-bastion"]),
    );

    fire(atKey(opened, "expand-all"), "onPress", { kind: "press" });
    // Both non-empty groups were open, so the button collapses every one of them.
    expect(page.storedGroups()).toEqual([]);
    fire(atKey(page.renderPopover(), "expand-all"), "onPress", { kind: "press" });
    expect([...page.storedGroups()].sort()).toEqual(["mcp", "opencode"]);
  });

  it("starts a row's label at the rail's 14 pt base and its detail 7 pt per level", async () => {
    const page = await sampledPage({ groups: ["opencode"] });
    const body = page.renderPopover();

    const labels = walk(body).filter((node) => node.kind === "row" && node.props.key === "label");
    expect(labels).toHaveLength(2);
    // 0.2.2 always reserves the rail's 14 px base, even for a depth-0 row (styles.css:344).
    expect(labels.map((node) => node.props.pl)).toEqual([14, 14]);
    // process-2 is at depth 1, so its detail line starts at 14 + 7 (header.tsx:48-51).
    const details = walk(body).filter((node) => node.kind === "row" && node.props.key === "detail");
    expect(details.map((node) => node.props.pl)).toEqual([21]);
  });

  it("pads a row's numbers 2 pt on the right, like the group head", async () => {
    const page = await sampledPage({ groups: ["opencode"] });
    const body = page.renderPopover();
    const lines = walk(body).filter((node) => node.kind === "row" && node.props.key === "line");

    expect(lines.length).toBeGreaterThan(0);
    // 0.2.2 pads a row by 2 px on the right (.bn-rm__row) and the group head by 2 on both sides,
    // so both sets of numbers end on the same edge.
    expect(lines.every((node) => node.props.pr === 2)).toBe(true);
    expect(atKey(body, "group-opencode")?.props.px).toBe(2);
  });

  it("rebuilds a row's detail when its depth moves, even with the same words", async () => {
    const page = await sampledPage({ groups: ["opencode"] });
    page.renderPopover();
    expect(page.memoBuilds("row-detail-process-2")).toBe(1);

    const deeper = [
      {
        key: "process-1",
        group: "opencode",
        label: "Server · pid 101",
        depth: 0,
        memory: 256 * 1024 * 1024,
        cpuPct: 40,
      },
      {
        key: "process-2",
        group: "opencode",
        label: "Server + JS plugins (shared runtime)",
        depth: 2,
        memory: 64 * 1024 * 1024,
        cpuPct: 9,
        detail: "opencode-bastion",
      },
    ];
    page.emit(wireSample(3, 30, 512 * 1024 * 1024, deeper));
    page.renderPopover();

    // The detail's indent is a function of its depth, so the depth is part of the memo's version.
    expect(page.memoBuilds("row-detail-process-2")).toBe(2);
  });

  it("keeps the CPU and memory numbers in fixed right-aligned columns", async () => {
    const page = await sampledPage({ groups: ["opencode", "mcp"] });
    const body = page.renderPopover();
    const nodes = walk(body);
    const cpu = nodes.filter((node) => String(node.props.key).endsWith("-cpu-column"));
    const memory = nodes.filter((node) => String(node.props.key).endsWith("-memory-column"));

    // Every group head and every row carries both columns, so the figures line up down the list.
    expect(cpu.length).toBeGreaterThan(0);
    expect(cpu).toHaveLength(memory.length);
    expect(cpu.every((node) => node.props.w === 44 && node.props.justify === "end")).toBe(true);
    expect(memory.every((node) => node.props.w === 58 && node.props.justify === "end")).toBe(true);
    // A remote MCP row has no numbers; its note spans both columns and ends at the same edge.
    const remote = nodes.find((node) => String(node.props.key).endsWith("-remote"));
    expect(remote?.props).toMatchObject({ w: 44 + 6 + 58, textAlign: "end" });
  });

  it("does not rebuild an open row's label when only its numbers change", async () => {
    const page = await sampledPage({ groups: ["opencode"] });
    page.renderPopover();
    expect(page.memoBuilds("row-label-process-2")).toBe(1);
    expect(page.memoBuilds("group-chevron-opencode")).toBe(1);

    page.emit(wireSample(3, 30, 512 * 1024 * 1024, wireRows(40, 9)));
    const second = page.renderPopover();

    // The row's label (and its host tooltip) and the group's chevron are reused; only the small
    // number nodes are drawn again.
    expect(page.memoBuilds("row-label-process-2")).toBe(1);
    expect(page.memoBuilds("group-chevron-opencode")).toBe(1);
    expect(texts(second)).toContain("9.0%");
  });

  it("keeps an empty group listed, disabled and childless", async () => {
    const page = await sampledPage({ groups: ["harness"] });
    const body = page.renderPopover();
    const empty = atKey(body, "group-harness");

    expect(empty?.props.disabled).toBe(true);
    expect(texts(empty ?? null)).toEqual(expect.arrayContaining(["Agent harnesses", "—"]));
    // Nothing to disclose, so no chevron: the 14 pt slot stays empty (header.tsx:230-239).
    expect(ofKind(empty ?? null, "icon")).toHaveLength(0);
    expect(atKey(empty ?? null, "chevron")?.props).toMatchObject({ w: 14, h: 14 });
  });

  it("draws no popover body before the first sample and closes the popover on dispose", async () => {
    const page = harness();
    mounted = page.tasks;
    expect(page.renderPopover()).toBeNull();

    page.render({ active: true });
    page.tasks.run(0);
    await flush();
    page.emit(wireSample(2, 30));
    fire(atKey(page.render({ active: true }), readoutKey()), "onHover", {
      entered: true,
    });
    expect(page.isPopoverOpen()).toBe(true);

    page.dispose();
    expect(page.isPopoverOpen()).toBe(false);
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
    const popovers: PopoverSpec[] = [];
    let open = false;
    const ctx: StubContext = {
      CreateSignal: () => ({ Fire: () => undefined, Version: () => 0 }),
      GetService: (name: string) => {
        if (name === "Console") return { Warn: () => undefined };
        if (name === "System") return { RandomId: () => "random-client-id" };
        if (name === "Sessions") {
          return { Routed: () => null, RoutedChanged: stubSignal<HostSession | undefined>() };
        }
        if (name === "Popover") {
          return {
            Open: () => {
              open = true;
            },
            Close: () => {
              open = false;
            },
            IsOpen: () => open,
          };
        }
        if (name === "Store") {
          return {
            Value: (_name: string, initial: readonly string[]) => ({
              Get: () => initial,
              Set: () => undefined,
              Version: () => 0,
              Changed: stubSignal<readonly string[]>(),
            }),
          };
        }
        return {
          Connected: stubSignal<boolean>(),
          RpcAsync: async () => {
            throw new Error("an inert slot must not call the server");
          },
          RequestAsync: async () => {
            throw new Error("an inert slot must not read config");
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
      AddPopover: (spec) => {
        popovers.push(spec);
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
      expect(specs[0]?.id).toBe("resource-monitor");
      expect(specs[0]?.at).toBe("session.header");
      expect(specs[0]?.render(view, { active: true })).toBeNull();
      expect(tasks.pending()).toBe(0);
    }
  });
});
