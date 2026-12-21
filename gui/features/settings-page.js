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
    moduleRow("agentFleet", "bastion-agent-fleet", "Agent Fleet", FLEET_HELP),
    moduleRow("resourceMonitor", "bastion-resource-monitor", "Resource Monitor", MONITOR_HELP),
  ];
  return ui.col({ key: "bastion-page", w: "full", gap: 16 }, [
    ui.settingsList({ key: "bastion-modules" }, rows),
  ]);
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
        id: "bastion-agent-fleet",
        title: "Agent Fleet",
        description: FLEET_HELP,
        keywords: "agents subagents fleet pill panel status lanes",
      },
      {
        id: "bastion-resource-monitor",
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
