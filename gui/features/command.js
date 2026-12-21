// The command that opens Agent Fleet's panel. Its published id is `<plugin>.<id>`, which is what
// the session panel menu item shows as its shortcut; the panel key is the one fleet.js registers.

const { attachCommand } = require("../lib/fleet/attach");
const { PANEL_ID } = require("./fleet");

const PLUGIN_ID = "opencode-bastion";
const COMMAND_ID = "open-fleet";
/** How the host publishes a command, and how a menu item names this one. */
const PUBLISHED_ID = `${PLUGIN_ID}.${COMMAND_ID}`;

/**
 * @param {WindowContext} ctx
 * @returns {Contribution}
 */
function register(ctx) {
  return attachCommand(ctx, { id: COMMAND_ID, panelId: PANEL_ID });
}

module.exports = { PUBLISHED_ID, register };
