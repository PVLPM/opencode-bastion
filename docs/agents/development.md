# Development

How to set up, build, preview and load OpenCode Bastion. Read `AGENTS.md` first
for project rules.

## Prerequisites

- Node `>=22.18.0`.
- pnpm `10.33.0`, the version in `packageManager`. If pnpm is missing, install
  that version with Corepack or your package manager.
- OpenCode Desktop 2.4.x or 2.5.x and the matching `opencode` TUI to load the
  plugin; `peerDependencies` accepts `@opencode/plugin >=2.4.0 <2.6.0`.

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

| Command | What it does |
| --- | --- |
| `pnpm build` | Vite bundles: the Desktop GUI bundle plus the server, RPC and TUI parts |
| `pnpm typecheck` | `tsc --noEmit` |
| `pnpm check:gui` | `tsc --noEmit` over `gui/`, against the vendored contract declarations |
| `pnpm test` | Vitest: model (node) and DOM (happy-dom) projects |
| `pnpm test:watch` | Vitest in watch mode |
| `pnpm lint` | Oxlint with `.oxlintrc.json` and the vendored anti-slop plugin |
| `pnpm format` | Biome format, writing changes |
| `pnpm format:check` | Biome format check |
| `pnpm knip` | Unused files, exports and dependencies |
| `pnpm dup:check` | jscpd over `src` |
| `pnpm verify` | The full gate: format check, lint, Knip, jscpd, typecheck, `check:gui`, tests, build |

Run `pnpm verify` before a commit. During work, targeted runs are fine:
`pnpm exec vitest run test/modules/agent-fleet/model/lanes.test.ts`,
`pnpm typecheck`,
`pnpm exec oxlint -c .oxlintrc.json src/modules/agent-fleet/gui`.

## Repository map

| Path | Role |
| --- | --- |
| `src/server.ts` | Server entry: settings RPC over plugin storage, module registry |
| `src/gui.tsx` | Desktop GUI entry: `SettingsPage` and enabled modules' GUI contributions |
| `src/tui.ts` | TUI entry: toggle commands and enabled modules' TUI contributions |
| `src/rpc.ts` | RPC contracts: `settings.get`, `settings.set`, `settings.changed` |
| `src/shared/` | Module contract and host, settings store and client, TUI toggle commands |
| `src/modules/agent-fleet/data/fleet-source.ts` | Narrow host adapter; reads the synced store and derives the views |
| `src/modules/agent-fleet/model/` | Pure derivation over SDK types; no Solid, no DOM |
| `src/modules/agent-fleet/gui/` | Solid rendering of view models, panel styles, lanes geometry |
| `preview/` | Standalone visual harness with synthetic fixtures |
| `test/modules/`, `test/shared/` | Unit and DOM tests, fixtures, fake host |
| `tools/oxlint/anti-slop/` | Vendored Oxlint plugin; treated as third-party |
| `docs/agents/` | These playbooks |

All colors, spacing and motion the panel applies are documented in `DESIGN.md`.

## Preview gallery

The preview runs the real `FleetPanel` with the real
`src/modules/agent-fleet/gui` stylesheet against fixtures, in two frame widths
and both color schemes:

```sh
pnpm exec vite --config preview/vite.config.ts
```

It serves on `http://localhost:5199` (strict port). Do not use the root
`vite.config.ts` for the preview; that config builds the plugin bundle.

Useful URLs and controls:

- `?theme=light` opens light first (dark is the default); the header button
  toggles it at runtime.
- `?motion=reduce` sets `data-motion="reduce"` before the gallery mounts; the
  header button toggles it and remounts the gallery.
- The static scenes cover no session, no subagents, one agent, parallel agents,
  repeated names, every status, long names, a waiting agent, a failure and a full
  family, each at 320px and 560px.
- The **Live activity** scene animates a running agent, fires delegation and
  result beams, and has buttons to advance the activity line, fire a beam or
  replay the lanes.
- `?demo=1` opens the Agent Fleet recording scene: one panel, no gallery
  chrome, dark and full motion. `pnpm demo:record` regenerates
  `docs/images/agent-fleet.webp`; see `docs/agents/demo.md`.
- `?demo=resource` opens the Resource Monitor recording scene: the session
  header's readout over an empty body. `pnpm demo:record:rm` regenerates
  `docs/images/resource-monitor.webp`; it replays the synthetic 60 s window
  unless `--snapshot` names a collector snapshot.

Preview limitations, so you do not chase ghosts:

- The preview's host `Tooltip` stub portals a fixed bubble and clamps it to the
  viewport (`preview/ui.tsx`), but it is not the host's popper; exact placement
  still needs Desktop. The custom lane popover does render in the preview.
- `preview/fonts/` is gitignored. A fresh clone falls back to the system sans
  stack; glyph widths may differ from screenshots taken with Inter installed.
- `preview/.screens/` is gitignored for local screenshot captures.
- Fixtures are synthetic. Never add real session transcripts.

## Build and load into Desktop

```sh
pnpm build
```

This writes the Desktop bundle `dist/gui-experimental.cjs`, exposed as
`./gui-experimental`, and the ESM parts `dist/server.js`, `dist/rpc.js` and
`dist/tui.js` (plus the `dist/shared.js` chunk they share), exposed as `.`,
`./rpc` and `./tui`. The parts come from `vite.parts.config.ts`. Solid (and its
subpaths), OpenTUI, the OpenCode SDK and `node:*` built-ins stay external
because the host provides them.

Add the absolute path of this folder to `plugins` in your OpenCode config
(`~/.config/opencode/opencode.json`), then restart OpenCode Desktop:

```json
{ "plugins": ["C:/path/to/opencode-bastion"] }
```

Notes:

- The build deliberately does not empty `dist/`. A running Desktop that reads the
  bundle during a rebuild briefly fails with `PluginNotFoundError` when the
  directory disappears; the single file is overwritten in place instead.
- Source maps are off in the production bundle.
- There is no release or publish automation in the repository. Maintainers handle
  integration and releases.

For a manual Desktop check of a packed tarball instead of this folder, run
`pwsh scripts/desktop-dev-install.ps1 -Tarball <path>`; it backs up
`opencode.jsonc` before rewriting the plugin entry. `pwsh
scripts/desktop-dev-restore.ps1` restores that backup and removes the extracted
package; restart Desktop after either.

## OpenCode 2.6 and later: the `gui/` folder

Desktop 2.6 dropped the Solid GUI API that `dist/gui-experimental.cjs` is built
on and loads desktop plugins as a Psychoscript folder instead, so on 2.6 the
Desktop half is `gui/`: `plugin.toml` plus plain CommonJS, run by the host's Rune
interpreter. It is a second package (`opencode-bastion-gui`); the root package
keeps the server part, the TUI and the stored settings, so a 2.6 window wants
both.

```sh
pnpm check:gui                     # tsc over gui/ against gui/types/*.d.ts
opencode-desktop --plugin-dir /absolute/path/to/repo/gui
```

A folder install runs at the host's trusted Dev tier, so it is enabled without a
prompt and receives the `server-write` capability its manifest declares. Its
type check is the contract, not a guess: `gui/types/` holds the host's own
declarations (see `gui/types/NOTICE.md`).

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

- `plugin index: plugin: opencode-bastion-gui 0.1.0 (contract 1.20, Dev, On) from <the folder>` —
  the manifest was accepted, the folder is a Dev-tier plugin and it is on.
- `plugin index: settings search: Bastion › opencode-bastion-gui.bastion › Agent Fleet ...` and the
  same line for Resource Monitor — the settings page and its two rows registered. The page itself
  is in the settings nav under **Bastion** (`--scene plugin-inspector` shows it).
- `plugin opencode-bastion-gui: Bastion could not read the module settings ... answered 0` — the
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
4. Render it in the module's `gui/` or `tui/` with a fixture and, if it is
   visual, a preview scene.
5. Run `pnpm verify`.

Do not add a second subscription, cache or polling loop to answer a question the
host store already answers. A capability only the server part needs goes in that
module's `server/` or `collect/`, never in `gui/`.
