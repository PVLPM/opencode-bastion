# opencode-bastion-gui

Bastion's GUI half for OpenCode Desktop **2.6.0 and later**. OpenCode 2.6 replaced the Electron and
SolidJS Desktop with a Rune runtime and moved desktop plugins to the Psychoscript contract: a plugin
is a folder holding `plugin.toml` plus plain CommonJS files. This package is that folder for
Bastion's Desktop half, and its manifest declares contract `1.20`.

The main [`opencode-bastion`](https://www.npmjs.com/package/opencode-bastion) package keeps the
server part, the TUI and the older Solid GUI for OpenCode 2.4.x and 2.5.x. **Install it as well.** It
stores the module toggles and runs the Resource Monitor collector; this package reads and writes
them over the `opencode-bastion` RPC id. Without it the switches have no value to read and the
readout has no samples.

## What it draws

| Placement | Where it appears |
| --- | --- |
| Settings page `Bastion` | Settings, with one switch per module: `Agent Fleet` and `Resource Monitor` |
| Panel `Agent Fleet` | The session's side region: the routed session's root agent and its direct subagents, their usage and their lanes |
| Composer pill | Above a session's composer once it has subagents: the agent count and the most actionable state |
| Command `Open Agent Fleet` | The command palette, with a default keybind |
| Menu item `Agent Fleet` | The `session.panel` menu |
| Header slot | The end of the session header: CPU, RAM, and the last minute of CPU as a bar trend |

The command, the menu row and the pill open the panel by the same id, `fleet`. A card press opens
that agent's session instead.

The pill, the command and the menu row appear only in a window wide enough for the side panel. The
panel has no narrow view, so a narrow window would have nothing to open.

Both modules are on by default. A switch writes a patch to the server part, which stores it, so the
choice applies in every open window and in the TUI.

Until the server part answers, the settings page draws the switches off and disabled, and says it
is reading the settings. A missing or restarting server part is reported on the page, as is a write
that did not land.

The readout draws nothing until a sample arrives, and shows dashes instead of figures when the
stream is stale.

## Requirements

- OpenCode Desktop 2.6.0 or later.
- The main `opencode-bastion` package, for the server part.
- A local OpenCode server. A remote-only server gets no GUI.

## Install

The package is not published yet. Today it runs from a folder, for one launch:

```sh
opencode-desktop --plugin-dir /absolute/path/to/gui
```

That flag is the route for this half, because the GUI host loads plugin folders and this package is
one. The `plugins` list in the OpenCode config is read by the server and core loader instead: keep
`opencode-bastion` there for the server part, since that list does not load this package's GUI half.

Installing it by name is the intended route once it is published. The host resolves
`opencode-bastion-gui/gui-experimental` through the package's `exports` field to `plugin.toml`.

## Capability

The manifest declares one capability, `server-write`. Every value this half shows comes from the
server part over RPC: `settings.get`, `settings.set`, and Resource Monitor's `resources.subscribe`,
`resources.ack` and `resources.unsubscribe`.

A folder install runs at the host's trusted Dev tier and receives the capability without a prompt. A
package install is default-deny: OpenCode asks before enabling it and grants only the capabilities
the manifest declares.

## What may ship

A plugin folder may hold `plugin.toml`, `*.js`, `*.json` and `icons/*.svg`. A file is limited to
2 MiB, a plugin to 512 files and 16 MiB in total. No PNG or other binary is accepted, so this
package ships no screenshots and no images.

## Layout

```text
plugin.toml        the manifest: id, name, version, contract, capability
init.js            the host boundary: the two host modules, handed to lib/window.js
lib/window.js      the wiring: read the settings, then register the contributions
lib/rpc.js         the only place that knows the server contract
lib/settings.js    the two toggles: defaults, parsing, and a write queue
lib/fleet/         Agent Fleet's data half: collection, model, geometry, formatting
lib/fleet-view/    the panel's version keys and the one-second clock
lib/monitor/       Resource Monitor's subscription client and its formatting
features/          one file per contribution group
types/             the host's contract declarations and manifest schema, for `pnpm check:gui`
tsconfig.json      the JS type check: allowJs, checkJs, strict, no emit
```

## Differences from the 2.4 and 2.5 GUI

- **Status.** An idle session is reported `Done` only when its newest turn completed. Otherwise it
  is `Unknown`. Nothing is inferred from silence, and no percentage is invented.
- **Tokens.** The per-agent figure is that agent's last step, labelled `last step`, and the family
  figure is the sum of those steps. OpenCode keeps no cumulative count, so no session total is
  shown.
- **Cost.** A member shows a cost only when the host reports that number as its own. A session's
  `cost` covers the session and its subagents, so a child's share stays absent rather than being
  derived from it, and no figure is estimated: pricing a step would need a price source, which means
  a network request this half does not make.
- **Agent names.** The display name is the agent id with its first letter capitalized, because 2.6
  exposes no agent catalogue. No name is invented when the id is missing.
- **One set of contributions.** With both packages installed on 2.6, only this GUI registers
  contributions: the legacy Solid bundle is ignored, with one warning.
- **Activity.** The line under an agent's title names the run's state, never its work: `Starting…`
  or `Working…` while it runs, `Waiting for permission…` or `Waiting for your answer…` while it
  waits. A tool line such as `Reading x.ts` needs the turn's parts, and 2.6's timeline service hands
  a window half turn summaries only (`role`, `text`, `timestamp`, `steps`), never parts. So no file,
  command or tool name appears in that line.

## License

MIT. See [LICENSE](./LICENSE).
