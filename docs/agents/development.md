# Development

How to set up, build and load OpenCode Bastion. Read `AGENTS.md` first for
project rules.

## Prerequisites

- Node `>=22.18.0`.
- pnpm `10.33.0`, the version in `packageManager`. If pnpm is missing, install
  that version with Corepack or your package manager.
- OpenCode Desktop 2.6.4 or later and the matching `opencode` TUI to load the
  plugin; `peerDependencies` accepts `@opencode/plugin >=2.6.4`.

```sh
pnpm install
```

For code navigation, initialize the per-worktree CodeGraph index with
`codegraph init -y` and keep it current with `codegraph sync`; `AGENTS.md` has the
full rules and the `rg` fallback.

`pnpm install` also provides the verification tools (Biome, Oxlint with the
vendored anti-slop plugin, Knip, jscpd, TypeScript, Vitest, Vite). Do not install
them globally or substitute newer `npx` copies.

## Commands

| Command             | What it does                                                                          |
| ------------------- | ------------------------------------------------------------------------------------- |
| `pnpm build`        | Vite bundles the server, RPC and TUI parts and the GUI model bundle, then checks both |
| `pnpm typecheck`    | `tsc --noEmit`                                                                        |
| `pnpm check:gui`    | `tsc --noEmit` over `gui/`, against the vendored contract declarations                |
| `pnpm test`         | Vitest, the node project: model, data, server, shared and Psychoscript tests          |
| `pnpm test:watch`   | Vitest in watch mode                                                                  |
| `pnpm lint`         | Oxlint with `.oxlintrc.json` and the vendored anti-slop plugin                        |
| `pnpm format`       | Biome format, writing changes                                                         |
| `pnpm format:check` | Biome format check                                                                    |
| `pnpm knip`         | Unused files, exports and dependencies                                                |
| `pnpm dup:check`    | jscpd over `src` and `gui`                                                            |
| `pnpm verify`       | The full gate: format check, lint, Knip, jscpd, typecheck, build, `check:gui`, tests  |

Run `pnpm verify` before a commit. During work, targeted runs are fine:
`pnpm exec vitest run test/modules/agent-fleet/model/lanes.test.ts`,
`pnpm typecheck`,
`pnpm exec oxlint -c .oxlintrc.json src/modules/agent-fleet/model`.

## Repository map

| Path                                                  | Role                                                                             |
| ----------------------------------------------------- | -------------------------------------------------------------------------------- |
| `src/server.ts`                                       | Server entry: settings RPC over plugin storage, module registry                  |
| `src/tui.ts`                                          | TUI entry: toggle commands and enabled modules' TUI contributions                |
| `src/rpc.ts`                                          | RPC contracts: `settings.get`, `settings.set`, `settings.changed`                |
| `src/shared/`                                         | Module contract and host, settings store and client, TUI toggle commands         |
| `src/modules/agent-fleet/data/fleet-source.ts`        | Narrow host adapter; reads the host store and derives the views                  |
| `src/modules/agent-fleet/model/`                      | Pure derivation over SDK types; no Solid, no DOM                                 |
| `src/modules/agent-fleet/bundle.ts`                   | The model bundle entry the Psychoscript view loads                               |
| `gui/`                                                | The Desktop half: Psychoscript folder (`plugin.toml`, CommonJS features and lib) |
| `test/modules/`, `test/shared/`, `test/psychoscript/` | Unit, shared-host and Psychoscript tests, fixtures, fake host                    |
| `tools/oxlint/anti-slop/`                             | Vendored Oxlint plugin; treated as third-party                                   |
| `docs/agents/`                                        | These playbooks                                                                  |

All colors, spacing and motion the panel applies are documented in `DESIGN.md`.

## Visual checks

The Solid preview gallery was removed with the Solid GUI, so there is no
standalone harness any more: check the Desktop half in a real 2.6 window loaded
from `gui/`, and the TUI in a real terminal. The 0.2.2 gallery and its fixtures
are kept on `legacy-0.2.x` (tag `v0.2.2`) for reference. The TUI recorders in
`preview/` still drive the real TUI (`docs/agents/demo.md`); do not add a second
preview pipeline for the Psychoscript view without deciding it as a feature.

## Build and load into Desktop

```sh
pnpm build
```

This writes the ESM parts `dist/server.js`, `dist/rpc.js` and `dist/tui.js`
(plus the `dist/shared.js` chunk they share), exposed as `.`, `./rpc` and
`./tui`, and the GUI model bundle `gui/lib/model.bundle.js` the Psychoscript
folder loads. The parts come from `vite.parts.config.ts`, the model bundle from
`vite.gui-model.config.ts`. Solid (and its subpaths), OpenTUI, the OpenCode SDK
and `node:*` built-ins stay external because the host provides them.

Add the absolute path of this folder to `plugins` in your OpenCode config
(`~/.config/opencode/opencode.json`), then restart OpenCode Desktop:

```json
{ "plugins": ["C:/path/to/opencode-bastion"] }
```

Notes:

- The build deliberately does not empty `dist/` or `gui/lib/`. A running Desktop
  that reads a part or the model bundle during a rebuild would briefly miss it
  if the directory were emptied; each output file is overwritten in place
  instead.
- Source maps are off in the production bundle.
- There is no release or publish automation in the repository. Maintainers handle
  integration and releases.

For a manual Desktop check of a packed tarball instead of this folder, run
`pwsh scripts/desktop-dev-install.ps1 -Tarball <path>`; it backs up
`opencode.jsonc` before rewriting the plugin entry. `pwsh
scripts/desktop-dev-restore.ps1` restores that backup and removes the extracted
package; restart Desktop after either.

## OpenCode 2.6 and later: the `gui/` folder

Desktop 2.6 loads desktop plugins as a Psychoscript folder instead of the
earlier Solid GUI API, so on 2.6 the Desktop half is `gui/`: `plugin.toml` plus
plain CommonJS, run by the host's Rune interpreter. The folder's manifest is
`gui/plugin.toml` (`opencode-bastion`, `Bastion`, 0.3.1); the root package
`opencode-bastion` keeps the server part, the TUI and the stored settings, and
the same package ships this GUI folder, so a 2.6 window wants both.

```sh
pnpm check:gui                     # tsc over gui/ against types/opencode/*.d.ts
opencode-desktop --plugin-dir /absolute/path/to/repo/gui
```

A folder install runs at the host's trusted Dev tier, so it is enabled without a
prompt and receives the `server-rpc` capability its manifest declares. Its
type check is the contract, not a guess: `types/opencode/` holds the host's own
declarations (see `types/opencode/NOTICE.md`).

### Smoke it without a window

The windowed launch cannot be scripted while an instance is already open: the
second process hands its arguments to the first and prints nothing. Do not kill
that instance. The app's Rune tooling runs headlessly instead, and a headless run
boots the plugin:

```sh
"$LOCALAPPDATA/Programs/@opencode-aidesktop/opencode-desktop.exe" \
  --snap D:/tmp/bastion.png --scene session \
  --user-data-dir D:/tmp/bastion-appdata \
  --plugin-dir D:/path/to/repo/gui --plugin-index
```

`--plugin-index` writes to stderr. A load that worked reads:

- `plugin index: plugin: opencode-bastion 0.3.1 (contract 1.22, Dev, On) from <the folder>` —
  the manifest was accepted, the folder is a Dev-tier plugin and it is on.
- `plugin index: settings search: Bastion › opencode-bastion.bastion › Agent Fleet ...` and the
  same line for Resource Monitor — the settings page and its two rows registered. The page itself
  is in the settings nav under **Bastion** (`--scene plugin-inspector` shows it).
- `plugin opencode-bastion: Bastion could not read the module settings ... answered 0` — the
  expected line in a scene, which has no server: the panel, pill, command, menu row and header
  slot wait for the first settings answer, so a scene never registers them. Anything else on that
  line, or any unknown-prop, missing-capability or manifest error, is a real failure.
- No other line means the plugin loaded and every prop it drew with was accepted.

To see the five contributions that wait for the settings, load the folder in a
real 2.6 window with `opencode-bastion` installed in its `plugins` list, so the
server part answers the RPC.

## Adding a host capability

1. Confirm the data exists in `@opencode/client` types or the GUI host API. If it
   does not, it is not a feature yet.
2. Expose the smallest slice in the owning module's `data/` adapter
   (`src/modules/agent-fleet/data/fleet-source.ts` for Agent Fleet); keep
   `FleetData` a narrow pick of what you actually read.
3. Derive the view model in that module's `model/` with a unit test. Keep
   `undefined` for "not known" and never invent a default.
4. Render it in the module's `tui/` with a test, or in the Psychoscript view
   (`gui/`) with a Psychoscript test; there is no preview gallery.
5. Run `pnpm verify`.

Do not add a second subscription, cache or polling loop to answer a question the
host store already answers. A capability only the server part needs goes in that
module's `server/` or `collect/`, never in `gui/`.
