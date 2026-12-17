# OpenCode Bastion — project rules

OpenCode Bastion is a read-only OpenCode plugin for Desktop and the TUI, with
two modules: **Agent Fleet** (the Agent Status composer pill and a side panel
for the routed session's family) and **Resource Monitor** (CPU and RAM used by
OpenCode's agentic environment).

This file is the repository-wide rule set for contributors and coding agents.
Detailed procedures live in `docs/agents/` and are loaded only when relevant.
Explicit maintainer instructions and higher-priority system instructions always
win.

## Product scope

- Monitor and navigate only. Bastion never starts, stops, steers, approves or
  answers anything.
- Two modules: Agent Fleet and Resource Monitor. A server part holds the module
  settings and Resource Monitor's collector; there is no other backend, no own
  event subscription, no parallel cache of sessions, messages or statuses, and
  no file watchers.
- One session family at a time: the routed session's root and its direct
  subagents. Viewing a child keeps the whole fleet; there is no global dashboard.
- Agent Fleet reads the host's synced store as its source of truth and does no
  polling of its own.
- Periodic sampling is allowed only in Resource Monitor's collector, only while
  that module is enabled and a client is subscribed.
- Non-goals for v0.2.0: control and approvals, quota tracking (a possible future
  module), LLM summaries, invented statuses or percentages, implied
  communication that did not happen, constant decorative motion, and DOM
  patching of OpenCode.
- Show a value only when OpenCode data supports it. Unknown is a valid state;
  estimates are labelled as estimates. Past waiting intervals are not persisted
  by OpenCode, so Agent Lanes does not draw them.

## Load only the playbook you need

| Task | Read in addition to this file |
| --- | --- |
| setup, build, preview gallery, loading the plugin | `docs/agents/development.md` |
| tests, fixtures, fake host, regressions | `docs/agents/testing.md` |
| UI work and visual verification | `docs/agents/design.md` and `DESIGN.md` |
| regenerating or reviewing the README demo | `docs/agents/demo.md` |
| reviewing a change | `docs/agents/review.md` |
| release, npm staging, GitHub release | `docs/agents/release.md` |

Do not preload every playbook "just in case".

## CodeGraph

This repository uses [CodeGraph](https://github.com/colbymchenry/codegraph) for
code navigation. Each worktree keeps its own local index:

- Initialize it once per worktree, from that worktree's root:

  ```sh
  npm install -g @colbymchenry/codegraph   # only if `codegraph` is not available
  codegraph init -y
  ```

- Keep the index current with `codegraph sync` after substantial edits, or
  `codegraph index` for a clean rebuild.
- Before `rg`/`find` or reading files to understand or locate code, use
  `codegraph explore "<symbol or question>"`. It returns the relevant symbols'
  source and the call paths between them.
- `.codegraph/` is a local index, not project content. It is ignored by git;
  never commit it.
- CodeGraph is a local developer tool, not a project dependency. If it is
  unavailable, fall back to `rg` and file reads.

## Architecture rules

- The host store `ServerRef.data` is Agent Fleet's single source of truth. Do
  not add a parallel cache of sessions, messages or statuses. Resource Monitor
  reads only its collector's snapshots.
- Source layout: entries `src/{server.ts,gui.tsx,tui.ts,rpc.ts}`, `src/shared/`
  (module contract and settings only), and
  `src/modules/<module>/{model,data,gui,tui,collect,server}`. `model/` is pure.
  Modules never import each other, and each exposes separate per-part files
  (`gui/index.tsx`, `tui/index.ts`, `server/index.ts`): the GUI bundle must not
  import TUI or server code.
  `src/modules/resource-monitor/client.ts` sits at that module's root, outside
  the part folders: the subscription client shared by its GUI and TUI parts. It
  imports `solid-js`, the module's own model and type-only `src/shared/`
  contracts, never a host runtime API.
- `src/modules/agent-fleet/model/` is framework-free derivation (pure functions
  over SDK types), with its unit tests under
  `test/modules/agent-fleet/model/`. `src/modules/agent-fleet/data/` is the
  narrow host adapter. `src/modules/agent-fleet/gui/` renders view models only.
  The entries wire modules into the host.
- Allowed host imports per part: GUI = `@opencode/plugin/gui`,
  `@opencode/plugin/rpc`, `@opencode/client/*` and `solid-js`; server =
  `@opencode/plugin`, `@opencode/plugin/rpc` and Node/Bun built-ins; TUI =
  `@opencode/plugin/tui`, `@opencode/plugin/rpc`, `@opentui/solid` and
  `solid-js`. Anything else must be bundled or avoided; dev-only packages must
  never leak into `src/`.
- Resource Monitor: every PID belongs to exactly one group, and totals come from
  that partition, so nothing is counted twice.
- Local state is presentation only: disclosures, ticker transitions, lane scale,
  height, scroll and inspection, and beams keyed by observed transitions. It is
  never a second copy of host data.
- Use native OpenCode theme tokens in CSS with fallbacks; namespace classes `bn-`.
  Styles must not reach host components outside the panel.
- Timing is demand-driven: Agent Fleet's one-second clock runs only while a
  member is running or waiting, and file diffs refresh from a session's latest
  completed turn unless it explicitly reports no changed files. Resource Monitor
  samples only in its collector, while enabled and subscribed. No other
  background loops.
- Never render raw provider error messages, reasoning text, tool commands or file
  contents. Use the safe status categories. Task and prompt text appear only in
  the places that deliberately show them (task row, details, lane labels and lane
  tooltip).

## Code quality

- TypeScript strict, including `noUncheckedIndexedAccess` and
  `exactOptionalPropertyTypes`. No `any`, no `@ts-ignore`, no unchecked casts; a
  needed assertion carries a `// SAFETY:` comment (enforced by the vendored
  anti-slop Oxlint rules).
- Fix the rule, not the call site. Do not silence a check to get a change through.
- KISS and YAGNI are correctness rules: no speculative abstractions, wrappers,
  fallback values or comments that restate code. Write comments that explain why.
- No blanket catches or watchdogs. Establish the root cause from host logs or
  source, make the smallest correction, and add a regression test.
- One test proves one contract. Prefer table-driven tests over copies, and
  synthetic fixtures over real session data. Prefer injected dependencies over
  module mocking.

## Verification

Prerequisites: Node `>=22.18.0` and pnpm `10.33.0`, declared in `package.json`
and `packageManager`. Run `pnpm install` first; Oxlint (with the vendored
anti-slop plugin), Knip, jscpd, Biome, Vitest, Vite and TypeScript all come from
`devDependencies`. Do not install them globally or run a newer `npx` copy
instead; if one is genuinely missing after install, report it.

Run `pnpm verify` before every commit. It runs, in order:

1. `pnpm format:check` — Biome format check.
2. `pnpm lint` — Oxlint with the vendored anti-slop rules.
3. `pnpm knip` — unused files, exports and dependencies.
4. `pnpm dup:check` — jscpd over `src`.
5. `pnpm typecheck` — `tsc --noEmit`.
6. `pnpm build` — the ESM parts to `dist/*.js`, the model bundle to
   `gui/lib/model.bundle.js`, the bundle entry's declarations to
   `types/generated/` (unshipped and git-ignored; `pnpm types:gui` alone), then
   `scripts/check-gui-model.mjs` (every banned token in the bundle; the
   Rune-unsafe few and the allowlisted `require`s in the hand-written view) and
   `scripts/check-gui-folder.mjs` (the folder limits, the manifest parity, and
   the shipped/unshipped file sets).
7. `pnpm check:gui` — `tsc` over `gui/` against the vendored contract
   declarations in `types/opencode/` and the generated model declarations, so a
   view that requires `gui/lib/model.bundle.js` is checked against the model's
   real types and not against generated JavaScript. It generates those
   declarations itself, and the pointer it resolves them through never survives
   the run.
8. `pnpm test` — Vitest, model and DOM projects. The build comes first because a
   test loads the bundle it emits, and that bundle is not committed.

Do not weaken, skip or locally disable a check to make it pass. If a check is
genuinely wrong, correct its configuration in the same change and say why.
Targeted runs are fine while working; the full gate is required before handoff.

## Commits

- Small, independently reviewable conventional commits (`feat:`, `fix:`, `test:`,
  `docs:`, `chore:`, and so on). One concern per commit.
- Stage exact files; never `git commit -a`. Keep unrelated formatting or
  refactoring out of a change.
- Describe behavior and intent, not the tool that produced the commit.
- Agents must not push, publish, tag, force-push or rewrite published history.
  A human maintainer handles integration and releases.
- Never commit build output (`dist/`, `gui/lib/model.bundle.js`,
  `types/generated/`), local configuration, screenshots or editor scratch files.

## Security

- Never commit secrets, local config, API keys or session content. Fixtures are
  synthetic.
- Never paste real prompts, transcripts, logs or screenshots containing them into
  commits, issues or tests.
- The plugin's only network request is the models.dev price table, fetched
  lazily only when an estimate is needed; failure means no estimate. Adding
  telemetry or another network source is a product decision for the maintainer,
  not an incidental change.
- Read-only means read-only: no code path may call a mutating host API. Only the
  plugin's own settings storage and its presentation state are written: Agent
  Lanes zoom and Resource Monitor group disclosures in the window's
  `localStorage`, and the TUI's expanded groups in `ctx.storage`.
