import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";

import { checkUiProps } from "../ui-contract";
import { checkMemoVersion } from "../stub-host";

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
  readonly Error: (error: Error) => void;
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

interface TabsService {
  readonly List: () => ReadonlyArray<Readonly<{ sessionId: string; active: boolean }>>;
  readonly Changed: StubSignal<undefined>;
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
  /** The host fires a stored value's change with null, not with the new value. */
  readonly Changed: StubSignal<T | null>;
}

interface StoreService {
  readonly Value: (name: string, initial: readonly string[]) => StoreValue<readonly string[]>;
}

interface LayoutService {
  readonly Focus: (key: string) => void;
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
  | TabsService
  | PopoverService
  | LayoutService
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
  readonly tooltip: (props: Node["props"], children: ReadonlyArray<Node | null>) => Node;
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
        checkUiProps(kind, first);
        return { kind, props: first, children: second ?? [], content: undefined };
      }
      checkUiProps(kind, first, second);
      return { kind, props: { ...first, ...second }, children: third ?? [], content: undefined };
    };
  }
  function leaf(kind: string) {
    return (props: Node["props"], children: ReadonlyArray<Node> = []): Node => {
      checkUiProps(kind, props);
      return { kind, props, children, content: undefined };
    };
  }
  return {
    tooltip: (props, children) =>
      leaf("tooltip")(
        props,
        children.filter((child) => child !== null),
      ),
    row: container("row"),
    col: container("col"),
    box: container("box"),
    frame: container("frame"),
    text: (content, style = {}, props = {}) => {
      checkUiProps("text", style, props);
      return {
        kind: "text",
        props: { ...style, ...props },
        children: [],
        content,
      };
    },
    icon: (name, style = {}, props = {}) => {
      checkUiProps("icon", style, props);
      return {
        kind: "icon",
        props: { ...style, ...props, name },
        children: [],
        content: undefined,
      };
    },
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

/** Every node of a drawn tree, in creation order. */
function walk(node: Node | null): ReadonlyArray<Node> {
  if (node === null) return [];
  const found: Node[] = [node];
  for (const child of node.children) found.push(...walk(child));
  return found;
}

/** The one node carrying `key`, whatever its kind. */
function atKey(node: Node | null | undefined, key: string): Node | undefined {
  return walk(node ?? null).find((entry) => entry.props.key === key);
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
  /** What the halves logged through Console.Error, in order. */
  readonly errors: () => ReadonlyArray<string>;
  readonly emit: (sample: BastionJson) => void;
  /** The host's connection signal, as a server switch or a restart would fire it. */
  readonly connected: (on: boolean) => void;
  /** Routes another session, or none, as the window does: `RoutedChanged` fires with the same. */
  readonly routeTo: (session: HostSession | null) => void;
  /** Answers no routed session while the tab strip still holds it, as 2.6.7 does briefly. */
  readonly loseRoute: () => void;
  /** Closes the active tab, firing `Tabs.Changed` and no route event. */
  readonly closeTab: () => void;
  readonly render: (props: SlotProps) => Node | null;
  /** The popover's body, as the host would draw it while it is open. */
  readonly renderPopover: () => Node | null;
  readonly popoverOpens: () => ReadonlyArray<PopoverOpenSpec>;
  /** The keys the slot moved the focus to, in order. */
  readonly focused: () => ReadonlyArray<string>;
  readonly isPopoverOpen: () => boolean;
  readonly storedGroups: () => readonly string[];
  /** How many times the host stub built the memo at `key`. */
  readonly memoBuilds: (key: string) => number;
  /** Whether `node` is what a memo returned, rather than a node the slot built itself. */
  readonly memoOutput: (node: Node | null | undefined) => boolean;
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
  /** The host's node library, when a test needs one node kind to fail. */
  readonly ui?: RecordedUi;
}

function harness(options: HarnessOptions = {}): Harness {
  const tasks = fakeTasks();
  const disposers: Array<() => void> = [];
  const logs: string[] = [];
  const errors: string[] = [];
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
  let activeTab: string | undefined = "ses_root";
  const tabsChanged = stubSignal<undefined>();

  let popoverOpen = false;
  const focused: string[] = [];
  const popoverOpens: PopoverOpenSpec[] = [];
  const popoverSpecs: PopoverSpec[] = [];
  const popover: PopoverService = {
    Open: (opened) => {
      popoverOpen = true;
      popoverOpens.push(opened);
    },
    Close: () => {
      popoverOpen = false;
    },
    IsOpen: (id) => id === "resource-monitor" && popoverOpen,
  };
  let storedGroups: readonly string[] | undefined = options.groups;
  const groupChanges = stubSignal<readonly string[] | null>();
  const store: StoreService = {
    Value: (_name, initial) => ({
      Get: () => storedGroups ?? initial,
      Set: (next) => {
        storedGroups = next;
        groupChanges.fire(null);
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
      return { ok: true, status: 200, json: { output: answers.get(method) ?? {} } };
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
          Error: (error: Error) => {
            errors.push(String(error));
          },
        };
      }
      if (name === "Sessions") return sessions;
      if (name === "Tabs") {
        return {
          List: () => (activeTab === undefined ? [] : [{ sessionId: activeTab, active: true }]),
          Changed: tabsChanged,
        };
      }
      if (name === "System") return { RandomId: () => "random-client-id" };
      if (name === "Popover") return popover;
      if (name === "Layout") return { Focus: (key: string) => void focused.push(key) };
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

  monitor.register(ctx, {
    ui: options.ui ?? recordingUi(),
    settings,
    changed,
  } as SlotDeps);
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
  // What a memo handed back, so a test can tell a node the slot built itself from one it cached.
  const memoized = new WeakSet<Node>();
  const view: View = {
    Memo: (key, version, build) => {
      checkMemoVersion(key, version);
      const known = memoCache.get(key);
      if (known !== undefined && known.version === version) return known.node;
      memoBuilds.set(key, (memoBuilds.get(key) ?? 0) + 1);
      const node = build();
      memoCache.set(key, { version, node });
      if (node !== null) memoized.add(node);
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
    errors: () => errors,
    emit: (sample) => {
      for (const entry of listeners) entry.callback({ type: entry.prefix, data: sample });
    },
    connected: (on) => {
      connection.fire(on);
    },
    routeTo: (session) => {
      routed = session;
      activeTab = session?.id;
      routedChanged.fire(session ?? undefined);
    },
    loseRoute: () => {
      routed = null;
      routedChanged.fire(undefined);
    },
    closeTab: () => {
      activeTab = undefined;
      tabsChanged.fire(undefined);
    },
    render: (props) => spec.render(view, props),
    renderPopover: () => popoverSpec.render(view, {}),
    popoverOpens: () => popoverOpens,
    focused: () => focused,
    isPopoverOpen: () => popoverOpen,
    storedGroups: () => storedGroups ?? [],
    memoBuilds: (key) => memoBuilds.get(key) ?? 0,
    memoOutput: (node) => node !== null && node !== undefined && memoized.has(node),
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

  it("previews the details while hovered, and a press opens the popover Escape closes", async () => {
    const page = await sampledPage();
    const readout = () => atKey(page.render({ active: true }), readoutKey());
    const preview = () => atKey(page.render({ active: true }), "readout-preview");
    expect(readout()?.props.role).toBe("button");
    expect(preview()?.props.open).toBe(false);
    expect(atKey(preview(), "rm-region")).toBeUndefined();

    // Hover never opens the popover: the host's covers its trigger, and the two would alternate.
    fire(readout(), "onHover", { entered: true });
    expect(preview()?.props.open).toBe(true);
    expect(atKey(preview(), "rm-region")).toBeDefined();
    expect(page.isPopoverOpen()).toBe(false);

    // Leaving arms one grace; coming back cancels it, and running out hides the preview.
    fire(readout(), "onHover", { entered: false });
    fire(readout(), "onHover", { entered: false });
    expect(page.tasks.pending(0.25)).toBe(1);
    fire(readout(), "onHover", { entered: true });
    expect(page.tasks.pending(0.25)).toBe(0);
    fire(readout(), "onHover", { entered: false });
    page.tasks.run(0.25);
    expect(preview()?.props.open).toBe(false);

    // A press replaces the preview with the popover, which takes the focus so Escape reaches it.
    fire(readout(), "onHover", { entered: true });
    fire(readout(), "onPress", { kind: "press" });
    expect(page.isPopoverOpen()).toBe(true);
    expect(preview()?.props.open).toBe(false);
    expect(readout()?.props.selected).toBe(true);
    expect(page.focused()).toEqual(["rm-popover"]);
    const opened = page.popoverOpens()[0];
    expect(opened).toMatchObject({
      id: "resource-monitor",
      triggerKey: readoutKey(),
      side: "bottom",
      align: "end",
      gap: 4,
    });
    // The overlay resolver does not see a key inside a tooltip: the anchor is a node around it.
    const drawn = page.render({ active: true });
    const anchor = atKey(drawn, opened?.anchorKey ?? "");
    expect(atKey(anchor, "readout-preview")).toBeDefined();
    expect(atKey(preview(), opened?.anchorKey ?? "")).toBeUndefined();

    fire(readout(), "onHover", { entered: false });
    expect(page.isPopoverOpen()).toBe(true);
    fire(page.renderPopover(), "onKey", { keyName: "Escape" });
    expect(page.isPopoverOpen()).toBe(false);
  });

  it("builds the readout's anchor frame outside the memo, keeping its figures inside", async () => {
    const page = await sampledPage();
    const first = page.render({ active: true });
    const readout = atKey(first, readoutKey());
    expect(readout).toBeDefined();
    // The host's overlay resolver finds anchor keys in the drawn tree, not inside memo output:
    // a key the memo returns is suppressed and the popover never draws.
    expect(page.memoOutput(readout)).toBe(false);
    // Nor does it resolve the key of a slot's root node, so the readout is never the root.
    expect(readout).not.toBe(first);

    // The figures are still the memo's: a second render of the same sample builds no new ones.
    const second = page.render({ active: true });
    const cpu = atKey(first, "cpu");
    expect(cpu).toBeDefined();
    expect(page.memoOutput(cpu)).toBe(true);
    expect(atKey(second, "cpu")).toBe(cpu);
  });

  it("samples only while the module is on and the timeline is on screen", async () => {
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

    // The timeline leaves the screen: the lease stops and nothing stays armed.
    page.render({ active: false });
    page.tasks.run(0);
    expect(page.unsubscribes()).toBe(1);
    expect(page.tasks.pending()).toBe(0);

    // Back on screen it asks again...
    page.render({ active: true });
    page.tasks.run(0);
    await flush();
    expect(page.subscribes()).toBe(2);

    // ...and disposing unsubscribes, leaving no wake behind.
    page.dispose();
    expect(page.unsubscribes()).toBe(2);
    expect(page.tasks.pending()).toBe(0);
  });
  // The module can be turned off from the TUI while this window draws no header at all, so no frame
  // follows the change. Without an answer for that, the lease would resubscribe forever for a module
  // that is off: the server answers `{history: []}` and sends no sample to renew it.
  it("keeps its lease for an answer with nothing to change, and stops it for one no frame follows", async () => {
    const page = harness({ history: [wireSample(1, 8)] });
    mounted = page.tasks;
    page.render({ active: true });
    page.tasks.run(0);
    await flush();
    expect(page.subscribes()).toBe(1);

    // An answer with nothing to change leaves the subscription and its lease.
    page.settings.apply(BOTH_ON);
    page.tasks.run(0);
    await flush();
    expect(page.subscribes()).toBe(1);
    expect(page.unsubscribes()).toBe(0);
    expect(page.tasks.pending()).toBe(1);

    // A change that no frame follows (the module turned off from the TUI while no header is drawn)
    // still stops the lease: the server would send no sample to renew it.
    page.settings.apply(ONLY_FLEET);
    page.tasks.run(0);
    await flush();
    expect(page.unsubscribes()).toBe(1);
    expect(page.tasks.pending()).toBe(0);
    expect(page.subscribes()).toBe(1);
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

  it("keeps sampling while the host loses the route of a tab that stays", async () => {
    const page = harness({ history: [wireSample(1, 8)] });
    mounted = page.tasks;
    page.render({ sessionId: "ses_root", active: true });
    page.tasks.run(0);
    await flush();

    page.loseRoute();
    page.tasks.run(0);
    await flush();
    expect(page.unsubscribes()).toBe(0);

    page.closeTab();
    page.tasks.run(0);
    await flush();
    expect(page.unsubscribes()).toBe(1);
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

  it("keeps the header's boundary apart from the popover's", async () => {
    const base = recordingUi();
    // The popover's body builds `ui.box` first; the header readout builds none, so only the
    // popover's render fails.
    const ui: RecordedUi = {
      ...base,
      box: () => {
        throw new Error("the popover broke");
      },
    };
    const page = harness({ history: [wireSample(1, 8)], ui });
    mounted = page.tasks;
    page.render({ active: true });
    page.tasks.run(0);
    await flush();
    page.emit(wireSample(2, 30, 512 * 1024 * 1024, WIRE_ROWS));

    // The popover fails: one line for the streak, one bounded retry.
    expect(page.renderPopover()).toBeNull();
    expect(page.errors()).toHaveLength(1);
    expect(page.tasks.pending(1)).toBe(1);

    // A header frame that succeeds must not reset the popover's streak, cancel its retry, or be
    // suppressed by a boundary that belongs to another surface.
    expect(atKey(page.render({ active: true }), readoutKey())).toBeDefined();
    expect(page.tasks.pending(1)).toBe(1);

    // The retry runs and the popover fails again: still one line for the same streak, one retry,
    // now at the next back-off step.
    page.tasks.run(1);
    expect(page.renderPopover()).toBeNull();
    expect(page.errors()).toHaveLength(1);
    expect(page.tasks.pending(2)).toBe(1);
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
        if (name === "Console") return { Warn: () => undefined, Error: () => undefined };
        if (name === "System") return { RandomId: () => "random-client-id" };
        if (name === "Sessions") {
          return { Routed: () => null, RoutedChanged: stubSignal<HostSession | undefined>() };
        }
        if (name === "Tabs") return { List: () => [], Changed: stubSignal<undefined>() };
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
              Changed: stubSignal<readonly string[] | null>(),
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
