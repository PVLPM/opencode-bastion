// Settings › Bastion: one row per module, each a switch that writes through lib/settings.js.
// Styles are the contract's nodes and semantic tokens only; sizes are plain numbers.
//
// The `@opencode/ui` module arrives as a parameter: the host provides it, and a test drives the
// same render with a stub that records the node tree instead of drawing it.

/**
 * @typedef {import("../lib/settings.js").ModuleId} ModuleId
 * @typedef {import("../lib/settings.js").SettingsView} SettingsView
 *
 * @typedef {Readonly<{ Version: () => number }>} Changed
 *
 * @typedef {Readonly<{ ui: UiLibrary, settings: SettingsView, changed: Changed }>} SettingsPageDeps
 */

const PAGE_ID = "bastion";
const PAGE_DESCRIPTION =
  "The Agent Fleet pill and panel, and the Resource Monitor's line in the session header.";

// From README › Features › Agent Fleet.
const FLEET_HELP =
  "A pill above the composer with the agent count and the most actionable state, and the fleet panel with the routed session's agents, their usage and their lanes.";
// From README › Features › Resource Monitor.
const MONITOR_HELP =
  "A CPU and RAM line in the session header, sampled by the server while this module is on and a client is subscribed.";

// Explains a state without asking for attention, as the host's own muted lines do.
const MUTED = Object.freeze({
  size: 13,
  weight: "regular",
  lineHeight: 20,
  color: "text-weak",
  wrap: true,
});

// The page draws a failed write as this line, as the host's own alert text does.
const ALERT = Object.freeze({
  size: 13,
  weight: "regular",
  lineHeight: 20,
  color: "status-danger",
  role: "alert",
  wrap: true,
});

// A failed read is a setup problem, not a lost change: it warns, and says what to look at.
const WARN = Object.freeze({
  size: 13,
  weight: "regular",
  lineHeight: 20,
  color: "status-warning",
  role: "alert",
  wrap: true,
});

const READING = "Reading the module settings from the opencode-bastion package.";
const READ_ERROR =
  "Bastion could not read the module settings. The main opencode-bastion package, which stores them, may be missing or restarting; the switches change nothing until it answers.";
const SAVE_ERROR = "Bastion could not save the module settings. The server did not answer.";

/**
 * @param {UiLibrary} ui
 * @param {SettingsView} settings
 * @returns {UiNode}
 */
function page(ui, settings) {
  // Until a read returns there is no server state to show: the switches are drawn off and
  // disabled, because a switch drawn at its default would show a position nobody read.
  const committed = settings.committed();
  const values = settings.values();

  /**
   * @param {ModuleId} id
   * @param {string} rowId
   * @param {string} title
   * @param {string} description
   * @returns {UiNode}
   */
  function moduleRow(id, rowId, title, description) {
    return ui.settingsRow(
      { id: rowId, title, description },
      ui.switch({
        key: `${rowId}-switch`,
        label: title,
        checked: committed && values[id],
        disabled: !committed,
        onChange: async (event) => {
          await settings.set(id, event.checked === true);
        },
      }),
    );
  }

  const rows = [
    moduleRow("agentFleet", "settings-agent-fleet", "Agent Fleet", FLEET_HELP),
    moduleRow("resourceMonitor", "settings-resource-monitor", "Resource Monitor", MONITOR_HELP),
  ];
  const section = [ui.settingsList({ key: "bastion-modules" }, rows)];
  // One line per state, in the order the states escalate: the read is still running, the read
  // failed, the last write failed. A failed read says nothing about a write and vice versa.
  if (settings.loading()) section.push(ui.text(READING, MUTED));
  if (settings.readFailed()) section.push(ui.text(READ_ERROR, WARN));
  if (settings.saveFailed()) section.push(ui.text(SAVE_ERROR, ALERT));
  return ui.col({ key: "bastion-page", w: "full", gap: 16 }, section);
}

/**
 * @param {WindowContext} ctx
 * @param {SettingsPageDeps} deps
 * @returns {Contribution}
 */
function register(ctx, deps) {
  const { ui, settings, changed } = deps;
  return ctx.AddSettingsPage({
    id: PAGE_ID,
    title: "Bastion",
    description: PAGE_DESCRIPTION,
    entries: [
      {
        id: "settings-agent-fleet",
        title: "Agent Fleet",
        description: FLEET_HELP,
        keywords: "agents subagents fleet pill panel status lanes",
      },
      {
        id: "settings-resource-monitor",
        title: "Resource Monitor",
        description: MONITOR_HELP,
        keywords: "cpu memory ram processes header groups",
      },
    ],
    // The version is the redraw signal: the page rebuilds when a load, a write or another
    // client's change lands, and not otherwise.
    render: (view) => view.Memo("page", changed.Version(), () => page(ui, settings)),
  });
}

module.exports = { register };
