# Host contract declarations

The TypeScript declarations and the manifest schema in this directory are
vendored, unmodified, from OpenCode Desktop **2.6.4** (contract **1.22**), the
host this package runs in. They are drawn from the same generator that produces
the host's own plugin typings, so the names a `gui/` JSDoc comment uses
(`WindowContext`, `UiLibrary`, `UiNode`, `TaskHandle`, `UiTextProps`, ...) are the
host's own names rather than a second, hand-kept copy.

- Source: `anomalyco/opencode`, `packages/desktop/plugins/`, tag `v2.6.4`, commit
  `a448ad5c1c124f63b3395a2099a9f19269282247`, package version `2.6.4`.
- Upstream license: `OPENCODE-MIT.txt` (MIT, Copyright (c) 2025 opencode).
- Every file is a copy: `opencode.d.ts` from
  `packages/desktop/plugins/opencode.d.ts`, `plugin.d.ts` and `ui.d.ts` from
  `packages/desktop/plugins/types/`, and `plugin.schema.json` from
  `packages/desktop/plugins/plugin.schema.json`. The two files upstream keeps
  under `types/` sit beside `opencode.d.ts` here, so the `see ../opencode.d.ts`
  note in their header points one directory short; nothing else differs.

| File | Relation to the package |
| --- | --- |
| `opencode.d.ts` | The ambient contract: nodes, props, services, signals. Read by `gui/tsconfig.json`. |
| `plugin.d.ts`, `ui.d.ts` | The `@opencode/plugin` and `@opencode/ui` module shapes. |
| `plugin.schema.json` | `plugin.toml`'s schema; `gui/plugin.toml` is validated against it. |

- These files give the type check its contract; they are not shipped. They sit
  in `types/opencode/`, outside the `gui/` plugin folder the host walks and
  outside the package's root `package.json` `files` list, and the host accepts
  only `plugin.toml`, `*.js`, `*.json` and `icons/*.svg` in a published plugin
  folder, so no `.d.ts` could ship anyway.
- Because they are copies, they are outside the formatter and the linter
  (`biome.json` and `.oxlintrc.json` exclude `types/opencode`), the same way
  `tools/oxlint/anti-slop` is. Never edit them here: a contract change is picked
  up by copying the regenerated files over these and updating this notice.
