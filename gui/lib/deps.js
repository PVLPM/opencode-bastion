// The two halves a feature takes from the window wiring: the host's drawing nodes and the
// shared settings view. Either can be absent, so a caller that has handed over only some of
// them still registers its contributions, inert, rather than drawing from defaults.

/**
 * @typedef {import("./settings.js").SettingsView} SettingsView
 */

/**
 * @template C
 * @param {Readonly<{ ui: UiLibrary | undefined, settings: SettingsView | undefined, changed: C | undefined }> | undefined} deps
 * @returns {Readonly<{ ui: UiLibrary | undefined, shared: Readonly<{ settings: SettingsView, changed: C }> | undefined }>}
 */
function splitDeps(deps) {
  const ui = deps === undefined ? undefined : deps.ui;
  const shared =
    deps === undefined || deps.settings === undefined || deps.changed === undefined
      ? undefined
      : { settings: deps.settings, changed: deps.changed };
  return { ui, shared };
}

module.exports = { splitDeps };
