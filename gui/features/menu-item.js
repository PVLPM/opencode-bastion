// The Agent Fleet row in the session's + menu and New tab view. `keybind` takes the id of a
// published command, so the row shows a host-provided shortcut without declaring one of its own.

const { attachMenuItem } = require("../lib/fleet/attach");
const { PUBLISHED_ID } = require("./command");
const { PANEL_ID } = require("./fleet");

/**
 * @param {WindowContext} ctx
 * @returns {Contribution}
 */
function register(ctx) {
  return attachMenuItem(ctx, { id: "open-fleet", panelId: PANEL_ID, keybind: PUBLISHED_ID });
}

module.exports = { register };
