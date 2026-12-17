// Resource Monitor's readout at the end of a session's header: the CPU and private memory this
// OpenCode's environment is using, and the last minute of CPU as a bar trend. It draws nothing until
// a sample arrives, and it samples only while the module is on, the server has answered with its
// settings, and the session's timeline is on screen.
//
// Styles are the contract's nodes and semantic tokens only; sizes are plain numbers. The host's icon
// set has no CPU or memory mark, so the two figures are named in short caps instead of drawn.
//
// The host's `ui` nodes and the shared settings view keep their one home in the window wiring and
// arrive as `deps`, exactly as the settings page takes them. This file therefore requires no host
// module: a resolver here would be a second way in, and the wiring's `ui` would be dead.

const { createMonitorClient, HISTORY_LIMIT, wanted } = require("../lib/monitor/client");
const {
  barHeights,
  formatCpu,
  formatMemory,
  peakLabel,
  totalCpu,
  totalMemory,
  windowSeries,
} = require("../lib/monitor/format");
const { createRpc } = require("../lib/rpc");

/**
 * @typedef {import("../lib/settings.js").SettingsView} SettingsView
 * @typedef {import("../lib/window.js").Changed} Changed
 * @typedef {Readonly<{ ui: UiLibrary, settings: SettingsView, changed: Changed }>} MonitorDeps
 * @typedef {Readonly<{ sessionId?: string, active?: boolean, compact?: boolean }>} HeaderProps
 */

const SLOT_ID = "monitor";
const MEMO_KEY = "monitor";

/** The frozen chart's series, drawn here at the header's own metric height. */
const TREND_HEIGHT = 14;
/** One point per sample: a minute of samples fits in 60 points beside the figures. */
const TREND_BAR = 1;

// The frozen readout's measurements: 8 between the figures, 4 between a figure and its name.
const METRIC = Object.freeze({ gap: 4, align: "center" });
const TREND = Object.freeze({ gap: 0, align: "end", h: TREND_HEIGHT });
const BAR = Object.freeze({ w: TREND_BAR });
const NAME = Object.freeze({ size: 11, color: "text-muted" });
const FIGURE = Object.freeze({ size: 13, color: "text-base", tabular: true });

/**
 * The one subscription this slot owns, named so the server can tell two windows apart. Stable for
 * the window's life: a resubscribe renews the same lease instead of adding a second client.
 *
 * @returns {string}
 */
function clientId() {
  return `bastion-monitor-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * @param {UiLibrary} ui
 * @param {string} name
 * @param {string} figure
 * @returns {UiNode}
 */
function metric(ui, name, figure) {
  return ui.row(METRIC, { key: name }, [ui.text(name, NAME), ui.text(figure, FIGURE)]);
}

/**
 * The last minute of CPU, one point-wide bar per sample, bottom-aligned. A sample with no reading
 * keeps its point so every bar stays one second wide, and draws nothing at all.
 *
 * @param {UiLibrary} ui
 * @param {readonly (number | undefined)[]} series
 * @returns {UiNode}
 */
function trend(ui, series) {
  const heights = barHeights(series, TREND_HEIGHT);
  const bars = [];
  for (let index = 0; index < heights.length; index += 1) {
    const height = heights[index];
    const key = `s${index}`;
    if (height === undefined || height === 0) {
      bars.push(ui.box(BAR, { key, h: 0 }));
      continue;
    }
    bars.push(ui.box(BAR, { key, h: height, fill: "accent" }));
  }
  return ui.row(TREND, { key: "trend" }, bars);
}

/**
 * What the header shows: the two figures at a glance and the trend beside them. A stale stream shows
 * dashes rather than numbers that stopped being true, and no sample at all draws nothing.
 *
 * @param {UiLibrary} ui
 * @param {import("../lib/monitor/client.js").MonitorClient} client
 * @param {HeaderProps} props
 * @returns {UiNode | null}
 */
function header(ui, client, props) {
  const sample = client.sample();
  if (sample === undefined) return null;
  const fresh = client.connected();
  const cpu = fresh ? formatCpu(totalCpu(sample)) : "—";
  const memory = fresh ? formatMemory(totalMemory(sample)) : "—";
  const history = client.history();
  const series = windowSeries(history);
  const peak = peakLabel(series);
  // The trend is drawn over a minute only once a minute of samples backs it: three samples are three
  // seconds, and naming the chart's full axis over them would name a span nothing measured.
  const span = history.length >= HISTORY_LIMIT ? " over the last 60 seconds" : "";
  const label = props.compact
    ? `Resource Monitor: CPU ${cpu}, ${peak}${span}`
    : `Resource Monitor: CPU ${cpu}, RAM ${memory}, ${peak}${span}`;

  const children = [metric(ui, "CPU", cpu)];
  // The title needs the room first: memory leaves before the CPU figure does.
  if (props.compact !== true) children.push(metric(ui, "RAM", memory));
  children.push(trend(ui, series));
  return ui.row({ key: "readout", gap: 8, align: "center", role: "group", label }, children);
}

/**
 * @param {WindowContext} ctx
 * @param {MonitorDeps} deps
 * @returns {Contribution}
 */
function register(ctx, deps) {
  // Everything the drawing needs, and nothing this file can supply itself. A caller that has not
  // handed all three over gets the slot registered and inert rather than a second source for the
  // nodes or a read of toggles the page already holds.
  const ui = deps === undefined ? undefined : deps.ui;
  const shared =
    deps === undefined || deps.settings === undefined || deps.changed === undefined
      ? undefined
      : { settings: deps.settings, changed: deps.changed };
  const Console = ctx.GetService("Console");
  const Server = ctx.GetService("Server");
  const Sessions = ctx.GetService("Sessions");
  const rpc = createRpc(Server);
  // Fired on every sample, lease change and stop: the readout rebuilds and nothing else does.
  const samples = ctx.CreateSignal();
  const client = createMonitorClient({
    client: clientId(),
    transport: {
      subscribe: rpc.subscribeResources,
      ack: rpc.ackResources,
      unsubscribe: rpc.unsubscribeResources,
      onSample: rpc.onResourcesSample,
    },
    log: (message, cause) => Console.Warn(`[bastion] ${message}`, cause),
    onChange: () => samples.Fire(),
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
    if (wantedNow()) client.start();
    else client.stop();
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

  // A withdrawn half keeps neither a wake nor a lease: the server stops sampling for this client.
  // The flag comes first, so a change that lands on the same turn finds the half closed.
  ctx.Disposing.Connect(() => {
    disposed = true;
    if (wake !== null) task.cancel(wake);
    wake = null;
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
      const version = `${shared.changed.Version()}:${samples.Version()}:${props.compact === true ? "compact" : "wide"}:${props.active === false ? "away" : "on"}`;
      // One key per session: a second mounted header is a second subtree, and the contract asks for
      // a key unique within the render it belongs to.
      return view.Memo(`${MEMO_KEY}:${props.sessionId ?? ""}`, version, () =>
        header(ui, client, props),
      );
    },
  });
}

module.exports = { register };
