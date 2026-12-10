# Changelog

User-facing release notes for OpenCode Bastion.

## Unreleased

Supports OpenCode 2.4 and 2.5.

### Added

- **Server and TUI parts.** The package now exposes a server entry (`.`) that stores the module toggles in plugin storage and serves them over plugin RPC, the RPC contract (`./rpc`), and a TUI entry (`./tui`) with palette commands for every toggle, beside the Desktop bundle (`./gui-experimental`).
- **Module toggles.** Each module can be turned off and on from the Desktop settings page or the TUI palette, live and without a restart. The choice is global per user and survives an OpenCode restart.

### Compatibility

- OpenCode Desktop 2.4.x and 2.5.x, and the matching `opencode` TUI; `@opencode/plugin` peer range `>=2.4.0 <2.6.0`.

## 0.1.0

The first release. OpenCode Bastion is a read-only GUI plugin for OpenCode Desktop 2.4.x: an Agent Status composer pill and an Agent Fleet side panel for the routed session's orchestrator and direct subagents.

### Added

- **Agent Status pill.** It appears above the composer once the session has delegated work, with the agent count and the most actionable state (needs you, failed, running). Clicking it opens Agent Fleet.
- **Agent Fleet panel.** The orchestrator card, active subagents connected by a line, and finished subagents in a greyed Finished group that stays connected. A pulse runs along a line when the orchestrator delegates (orchestrator → agent) and when a subagent returns (agent → orchestrator).
- **Agent cards.** Each card shows the agent badge and session title, model and provider logo, status (Running, Needs you, Done, Failed, Unknown), a live activity ticker, duration, `+added −removed` lines, cost and a context ring. The card body opens the session; the disclosure shows the full agent name, session, task, current activity, model, time, context, cost and lines.
- **Agent Lanes.** One lane per session on a shared time axis, execution blocks sized to their run, a live block reaching for now, and handoff curves from each delegation to the child run it fed. Fit shows the whole session; Detail is a true time scale. Past waiting is not drawn because OpenCode does not persist waiting intervals.
- **Cost and context.** Cost combines OpenCode's recorded cumulative cost with route-aware estimates for loaded zero-cost requests, marked `~` when estimates contribute. Context is the latest token-bearing assistant turn over the limit of the model that produced those tokens. Unknown is shown as Unknown, never as a fabricated value; the README explains the loaded-message and attribution caveats.
- **Changed lines.** Each card uses that session's cumulative file diff, refreshed after a completed turn changes files. An explicit empty file list skips a refresh rather than clearing an earlier count. Lines are not an exact per-agent attribution when agents touch the same files; the card tooltip says so.
- **One session family.** The panel covers the routed session's root and its direct subagents. There is no global dashboard, polling loop or separate cache of host data; the host store remains the source of truth. Bastion never starts, stops, approves or answers anything.
- **README demo.** A 24 fps animated WebP at 640 × 800, 7.18 MB, q90, recorded from a deterministic six-agent preview. It replaces the 15 fps, 10.94 MB GIF: 687 encoded frames instead of 496, 34% smaller. The cards, statuses, activity, costs, context, beams and Lanes come from the production UI and model; the demo is not a hand-authored view. `pnpm demo:record` regenerates it.

### Compatibility

- OpenCode Desktop 2.4.x; `@opencode/plugin` peer range `>=2.4.0 <2.5.0`.
- Node.js `>=22.18.0`; pnpm `10.33.0` for development.
- The package exposes `opencode-bastion/gui-experimental` for the Desktop host. It is a GUI plugin, not a standalone server or CLI.
- Cost is based on loaded message history and may be incomplete. Context, lines and status are described in the README; Unknown is a valid state.
- Read-only by design: no control or approval actions, no quota tracking, no invented statuses or percentages. A live state becomes Unknown while the host is disconnected; recorded history remains.

### Install

- From source: `pnpm install`, `pnpm build`, add the absolute path of this folder to `plugins` in `~/.config/opencode/opencode.json`, then restart OpenCode Desktop.
- The GitHub release is the source distribution. npm publication is a separate owner-approved step and is not performed by this GitHub release.
