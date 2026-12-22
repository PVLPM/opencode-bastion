import { createRequire } from "node:module";

import { flush, type Json, type StubHost, type StubSession } from "../stub-host";
import { type MemoVersion, checkMemoVersion, checkRowVersions } from "../stub-host";
import { checkUiProps } from "../ui-contract";

// The panel harness: the real `features/fleet.js` mounted on the stub host, drawing into a
// recording `ui` and a fake `task` global, seeded with wire answers (session records, transcript
// pages, catalogs) the way the server would answer them. Nothing is mocked by module name; the
// fleet module is plain CommonJS loaded the way the host loads it, and every service it reaches
// for comes from the stub host's context. `render` runs the panel's real render against a view
// whose memo counts builds, so a test can ask what rebuilt and what did not.

const require = createRequire(import.meta.url);

type Handler = (event: never) => void;
type Pin = Readonly<Record<string, number>>;

interface PropRecord {
  readonly [key: string]: PropValue;
}

type PropValue =
  | string
  | number
  | boolean
  | Handler
  | Pin
  | readonly string[]
  | readonly number[]
  | ReadonlyArray<PropValue>
  | PropRecord;

type Props = Readonly<Record<string, PropValue>>;

/** One node a render built, plus what a test reads it by. */
export interface Node {
  readonly kind: string;
  readonly props: Props;
  readonly children: ReadonlyArray<Node>;
  readonly content: string | undefined;
  readonly name: string | undefined;
}

type VersionFn<Item> = (item: Item, index: number) => string;

export interface UiSurface {
  readonly box: UiContainer;
  readonly row: UiContainer;
  readonly col: UiContainer;
  readonly frame: UiContainer;
  readonly canvas: UiContainer;
  readonly segmented: (props: Props) => Node;
  readonly text: (content: string, style?: Props, props?: Props) => Node;
  readonly icon: (name: string, style?: Props, props?: Props) => Node;
  readonly badge: (props: Props) => Node;
  readonly pill: (props: Props) => Node;
  readonly spacer: (props?: Props) => Node;
  readonly metric: (props: Props) => Node;
  readonly progressCircle: (props: Props) => Node;
  readonly button: (props: Props) => Node;
  readonly iconButton: (props: Props) => Node;
  readonly virtualList: (props: Props) => Node;
  readonly each: <Item extends object>(
    items: ReadonlyArray<Item>,
    key: string,
    version: string | VersionFn<Item>,
    build: (item: Item, index: number) => Node,
  ) => Node[];
}

type UiContainer = (
  first: Props,
  second?: Props | ReadonlyArray<Node>,
  third?: ReadonlyArray<Node>,
) => Node;

export interface RecordedUi {
  readonly ui: UiSurface;
  readonly tree: () => ReadonlyArray<Node>;
  /** How often `ui.each`'s build ran for one item key. */
  readonly builds: (key: string) => number;
  /** How often the virtual list's row builder ran for one row key. */
  readonly rowBuilds: (key: string) => number;
  /** How many nodes the render constructed, including work attempted outside `view.Memo`. */
  readonly nodeBuilds: () => number;
}

/** The row window a test's virtual list shows: the panel's card area in the stub's frame. */
const VIRTUAL_VIEWPORT = 400;
/**
 * The nodes a `view.Memo` returned as its root. The host gives a memo's root node its own key,
 * and `ui.virtualList` tracks `scrollToIndex` per key: a list returned as the memo root loses
 * the target and never scrolls, while a list under a wrapper does (measured in Desktop 2.6).
 */
const memoRoots = new WeakSet<Node>();
function isVersionFn<Item>(value: string | VersionFn<Item>): value is VersionFn<Item> {
  return Object.prototype.toString.call(value) === "[object Function]";
}

function isNodeList(value: Props | ReadonlyArray<Node> | undefined): value is ReadonlyArray<Node> {
  return Array.isArray(value);
}

// The host's canvas caps (opencode plugin_host/ui/canvas.rs): ops, estimated complexity points,
// box side and path bytes. A canvas over them is truncated by the host, so a test catches the
// same overrun before the drawing silently loses its tail.
const CANVAS_MAX_OPS = 2_048;
const CANVAS_MAX_POINTS = 16_384;
const CANVAS_MAX_SIDE = 4096;
const CANVAS_MAX_PATH_BYTES = 32 * 1024;

/**
 * Throws when a recorded `ui.canvas` would pass the host's caps. Non-path ops are charged by
 * vertex count, an approximation of the host's accounting, so this bounds gross overruns.
 */
function checkCanvas(props: Props): void {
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
    const op = item as Props;
    const kind = op["kind"];
    if (kind === "path") {
      const bytes = new TextEncoder().encode(String(op["d"] ?? "")).length;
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

export function recordingUi(viewport: number = VIRTUAL_VIEWPORT): RecordedUi {
  const created: Node[] = [];
  const held = new Set<Node>();
  const versions = new Map<string, string>();
  const built = new Map<string, Node>();
  const counts = new Map<string, number>();
  /** The virtual list's rows: their memo key, last node, and build count by row key. */
  const rowKeys = new Map<string, string>();
  const rowNodes = new Map<string, Node>();
  const rowCounts = new Map<string, number>();
  /** Each virtual list's last node and scroll position, by list key: the host keeps both. */
  const listNodes = new Map<string, Node>();
  const listFirst = new Map<string, number>();

  function record(
    kind: string,
    props: Props,
    children: ReadonlyArray<Node>,
    extra?: Readonly<{ content?: string; name?: string }>,
  ): Node {
    checkUiProps(kind, props);
    for (const child of children) held.add(child);
    const made: Node = { kind, props, children, content: extra?.content, name: extra?.name };
    created.push(made);
    return made;
  }

  function container(kind: string): UiContainer {
    return (first, second, third) => {
      if (kind === "canvas") checkCanvas(first);
      if (second === undefined || isNodeList(second)) return record(kind, first, second ?? []);
      return record(kind, { ...first, ...second }, third ?? []);
    };
  }

  const ui: UiSurface = {
    box: container("box"),
    row: container("row"),
    col: container("col"),
    frame: container("frame"),
    canvas: container("canvas"),
    segmented: (props) => record("segmented", props, []),
    text: (content, style = {}, props = {}) =>
      record("text", { ...style, ...props }, [], { content }),
    icon: (name, style = {}, props = {}) => record("icon", { ...style, ...props }, [], { name }),
    badge: (props) => record("badge", props, []),
    pill: (props) => record("pill", props, []),
    spacer: (props = {}) => record("spacer", props, []),
    metric: (props) => record("metric", props, []),
    progressCircle: (props) => record("progressCircle", props, []),
    button: (props) => record("button", props, []),
    iconButton: (props) => record("iconButton", props, []),
    each: (items, key, version, build) =>
      items.map((item, index) => {
        // SAFETY: the keyed list is the panel's own members, each carrying its session id under
        // the key the caller names; the memo is keyed by that id's string form.
        const recordItem = item as unknown as Readonly<Record<string, string | undefined>>;
        const id = String(recordItem[key] ?? index);
        const at = isVersionFn(version) ? version(item, index) : version;
        if (versions.get(id) === at) {
          const cached = built.get(id);
          if (cached !== undefined) return cached;
        }
        versions.set(id, at);
        counts.set(id, (counts.get(id) ?? 0) + 1);
        const node = build(item, index);
        built.set(id, node);
        return node;
      }),
    // The host's virtual list keeps the height cache and scroll anchoring and builds only the
    // rows that come into view; this stub keeps the same contract with a fixed test viewport:
    // a row is built again when the list's version or its own row version changes, a row that
    // leaves the window loses its memo, as one that left the tree would, and `scrollToIndex`
    // moves the window only for a list that is not a memo's root (see `memoRoots`).
    virtualList: (props) => {
      const count = Number(props["count"] ?? 0);
      const estimated = Math.max(1, Number(props["estimatedRowHeight"] ?? 1));
      const listVersion = String(props["version"] ?? "");
      const rowVersions = Array.isArray(props["rowVersions"]) ? props["rowVersions"] : [];
      checkRowVersions(rowVersions as ReadonlyArray<MemoVersion>);
      const rowKey = props["rowKey"] as ((index: number) => string) | undefined;
      const renderRow = props["renderRow"] as (index: number) => Node;
      const listKey = String(props["key"] ?? "");
      const previous = listNodes.get(listKey);
      const scrollTo = Number(props["scrollToIndex"]);
      let first = listFirst.get(listKey) ?? 0;
      if (Number.isFinite(scrollTo) && !(previous !== undefined && memoRoots.has(previous))) {
        first = Math.max(0, Math.min(count - 1, scrollTo));
        listFirst.set(listKey, first);
      }
      const visible = Math.max(1, Math.ceil(viewport / estimated));
      const last = Math.min(count - 1, first + visible);
      const children: Node[] = [];
      const inWindow = new Set<string>();
      for (let index = first; index <= last; index += 1) {
        const key = rowKey === undefined ? String(index) : rowKey(index);
        inWindow.add(key);
        const memo = `${listVersion}\n${String(rowVersions[index])}`;
        if (rowKeys.get(key) !== memo || !rowNodes.has(key)) {
          rowKeys.set(key, memo);
          rowCounts.set(key, (rowCounts.get(key) ?? 0) + 1);
          rowNodes.set(key, renderRow(index));
        }
        const node = rowNodes.get(key);
        if (node !== undefined) children.push(node);
      }
      for (const key of rowNodes.keys()) {
        if (inWindow.has(key)) continue;
        rowKeys.delete(key);
        rowNodes.delete(key);
      }
      const node = record("virtualList", props, children);
      listNodes.set(listKey, node);
      const onVisibleRows = props["onVisibleRows"] as
        | ((event: { first: number; last: number }) => void)
        | undefined;
      onVisibleRows?.({ first, last });
      return node;
    },
  };

  return {
    ui,
    tree: () => created.filter((made) => !held.has(made)),
    builds: (key) => counts.get(key) ?? 0,
    rowBuilds: (key) => rowCounts.get(key) ?? 0,
    nodeBuilds: () => created.length,
  };
}

/** The fake `task` global: spawn/defer queues a test settles by hand, delays it runs by hand. */
interface FakeTask {
  readonly settle: () => Promise<void>;
  /** Runs queued work without advancing a frame wait, leaving its pending state observable. */
  readonly flush: () => Promise<void>;
  readonly pendingDelays: () => number;
  readonly pendingFrames: () => number;
  readonly runDelays: (seconds: number) => void;
  readonly runFrame: (seconds: number) => Promise<void>;
  readonly remove: () => void;
}

function fakeTask(): FakeTask {
  const spawns: Array<() => Promise<void>> = [];
  const defers: Array<() => void> = [];
  const delays = new Map<number, { readonly seconds: number; readonly run: () => void }>();
  const frames: Array<(seconds: number) => void> = [];
  let next = 1;
  // SAFETY: `task` is the window half's documented global; this supplies it for the duration of a
  // test instead of waiting on a real frame clock. Handles are opaque numbers here.
  (globalThis as unknown as { task: unknown }).task = {
    spawn: (run: () => Promise<void>) => {
      spawns.push(run);
      const handle = next;
      next += 1;
      return handle;
    },
    defer: (run: () => void) => {
      defers.push(run);
      const handle = next;
      next += 1;
      return handle;
    },
    delay: (seconds: number, run: () => void) => {
      const id = next;
      next += 1;
      delays.set(id, { seconds, run });
      return id;
    },
    cancel: (handle: number) => {
      delays.delete(handle);
    },
    wait: () =>
      new Promise<number>((resolve) => {
        frames.push(resolve);
      }),
  };
  return {
    settle: async () => {
      for (let round = 0; round < 50; round += 1) {
        while (spawns.length > 0 || defers.length > 0) {
          const runs = spawns.splice(0, spawns.length);
          for (const run of runs) {
            const promise = run();
            // A motion loop takes one deterministic second per frame and then expires every
            // current transition; a family read yields a frame every adopt batch. Keep resolving
            // frames until the run finishes, as a real frame clock would.
            let pending = true;
            void promise.then(() => {
              pending = false;
            });
            for (let framesRun = 0; framesRun < 200 && pending; framesRun += 1) {
              const waiters = frames.splice(0, frames.length);
              if (waiters.length === 0) break;
              for (const resolve of waiters) resolve(1);
              await flush();
            }
            await promise;
          }
          const deferred = defers.splice(0, defers.length);
          for (const run of deferred) run();
          await flush();
        }
        await flush();
        if (spawns.length === 0 && defers.length === 0) return;
      }
      throw new Error("the fake task queues never settled");
    },
    flush: async () => {
      for (let round = 0; round < 50; round += 1) {
        while (spawns.length > 0 || defers.length > 0) {
          for (const run of spawns.splice(0, spawns.length)) void run();
          for (const run of defers.splice(0, defers.length)) run();
          await flush();
        }
        await flush();
        if (spawns.length === 0 && defers.length === 0) return;
      }
      throw new Error("the fake task queues never flushed");
    },
    pendingDelays: () => delays.size,
    pendingFrames: () => frames.length,
    runFrame: async (seconds) => {
      for (const resolve of frames.splice(0)) resolve(seconds);
      await flush();
    },
    runDelays: (seconds) => {
      const due: Array<{ readonly seconds: number; readonly run: () => void }> = [];
      delays.forEach((entry, id) => {
        if (entry.seconds !== seconds) return;
        due.push(entry);
        delays.delete(id);
      });
      for (const entry of due) entry.run();
    },
    remove: () => {
      for (const resolve of frames.splice(0)) resolve(0);
      // SAFETY: the same global this harness installed, removed so it cannot leak into another test.
      delete (globalThis as unknown as { task?: unknown }).task;
    },
  };
}

interface PanelViewStub {
  readonly dark: boolean;
  readonly reducedMotion: boolean;
  readonly Memo: (
    key: string,
    version: string | number | boolean | null | undefined,
    build: () => Node | null,
  ) => Node | null;
}

interface PanelPropsStub {
  readonly sessionId: string;
  readonly directory: string;
  readonly active: boolean;
  readonly placement: string;
  readonly width: number;
  readonly height: number;
}

interface PanelSpecStub {
  readonly id: string;
  readonly title?: string;
  readonly launcher?: boolean;
  readonly enabled: () => boolean;
  readonly onClose: () => void;
  readonly render: (view: PanelViewStub, props: PanelPropsStub) => Node | null;
}

interface PillViewStub {
  readonly label: string;
  readonly icon?: string;
  readonly tone?: string;
  readonly title?: string;
}

interface PillSpecStub {
  readonly id: string;
  readonly show: (props: Readonly<{ sessionId: string }>) => PillViewStub | null | undefined;
  readonly run: (props: Readonly<{ sessionId: string }>) => void;
}

interface SettingsView {
  readonly values: () => Readonly<{ agentFleet: boolean; resourceMonitor: boolean }>;
  readonly committed: () => boolean;
  readonly apply: (settings: Json | undefined) => void;
}

interface FleetDeps {
  readonly ui: UiSurface;
  readonly settings: SettingsView;
  readonly changed: Readonly<{ Version: () => number }>;
}

interface FleetModule {
  readonly PANEL_ID: string;
  readonly register: (ctx: StubHost["ctx"], deps: FleetDeps) => void;
  /** The card list's rows for one family, as the panel builds them; a test reads them directly. */
  readonly cardRows: (
    fleet: Readonly<{
      root: Readonly<{ sessionID: string }>;
      active: ReadonlyArray<Readonly<{ sessionID: string }>>;
      inactive: ReadonlyArray<Readonly<{ sessionID: string }>>;
    }>,
    at: Readonly<{
      versions: ReadonlyMap<string, string>;
      beams: ReadonlyArray<never>;
      beamProgress: (id: string) => number | undefined;
      beamOpacity: (id: string) => number | undefined;
      detailsOpen: (sessionID: string) => boolean;
      openable: (sessionID: string) => boolean;
      reducedMotion: boolean;
    }>,
  ) => Readonly<{
    items: ReadonlyArray<Readonly<{ key: string; version: string; index: number; group: boolean }>>;
    expanded: boolean;
  }>;
}

// SAFETY: gui/features/fleet.js is plain CommonJS, so a runtime require is the only loader; the
// declared shape repeats what the module hands the host, and these tests check it by behavior.
export const fleetModule = require("../../../gui/features/fleet.js") as FleetModule;
// SAFETY: as above: gui/lib/settings.js is plain CommonJS with no host module of its own.
const settingsModule = require("../../../gui/lib/settings.js") as {
  readonly createSettingsView: (
    transport: Readonly<{
      get: () => Promise<Json | undefined>;
      set: () => Promise<Json | undefined>;
    }>,
    notify: () => void,
  ) => {
    readonly values: () => Readonly<{ agentFleet: boolean; resourceMonitor: boolean }>;
    readonly committed: () => boolean;
    readonly apply: (settings: Json | undefined) => void;
  };
};

export const T0 = 1_700_000_000_000;
const DIR = "/work";
const LOC = "?location[directory]=%2Fwork";

/** The last step's token counts, whose total the panel shows. */
export const ZERO_TOKENS: Json = {
  input: 0,
  output: 0,
  reasoning: 0,
  cache: { read: 0, write: 0 },
};

export interface WireSession {
  readonly id: string;
  readonly parentID?: string;
  readonly title?: string;
  readonly agent?: string;
  readonly cost?: number;
  readonly tokens?: Json;
  readonly modelID?: string;
  readonly providerID?: string;
  readonly variant?: string;
  readonly outcome?: "succeeded" | "failed" | "interrupted";
  readonly created?: number;
  readonly idle?: number;
}

type WireInfo = {
  id: string;
  projectID: string;
  cost: number;
  tokens: Json;
  time: { created: number; updated: number; idle?: number };
  location: { directory: string };
  parentID?: string;
  title?: string;
  agent?: string;
  outcome?: "succeeded" | "failed" | "interrupted";
  model?: { id: string; providerID: string; variant?: string };
};

/** One `Session.Info` as the get and list routes answer it. */
export function wireInfo(values: WireSession): Json {
  const created = values.created ?? T0;
  const info: WireInfo = {
    id: values.id,
    projectID: "project",
    cost: values.cost ?? 0,
    tokens: values.tokens ?? ZERO_TOKENS,
    time: { created, updated: created },
    location: { directory: DIR },
  };
  if (values.idle !== undefined) info.time.idle = values.idle;
  if (values.parentID !== undefined) info.parentID = values.parentID;
  if (values.title !== undefined) info.title = values.title;
  if (values.agent !== undefined) info.agent = values.agent;
  if (values.outcome !== undefined) info.outcome = values.outcome;
  if (values.modelID !== undefined || values.providerID !== undefined) {
    const model: NonNullable<WireInfo["model"]> = {
      id: values.modelID ?? "claude",
      providerID: values.providerID ?? "anthropic",
    };
    if (values.variant !== undefined) model.variant = values.variant;
    info.model = model;
  }
  return info;
}

/** One user message, the prompt a turn answers. */
export function wireUser(id: string, text: string, created: number): Json {
  return { id, type: "user", time: { created }, text };
}

/** One assistant message; `completed` is what makes its turn finished. */
export function wireAssistant(
  id: string,
  created: number,
  completed: number | undefined,
  values: Readonly<{
    cost?: number;
    tokens?: Json;
    modelID?: string;
    providerID?: string;
    variant?: string | undefined;
  }> = {},
): Json {
  const model: NonNullable<WireInfo["model"]> = {
    id: values.modelID ?? "claude",
    providerID: values.providerID ?? "anthropic",
  };
  if (values.variant !== undefined) model.variant = values.variant;
  return {
    id,
    type: "assistant",
    time: completed === undefined ? { created } : { created, completed },
    model,
    tokens: values.tokens ?? ZERO_TOKENS,
    cost: values.cost ?? 0,
    content: [],
  };
}

/** One transcript page, newest first, as `order=desc` answers it. */
export function wirePage(items: ReadonlyArray<Json>): Json {
  return { data: [...items], cursor: { previous: null, next: null } };
}

export interface MountPanelOptions {
  readonly host: StubHost;
  readonly dark?: boolean;
  readonly agentFleet?: boolean;
  readonly reducedMotion?: boolean;
  /** How tall the virtual list's viewport is in the stub, in points; defaults to 400. */
  readonly rowWindow?: number;
  /**
   * Memo keys that fail their first build, as the host does when a version or a node passes a
   * limit: the panel's own boundary is expected to survive them.
   */
  readonly failMemoOnce?: ReadonlyArray<string>;
}

export interface MountedPanel {
  readonly host: StubHost;
  readonly task: FakeTask;
  readonly ui: RecordedUi;
  readonly panel: PanelSpecStub;
  readonly pill: PillSpecStub;
  readonly settings: ReturnType<typeof settingsModule.createSettingsView>;
  readonly fireSettings: () => void;
  readonly setReducedMotion: (on: boolean) => void;
  readonly render: (props?: Partial<PanelPropsStub>) => Node | null;
  /** How often the panel's memo built its tree: the rebuild counter the visibility test reads. */
  readonly panelBuilds: () => number;
  readonly dispose: () => void;
}

const PANEL_DEFAULTS: PanelPropsStub = {
  sessionId: "ses_root",
  directory: DIR,
  active: true,
  placement: "side",
  width: 560,
  height: 640,
};

/**
 * Registers the real fleet module against a stub host that the caller has already seeded, with
 * the fake task installed. The caller settles the task and renders through the returned panel.
 */
export function mountPanel(options: MountPanelOptions): MountedPanel {
  const ui = recordingUi(options.rowWindow);
  const task = fakeTask();
  let changedVersion = 0;
  const settings = settingsModule.createSettingsView(
    {
      get: async () => ({ agentFleet: true, resourceMonitor: true }),
      set: async () => ({ agentFleet: true, resourceMonitor: true }),
    },
    () => {
      changedVersion += 1;
    },
  );
  settings.apply({ agentFleet: options.agentFleet ?? true, resourceMonitor: true });
  let reduced = options.reducedMotion ?? false;
  if (options.reducedMotion !== undefined) options.host.setReducedMotion(reduced);

  fleetModule.register(options.host.ctx, {
    ui: ui.ui,
    settings,
    changed: { Version: () => changedVersion },
  });

  // SAFETY: the specs the stub host recorded are the module's own contributions; their declared
  // shapes here repeat what the module hands the host.
  const panel = options.host.panel() as unknown as PanelSpecStub | undefined;
  // SAFETY: as above, for the pill contribution.
  const pill = options.host.pill() as unknown as PillSpecStub | undefined;
  if (panel === undefined || pill === undefined)
    throw new Error("the fleet contributions were not registered");

  const memo = new Map<string, string | number | boolean | null | undefined>();
  const kept = new Map<string, Node | null>();
  /** The memo keys still to fail once, in this mount. */
  const failing = new Set(options.failMemoOnce ?? []);
  /** The instant each memo was last built, and whether its build read the wall clock. */
  const memoTime = new Map<string, number>();
  const readsNow = new Set<string>();
  let builds = 0;
  const view: PanelViewStub = {
    dark: options.dark ?? true,
    get reducedMotion() {
      return reduced;
    },
    Memo: (key, version, build) => {
      checkMemoVersion(key, version);
      if (failing.has(key)) {
        failing.delete(key);
        throw new Error(`memo ${key}: the host refused this frame`);
      }
      // The host's `System.Now()` is a reactive read: a memo whose build read it is built again
      // when the clock moves, even while its version stays the same.
      const moved = readsNow.has(key) && memoTime.get(key) !== options.host.now();
      if (memo.has(key) && memo.get(key) === version && !moved) return kept.get(key) ?? null;
      memo.set(key, version);
      builds += 1;
      const before = options.host.nowReads();
      const node = build();
      if (options.host.nowReads() > before) readsNow.add(key);
      else readsNow.delete(key);
      memoTime.set(key, options.host.now());
      if (node !== null) memoRoots.add(node);
      kept.set(key, node);
      return node;
    },
  };

  return {
    host: options.host,
    task,
    ui,
    panel,
    pill,
    settings,
    fireSettings: () => {
      changedVersion += 1;
    },
    setReducedMotion: (on) => {
      reduced = on;
      options.host.setReducedMotion(on);
    },
    render: (props = {}) => panel.render(view, { ...PANEL_DEFAULTS, ...props }),
    panelBuilds: () => builds,
    dispose: () => {
      options.host.dispose();
      task.remove();
    },
  };
}

/** Seeds the catalogs every family read asks for, at the one folder the wire sessions name. */
export function seedCatalogs(host: StubHost): void {
  host.answer(`/api/agent${LOC}`, {
    data: [
      { id: "build", name: "build" },
      { id: "fixer", name: "fixer" },
    ],
  });
  host.answer(`/api/model${LOC}`, {
    data: [
      {
        id: "claude",
        providerID: "anthropic",
        name: "Claude",
        limit: { context: 200_000 },
      },
    ],
  });
  host.answer(`/api/provider${LOC}`, { data: [{ id: "anthropic", name: "Anthropic" }] });
}

/** Seeds one session's transcript head page and its empty inbox lists. */
export function seedSession(
  host: StubHost,
  sessionID: string,
  turnsNewestFirst: ReadonlyArray<Json>,
  inbox?: Readonly<{ permissions?: ReadonlyArray<Json>; forms?: ReadonlyArray<Json> }>,
): void {
  host.answer(`/api/session/${sessionID}/message?limit=50&order=desc`, wirePage(turnsNewestFirst));
  host.answer(`/api/session/${sessionID}/permission`, { data: inbox?.permissions ?? [] });
  host.answer(`/api/session/${sessionID}/form`, { data: inbox?.forms ?? [] });
}

/** The store record for one wire session, as `Sessions.List()` would hold it. */
export function storeSession(
  values: Readonly<{
    id: string;
    parentId?: string;
    busy?: boolean;
    status?: string;
    title?: string;
    agent?: string;
  }>,
): StubSession {
  return {
    id: values.id,
    parentId: values.parentId,
    serverId: "local",
    directory: DIR,
    title: values.title,
    agent: values.agent,
    busy: values.busy ?? false,
    status: values.status,
    messagesVersion: 1,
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

/** The one card of a member, by the key it is always given. */
export function cardOf(node: Node | null, id: string): Node | undefined {
  return ofKind(node, "frame").find((frame) => frame.props["key"] === id);
}
