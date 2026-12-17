// The command that opens Agent Fleet's panel. Its published id is `<plugin>.<id>`, which is what
// the session panel menu item shows as its shortcut; the panel key is the one fleet.js registers.

const { PANEL_ID } = require("./fleet");

const PLUGIN_ID = "opencode-bastion-gui";
const COMMAND_ID = "open-fleet";
/** How the host publishes a command, and how a menu item names this one. */
const PUBLISHED_ID = `${PLUGIN_ID}.${COMMAND_ID}`;

/**
 * @param {WindowContext} ctx
 * @returns {Contribution}
 */
function register(ctx) {
  const Layout = ctx.GetService("Layout");
  const App = ctx.GetService("App");
  return ctx.AddCommand({
    id: COMMAND_ID,
    title: "Open Agent Fleet",
    description: "Show the routed session's agents in the side panel",
    group: "Bastion",
    keywords: "bastion agents fleet subagents panel",
    // The panel belongs to a session, and a side panel without a narrow view is not offered in a
    // narrow window, so the command that opens it is not either.
    requiresSession: true,
    // Read the way each one's own type says, and the two differ on purpose: `App.Platform` is a
    // `Platform` value and `Layout.Narrow` a `() => boolean` (api.md:375, 328). They are not
    // interchangeable, and test/psychoscript/stub-host.ts stubs the host with exactly this shape.
    enabled: () => !Layout.Narrow(),
    // As the built-ins do: the Command key on macOS, where Alt belongs to the menu bar, and the
    // Ctrl+Alt pair elsewhere.
    bind: App.Platform === "macos" ? "ctrl+mod+f" : "ctrl+alt+f",
    // Opens or selects the panel; it never closes it, so the command reads as its title says.
    run: () => {
      Layout.OpenPanel(PANEL_ID);
    },
  });
}

module.exports = { PUBLISHED_ID, register };
