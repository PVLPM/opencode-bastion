// The window half's wiring. It reaches the host only through the context and the modules it is
// handed, so a plain Node test drives it with a stub context; `init.js` is what supplies the real
// ones.
//
// Nothing mounts before the settings are committed: a panel drawn from defaults shows a state the
// server does not have. Both ways the server answers mount — a read, and the announcement a server
// part that registered late publishes — and neither mounts twice, nor after the host has withdrawn
// the window.
//
// Every feature is handed the same dependencies: the host's `ui` module, the one settings view, and
// the signal that fires after each change. A feature therefore never reaches for a host module or
// a second copy of the toggles of its own.
//
// A failed read is not retried by a timer. The announcement that follows the server part's
// registration is the first answer, as the main package's `src/shared/settings-client.ts` has it,
// and a new connection reads again. A timer would add a second mechanism for the same thing, and a
// read pending at dispose would still mount a window the host has withdrawn.

const { createRpc } = require("./rpc");
const { createSettingsView } = require("./settings");

/**
 * @typedef {import("./settings.js").SettingsView} SettingsView
 *
 * The redraw signal: fires after every change this half shows, and its version is what a page
 * keys its memo on. `Connect` is for a feature that must act on a change no frame of its own
 * follows, such as a module another client turns off while this window draws nothing of it.
 *
 * @typedef {Pick<ScriptSignal, "Version" | "Connect">} Changed
 *
 * What every feature is handed. One shape for all of them, so the wiring has one call to make and
 * no feature falls back to a host module of its own. `ui` is the host's `@opencode/ui` module,
 * typed as the contract declares it (`UiLibrary`, `types/opencode.d.ts`), so a feature draws only
 * with nodes and props that exist.
 *
 * @typedef {Readonly<{ ui: UiLibrary, settings: SettingsView, changed: Changed }>} WindowDeps
 *
 * A feature module this half registers once the settings commit.
 *
 * @typedef {Readonly<{ register: (ctx: WindowContext, deps: WindowDeps) => void }>} WindowFeature
 *
 * What `init.js` hands the wiring: the host's `ui` module and the feature modules. `init.js`
 * supplies the real ones; a test supplies the recording nodes and a stand-in for a feature whose
 * own change is still landing.
 *
 * @typedef {Readonly<{
 *   ui: UiLibrary,
 *   features: Readonly<{
 *     command: WindowFeature,
 *     menuItem: WindowFeature,
 *     fleet: WindowFeature,
 *     monitor: WindowFeature,
 *     settingsPage: WindowFeature,
 *   }>,
 * }>} WindowParts
 */

/**
 * @param {WindowContext} ctx
 * @param {WindowParts} parts
 * @returns {void}
 */
function startWindow(ctx, parts) {
  const { ui, features } = parts;
  const Server = ctx.GetService("Server");
  const Console = ctx.GetService("Console");
  const changed = ctx.CreateSignal();
  const rpc = createRpc(Server);
  const settings = createSettingsView(
    { get: rpc.getSettings, set: rpc.setSettings },
    () => changed.Fire(),
    (message, cause) => Console.Warn(message, cause),
  );
  const deps = Object.freeze({ ui, settings, changed });

  /** The host has withdrawn this window: a late answer must not register anything on it. */
  let disposed = false;
  let mounted = false;
  /** How many connections this window has seen: a read sent before one is not that one's read. */
  let connections = 0;

  /**
   * Registers one feature, reporting a throw instead of raising it. A `register` that throws is a
   * bug in gui/ (a typo, a lazy require), and it may cost only that feature's contribution: the
   * host's console is where a plugin's errors are read, and the announcement path has no caller to
   * raise into.
   *
   * @param {WindowFeature} feature
   * @returns {void}
   */
  function register(feature) {
    try {
      feature.register(ctx, deps);
    } catch (error) {
      Console.Error(error);
    }
  }

  /**
   * Registers the module features, once, and only for settings the server answered: `committed` is
   * the same switch the page's switches are enabled on.
   *
   * @returns {void}
   */
  function mount() {
    if (mounted || disposed || !settings.committed()) return;
    mounted = true;
    for (const feature of [features.command, features.menuItem, features.fleet, features.monitor]) {
      register(feature);
    }
  }

  /**
   * Reads the stored settings; the answer mounts when it commits. `load` never rejects, and a call
   * made while a read is in flight waits for that one instead of sending a second.
   *
   * A read already sent cannot answer for a connection that arrived during it: it may fail, and
   * then that connection would never mount. So a read that settles after the connection count moved
   * reads again, covering every connection that arrived meanwhile with one more read. Two reads
   * never run at once, however many connections join one, and a reconnect after a failed read
   * always mounts.
   *
   * @returns {void}
   */
  function read() {
    if (disposed) return;
    const connection = connections;
    settings.load().then(() => {
      mount();
      if (connection !== connections) read();
    });
  }

  // The page is the one contribution that registers before the settings arrive: it draws the
  // switches un-committed until a read answers. A read or write failure is logged, not drawn.
  register(features.settingsPage);
  // The TUI, or another window, may turn a module on or off, and a server part that registers late
  // publishes the settings it stored: that answer commits and mounts, exactly as a read's does.
  rpc.onSettingsChanged((value) => {
    settings.apply(value);
    mount();
  });
  // A new connection is a new client, so it reads. `Server.Connected` and `ctx.Disposing` are
  // signals (api.md:184, 92): read them with `Connect`, never as values.
  Server.Connected.Connect((connected) => {
    if (!connected) return;
    connections += 1;
    read();
  });
  ctx.Disposing.Connect(() => {
    disposed = true;
  });
  read();
}

module.exports = { startWindow };
