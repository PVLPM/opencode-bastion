# Changelog

User-facing release notes for OpenCode Bastion.

## 0.3.1

### Fixed

- **Desktop: a waiting agent now shows as waiting.** An agent stopped on a
  permission request or a question kept reading as running in the Agent Fleet
  panel. The card, the header count and Lanes now say it needs you, and clear
  once you answer. The composer pill no longer counts one subagent request twice.
- **Desktop: the panel no longer flashes "No session."** Clicking in the panel
  could blank it for about half a second and draw the family again.
- **Desktop: a finished agent gets its check mark right away.** Its card could
  keep the unknown mark and no time until something else changed.
- **Desktop: the wires stay whole while cards move.** When agents finished or
  resumed, the line from the main agent broke apart for a moment.
- **TUI: a waiting agent says why only once.** Its row repeated the reason.
- **TUI: the CPU and RAM footer stays on one line.** In a narrow footer it
  wrapped over several rows. A reading that does not fit is now left out whole.

## 0.3.0

The Desktop half is now a Psychoscript plugin folder, `gui/`, for OpenCode
Desktop 2.6.4 and later. It replaces the 0.2.x Solid GUI. In the TUI, agent
rows have a new three-line layout, and costs and providers show differently.

### Changed

- **Psychoscript GUI.** The Desktop panel, pill, menu row, command and settings
  page are plain CommonJS run by the host's Rune interpreter in `gui/`, against
  host contract 1.22. The manifest declares `server-rpc` as its one capability,
  for the settings and the models.dev price table it reads from the server. The
  0.2.2 Solid GUI is kept on `legacy-0.2.x` (tag `v0.2.2`).
- **Scoped history and session events.** Contract 1.22 syncs no messages, so a
  window subscribes once to session events and keeps each transcript's paged
  history in memory for the family on screen, released when its last window
  closes. This is the GUI's only exception to reading the host store.
- **Running mark.** The card's running Soft Radar now sweeps clockwise like
  OpenCode's at one 1.8-second turn, drawn as a 14×14 canvas of 25 dots from the
  wall clock so the host's idle frame pacing no longer stretches it; one shared
  30 Hz wake redraws every running card while the panel is shown.
- **Agent name.** A session without a chosen agent now shows the agent that
  actually runs it, instead of "Unknown".
- **Cost after a failed compaction.** A compaction that names no model is now
  estimated (`~`) by the model OpenCode would run it on, so one failed
  compaction no longer hides the card's cost and the family total.
- **Clearer costs.** A free model shows `$0.00` instead of `~$0.00`. Usage
  that OpenCode Zen, OpenCode Go or CommandCode counts in dollars has no `~`,
  even when a plan covers it. `~` stays for subscriptions such as Claude or
  ChatGPT, and hovering it explains it on Desktop and in the TUI (#6).
- **Coding plans.** Plans such as Z.ai, Kimi or MiniMax show an API-price
  equivalent with `~`, taken from the model maker's own price. They used to show
  zero, as if they were free. A plan model with no known price shows no cost.
- **Full TUI costs.** The TUI now prices a session's whole history, as Desktop
  does. It used to count only the newest messages the terminal had loaded, so a
  long session showed too little.
- **TUI agent rows.** An agent now has the Desktop card's three lines: its name,
  session and time with a status mark; the prompt, current action and changed
  lines; the provider, model, tokens, cost and context use. Times and usage line
  up on the right.
- **Provider and model ID.** The TUI names each agent's provider, and a Desktop
  card's details show the exact model ID (#6).
- **Missing after a cold start.** Desktop could ask for the module settings before
  the server had loaded Bastion, and then never showed it. It now asks again.
- **Desktop in Resource Monitor.** Desktop is now listed when it did not start the
  server itself, for example after it was closed and reopened.
- **System memory on macOS.** Used memory read slightly low, because some free
  pages were counted twice.
- **Activity ticker.** A new activity slides in from below while the old line
  leaves upward, as in 0.2.2.
- **Rolling figures.** Changed digits of the token totals and the cost roll on
  the cards and in the header.
- **Arriving cards.** A new subagent's card slides in from the panel's right
  edge to its line.
- **Background work.** An agent whose turn ended with a background shell or
  subagent still running now shows as running, not finished.
- **CPU and RAM on a busy machine.** The monitor now recovers by itself after a
  stall or a slow answer, instead of staying on dashes.
- **CPU and RAM popup.** Hovering the readout previews the charts and groups;
  clicking it, or pressing Enter on it, opens the popup whose groups expand. In
  0.2.2 hover opened the popup itself.
- **Agent Status pill, always in reach.** It shows for the routed session from
  the main agent alone on, not only once it has subagents: `1 agent` before
  anything is delegated, then the same count and most actionable state.
- **Agent Lanes scrolling.** The wheel, trackpad and keys scroll the lanes; the
  0.2.2 scrollbars and touch dragging are gone.
- **Drawing errors stay local.** If Agent Lanes, the panel, the pill or the
  Resource Monitor cannot draw a frame, only that part is lost and it retries by
  itself, 1 to 30 seconds later. A render that runs past OpenCode's 250 ms limit
  still stops the plugin until it is reloaded; no plugin can restart itself.

### Compatibility

- OpenCode Desktop asks once whether to enable the plugin.
- OpenCode Desktop 2.6.4 and later, and the TUI; `@opencode/plugin` peer range
  `>=2.6.4`.
- On an older Desktop, pin the previous release: `opencode-bastion@0.2`.
- A few 0.2.2 Desktop behaviors have no equivalent in contract 1.22. The
  `DESIGN.md` table "Contract 1.22 gaps" records each one, what 0.2.2 did and
  what the GUI does instead.

### Known gaps

- **Card motion.** Cards glide 240ms from their old row top to their new one and new cards
  arrive with the 0.2.2 280ms rise/fade and 40ms stagger capped at 160ms, their wires moving
  with them. A pure reorder with an unchanged row count — a card moving within the finished
  group — is left to the host: the rows keep their keys and start no move of ours, so the
  host's `ui.virtualList` slides its keyed rows itself (it can step and overshoot slightly
  when a second reorder re-sorts the group mid-slide). Two further limits remain: contract 1.22 exposes no row height
  measurement, so a reorder while a details block is open jumps, and rows outside the visible
  range plus one screen jump; nothing animates on first open, a family change or reduced
  motion. A move that drops focus does not restore it; see `DESIGN.md`, "Contract 1.22 gaps".

## 0.2.2

### Improved

- **Which process spawned which.** Rows in the Resource Monitor breakdown now
  draw tree lines back to their parent in OpenCode Desktop, so a process's place
  in the tree no longer rests on counting indents. The nesting stops at six
  levels, so a deep wrapper chain cannot eat the label column.
- **Order at every level.** Each group keeps its parents above their children
  and sorts each level by private memory, largest first. A large child stays
  under its parent instead of rising into a branch of its own.
- **No empty Unattributed group.** Unattributed appears only while it has
  processes. The other groups still show a dash and cannot be opened while they
  are empty.
- **Remote MCP servers, shortened.** A configured remote server is one row with
  its name and `remote` where the CPU and RAM numbers would be, instead of a
  sentence saying there is nothing local to measure.

## 0.2.1

### Fixed

- **More than one project open.** The CPU and RAM readout in the session header
  no longer stays on dashes when OpenCode has more than one project directory
  open; each one now receives its own samples.
- **A subscription that never answers.** A refused, unanswered or unreadable
  subscription is retried instead of leaving the readout empty for the rest of
  the session.
- **A slow start.** Sampling begins as soon as the module is on, without waiting
  for the MCP server list to load.

## 0.2.0

OpenCode Bastion now has two modules, **Agent Fleet** and **Resource Monitor**,
in OpenCode Desktop and the TUI.

### Added

- **Resource Monitor in Desktop.** A CPU and RAM readout in the session header;
  hover or focus opens two 60-second charts and the five-group breakdown —
  OpenCode, agent harnesses, MCP servers, shared services and unattributed —
  with one row per process and its private memory. A group expands to show its
  processes, and an empty group shows a dash rather than `0 B`.
- **Resource Monitor in the TUI.** A CPU and RAM line in the prompt footer plus
  a details dialog with the same charts and groups. `↑`/`↓` walks the rows,
  space expands the selected group, `a` toggles every group, and open groups are
  remembered across a restart.
- **Collectors for Windows, macOS and Linux.** The server part samples only
  while the module is on and a client is subscribed; the Desktop and TUI each
  own their subscription, and no other loop runs.
- **Per-module toggles.** Agent Fleet and Resource Monitor can be turned off and
  on from the Desktop settings page or the TUI palette, live and without a
  restart. The choice is stored by the server and survives a restart.
- **Agent Fleet in the TUI.** The session panel shows the same routed family,
  cards and Lanes as Desktop, with palette commands to open it and to toggle
  each module.

### Improved

- **Agent Lanes scale and zoom.** Fit shows the whole session and Detail is a
  true time scale; the `−`/`+` zoom level is remembered per device, and the
  now line stays pinned to the live edge.
- **Changed lines** now cover the session's whole diff instead of only its
  newest turn.
- **Process names.** Unnamed Electron children read as their role — `Window`,
  `GPU`, `Network service`, `Audio service`, `Crash reporter` — from flags in
  their own command line, with the pid as secondary text. The full command line
  is never shown.

### Compatibility

- OpenCode Desktop and TUI 2.4.x and 2.5.x; `@opencode/plugin` peer range
  `>=2.4.0 <2.6.0`. Verified live on 2.4.6 and 2.5.1.

### Install

- `opencode plugin add opencode-bastion`, or point `plugins` at this folder
  after `pnpm install` and `pnpm build`; restart OpenCode afterwards.
- npm publication is a separate owner-approved step and is not performed by
  this repository change.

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
