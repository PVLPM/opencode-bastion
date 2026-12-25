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
  no file watchers. The GUI's one scoped exception is under Architecture rules:
  contract 1.22 syncs no messages, so a window subscribes to session events and
  keeps paged history.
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

| Task                                      | Read in addition to this file           |
| ----------------------------------------- | --------------------------------------- |
| setup, build, loading the plugin          | `docs/agents/development.md`            |
| tests, fixtures, fake host, regressions   | `docs/agents/testing.md`                |
| UI work and visual verification           | `docs/agents/design.md` and `DESIGN.md` |
| regenerating or reviewing the README demo | `docs/agents/demo.md`                   |
| reviewing a change                        | `docs/agents/review.md`                 |
| release, npm staging, GitHub release      | `docs/agents/release.md`                |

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
  reads only its collector's snapshots. One GUI exception, forced by contract
  1.22, whose `SessionsService` offers only Get/List/Routed/Open and no message
  store (opencode.d.ts:12252-12273): `gui/lib/fleet/live.js` subscribes once with
  `Server.OnEvent` to project the session events the host sends, and
  `gui/lib/fleet/data.js` re-reads a location catalog when the server announces
  it changed, reads the family's running background jobs
  (`GET /api/experimental/job`) when the family is shown, on `experimental.job`
  events and on reconnect, keeping only their ids, kinds, statuses and owners,
  re-reads the members' permission and form lists when a `permission.*` or
  `form.*` event announces a change (no `messagesVersion` moves for a wait),
  and pages each transcript with `Server.RequestAsync`,
  keeping the pages in `Store.Memory("fleet.history.v2.<server>|<session>")`.
  That entry copies nothing the store syncs, because no messages are synced, and
  each page is slimmed at the boundary to what the model reads
  (`model/transcript.ts`): ids, times, statuses, prompts and the few tool words
  the activity line classifies, never tool output, reasoning, response text or a
  raw provider error. The list is then thinned: an assistant no reader still
  reaches leaves it, its id goes to the entry's `dropped` filter and its usage to
  a ledger of flat number columns (`model/pricing.ts`), so the entry follows what
  the panel draws, not the transcript's length. Its lists are frozen values, so
  the model remembers a derivation per frozen list (`model/memo.ts`), and a
  merged overlay revision answers the read's result for every derivation an open
  message cannot change. A walk writes its head page and then once when it ends,
  merging the pages below in one pass. It has no TTL, timer, polling loop or size
  cap: a walk ends at the gate, the route or the session's start, and the entry
  ends when the last window showing the family leaves.
- The TUI has one scoped exception of its own: its store keeps only each
  session's newest message page and offers a plugin no way to load older ones,
  so `src/modules/agent-fleet/tui/usage-history.ts` pages the family's
  transcripts once with `client.message.list` and keeps the model, cost and
  tokens of settled turns, with no content. Only prices read it; a later walk
  stops at what an earlier one holds. It has no timer and no polling.
- Source layout: entries `src/{server.ts,tui.ts,rpc.ts}`, `src/shared/`
  (module contract and settings only), and
  `src/modules/<module>/{model,data,tui,collect,server}`. `model/` is pure.
  Modules never import each other, and each exposes separate per-part files
  (`tui/index.ts`, `server/index.ts`): the TUI and the server never share a file.
  The one exception is the GUI bundle entry `src/modules/agent-fleet/bundle.ts`,
  which is the GUI's single model surface and namespaces the Resource Monitor's
  model under `monitor`.
  `src/modules/resource-monitor/client.ts` sits at that module's root, outside
  the part folders: the subscription client its TUI part mounts. It imports
  `solid-js`, the module's own model and type-only `src/shared/` contracts,
  never a host runtime API.
- The Desktop GUI is the Psychoscript folder `gui/` at the repository root, not
  a `src/` part: plain CommonJS run by the host's Rune interpreter. It reads the
  model only through the generated `gui/lib/model.bundle.js`, built from
  `src/modules/agent-fleet/bundle.ts`, and never imports `src/`, the TUI or the
  server directly. The bundle is the one boundary; hold it to the hand-written
  view's rules in `scripts/check-gui-model.mjs`.
- `src/modules/agent-fleet/model/` is framework-free derivation (pure functions
  over SDK types), with its unit tests under
  `test/modules/agent-fleet/model/`. `src/modules/agent-fleet/data/` is the
  narrow host adapter. The entries wire modules into the host.
- Allowed host imports per part: server = `@opencode/plugin`,
  `@opencode/plugin/rpc` and Node/Bun built-ins; TUI = `@opencode/plugin/tui`,
  `@opencode/plugin/rpc`, `@opentui/solid` and `solid-js`. Anything else must be
  bundled or avoided; dev-only packages must never leak into `src/`.
- Resource Monitor: every PID belongs to exactly one group, and totals come from
  that partition, so nothing is counted twice.
- Local state is presentation only: disclosures, ticker transitions, lane scale,
  height, scroll and inspection, and beams keyed by observed transitions. It is
  never a second copy of host data.
- The Psychoscript view draws with the host's `ui` nodes, canvas and theme values;
  it carries no stylesheet and no `bn-` classes. Do not patch host components or
  global selectors. The 0.2.2 Solid GUI's `bn-` CSS rules live on
  `legacy-0.2.x` (tag `v0.2.2`) and are not current code.
- A long family costs what is in view, not its length: the card list is the
  host's `ui.virtualList`, built from the rows in view, and the Lanes region
  builds only the lanes, blocks, ticks and connector segments its plot window
  can show. A virtual list is never returned as a `view.Memo` root: the memo
  assigns its root node its own key, which loses the host's `scrollToIndex`
  tracking, so wrap it in a container.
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
- No blanket catches or watchdogs, with one maintainer-approved exception:
  `gui/lib/recover.js` guards each drawn region, because a throw in a render stops
  the whole plugin half. Use it only there. Everywhere else, establish the root cause from host logs or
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
4. `pnpm dup:check` — jscpd over `src` and `gui`.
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
   declarations itself, and the pointer it resolves them through never outlives
   the run that wrote it: each run removes its own, a stale one is cleared first,
   and concurrent runs leave each other's alone.
8. `pnpm test` — Vitest, the node project: model, data, server, shared and the
   Psychoscript tests. The build comes first because a test loads the bundle it
   emits, and that bundle is not committed.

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
