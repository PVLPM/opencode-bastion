// The window context and its services, stubbed the way the host contract declares them — and the
// difference matters: `App` carries a plain `Platform` value, `Layout.Narrow` is a function, and
// `Server.Connected` and `Disposing` are signals read through `Connect` (api.md:375, 328, 184, 92).
// gui/ is plain CommonJS, so a test drives it with these instead of mocking the host modules.

export type Json =
  | null
  | boolean
  | number
  | string
  | readonly Json[]
  | { readonly [key: string]: Json };

/**
 * Anything one recorded ui node's props hold, as a test's recording `ui` stores it: primitives,
 * handlers, and the contract's small records and arrays.
 */
export type UiPropValue =
  | string
  | number
  | boolean
  | undefined
  | ((...args: never[]) => void)
  | Readonly<Record<string, number>>
  | readonly string[]
  | readonly number[]
  | ReadonlyArray<UiPropValue>
  | UiPropRecord;

/** One recorded props record; an interface, so the recursive value type can name it. */
interface UiPropRecord {
  readonly [key: string]: UiPropValue;
}

export type Settings = Readonly<{ agentFleet: boolean; resourceMonitor: boolean }>;

type Platform = "macos" | "windows" | "linux";

interface Connection {
  readonly Connected: boolean;
  readonly Disconnect: () => void;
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

/** Resolves after the microtask queue has run the pending answer callbacks. */
export function flush(): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

// The host's own memo limits, enforced here so a test fails before the real Desktop would. The
// values are the host's (rune-psychoscript `ui/view.rs`): a version costs units - a string
// `1 + bytes / 256`, an array its length plus every item, a number one - with 4,096 per key, and a
// virtual list's row versions share 1,048,576. A version past them throws in the host and stops
// the whole plugin half until it is reloaded.

/** A value `view.Memo` and `ui.virtualList` accept as a version. */
export type MemoVersion = string | number | boolean | null | undefined | readonly MemoVersion[];

const MEMO_VERSION_UNITS = 4096;
const LIST_VERSION_UNITS = 1_048_576;
const LIST_MAX_VERSIONS = 1_000_000;

const utf8 = new TextEncoder();

/** The units a value spends beyond its caller's reserved base (the host's `VersionBudget`). */
function versionExtra(version: MemoVersion): number {
  if (Array.isArray(version)) {
    let units = 0;
    for (const item of version) units += 1 + versionExtra(item as MemoVersion);
    return units;
  }
  const kind = Object.prototype.toString.call(version);
  if (kind === "[object Object]") {
    throw new Error(
      "a memo version must be null, a boolean, a number, a string or an array of them, got an object",
    );
  }
  if (kind !== "[object String]") return 0;
  return Math.floor(utf8.encode(String(version)).length / 256);
}

/** What one memo version costs the host, in its own units. */
function memoVersionUnits(version: MemoVersion): number {
  return (Array.isArray(version) ? 0 : 1) + versionExtra(version);
}

/** Throws when one memo version would exceed the host's per-key budget. */
export function checkMemoVersion(key: string, version: MemoVersion): void {
  const units = memoVersionUnits(version);
  if (units > MEMO_VERSION_UNITS) {
    throw new Error(
      `memo ${key}: version costs ${units} units; the host's per-key budget is ${MEMO_VERSION_UNITS}`,
    );
  }
}

/** Throws when a virtual list's row versions would exceed the host's per-row or total budget. */
export function checkRowVersions(versions: ReadonlyArray<MemoVersion>): void {
  if (versions.length > LIST_MAX_VERSIONS) {
    throw new Error(
      `rowVersions length ${versions.length}; the host takes at most ${LIST_MAX_VERSIONS}`,
    );
  }
  let total = LIST_VERSION_UNITS;
  for (const [index, version] of versions.entries()) {
    const units = memoVersionUnits(version);
    if (units > MEMO_VERSION_UNITS) {
      throw new Error(
        `rowVersions[${index}]: version costs ${units} units; the host's per-key budget is ${MEMO_VERSION_UNITS}`,
      );
    }
    total -= units;
    if (total < 0) {
      throw new Error(
        `rowVersions: the host's aggregate budget ${LIST_VERSION_UNITS} is spent by row ${index}`,
      );
    }
  }
}

// The host's canvas caps (opencode plugin_host/ui/canvas.rs, contract 1.22): ops, estimated
// complexity points, box side and path bytes. A canvas over them is truncated by the host, so a
// test catches the same overrun before the drawing silently loses its tail.

const CANVAS_MAX_OPS = 2_048;
const CANVAS_MAX_POINTS = 16_384;
const CANVAS_MAX_SIDE = 4096;
const CANVAS_MAX_PATH_BYTES = 32 * 1024;

const utf8Length = (text: string): number => new TextEncoder().encode(text).length;

/**
 * Throws when a recorded `ui.canvas` would pass the host's caps. Non-path ops are charged by
 * vertex count, an approximation of the host's accounting, so this bounds gross overruns.
 *
 * @param {Readonly<Record<string, UiPropValue>>} props the canvas node's props
 * @returns {void}
 */
export function checkCanvas(props: Readonly<Record<string, UiPropValue>>): void {
  for (const side of ["w", "h"] as const) {
    const raw = props[side];
    if (raw === undefined) continue;
    const size = Number(raw);
    if (!Number.isFinite(size)) continue;
    if (size < 1 || size > CANVAS_MAX_SIDE) {
      throw new Error(`ui.canvas ${side} ${size} is outside the host's 1..${CANVAS_MAX_SIDE}`);
    }
  }
  const ops = props["shapes"];
  if (ops === undefined) return;
  if (!Array.isArray(ops)) throw new Error("ui.canvas shapes must be an array");
  if (ops.length > CANVAS_MAX_OPS) {
    throw new Error(`ui.canvas draws ${ops.length} ops; the host's limit is ${CANVAS_MAX_OPS}`);
  }
  let points = 0;
  for (const item of ops) {
    if (Object.prototype.toString.call(item) !== "[object Object]") continue;
    const op = item as Readonly<Record<string, UiPropValue>>;
    const kind = op["kind"];
    if (kind === "path") {
      const bytes = utf8Length(String(op["d"] ?? ""));
      if (bytes > CANVAS_MAX_PATH_BYTES) {
        throw new Error(
          `ui.canvas path is ${bytes} bytes; the host's limit is ${CANVAS_MAX_PATH_BYTES}`,
        );
      }
      points += Math.max(8, Math.floor(bytes / 8));
    } else if (kind === "arc") {
      points += 32;
    } else if (kind === "polyline" || kind === "polygon") {
      const vertices = op["points"];
      points += Array.isArray(vertices) ? vertices.length : 1;
    } else if (kind === "rect") {
      points += 4;
    } else if (kind === "line") {
      points += 2;
    } else {
      points += 1;
    }
    if (points > CANVAS_MAX_POINTS) {
      throw new Error(
        `ui.canvas spends over ${CANVAS_MAX_POINTS} complexity units; the host's budget is ${CANVAS_MAX_POINTS}`,
      );
    }
  }
}

interface ServerEvent {
  readonly type: string;
  readonly data?: Json;
}

/** What one `Server.OnEvent` call asked to be told about. */
interface StubSubscription {
  /** The event-type prefix the listener asked for. */
  readonly prefix: string;
}

interface RpcAnswer {
  readonly ok: boolean;
  readonly status: number;
  readonly json?: Json;
}

/** A read's answer, as `Server.RequestAsync` and `Server.Resource` hand one back. */
interface StubResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly json: Json | undefined;
}

/** One `Server.Resource` call and the version it was keyed by. */
interface RecordedRead {
  readonly path: string;
  readonly version: string | number | boolean | null | undefined;
}

/**
 * One session as this window's own store holds it (`Sessions.Get`), trimmed to the fields gui/ reads.
 * The server's list answer is seeded separately, because the two describe the same session from
 * different sides and a test that mixes them up should say so.
 */
export interface StubSession {
  readonly id: string;
  readonly parentId: string | undefined;
  readonly serverId: string;
  readonly directory: string;
  readonly title?: string | undefined;
  readonly agent?: string | undefined;
  readonly busy: boolean;
  /** The detailed state the record-level pill derivation reads (`Session.status`, since 1.15). */
  readonly status?: string | undefined;
  readonly version?: number | undefined;
  readonly created?: number | undefined;
  readonly updated?: number | undefined;
  readonly lastErrorStatus?: number | undefined;
  readonly messagesVersion: number;
}

/** A host value, as `Store.Memory` hands one out. */
interface StoreValueStub<Value> {
  readonly Get: () => Value;
  readonly Set: (value: Value) => void;
  readonly Version: () => number;
  readonly Changed: StubSignal<Value>;
}

interface SessionsService {
  readonly Get: (sessionId: string) => StubSession | null;
  readonly List: () => ReadonlyArray<StubSession>;
  readonly Routed: () => StubSession | null;
  readonly Changed: StubSignal<StubSession | null>;
  readonly RoutedChanged: StubSignal<StubSession | null>;
}

interface ModelsService {
  readonly Changed: StubSignal<undefined>;
}

interface StoreService {
  readonly Memory: <Value>(name: string, initial: Value) => StoreValueStub<Value>;
  readonly Value: <Value>(name: string, initial: Value) => StoreValueStub<Value>;
}

interface SystemService {
  readonly RandomId: () => string;
  readonly Now: () => number;
}

/** The tab strip and `Tabs.Open`: the session to show, and nothing else this stub records. */
interface TabsService {
  readonly List: () => ReadonlyArray<Readonly<{ sessionId: string; active: boolean }>>;
  readonly Changed: ReturnType<typeof stubSignal<undefined>>;
  readonly Open: (spec: Readonly<{ sessionId: string }>) => void;
}

/** The slice of `I18n` the fleet view reads: the app's own clock and digits, in the test's locale. */
interface I18nService {
  readonly Date: (ms: number, style: string) => string;
  readonly Number: (value: number) => string;
}

interface ServerService {
  readonly Connected: StubSignal<boolean>;
  readonly OnEvent: (prefix: string) => StubSignal<ServerEvent>;
  readonly RpcAsync: (rpcId: string, method: string, input?: Json) => Promise<RpcAnswer>;
  readonly RequestAsync: (
    method: string,
    path: string,
    body?: Json,
    options?: Readonly<{ timeout?: number }>,
  ) => Promise<StubResponse>;
  readonly Resource: (
    path: string,
    version: string | number | boolean | null | undefined,
  ) => StubResource;
  readonly Invalidate: (prefix: string) => void;
}

/** What one `Server.Resource` call answers: an answer once it is there, a state before it is. */
interface StubResource {
  readonly status: "loading" | "ready" | "error";
  readonly json: Json | undefined;
}

interface ConsoleService {
  /** `Console.Warn` is variadic in the contract: a line, and the cause it was given with. */
  readonly Warn: (message: string, cause?: unknown) => void;
  /** What a feature threw: the host's `Console.Error` writes one line and raises nothing. */
  readonly Error: (error: Error) => void;
}

interface LayoutService {
  readonly Narrow: () => boolean;
  readonly OpenPanel: (panelId: string, options?: Readonly<{ sessionId?: string }>) => void;
  readonly Focus: (key: string) => void;
}

interface AppService {
  readonly Platform: Platform;
  readonly VisibilityChanged: StubSignal<boolean>;
  readonly HostWindowClosed: StubSignal<number>;
  readonly HostWindowCount: () => number;
  readonly ReducedMotion: () => boolean;
  readonly ReducedMotionChanged: StubSignal<boolean>;
  readonly Announce: (message: string, politeness?: string) => void;
}

interface ThemeService {
  readonly Current: () => Readonly<{ id: string; name: string; scheme: "light" | "dark" }>;
  readonly Resolve: (color: string) => string;
  readonly Changed: StubSignal<undefined>;
}

type Service =
  | ServerService
  | ConsoleService
  | LayoutService
  | AppService
  | SessionsService
  | ModelsService
  | StoreService
  | SystemService
  | TabsService
  | I18nService
  | ThemeService;

interface ScriptSignal {
  readonly Fire: () => void;
  readonly Version: () => number;
  readonly Connect: (callback: () => void) => Connection;
}

/** The one field a panel, pill, slot or settings page spec gives the stub. */
interface IdSpec {
  readonly id: string;
}

/** One node a render built, as far as the stub's own types name it. */
interface StubNodeLike {
  readonly kind: string;
}

/** What a panel render is handed first: the theme, the motion, and the memo. */
interface PanelViewStub {
  readonly dark: boolean;
  readonly reducedMotion: boolean;
  readonly Memo: (
    key: string,
    version: string | number | boolean | null | undefined,
    build: () => StubNodeLike | null,
  ) => StubNodeLike | null;
}

/** What a panel render is handed second: the routed session and the pane's own width. */
interface PanelPropsStub {
  readonly sessionId: string;
  readonly directory: string;
  readonly active: boolean;
  readonly placement: string;
  readonly width: number;
  readonly height: number;
}

/** A panel spec as registered, fields beyond `id` read by the panel's own tests through a cast. */
interface PanelSpec extends IdSpec {
  readonly title?: string;
  readonly description?: string;
  readonly launcher?: boolean;
  readonly enabled?: () => boolean;
  readonly onClose?: () => void;
  readonly render?: (view: PanelViewStub, props: PanelPropsStub) => StubNodeLike | null | undefined;
}

/** What a composer pill is handed: the session its composer sits above. */
interface PillPropsStub {
  readonly sessionId: string;
  readonly directory: string;
}

/** What a pill's `show` answers: the capsule's line, or nothing to show. */
interface PillViewStub {
  readonly label: string;
  readonly icon?: string;
  readonly tone?: string;
  readonly title?: string;
}

/** A pill spec as registered, its callbacks read by the pill's own tests through a cast. */
interface PillSpec extends IdSpec {
  readonly show?: (props: PillPropsStub) => PillViewStub | null | undefined;
  readonly run?: (props: PillPropsStub) => void;
}

interface CommandSpec {
  readonly id: string;
  readonly title?: string;
  readonly description?: string;
  readonly keywords?: string;
  readonly section?: string;
  readonly group?: string;
  readonly bind?: string;
  readonly enabled: () => boolean;
}

interface MenuItemSpec {
  readonly id: string;
  readonly title?: string;
  readonly icon?: string;
  readonly keybind?: string;
  readonly when: () => boolean;
  /** The row's action, as gui/ registers it; the stub records it but never runs it. */
  readonly run?: (sessionId?: string) => void;
}

type ContributionKind =
  | "command"
  | "menuItem"
  | "panel"
  | "pill"
  | "settingsPage"
  | "slot"
  | "popover";

type RecordedContribution =
  | Readonly<{ kind: "command"; spec: CommandSpec }>
  | Readonly<{ kind: "menuItem"; spec: MenuItemSpec }>
  | Readonly<{ kind: "panel"; spec: PanelSpec }>
  | Readonly<{ kind: "pill"; spec: PillSpec }>
  | Readonly<{ kind: "settingsPage"; spec: IdSpec }>
  | Readonly<{ kind: "slot"; spec: IdSpec }>
  | Readonly<{ kind: "popover"; spec: IdSpec }>;

interface StubContext {
  readonly AddCommand: (spec: CommandSpec) => void;
  readonly AddMenuItem: (spec: MenuItemSpec) => void;
  readonly AddPanel: (spec: IdSpec) => void;
  readonly AddComposerPill: (spec: IdSpec) => void;
  readonly AddSettingsPage: (spec: IdSpec) => void;
  readonly AddSlot: (spec: IdSpec) => void;
  readonly AddPopover: (spec: IdSpec) => void;
  readonly CreateSignal: () => ScriptSignal;
  readonly Disposing: StubSignal<string>;
  readonly GetService: (name: string) => Service;
}

export interface StubOptions {
  readonly settings: Settings;
  readonly platform?: Platform;
  readonly narrow?: boolean;
  /** Holds every `settings.get` open until `answerRead`, `failRead` or `releaseReads` settles it. */
  readonly holdReads?: boolean;
  /** Answers every `settings.get` with a 404, as a server part that is not there does. */
  readonly failReads?: boolean;
  /** The sessions this window's store holds; `Sessions.List()` answers exactly these. */
  readonly sessions?: ReadonlyArray<StubSession>;
  /**
   * Whether `Sessions.Get` answers only what the window has loaded, as the real host does: the
   * routed session and the tabs opened through `Tabs.Open`. `Sessions.List()` still names every
   * session, which is why a family can be listed while one of its records cannot be read.
   */
  readonly loadedOnly?: boolean;
  /** The session the window routes, by id. */
  readonly routed?: string;
  /** Whether the host window is visible, as `App.VisibilityChanged` last reported it. */
  readonly visible?: boolean;
  /** The effective reduced-motion preference, before any change signal. */
  readonly reducedMotion?: boolean;
  /** The host's count of open main windows. */
  readonly hostWindows?: number;
  /**
   * Holds every `Store.Memory` write's `Changed` until `deliverStoreChanged`, the way the host
   * reports another window's write: asynchronously, once the writing window's own frame is done.
   */
  readonly holdStoreChanged?: boolean;
  /** The instant `System.Now()` answers, until `setNow` moves it: the panel's own clock. */
  readonly now?: number;
  /**
   * The `prices.table` answer's body, pruned to the asked providers by the stub as the server
   * prunes it: `{ [providerID]: { models: { [modelID]: { cost: {...} } } } }`. Absent, the call
   * refuses, as an outage does.
   */
  readonly prices?: Json | undefined;
}

/** A held `settings.get`: it answers when the test says how it ends, and only then. */
interface HeldRead {
  readonly answer: () => void;
  readonly fail: () => void;
}

export interface StubHost {
  readonly ctx: StubContext;
  readonly connected: StubSignal<boolean>;
  /** Fires `settings.changed` with the payload the server part would publish. */
  readonly announce: (settings: Json | undefined) => void;
  /** Fires one server event to every listener whose prefix it matches, as the host delivers one. */
  readonly emit: (type: string, data?: Json) => void;
  /** Every `Server.OnEvent` call this window made: one listener per call, for the half's life. */
  readonly subscriptions: () => ReadonlyArray<StubSubscription>;
  readonly dispose: () => void;
  readonly kinds: () => ReadonlyArray<ContributionKind>;
  readonly command: () => CommandSpec | undefined;
  readonly menuItem: () => MenuItemSpec | undefined;
  /** The panel spec this window registered, as it was handed over. */
  readonly panel: () => PanelSpec | undefined;
  /** The composer pill spec this window registered, as it was handed over. */
  readonly pill: () => PillSpec | undefined;
  /** Every session id `Tabs.Open` was asked to show, in order. */
  readonly openedTabs: () => ReadonlyArray<string>;
  /** Every `Layout.OpenPanel` call, with the session it named, in order. */
  readonly openedPanels: () => ReadonlyArray<
    Readonly<{ panelId: string; sessionId: string | undefined }>
  >;
  /** Every key `Layout.Focus` was asked to move the keyboard to, in order. */
  readonly focusedKeys: () => ReadonlyArray<string>;
  /** Every `Server.RpcAsync` call's method and input, in order. */
  readonly rpcCalls: () => ReadonlyArray<Readonly<{ method: string; input: Json | undefined }>>;
  /** Moves `System.Now()` to `ms`: the test's own passage of time. */
  readonly setNow: (ms: number) => void;
  /** The instant `System.Now()` answers now, without reading it. */
  readonly now: () => number;
  /** How many times the script has read `System.Now()`. */
  readonly nowReads: () => number;
  /** Sets what `Layout.Narrow()` answers from now on. */
  readonly setNarrow: (on: boolean) => void;
  /** How many `settings.get` calls reached the server. */
  readonly reads: () => number;
  /** The warning lines the plugin wrote, in order. */
  readonly logs: () => ReadonlyArray<string>;
  /** The cause each of those lines was written with, in the same order. */
  readonly causes: () => ReadonlyArray<unknown>;
  /** The error lines the plugin wrote, in order: a feature's `register` that threw, and so on. */
  readonly errors: () => ReadonlyArray<string>;
  readonly failReads: (on: boolean) => void;
  readonly holdReads: (on: boolean) => void;
  /** Seeds one exact path's answer: a paged route, a transcript page, a model catalog. */
  readonly answer: (path: string, json: Json) => void;
  /** Makes one path refuse its read, as a rejected range or an unknown session does. */
  readonly refuse: (path: string) => void;
  /** Leaves new `Server.Resource` reads loading, each still carrying its path's last answer. */
  readonly holdResources: (on: boolean) => void;
  /** Every `Server.RequestAsync` path, in order. */
  readonly requests: () => ReadonlyArray<string>;
  /**
   * The method each request used, in order, with one `GET` per `Server.Resource` read: a read-only
   * half sends only GET.
   */
  readonly requestMethods: () => ReadonlyArray<string>;
  /** Every `Server.RpcAsync` method, in order. */
  readonly rpcMethods: () => ReadonlyArray<string>;
  /** Every `Server.Resource` read with the version it was keyed by, in order. */
  readonly resourceReads: () => ReadonlyArray<RecordedRead>;
  /** The paths asked for that nothing seeded: a test's own list of things it did not expect. */
  readonly unanswered: () => ReadonlyArray<string>;
  /** Every prefix `Server.Invalidate` dropped, in order. */
  readonly invalidations: () => ReadonlyArray<string>;
  /** Every `Store.Memory` name this test has touched: one per session, never an aggregate. */
  readonly values: () => ReadonlyArray<string>;
  /** Watches each `RequestAsync` path before it answers, so a test can act while one is on the wire. */
  readonly tap: (hook: (path: string, options?: Readonly<{ timeout?: number }>) => void) => void;
  /** Routes another session, firing `RoutedChanged` as the host does. */
  readonly routeTo: (sessionId: string | undefined) => void;
  /** Answers no routed session while the tab strip still holds it, as 2.6.7 does briefly. */
  readonly loseRoute: () => void;
  /** Closes the active tab, firing `Tabs.Changed` and no route event. */
  readonly closeTab: () => void;
  /** Fires `Sessions.Changed` with a session's current record. */
  readonly change: (sessionId: string) => void;
  /** Replaces one session's record, e.g. to move its `messagesVersion` on. */
  readonly setSession: (session: StubSession) => void;
  /** One shared store value, so a test can write what another window would. */
  readonly store: (name: string) => StoreValueStub<Json | undefined>;
  /** Shows or hides the window, as `App.VisibilityChanged` reports it. */
  readonly show: (visible: boolean) => void;
  /** Sets the effective reduced-motion preference and fires its change signal. */
  readonly setReducedMotion: (on: boolean) => void;
  /** Every accessibility announcement, in order. */
  readonly announcements: () => ReadonlyArray<Readonly<{ message: string; politeness: string }>>;
  /** Sets the host's open-window count and fires `HostWindowClosed` with what remains. */
  readonly closeWindow: (remaining: number) => void;
  /** Answers the held read at `index`, oldest first, with the settings the server stores. */
  readonly answerRead: (index: number) => void;
  /** Rejects the held read at `index`, oldest first: the server stopped before it answered. */
  readonly failRead: (index: number) => void;
  readonly releaseReads: () => void;
  /** Delivers every `Store.Memory` write held since the last delivery, in the order they happened. */
  readonly deliverStoreChanged: () => void;
  /** Holds the next request for `path` until `answerRequest`, the way a page still on the wire is. */
  readonly holdNextRequest: (path: string) => void;
  /** Answers the parked request, oldest first, with the answer its path has now. */
  readonly answerRequest: () => void;
}

const SETTINGS_CHANGED = "rpc.opencode-bastion.settings.changed";

/** A plain JSON object, parsed at this boundary the way `gui/` parses its own answers. */
export function isJsonRecord(value: Json | undefined): value is Readonly<Record<string, Json>> {
  return Object.prototype.toString.call(value) === "[object Object]";
}

/** A JSON string, by the same boundary parse. */
export function isJsonString(value: Json | undefined): value is string {
  return Object.prototype.toString.call(value) === "[object String]";
}

export function createStubHost(options: StubOptions): StubHost {
  const platform: Platform = options.platform ?? "linux";
  let narrow = options.narrow ?? false;
  let nowMs = options.now ?? Date.now();
  /** How many times the script read `System.Now()`: the host's clock is a reactive read. */
  let nowReads = 0;
  const openedTabs: string[] = [];
  const openedPanels: Array<Readonly<{ panelId: string; sessionId: string | undefined }>> = [];
  const focusedKeys: string[] = [];
  const rpcLog: Array<Readonly<{ method: string; input: Json | undefined }>> = [];
  const stored: Settings = options.settings;
  const contributions: RecordedContribution[] = [];
  const logs: string[] = [];
  const causes: unknown[] = [];
  const errors: string[] = [];
  const held: HeldRead[] = [];
  const connected = stubSignal<boolean>();
  /** One signal per `Server.OnEvent` call, and the prefix each one filters on at delivery. */
  const listeners: Array<{ readonly prefix: string; readonly events: StubSignal<ServerEvent> }> =
    [];
  const disposing = stubSignal<string>();
  let failing = options.failReads ?? false;
  let holding = options.holdReads ?? false;
  let reads = 0;
  /** Whether a write's `Changed` waits for `deliverStoreChanged`, and the deliveries waiting for it. */
  const storeChangedAsync = options.holdStoreChanged ?? false;
  /** One delivery per `Set` made while that hold is on, in the order they were written. */
  const storeChanged: Array<() => void> = [];
  /** How many requests each path still parks, and the resolvers of the ones parked so far. */
  const parks = new Map<string, number>();
  const parked: Array<() => void> = [];
  /** The sessions this window holds, by id, and the one it routes. */
  const sessions = new Map<string, StubSession>();
  for (const session of options.sessions ?? []) sessions.set(session.id, session);
  let routed = options.routed;
  let activeTab = options.routed;
  /** The server's seeded answers and refusals, by exact path. */
  const answers = new Map<string, Json>();
  const refusals = new Set<string>();
  const asked: string[] = [];
  const askedMethods: string[] = [];
  const rpcCalled: string[] = [];
  const missed: string[] = [];
  const readLog: RecordedRead[] = [];
  const invalidated: string[] = [];
  /** One shared value per name, with its version: what every window of the app would see. */
  const stored2 = new Map<string, { value: Json; version: number; signal: StubSignal<Json> }>();
  /** The host caches a read until its version moves, so a second identical read costs nothing. */
  const cached = new Map<string, StubResource>();
  const lastAnswers = new Map<string, Json | undefined>();
  let holdingResources = false;
  let shown = options.visible ?? true;
  let reducedMotion = options.reducedMotion ?? false;
  let windows = options.hostWindows ?? 1;
  const announcements: Array<Readonly<{ message: string; politeness: string }>> = [];
  let serial = 0;
  /** What a test wants to do while a request is in flight. */
  let hook: ((path: string, options?: Readonly<{ timeout?: number }>) => void) | undefined;
  const routedChanged = stubSignal<StubSession | null>();
  const sessionChanged = stubSignal<StubSession | null>();
  const modelsChanged = stubSignal<undefined>();
  const visibility = stubSignal<boolean>();
  const reducedMotionChanged = stubSignal<boolean>();
  const windowClosed = stubSignal<number>();

  /**
   * One delivered event: every listener whose prefix the type starts with is called, exactly as
   * `Server.OnEvent` promises (`api.md:176`). A listener that asked for another prefix never sees
   * it, so a window's settings listener and its session listener cannot shadow each other.
   */
  function emit(type: string, data?: Json): void {
    const event: ServerEvent = data === undefined ? { type } : { type, data };
    for (const listener of listeners) {
      if (!type.startsWith(listener.prefix)) continue;
      listener.events.fire(event);
    }
  }

  function sessionRecord(sessionId: string | undefined): StubSession | null {
    if (sessionId === undefined) return null;
    const session = sessions.get(sessionId);
    if (session === undefined) return null;
    if (options.loadedOnly === true && sessionId !== routed && !openedTabs.includes(sessionId)) {
      return null;
    }
    return session;
  }

  /**
   * One value the way `Store.Memory` hands it out: a `Set` of a value it already holds writes
   * nothing and moves no version, which is what makes "one write per page" countable here.
   */
  function memory<Value>(name: string, initial: Value): StoreValueStub<Value> {
    const known = stored2.get(name);
    if (known === undefined) {
      stored2.set(name, {
        value: initial as Json,
        version: 0,
        signal: stubSignal<Json>(),
      });
    }
    const slot = stored2.get(name);
    if (slot === undefined) throw new Error(`the stub host lost the value ${name}`);
    return {
      Get: () => slot.value as Value,
      Set: (value) => {
        const next = value as Json;
        if (JSON.stringify(next) === JSON.stringify(slot.value)) return;
        slot.value = next;
        slot.version += 1;
        if (storeChangedAsync) {
          storeChanged.push(() => slot.signal.fire(next));
          return;
        }
        slot.signal.fire(next);
      },
      Version: () => slot.version,
      Changed: {
        Connect: (callback) => slot.signal.Connect((next) => callback(next as Value)),
        fire: (value) => {
          slot.signal.fire(value as Json);
        },
      },
    };
  }

  /** The value a name holds, for a test standing in for another window. */
  function store(name: string): StoreValueStub<Json | undefined> {
    return memory<Json | undefined>(name, undefined);
  }

  function read(): Promise<RpcAnswer> {
    reads += 1;
    if (failing) return Promise.resolve({ ok: false, status: 404 });
    if (!holding) return Promise.resolve({ ok: true, status: 200, json: { output: stored } });
    return new Promise<RpcAnswer>((resolve, reject) => {
      held.push({
        answer: () => {
          resolve({ ok: true, status: 200, json: { output: stored } });
        },
        fail: () => {
          reject(new Error("the server did not answer"));
        },
      });
    });
  }

  /** Takes the held read at `index` out of the queue, so each one is settled once. */
  function takeHeldRead(index: number): HeldRead {
    const entry = held[index];
    if (entry === undefined) throw new Error(`no settings read is pending at index ${index}`);
    held.splice(index, 1);
    return entry;
  }

  function commandSpec(): CommandSpec | undefined {
    for (const contribution of contributions) {
      if (contribution.kind === "command") return contribution.spec;
    }
    return undefined;
  }

  function menuItemSpec(): MenuItemSpec | undefined {
    for (const contribution of contributions) {
      if (contribution.kind === "menuItem") return contribution.spec;
    }
    return undefined;
  }

  const server: ServerService = {
    Connected: connected,
    OnEvent: (prefix) => {
      const signal = stubSignal<ServerEvent>();
      listeners.push({ prefix, events: signal });
      return signal;
    },
    // The method name is a string on purpose: a rename in gui/lib/rpc.js then answers 404 here
    // instead of matching silently, so drift fails loudly. Only the settings read answers; every
    // other method is one this stub host does not have.
    RpcAsync: async (_rpcId, method, input) => {
      rpcCalled.push(method);
      rpcLog.push({ method, input });
      if (method === "settings.get") return read();
      if (method === "prices.table") {
        const body = options.prices;
        if (!isJsonRecord(body)) return { ok: false, status: 503 };
        const providers = isJsonRecord(input) ? input["providers"] : undefined;
        const table: Record<string, Json> = {};
        if (Array.isArray(providers)) {
          for (const provider of providers) {
            if (!isJsonString(provider)) continue;
            const entry = body[provider];
            if (entry !== undefined) table[provider] = entry;
          }
        }
        return { ok: true, status: 200, json: { output: { table } } };
      }
      return { ok: false, status: 404 };
    },
    RequestAsync: async (method, path, _body, options) => {
      asked.push(path);
      askedMethods.push(method);
      hook?.(path, options);
      const waiting = parks.get(path) ?? 0;
      if (waiting > 0) {
        parks.set(path, waiting - 1);
        await new Promise<void>((resolve) => {
          parked.push(resolve);
        });
      }
      if (refusals.has(path)) return { ok: false, status: 400, json: undefined };
      const seeded = answers.get(path);
      if (seeded !== undefined) return { ok: true, status: 200, json: seeded };
      missed.push(path);
      return { ok: false, status: 404, json: undefined };
    },
    Resource: (path, version) => {
      const key = `${path}|${String(version)}`;
      const known = cached.get(key);
      if (known !== undefined) return known;
      if (holdingResources) return { status: "loading", json: lastAnswers.get(path) };
      readLog.push({ path, version });
      // A resource read is a GET of its path, and a cache hit made no request at all.
      askedMethods.push("GET");
      const answer: StubResource = refusals.has(path)
        ? { status: "error", json: undefined }
        : (() => {
            const seeded = answers.get(path);
            if (seeded !== undefined) return { status: "ready", json: seeded };
            missed.push(path);
            return { status: "error", json: undefined };
          })();
      cached.set(key, answer);
      lastAnswers.set(path, answer.json);
      return answer;
    },
    Invalidate: (prefix) => {
      invalidated.push(prefix);
    },
  };

  const SessionsService: SessionsService = {
    Get: (sessionId) => sessionRecord(sessionId),
    List: () => [...sessions.values()],
    Routed: () => sessionRecord(routed),
    Changed: sessionChanged,
    RoutedChanged: routedChanged,
  };

  const ModelsService: ModelsService = {
    Changed: modelsChanged,
  };

  const StoreService: StoreService = {
    Memory: memory,
    Value: memory,
  };

  const SystemService: SystemService = {
    RandomId: () => {
      serial += 1;
      return `token-${serial}`;
    },
    Now: () => {
      nowReads += 1;
      return nowMs;
    },
  };

  const tabsChanged = stubSignal<undefined>();
  const TabsService: TabsService = {
    Changed: tabsChanged,
    List: () => (activeTab === undefined ? [] : [{ sessionId: activeTab, active: true }]),
    Open: (spec) => {
      openedTabs.push(spec.sessionId);
    },
  };

  const I18nService: I18nService = {
    Date: (ms) =>
      new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(
        new Date(ms),
      ),
    Number: (value) => new Intl.NumberFormat(undefined).format(value),
  };

  const themeInfo = { id: "stub", name: "Stub", scheme: "dark" } as const;
  const themeChanged = stubSignal<undefined>();
  const ThemeService: ThemeService = {
    Current: () => themeInfo,
    Resolve: (color) => {
      if (color === "icon-base") return "#dbdbdbff";
      if (color === "icon-weak") return "#808080ff";
      return "#000000ff";
    },
    Changed: themeChanged,
  };

  const ctx: StubContext = {
    AddCommand: (spec) => {
      contributions.push({ kind: "command", spec });
    },
    AddMenuItem: (spec) => {
      contributions.push({ kind: "menuItem", spec });
    },
    AddPanel: (spec) => {
      contributions.push({ kind: "panel", spec });
    },
    AddComposerPill: (spec) => {
      contributions.push({ kind: "pill", spec });
    },
    AddSettingsPage: (spec) => {
      contributions.push({ kind: "settingsPage", spec });
    },
    AddSlot: (spec) => {
      contributions.push({ kind: "slot", spec });
    },
    AddPopover: (spec) => {
      contributions.push({ kind: "popover", spec });
    },
    CreateSignal: () => {
      let version = 0;
      const callbacks: Array<() => void> = [];
      return {
        Fire: () => {
          version += 1;
          for (const callback of callbacks.slice()) callback();
        },
        Version: () => version,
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
      };
    },
    Disposing: disposing,
    GetService: (name) => {
      if (name === "Server") return server;
      if (name === "Console") {
        return {
          Warn: (message, cause) => {
            logs.push(message);
            causes.push(cause);
          },
          Error: (error) => {
            errors.push(String(error));
          },
        };
      }
      if (name === "Layout")
        return {
          Narrow: () => narrow,
          OpenPanel: (panelId: string, opts?: Readonly<{ sessionId?: string }>) => {
            openedPanels.push({ panelId, sessionId: opts?.sessionId });
          },
          Focus: (key: string) => {
            focusedKeys.push(key);
          },
        };
      if (name === "Tabs") return TabsService;
      if (name === "I18n") return I18nService;
      if (name === "App") {
        return {
          Platform: platform,
          VisibilityChanged: visibility,
          HostWindowClosed: windowClosed,
          HostWindowCount: () => windows,
          ReducedMotion: () => reducedMotion,
          ReducedMotionChanged: reducedMotionChanged,
          Announce: (message, politeness = "polite") => {
            announcements.push({ message, politeness });
          },
        };
      }
      if (name === "Sessions") return SessionsService;
      if (name === "Models") return ModelsService;
      if (name === "Store") return StoreService;
      if (name === "System") return SystemService;
      if (name === "Theme") return ThemeService;
      throw new Error(`the stub host has no ${name} service`);
    },
  };

  return {
    ctx,
    connected,
    kinds: () => contributions.map((contribution) => contribution.kind),
    command: commandSpec,
    menuItem: menuItemSpec,
    panel: () => {
      for (const contribution of contributions)
        if (contribution.kind === "panel") return contribution.spec;
      return undefined;
    },
    pill: () => {
      for (const contribution of contributions)
        if (contribution.kind === "pill") return contribution.spec;
      return undefined;
    },
    openedTabs: () => openedTabs,
    openedPanels: () => openedPanels,
    focusedKeys: () => focusedKeys,
    rpcCalls: () => rpcLog,
    setNow: (ms) => {
      nowMs = ms;
    },
    now: () => nowMs,
    nowReads: () => nowReads,
    setNarrow: (on) => {
      narrow = on;
    },
    reads: () => reads,
    logs: () => logs,
    causes: () => causes,
    errors: () => errors,
    failReads: (on) => {
      failing = on;
    },
    holdReads: (on) => {
      holding = on;
    },
    answerRead: (index) => {
      takeHeldRead(index).answer();
    },
    failRead: (index) => {
      takeHeldRead(index).fail();
    },
    releaseReads: () => {
      for (const entry of held.splice(0, held.length)) entry.answer();
    },
    deliverStoreChanged: () => {
      for (const deliver of storeChanged.splice(0, storeChanged.length)) deliver();
    },
    holdNextRequest: (path) => {
      parks.set(path, (parks.get(path) ?? 0) + 1);
    },
    answerRequest: () => {
      const answer = parked.shift();
      if (answer === undefined) throw new Error("no request is parked");
      answer();
    },
    announce: (settings) => {
      emit(SETTINGS_CHANGED, settings);
    },
    emit,
    holdResources: (on) => {
      holdingResources = on;
    },
    subscriptions: () => listeners.map((listener) => ({ prefix: listener.prefix })),
    answer: (path, json) => {
      answers.set(path, json);
    },
    refuse: (path) => {
      refusals.add(path);
    },
    requests: () => asked,
    requestMethods: () => askedMethods,
    rpcMethods: () => rpcCalled,
    resourceReads: () => readLog,
    unanswered: () => missed,
    invalidations: () => invalidated,
    values: () => [...stored2.keys()],
    tap: (watched) => {
      hook = watched;
    },
    routeTo: (sessionId) => {
      routed = sessionId;
      activeTab = sessionId;
      routedChanged.fire(sessionRecord(sessionId));
    },
    loseRoute: () => {
      routed = undefined;
      routedChanged.fire(sessionRecord(undefined));
    },
    closeTab: () => {
      activeTab = undefined;
      tabsChanged.fire(undefined);
    },
    change: (sessionId) => {
      const session = sessionRecord(sessionId);
      if (session === null) throw new Error(`the stub host has no session ${sessionId}`);
      sessionChanged.fire(session);
    },
    setSession: (session) => {
      sessions.set(session.id, session);
    },
    store,
    show: (visible) => {
      if (shown === visible) return;
      shown = visible;
      visibility.fire(visible);
    },
    setReducedMotion: (on) => {
      if (reducedMotion === on) return;
      reducedMotion = on;
      reducedMotionChanged.fire(on);
    },
    announcements: () => announcements,
    closeWindow: (remaining) => {
      windows = remaining;
      windowClosed.fire(remaining);
    },
    dispose: () => {
      disposing.fire("disable");
    },
  };
}
