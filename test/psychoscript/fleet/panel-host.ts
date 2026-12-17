import { createRequire } from "node:module";

// The window half is plain CommonJS loaded by the host's Rune runtime, so these tests load
// gui/features/fleet.js the same way in plain Node. Everything it reaches for is injected: the
// window context and its services, the host's `ui` nodes, the shared settings view and the redraw
// signal — and `task`, the window half's documented scheduler global, is installed for the duration
// of a test. Nothing is mocked by module name (`anti-slop/no-module-mocking`).
const require = createRequire(import.meta.url);

type BastionJson =
  | null
  | boolean
  | number
  | string
  | readonly BastionJson[]
  | { readonly [key: string]: BastionJson };

type Settings = Readonly<{ agentFleet: boolean; resourceMonitor: boolean }>;

type Handler = () => void;
type Pin = Readonly<Record<string, number>>;

type PropValue =
  | string
  | number
  | boolean
  | undefined
  | readonly number[]
  | readonly string[]
  | Pin
  | Handler;

type Props = Readonly<Record<string, PropValue>>;

/** One node a render built, as the host would receive it, plus what this test reads it by. */
export interface Node {
  readonly kind: string;
  readonly props: Props;
  readonly children: ReadonlyArray<Node>;
  /** A `text` node's words. */
  readonly content: string | undefined;
  /** An `icon` node's icon name. */
  readonly name: string | undefined;
}

interface UiSurface {
  readonly box: (
    first: Props,
    second?: Props | ReadonlyArray<Node>,
    third?: ReadonlyArray<Node>,
  ) => Node;
  readonly row: (
    first: Props,
    second?: Props | ReadonlyArray<Node>,
    third?: ReadonlyArray<Node>,
  ) => Node;
  readonly col: (
    first: Props,
    second?: Props | ReadonlyArray<Node>,
    third?: ReadonlyArray<Node>,
  ) => Node;
  readonly frame: (
    first: Props,
    second?: Props | ReadonlyArray<Node>,
    third?: ReadonlyArray<Node>,
  ) => Node;
  readonly text: (content: string, style?: Props, props?: Props) => Node;
  readonly icon: (name: string, style?: Props, props?: Props) => Node;
  readonly badge: (props: Props) => Node;
  readonly pill: (props: Props) => Node;
  readonly spacer: (props?: Props) => Node;
  readonly metric: (props: Props) => Node;
  readonly progressCircle: (props: Props) => Node;
  readonly loader: (props?: Props) => Node;
  readonly each: (
    items: ReadonlyArray<Item>,
    key: string,
    version: Version,
    build: (item: Item, index: number) => Node,
  ) => Node[];
}

interface Item {
  readonly id: string;
}

type Version = string | ((item: Item, index: number) => string);

interface RecordedUi {
  readonly ui: UiSurface;
  /** The nodes no other node holds: what the render returned. */
  readonly tree: () => ReadonlyArray<Node>;
  /** How often a row's own build ran, by its key: `ui.each`'s memo, as the host keeps it. */
  readonly builds: (key: string) => number;
  readonly reset: () => void;
}

/** `Object.prototype.toString` instead of `typeof`, as the plugin's own code does. */
function isVersionFunction(value: Version): value is (item: Item, index: number) => string {
  return Object.prototype.toString.call(value) === "[object Function]";
}

function isChildren(
  value: Props | ReadonlyArray<Node> | undefined,
): value is ReadonlyArray<Node> | undefined {
  return value === undefined || Array.isArray(value);
}

/**
 * A recording stand-in for `require("@opencode/ui")`: the real render runs against it, so a test
 * reads the tree a state produced. `each` memoizes per item key and version exactly as the host
 * does, so a test can ask which rows were built again.
 */
function recordingUi(): RecordedUi {
  const created: Node[] = [];
  const held = new Set<Node>();
  const versions = new Map<string, string>();
  const built = new Map<string, Node>();
  const counts = new Map<string, number>();

  function record(
    kind: string,
    props: Props,
    children: ReadonlyArray<Node>,
    extra?: Readonly<{ content?: string; name?: string }>,
  ): Node {
    for (const child of children) held.add(child);
    const made: Node = {
      kind,
      props,
      children,
      content: extra?.content,
      name: extra?.name,
    };
    created.push(made);
    return made;
  }

  function container(kind: string) {
    return (
      first: Props,
      second?: Props | ReadonlyArray<Node>,
      third?: ReadonlyArray<Node>,
    ): Node => {
      if (isChildren(second)) return record(kind, first, second ?? []);
      return record(kind, { ...first, ...second }, third ?? []);
    };
  }

  const ui: UiSurface = {
    box: container("box"),
    row: container("row"),
    col: container("col"),
    frame: container("frame"),
    // `ui.text` and `ui.icon` take a frozen style and the node's own props after it, as the
    // contract declares them; a test reads what the merged pair says.
    text: (content, style = {}, props = {}) =>
      record("text", { ...style, ...props }, [], { content }),
    icon: (name, style = {}, props = {}) => record("icon", { ...style, ...props }, [], { name }),
    badge: (props) => record("badge", props, []),
    pill: (props) => record("pill", props, []),
    spacer: (props = {}) => record("spacer", props, []),
    metric: (props) => record("metric", props, []),
    progressCircle: (props) => record("progressCircle", props, []),
    loader: (props = {}) => record("loader", props, []),
    each: (items, _key, version, build) =>
      items.map((item, index) => {
        const at = isVersionFunction(version) ? version(item, index) : version;
        if (versions.get(item.id) === at) {
          const cached = built.get(item.id);
          if (cached !== undefined) return cached;
        }
        versions.set(item.id, at);
        counts.set(item.id, (counts.get(item.id) ?? 0) + 1);
        const node = build(item, index);
        built.set(item.id, node);
        return node;
      }),
  };

  return {
    ui,
    tree: () => created.filter((made) => !held.has(made)),
    builds: (key) => counts.get(key) ?? 0,
    reset: () => {
      created.length = 0;
      held.clear();
      built.clear();
    },
  };
}

// The host records the collector and the pill read: the fields this module collects, no more.
export interface HostSession {
  readonly id: string;
  readonly serverId?: string;
  readonly title?: string;
  readonly parentId?: string;
  readonly agent?: string;
  readonly variant?: string;
  readonly busy?: boolean;
  readonly status?: string;
  readonly cost?: number;
  readonly usage?: Readonly<{
    input: number;
    output: number;
    reasoning: number;
    cacheRead: number;
    cacheWrite: number;
  }>;
  readonly usageCreated?: number;
  readonly created?: number;
  readonly updated?: number;
  readonly lastErrorStatus?: number;
  readonly providerId?: string;
  readonly modelId?: string;
  readonly usageProviderId?: string;
  readonly usageModelId?: string;
}

export interface HostTurn {
  readonly messageId: string;
  readonly role: string;
  readonly text: string;
  readonly timestamp: number;
  readonly completed: boolean;
}

interface HostFile {
  readonly path: string;
  readonly status: string;
  readonly added: number;
  readonly removed: number;
}

interface ScriptSignal {
  readonly Fire: () => void;
  readonly Version: () => number;
}

interface SettingsView {
  readonly values: () => Settings;
  readonly committed: () => boolean;
  readonly apply: (settings: BastionJson | undefined) => void;
}

type MemoVersion = string | number | boolean | null | undefined;

interface View {
  readonly dark: boolean;
  readonly reducedMotion: boolean;
  readonly Memo: (key: string, version: MemoVersion, build: () => Node | null) => Node | null;
}

interface PanelProps {
  readonly sessionId: string;
  readonly directory: string;
  readonly active: boolean;
  readonly placement: string;
  readonly width: number;
  readonly height: number;
}

interface PanelSpec {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  /** Offered in the + menu and the New tab view; the contract defaults it to true. */
  readonly launcher?: boolean;
  readonly enabled: () => boolean;
  /** A narrow window's view; this panel registers none, which is what the pill's tests read. */
  readonly mobile?: unknown;
  readonly onClose: () => void;
  readonly render: (view: View, props: PanelProps) => Node | null;
}

interface PillView {
  readonly label: string;
  readonly icon: string | undefined;
  readonly tone: string | undefined;
}

interface PillSpec {
  readonly id: string;
  readonly show: () => PillView | null | undefined;
  readonly run: () => void;
}

interface FleetModule {
  readonly PANEL_ID: string;
  readonly register: (
    ctx: StubContext,
    deps: Readonly<{ ui: UiSurface; settings: SettingsView; changed: { Version: () => number } }>,
  ) => void;
}

// SAFETY: gui/features/fleet.js is plain CommonJS, so a runtime require is the only loader; the
// declared shapes repeat what the module hands the host, and these tests check them by behavior.
const fleet = require("../../../gui/features/fleet.js") as FleetModule;
// SAFETY: as above: gui/lib/settings.js is plain CommonJS with no host module of its own.
const settingsModule = require("../../../gui/lib/settings.js") as {
  readonly createSettingsView: (
    transport: Readonly<{
      get: () => Promise<BastionJson | undefined>;
      set: () => Promise<BastionJson | undefined>;
    }>,
    notify: () => void,
  ) => SettingsView;
};

const BOTH_ON: Settings = { agentFleet: true, resourceMonitor: true };

/** The fixed instant every case dates its sessions from. */
export const T0 = 1_700_000_000_000;
export const MINUTE = 60_000;

/** The last step's token counts, whose total the panel shows. */
export const USAGE = Object.freeze({
  input: 100,
  output: 20,
  reasoning: 5,
  cacheRead: 1_000,
  cacheWrite: 50,
});

interface StubSignal<Arg> {
  readonly Connect: (callback: (arg: Arg) => void) => { Connected: boolean };
  readonly fire: (arg: Arg) => void;
}

function stubSignal<Arg>(): StubSignal<Arg> {
  const callbacks: Array<(arg: Arg) => void> = [];
  return {
    Connect: (callback) => {
      callbacks.push(callback);
      return { Connected: true };
    },
    fire: (arg) => {
      for (const callback of callbacks) callback(arg);
    },
  };
}

/** The catalog's answer for a model: the three fields the panel draws and measures with. */
interface ModelInfo {
  readonly providerName: string;
  readonly modelName: string;
  readonly contextLimit: number;
}

interface SessionsService {
  readonly Routed: () => HostSession | null;
  readonly List: () => ReadonlyArray<HostSession>;
}

interface ModelsService {
  readonly Get: (providerID: string, modelID: string) => ModelInfo | null;
}

interface TimelineService {
  readonly Turns: (sessionID: string) => ReadonlyArray<HostTurn> | null;
}

interface DiffService {
  readonly Summary: (sessionID: string) => Readonly<{ status: string }> | null;
  readonly Files: (sessionID: string) => ReadonlyArray<HostFile> | null;
}

interface ServerService {
  readonly Connected: StubSignal<boolean>;
}

interface SystemService {
  readonly Now: () => number;
}

interface LayoutService {
  readonly Narrow: () => boolean;
  readonly OpenPanel: (panelID: string) => void;
}

interface TabsService {
  readonly Open: (spec: Readonly<{ sessionId: string }>) => void;
}

interface ConsoleService {
  readonly Warn: (message: string) => void;
}

/** The services this module asks the host for, by the names the contract gives them. */
type ServiceName =
  | "Sessions"
  | "Models"
  | "Timeline"
  | "Diff"
  | "Server"
  | "System"
  | "Layout"
  | "Tabs"
  | "Console";

type Service =
  | SessionsService
  | ModelsService
  | TimelineService
  | DiffService
  | ServerService
  | SystemService
  | LayoutService
  | TabsService
  | ConsoleService;

interface StubContext {
  readonly CreateSignal: () => ScriptSignal;
  readonly GetService: (name: string) => Service;
  readonly Disposing: { readonly Connect: (callback: () => void) => { Connected: boolean } };
  readonly AddPanel: (spec: PanelSpec) => { readonly Withdraw: () => void };
  readonly AddComposerPill: (spec: PillSpec) => { readonly Withdraw: () => void };
}

interface TaskEntry {
  readonly seconds: number;
  readonly run: () => void;
}

interface FakeTasks {
  readonly pending: () => number;
  /** Runs the wakes armed for exactly `seconds`, as that second passing would. */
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

export interface MountOptions {
  readonly settings?: Settings;
  /** The routed session's family, as the host store would report it. */
  readonly routed?: HostSession | null;
  readonly listed?: ReadonlyArray<HostSession>;
  readonly turns?: Readonly<Record<string, ReadonlyArray<HostTurn>>>;
  readonly files?: ReadonlyArray<HostFile>;
  readonly diffStatus?: string;
  readonly now?: number;
  readonly dark?: boolean;
  readonly narrow?: boolean;
}

export interface FleetHost {
  readonly ui: RecordedUi;
  readonly tasks: FakeTasks;
  readonly settings: SettingsView;
  readonly panel: PanelSpec;
  readonly pill: PillSpec;
  /** The session ids the panel asked the host to open. */
  readonly opened: () => ReadonlyArray<string>;
  /** How many times the pill asked for the fleet panel. */
  readonly panelOpens: () => number;
  readonly narrow: (on: boolean) => void;
  /** The host's connection signal, as the server going down and coming back would fire it. */
  readonly connected: (on: boolean) => void;
  readonly at: (now: number) => void;
  readonly route: (session: HostSession | null) => void;
  readonly list: (sessions: ReadonlyArray<HostSession>) => void;
  readonly turns: (sessionID: string, turns: ReadonlyArray<HostTurn>) => void;
  readonly files: (files: ReadonlyArray<HostFile>) => void;
  /** The window's redraw signal: what a settings change or a host answer fires. */
  readonly fire: () => void;
  readonly render: (props?: Partial<PanelProps>) => Node | null;
  readonly show: () => PillView | null | undefined;
  readonly close: () => void;
  readonly dispose: () => void;
}

const MODEL = Object.freeze({
  providerName: "Anthropic",
  modelName: "Claude",
  contextLimit: 200_000,
});

const PANEL_DEFAULTS: PanelProps = {
  sessionId: "ses_root",
  directory: "/work",
  active: true,
  placement: "side",
  width: 560,
  height: 640,
};

/**
 * Registers the real module against a stub host and hands back the drawn tree, the clock's wakes and
 * the contribution's own controls. `view.Memo` skips a build whose version did not change, as the
 * host does, so a test also proves what a version covers.
 */
export function mount(options: MountOptions = {}): FleetHost {
  const ui = recordingUi();
  const tasks = fakeTasks();
  let routed: HostSession | null = options.routed ?? null;
  let listed: ReadonlyArray<HostSession> = options.listed ?? [];
  const turns = new Map<string, ReadonlyArray<HostTurn>>(Object.entries(options.turns ?? {}));
  let files: ReadonlyArray<HostFile> = options.files ?? [];
  let now = options.now ?? T0;
  let narrow = options.narrow ?? false;
  let dark = options.dark ?? true;
  const opened: string[] = [];
  let panelOpens = 0;
  const panels: PanelSpec[] = [];
  const pills: PillSpec[] = [];
  const disposers: Array<() => void> = [];
  const logs: string[] = [];
  const memo = new Map<string, MemoVersion>();
  const kept = new Map<string, Node | null>();
  const connection = stubSignal<boolean>();

  const services = {
    Sessions: {
      Routed: () => routed,
      List: () => listed,
    },
    Models: { Get: () => MODEL },
    Timeline: { Turns: (sessionID) => turns.get(sessionID) ?? null },
    Diff: {
      Summary: () => ({ status: options.diffStatus ?? "ready" }),
      Files: () => files,
    },
    Server: { Connected: connection },
    System: { Now: () => now },
    Layout: {
      Narrow: () => narrow,
      OpenPanel: (panelID) => {
        if (panelID === fleet.PANEL_ID) panelOpens += 1;
      },
    },
    Tabs: {
      Open: (spec) => {
        opened.push(spec.sessionId);
      },
    },
    Console: {
      Warn: (message) => {
        logs.push(message);
      },
    },
  } satisfies Record<ServiceName, Service>;

  /**
   * @param {string} name
   * @returns {Service}
   */
  function serviceNamed(name: string): Service {
    if (!Object.hasOwn(services, name)) throw new Error(`the stub host has no ${name} service`);
    return services[name as ServiceName];
  }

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
    GetService: (name) => serviceNamed(name),
    Disposing: {
      Connect: (callback) => {
        disposers.push(callback);
        return { Connected: true };
      },
    },
    AddPanel: (spec) => {
      panels.push(spec);
      return { Withdraw: () => undefined };
    },
    AddComposerPill: (spec) => {
      pills.push(spec);
      return { Withdraw: () => undefined };
    },
  };

  let changedVersion = 0;
  const stored = options.settings ?? BOTH_ON;
  // The real settings model, committed by an answer as the window wiring commits it after a read.
  const settings = settingsModule.createSettingsView(
    { get: async () => stored, set: async () => stored },
    () => {
      changedVersion += 1;
    },
  );
  settings.apply(stored);

  fleet.register(ctx, {
    ui: ui.ui,
    settings,
    changed: { Version: () => changedVersion },
  });

  const panel = panels[0];
  const pill = pills[0];
  if (panel === undefined || pill === undefined)
    throw new Error("the contributions were not registered");

  const view: View = {
    get dark() {
      return dark;
    },
    reducedMotion: false,
    Memo: (key, version, build) => {
      if (memo.has(key) && memo.get(key) === version) return kept.get(key) ?? null;
      memo.set(key, version);
      const node = build();
      kept.set(key, node);
      return node;
    },
  };

  return {
    ui,
    tasks,
    settings,
    panel,
    pill,
    opened: () => opened,
    panelOpens: () => panelOpens,
    narrow: (on) => {
      narrow = on;
    },
    connected: (on) => {
      connection.fire(on);
    },
    at: (next) => {
      now = next;
    },
    route: (session) => {
      routed = session;
    },
    list: (sessions) => {
      listed = sessions;
    },
    turns: (sessionID, value) => {
      turns.set(sessionID, value);
    },
    files: (value) => {
      files = value;
    },
    fire: () => {
      changedVersion += 1;
    },
    render: (props = {}) => panel.render(view, { ...PANEL_DEFAULTS, ...props }),
    show: () => pill.show(),
    close: () => {
      panel.onClose();
    },
    dispose: () => {
      for (const disposer of disposers) disposer();
    },
  };
}

/** Every text in a tree, in draw order. */
export function texts(node: Node | null): ReadonlyArray<string> {
  if (node === null) return [];
  const found: string[] = node.content === undefined ? [] : [node.content];
  for (const child of node.children) found.push(...texts(child));
  return found;
}

/** Every node of one kind, in draw order. */
export function ofKind(node: Node | null, kind: string): Node[] {
  if (node === null) return [];
  const found: Node[] = node.kind === kind ? [node] : [];
  for (const child of node.children) found.push(...ofKind(child, kind));
  return found;
}

/** The one card of a member, or undefined. */
export function cardOf(node: Node | null, id: string): Node | undefined {
  return ofKind(node, "frame").find((frame) => frame.props.key === id);
}
