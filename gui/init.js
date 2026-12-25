// Bastion's window half for OpenCode 2.6 and later: the settings page, the command, the session
// panel menu row, then the two module features. The server part — the main opencode-bastion
// package — stores the module toggles and runs the Resource Monitor collector; lib/window.js reads
// and toggles them through lib/rpc.js.
//
// This file is only the host boundary: the two modules and the delay the host provides, and the
// feature modules, which `lib/window.js` takes as arguments so its wiring runs in plain Node with
// a stub context.
// `ui` enters the plugin here and nowhere else: window.js hands it to every feature.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
const { startWindow } = require("./lib/window");

const features = Object.freeze({
  command: require("./features/command"),
  menuItem: require("./features/menu-item"),
  fleet: require("./features/fleet"),
  monitor: require("./features/monitor"),
  settingsPage: require("./features/settings-page"),
});

module.exports = plugin.defineWindow((ctx) => {
  startWindow(ctx, { ui, after: (seconds, run) => task.delay(seconds, run), features });
});
