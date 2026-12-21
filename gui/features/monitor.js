// Resource Monitor's readout at the end of a session's header and the popover it opens: the CPU
// and private memory this OpenCode's environment is using, the last minute of both as plots, and
// the group breakdown behind them. It draws nothing until a sample arrives, and it samples only
// while the module is on, the server has answered with its settings, and the session's timeline is
// on screen.
//
// Styles are the contract's nodes and semantic tokens only; sizes are plain numbers. The two
// marks are the plugin's own icons, `gui/icons/cpu.svg` and `gui/icons/ram.svg`, drawn from the
// paths 0.2.2's metric-icon.tsx had: the host's icon set has no CPU or memory mark.
//
// The host's `ui` nodes and the shared settings view keep their one home in the window wiring and
// arrive as `deps`, exactly as the settings page takes them. This file therefore requires no host
// module: a resolver here would be a second way in, and the wiring's `ui` would be dead.

const { splitDeps } = require("../lib/deps");
const { createMonitorClient, wanted } = require("../lib/monitor/client");
const { createPopoverController } = require("../lib/monitor/popover");
const { buildView } = require("../lib/monitor/view");
const { createRpc } = require("../lib/rpc");
const { monitor } = require("../lib/model.bundle.js");

const { formatCpu, formatMemory, totalCpu, totalMemory } = monitor;

/**
 * @typedef {import("../lib/settings.js").SettingsView} SettingsView
 * @typedef {import("../lib/window.js").Changed} Changed
 * @typedef {Readonly<{ ui: UiLibrary, settings: SettingsView, changed: Changed }>} MonitorDeps
 * @typedef {Readonly<{ sessionId?: string, active?: boolean, compact?: boolean }>} HeaderProps
 */

const SLOT_ID = "resource-monitor";
const POPOVER_ID = "resource-monitor";
const READOUT_KEY = "resource-monitor-readout";
/**
 * The readout's key, scoped to its session: the host draws one header per session it shows, and a
 * popover anchored to a key two headers share could land under the wrong one.
 *
 * @param {string | undefined} sessionId
 * @returns {string}
 */
function readoutKey(sessionId) {
  return `${READOUT_KEY}:${sessionId ?? ""}`;
}
/** The store entry the open groups live in: this device's presentation state, like the lanes zoom. */
const GROUPS_KEY = "resource-monitor.groups";
/** The popover's width, as 0.2.2 drew it. */
const POPOVER_WIDTH = 344;
const MEMO_KEY = "monitor";
/** The one activation key the readout takes. */
const OPEN_KEYS = ["Enter"];

// The readout's measurements: 8 points between the CPU and memory figures, 4 between a figure and
// its name, and the button's own padding (DESIGN.md:443-447).
// A frame stacks its children vertically unless it names a direction.
const READOUT = Object.freeze({ direction: "row", gap: 8, align: "center", px: 6, py: 6 });
const METRIC = Object.freeze({ gap: 4, align: "center" });
const MARK = Object.freeze({ size: 12, color: "icon-weak" });
const FIGURE = Object.freeze({ size: 13, weight: 530, color: "text-chrome", tabular: true });
const FIGURE_MUTED = Object.freeze({
  size: 13,
  weight: 530,
  color: "text-muted",
  tabular: true,
});

/**
 * One figure the bundle formatted: a metric while a number backs it, so a host that animates
 * digits compares like with like, else the text alone.
 *
 * @param {UiLibrary} ui
 * @param {number | undefined} value
 * @param {string} text
 * @param {UiTextProps} style
 * @returns {UiNode}
 */
function figure(ui, value, text, style) {
  return value === undefined
    ? ui.text(text, style, { key: "value" })
    : ui.metric({ key: "value", value, text, ...style });
}

/**
 * One figure with its mark: the plugin's own CPU or memory icon ahead of it.
 *
 * @param {UiLibrary} ui
 * @param {string} name
 * @param {number | undefined} value
 * @param {string} text
 * @param {UiTextProps} figureStyle
 * @returns {UiNode}
 */
function metric(ui, name, value, text, figureStyle) {
  return ui.row({ ...METRIC, key: name }, [
    ui.icon(name, MARK, { key: "mark" }),
    figure(ui, value, text, figureStyle),
  ]);
}

/**
 * What the readout draws for the current sample: the label the frame carries and the two figures'
 * values. Read outside the memo, because the frame that carries the anchor key is built there.
 * Null until a sample arrives, and a stale stream reads as dashes rather than numbers that stopped
 * being true.
 *
 * @typedef {Readonly<{
 *   label: string,
 *   cpu: number | undefined,
 *   memory: number | undefined,
 *   cpuText: string,
 *   memoryText: string,
 * }>} Readout
 */

/**
 * @param {import("../lib/monitor/client.js").MonitorClient} client
 * @param {HeaderProps} props
 * @returns {Readout | null}
 */
function readout(client, props) {
  const sample = client.sample();
  if (sample === undefined) return null;
  const fresh = client.connected();
  const cpu = fresh ? totalCpu(sample) : undefined;
  const memory = fresh ? totalMemory(sample) : undefined;
  const cpuText = formatCpu(cpu);
  const memoryText = memory === undefined ? "—" : formatMemory(memory);
  const head = `Resource Monitor: CPU ${cpuText}`;
  return {
    cpu,
    memory,
    cpuText,
    memoryText,
    label: props.compact === true ? head : `${head}, RAM ${memoryText}`,
  };
}

/**
 * The CPU figure: the memoized half, so an unchanged sample rebuilds none of it.
 *
 * @param {UiLibrary} ui
 * @param {Readout} shown
 * @returns {UiNode}
 */
function cpuFigure(ui, shown) {
  return metric(ui, "cpu", shown.cpu, shown.cpuText, FIGURE);
}

/**
 * The memory figure, beside the CPU one except in a compact header.
 *
 * @param {UiLibrary} ui
 * @param {Readout} shown
 * @returns {UiNode}
 */
function ramFigure(ui, shown) {
  return ui.row({ ...METRIC, key: "ram" }, [
    ui.icon("ram", MARK, { key: "mark" }),
    figure(ui, shown.memory, shown.memoryText, FIGURE_MUTED),
  ]);
}

/**
 * The readout frame: the node the host anchors the popover to. Built on every render and never
 * inside a memo, because the host's overlay resolver does not see anchor keys in memo output and
 * suppresses a popover anchored to one. Hover, press, focus and keys sit on this same node.
 *
 * @param {UiLibrary} ui
 * @param {Readout} shown
 * @param {HeaderProps} props
 * @param {Readonly<{ enter: () => void, leave: () => void, open: () => boolean }>} at
 * @param {Array<UiNode | null>} children
 * @returns {UiNode}
 */
function readoutFrame(ui, shown, props, at, children) {
  return ui.frame(
    {
      ...READOUT,
      key: readoutKey(props.sessionId),
      role: "button",
      label: shown.label,
      focusable: true,
      hover: "surface-hover",
      press: "surface-press",
      selected: at.open(),
      keys: OPEN_KEYS,
      onKey: at.enter,
      onPress: at.enter,
      onHover: (event) => {
        if (event.entered === true) at.enter();
        else at.leave();
      },
    },
    children,
  );
}

/**
 * @param {WindowContext} ctx
 * @param {MonitorDeps} deps
 * @returns {Contribution}
 */
function register(ctx, deps) {
  const { ui, shared } = splitDeps(deps);
  const Console = ctx.GetService("Console");
  const Server = ctx.GetService("Server");
  const System = ctx.GetService("System");
  const Sessions = ctx.GetService("Sessions");
  const Popover = ctx.GetService("Popover");
  const rpc = createRpc(Server);
  // Fired on every sample, lease change and stop: the readout rebuilds and nothing else does.
  const samples = ctx.CreateSignal();
  // Fired when a group is opened or closed; the popover body rebuilds and nothing else does.
  const expansion = ctx.CreateSignal();
  const client = createMonitorClient({
    client: System.RandomId(),
    transport: {
      subscribe: rpc.subscribeResources,
      ack: rpc.ackResources,
      unsubscribe: rpc.unsubscribeResources,
      onSample: rpc.onResourcesSample,
    },
    config: async () => {
      const answer = await Server.RequestAsync("GET", "/api/config");
      if (!answer.ok) throw new Error(`opencode-bastion config answered ${answer.status}`);
      return answer.json;
    },
    log: (message, cause) =>
      Console.Warn(`[bastion] ${message}`, ...(cause === undefined ? [] : [cause])),
    onChange: () => samples.Fire(),
  });

  /** This device's expanded groups: presentation state, kept across mounts like the lanes zoom. */
  const Store = ctx.GetService("Store");
  /** @type {StoreValue<readonly string[]>} */
  const storedGroups = Store.Value(GROUPS_KEY, []);
  /** @type {ReadonlySet<string>} */
  let expanded = new Set(storedGroups.Get());
  /**
   * @param {ReadonlySet<string>} ids
   * @returns {void}
   */
  function setExpanded(ids) {
    expanded = ids;
    storedGroups.Set([...ids]);
    expansion.Fire();
  }
  storedGroups.Changed.Connect((ids) => {
    expanded = new Set(ids);
    expansion.Fire();
  });

  const popover = createPopoverController({
    isOpen: () => Popover.IsOpen(POPOVER_ID),
    open: (anchorKey) =>
      Popover.Open({
        id: POPOVER_ID,
        anchorKey,
        triggerKey: anchorKey,
        side: "bottom",
        align: "end",
        gap: 4,
      }),
    close: () => Popover.Close(),
    after: (seconds, run) => task.delay(seconds, run),
    stop: (handle) => task.cancel(handle),
    onChange: () => samples.Fire(),
  });

  // The popover is the host's: this registers what it shows. It draws only while a sample exists,
  // so an empty history has no children and a stale stream keeps its last true rows.
  ctx.AddPopover({
    id: POPOVER_ID,
    title: "Resource Monitor",
    width: POPOVER_WIDTH,
    render: (view) => {
      if (ui === undefined) return null;
      return view.Memo("monitor-popover", `${samples.Version()}:${expansion.Version()}`, () => {
        const sample = client.sample();
        if (sample === undefined) return null;
        return buildView(ui, {
          sample,
          history: client.history(),
          expanded,
          setExpanded,
          // Structure is memoized per group and row; the numbers are drawn fresh on every sample,
          // so an open row's tooltip is not rebuilt at 1 Hz.
          memo: (key, version, build) => view.Memo(key, version, build),
          onHover: (entered) => {
            if (entered) popover.enterPopover();
            else popover.leavePopover();
          },
          onEscape: () => popover.close(),
        });
      });
    },
  });

  /** The one wake that starts or stops the client: a render callback stays synchronous. */
  /** @type {TaskHandle | null} */
  let wake = null;
  /**
   * The host has withdrawn this half. The handlers below run outside any frame, so a settings or
   * route change can arrive after the last render: without this they would arm a wake on a window
   * that is gone, and starting the client again would subscribe a server nothing will read.
   */
  let disposed = false;
  /**
   * Where the timeline is on screen, per mounted session header. The host draws a header per session
   * it shows, so one snapshot would let the last frame written speak for every pane: an inactive one
   * would stop sampling for an active one. An entry outlives the header that wrote it — the host
   * reports no unmount — and saying "away" again is the next frame's job; the window holds one
   * subscription either way.
   *
   * Every entry goes when the window routes no session: Home draws no header, so nothing on screen
   * is measuring and no frame of the shown window will correct them. A header records its own entry
   * before `sync` can run, so an empty map means no header has spoken — which `activeNow` reads as
   * away, not as the host having said nothing.
   *
   * @type {Map<string, boolean>}
   */
  const actives = new Map();

  /**
   * Whether a header has said its timeline is on screen. No entry at all is away: nothing is drawn
   * to measure, and `wanted` reads a missing answer as on, so an emptied map would otherwise keep
   * the lease alive for a window that shows nothing.
   *
   * @returns {boolean}
   */
  function activeNow() {
    for (const active of actives.values()) {
      if (active) return true;
    }
    return false;
  }

  function wantedNow() {
    if (shared === undefined) return false;
    return wanted({
      committed: shared.settings.committed(),
      enabled: shared.settings.values().resourceMonitor,
      active: activeNow(),
    });
  }

  function apply() {
    wake = null;
    if (wantedNow()) {
      client.start();
      return;
    }
    // A popover left open over a stopped readout would keep an empty panel on screen.
    popover.close();
    client.stop();
  }

  function sync() {
    if (disposed) return;
    if (wantedNow() === client.running()) return;
    if (wake !== null) return;
    wake = task.delay(0, apply);
  }

  // A settings change is evaluated without a render. Another client can turn the module off while
  // this window draws no header at all — Home — and a client that kept its lease would resubscribe
  // every three seconds for a module that is off. The signal fires once the shared view holds the
  // new values, so `sync` reads the change and not the frame before it.
  if (shared !== undefined) {
    shared.changed.Connect(() => sync());
  }

  // Home shows no session, so every entry a mounted header left is stale and the readout must stop:
  // with the module on, the server would keep sampling for a window that draws nothing. A route to
  // another session keeps them, because several tabs' headers can be mounted at once and the next
  // frame states its own pane's answer.
  Sessions.RoutedChanged.Connect(() => {
    const routed = Sessions.Routed();
    if (routed !== null && routed !== undefined) return;
    actives.clear();
    sync();
  });

  // A new connection is a new server, as the frozen client's re-run of its effect had it: the samples
  // on screen belong to the one that is gone. Starting over here recovers at once instead of after a
  // lease of silence, and leaves no window in which another server's figures are drawn as this one's.
  // A withdrawn half needs no check of its own: `stop` left the client not running, and `reconnect`
  // returns early for a client that is not running.
  Server.Connected.Connect((connected) => {
    if (connected) client.reconnect();
  });

  // A withdrawn half keeps neither a wake nor a lease: the server stops sampling for this client,
  // and the popover surface goes with it. The flag comes first, so a change that lands on the same
  // turn finds the half closed.
  ctx.Disposing.Connect(() => {
    disposed = true;
    if (wake !== null) task.cancel(wake);
    wake = null;
    popover.dispose();
    client.stop();
  });

  return ctx.AddSlot({
    id: SLOT_ID,
    at: "session.header",
    // The version carries everything the drawing depends on: the settings answer, the samples, and
    // the slot's own two props. An unchanged frame calls no script.
    render: (view, props) => {
      // Recorded before the gate below: the host asks every mounted header, and one that cannot draw
      // still says whether its timeline is on screen.
      actives.set(props.sessionId ?? "", props.active !== false);
      if (ui === undefined || shared === undefined) return null;
      // Outside the memo on purpose: the host rebuilds one only when its version changes, and the
      // signal handlers above can change what this frame wants without touching anything the
      // version carries. Whether a node is rebuilt and what the frame wants are separate questions.
      sync();
      const shown = readout(client, props);
      if (shown === null) return null;
      const version = `${shared.changed.Version()}:${samples.Version()}:${props.compact === true ? "compact" : "wide"}:${props.active === false ? "away" : "on"}`;
      // One key per session: a second mounted header is a second subtree, and the contract asks for
      // a key unique within the render it belongs to.
      const scope = `${MEMO_KEY}:${props.sessionId ?? ""}`;
      const at = {
        enter: () => popover.enter(readoutKey(props.sessionId)),
        leave: () => popover.leave(),
        open: () => Popover.IsOpen(POPOVER_ID),
      };
      // The figures are the memo's, so an unchanged sample rebuilds none of them. The frame around
      // them is not: the host's overlay resolver does not see anchor keys in memo output, and it
      // does not see the key of a slot's root node either (a probe confirmed both), so a neutral
      // column is the root and the frame is its child.
      /** @type {Array<UiNode | null>} */
      const figures = [view.Memo(`${scope}:cpu`, version, () => cpuFigure(ui, shown))];
      // The title needs the room first: memory leaves before the CPU figure does.
      if (props.compact !== true) {
        figures.push(view.Memo(`${scope}:ram`, version, () => ramFigure(ui, shown)));
      }
      return ui.col({ key: "readout-root" }, [readoutFrame(ui, shown, props, at, figures)]);
    },
  });
}

module.exports = { register };
