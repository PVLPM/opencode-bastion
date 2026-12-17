// The Agent Fleet row in the session's + menu and New tab view. `keybind` takes the id of a
// published command, so the row shows the command's shortcut and follows it.

const { PUBLISHED_ID } = require("./command");
const { PANEL_ID } = require("./fleet");

/**
 * @param {WindowContext} ctx
 * @returns {Contribution}
 */
function register(ctx) {
  const Layout = ctx.GetService("Layout");
  return ctx.AddMenuItem({
    menu: "session.panel",
    id: "fleet",
    title: "Agent Fleet",
    description: "The routed session's agents, their usage and their lanes",
    keybind: PUBLISHED_ID,
    // The panel is a side panel without a narrow view, so a narrow window does not offer its row:
    // pressing it could only open nothing.
    when: () => !Layout.Narrow(),
    run: () => {
      Layout.OpenPanel(PANEL_ID);
    },
  });
}

module.exports = { register };
