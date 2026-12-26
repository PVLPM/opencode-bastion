# Design

OpenCode Bastion should look like part of OpenCode Desktop: quiet, native, and
honest about what it knows. This file records the visual rules the panel follows
and the reasons behind them. The Psychoscript view in `gui/` is the current
implementation; the CSS and DOM specifics below describe the 0.2.2 Solid GUI,
kept on `legacy-0.2.x` (tag `v0.2.2`), where `src/modules/agent-fleet/gui/styles.css`,
its `*.tsx` components and `lane-geometry.ts` were the implementation of record.
If this file and the code disagree, the code is current and this file must be
updated in the same change.

## Contract 1.22 gaps

The host API is contract 1.22 (`types/opencode/opencode.d.ts`). Some things the
0.2.2 Solid GUI did through the DOM have no native equivalent, so `gui/` does
them another way. This table is the record: one row per gap, what 0.2.2 did, the
contract line that closes the door, and the substitute. Everything not listed
here is a port of the same behavior, not a re-design.

| Gap                                    | 0.2.2 behaviour                                                                                                                                                                                                                                                                   | Contract 1.22 evidence                                                                                                                                                                                                                                                          | Substitute in `gui/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Focus and blur on panel nodes          | `onFocusIn`/`onFocusOut` opened the lane tip and the Resource Monitor popover, with `:focus-visible` CSS (`agent-lanes.tsx:161-162`, `header.tsx:151-152` at `v0.2.2`)                                                                                                            | Only the text field exposes focus (`Editor.Focus`/`Blur`/`Focused`/`FocusChanged`, `opencode.d.ts:851-858`); a node takes `focusable` (`:1189`) and the host draws its ring                                                                                                     | Lane blocks are `focusable`, and the lanes ancestor's `keys`/`onKey` move inspection; the readout is a focusable button box that opens its popover on Enter                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Dialog role                            | The Resource Monitor popover was `role="dialog" aria-label="Resource Monitor"` (`header.tsx:184`)                                                                                                                                                                                 | `Role` has no `"dialog"` (`opencode.d.ts:157`)                                                                                                                                                                                                                                  | The host owns the popover surface, its placement and its focus (`Popover.Open`/`Close`, `features/monitor.js`); the content is a labelled region (`monitor/view.js`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `aria-valuenow`/`min`/`max`            | The lanes resize handle was a separator carrying the range and the current height (`agent-lanes.tsx:423-425`)                                                                                                                                                                     | `Role` has no `"separator"` (`:157`), and `UiLayoutProps` carries no value props (`:905-976`)                                                                                                                                                                                   | A focusable `role: "group"` box whose label states the height and its range (`lanes.js`), moved by the lanes ancestor's keys (`lanes.js`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `aria-details`                         | A lane block pointed at its open tooltip with it (`agent-lanes.tsx:179`)                                                                                                                                                                                                          | `UiLayoutProps` offers only `label` and `help` (`:957-961`)                                                                                                                                                                                                                     | The block's label carries agent, text and status (`lanes.js`), and the tip opens from the window's inspection state rather than being linked by id                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Layout and text measurement            | `offsetLeft`/`offsetWidth`/`getBoundingClientRect` sized connectors, clipped labels and placed the tip (`agent-lanes.tsx:66`, `:368`; `lane-tip.tsx:34-38`)                                                                                                                       | The panel knows only its own `width`/`height` (`PanelProps`, `:9634-9636`), and even a virtual list takes an `estimatedRowHeight` (`:6938`)                                                                                                                                     | Fixed collapsed-card metrics for beams (`connections.js`), a 48-column estimate for tip text (`tip.js`), and a per-character estimate for the monitor's scale column (`monitor/view.js`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Scroll position setter                 | The lanes scroller was pinned by assigning `scrollLeft` (`agent-lanes.tsx:356`, `:375`)                                                                                                                                                                                           | A node reports `onScroll` (`:1204`) but offers no setter; only the virtual list takes `scrollToIndex` (`:6963`)                                                                                                                                                                 | The lanes are a canvas that scrolls itself: wheel, trackpad and keys move its own offsets, labels and axis are pinned by them, and it opens at now. It has no scrollbar and no touch drag. The card list keeps the host's scroll, so "needs you" focuses a waiting card but cannot bring one that is out of view into it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Clip masks                             | An SVG `<mask>` wiped the handoff draw-in, and CSS `clip-path` hid the rolling money reel (`agent-lanes.tsx:594-629`; `styles.css:620-642`)                                                                                                                                       | A node clips only its own box: `clip?: boolean \| number` (`:1175-1176`)                                                                                                                                                                                                        | The lane label's own width is clamped to its block (`Math.min(block.labelWidth, w)`) and the text truncates (`lanes.js`); there is no animated mask, so draw-in uses the contract's enter/exit tokens. The rolling digits need no mask: each digit is its own box with `clip`, and its strip passes inside it (`rolling.js`) |
| Closed card details                    | The details stayed mounted while closed, marked `inert` and `aria-hidden` (`agent-card.tsx:259-260`)                                                                                                                                                                              | No `inert` or `aria-hidden` prop exists (`UiLayoutProps`, `:905-976`)                                                                                                                                                                                                           | Details content is built only while the open/close progress is above zero; a closed mount keeps zero height, clips and holds no children (`card.js`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `aria-controls` on the card disclosure | The details chevron set `aria-expanded` and `aria-controls` to the details block's id (`agent-card.tsx:242-243`, `:263` at `v0.2.2`)                                                                                                                                              | A node has no element id or controls relation: `UiNode` is opaque (`:336-338`), `UiLayoutProps` carries neither (`:905-976`), `key` is identity among siblings (`:906-907`), a frame has no `expanded` state, and a button's only disclosure state is `expanded` (`:3447-3450`) | The disclosure is a 24×24 `ui.frame` with `role: "button"`, a hover-only fill (never the icon button's pressed square) and a Show/Hide label naming the card (`card.js`); because a frame cannot report `expanded`, the label carries the open state while the chevron rotates 180°. The details block follows `fleet.details`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Card move and arrival motion           | A keyed list's cards glided between places: 240ms move, arrivals 280ms ease-out with a 40ms stagger capped at 160ms (`flip.ts:7-20`, `:94-105`), the wires gliding along (`styles.css:268-273`), and a move that left focus on `body` refocused the card (`flip.ts:54`, `:69-70`) | A box animates its own bounds changes (`layout?: boolean`, `:1273-1277`) and matched geometry (`matched`, `:1278-1287`), but the timing is the host's, and the panel cannot measure card offsets (`PanelProps` gives only its own width/height, `:9634-9636`)                   | 0.3.0 derives collapsed row tops from card metrics, keeps previous tops and runs keyed frame-loop moves (240ms, cubic-bezier(0.77,0,0.175,1)) and arrivals (280ms ease-out, 40ms stagger capped at 160ms) as offset/opacity on rows. A move is vertical and carries its wire; an arriving card slides in from the pane's right edge with a fade, clipped by the list's frame so nothing scrolls sideways, while its wire stays on the rail and fades in with it (0.2.2 rose the card in place); a pure reorder with an unchanged row count (a card moving inside the finished group) starts no move of ours and keeps the rows' keys: the host's `ui.virtualList` keeps its old row tops for a moment after such a reorder and slides the keyed rows itself, so an offset of ours on the new tops would throw the cards the wrong way; the host's own slide runs in its place and can step and overshoot when a second reorder re-sorts the group mid-slide; open-details rows are unmeasured so those changes jump. No motion on first open, family change or reduced motion; interrupted moves continue; rows outside view plus one screen jump. Since 0.3.1 the main agent's row draws the whole vertical wire for 1s after rows change places, because the host slides each row by an offset the plugin cannot read; with details open or the list scrolled the rows keep their own pieces, which can part during that slide. layout/enter off, exit fade stays; focus not restored. |
| Popover open state                     | The readout and the group rows carried `aria-expanded` (`header.tsx:166`, `:228`)                                                                                                                                                                                                 | A frame has no pressed/expanded; `selected` is the state a box reports (`:1149`), and `expanded` exists only on a button's disclosure props (`:3447`)                                                                                                                           | The readout and the group rows report `expanded`; the host's popover covers its trigger, so hover shows a read-only `ui.tooltip` preview and a press opens the popover                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| CPU and RAM header marks               | `MetricIcon` drew two inline SVG marks (`metric-icon.tsx:17`)                                                                                                                                                                                                                     | Not a contract gap: `IconName` accepts plugin icons (`:548`)                                                                                                                                                                                                                    | The plugin ships both marks as icons, `gui/icons/`, beside the numbers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

## Principles

1. **Native by construction.** Colors, fonts and surfaces come from the host's
   theme tokens. Light and dark work because the tokens change, not because the
   panel has two palettes.
2. **Truth over completeness.** A missing value is shown as missing, never
   guessed. Unknown is a legitimate status.
3. **Motion reports events.** Things move when something happened — a new card,
   a delegation, a text change — not to decorate an idle screen.
4. **One family, one screen.** The fleet is the routed session's root and its
   direct subagents. The panel is a monitor and a navigator, never a controller.
5. **Read-only affordances.** Every control opens a session, expands details, or
   changes the view. Nothing starts, stops, approves or answers.

## Theme tokens and naming

The native view has no stylesheet and no `bn-` classes: it draws with the host's
`ui` nodes and passes the host's semantic tokens to them. The `bn-` names and CSS
variables in this file are the 0.2.2 Solid GUI's (`legacy-0.2.x`, tag `v0.2.2`),
kept as the design record they were.

In that stylesheet each color was a `--v2-*` token, then the older token, then a
literal fallback for a host that omitted the token. The literal fallbacks stayed
legible; the panel overrode a few in the light and dark schemes where the host
token was not enough. The table below is that mapping.

| Panel variable                               | Native token                                     | Fallback                          |
| -------------------------------------------- | ------------------------------------------------ | --------------------------------- |
| `--bn-text`                                  | `--v2-text-text-base`                            | `#fafafa`                         |
| `--bn-muted`                                 | `--v2-text-text-muted`                           | `#aeaeae`                         |
| `--bn-faint`                                 | `--v2-text-text-muted`                           | `#5c5c5c`                         |
| `--bn-icon` / `--bn-icon-muted`              | `--v2-icon-icon-base` / `-muted`                 | `#dbdbdb` / `#808080`             |
| `--bn-icon-faint`                            | `--v2-icon-icon-faint`                           | `#5c5c5c`                         |
| `--bn-layer` / `--bn-layer-2`                | `--v2-background-bg-layer-01` / `-02`            | `#242424` / `#2e2e2e`             |
| `--bn-border` / `--bn-border-base`           | `--v2-border-border-muted` / `-base`             | `#ffffff14` / `#ffffff1a`         |
| `--bn-focus`                                 | `--v2-icon-icon-accent`                          | `#3b5cf6`                         |
| `--bn-accent`                                | `--v2-icon-icon-accent`                          | `#a2bcff`                         |
| `--bn-warn` / `--bn-danger` / `--bn-success` | `--v2-state-fg-warning` / `-danger` / `-success` | `#f2cf76` / `#f17471` / `#6bd586` |
| `--bn-raised`                                | `--v2-elevation-raised`                          | `0 0 0 0.5px #ffffff29`           |
| `--bn-surface`                               | `--v2-background-bg-base`                        | `#161616`                         |

In the Psychoscript view `--bn-accent` is the contract's `text-interactive` token
(`#a2bcff` dark, `#3b5cf6` light); the contract's `accent` is the button fill.

- `--bn-wire` is the accent at 85%; `--bn-wire-quiet` is `--bn-icon-faint`.
- Under `[data-color-scheme="dark"]`, cards move from the base surface to layer
  01, sunken surfaces mix layer 01 with the base, faint text resolves to
  `--v2-text-text-muted` (`#a6a6a6`), the running mark uses the base icon color,
  and focus uses `--v2-border-border-focus` (`#a2bcff`). Light mode deepens
  warning and success to `--v2-yellow-1100` and `--v2-green-900`.
- Tints are `color-mix()` of a token with a surface, never a new literal.
- Font: `--v2-font-family-sans`, falling back to the host's sans stack. Panel text
  is 12px/18px, weight 440, letter-spacing -0.04px; card titles are 13px/weight
  530 and the agent badge is 11px. Numbers use `font-variant-numeric: tabular-nums`.

## Brand mark

Bastion's own logo is a silver spiked frame around a dark screen on charcoal.
Provider marks are vendored SVGs rendered in `currentColor` so they read like the
host's icons; the plugin's own mark keeps its artwork instead, because recoloring
it would change what it is.

- Source: `OpenCode Bastion Spikes Icon.png`, 1254². The bright frame spans
  `x 248..1006` and `y 174..1027`; the asset is a 1000² square centred on that
  box, which leaves 120px at the sides and 73px above and below. That crop keeps
  the drop shadow and fills enough of the tile to survive a 16px render. Each
  size is Lanczos-resized from the crop with one light unsharp pass, not
  re-derived from the original.
- `docs/images/logo.png` — 256², the canonical asset: the README draws it at
  104px, and anything else that needs the mark takes this file. PNG rather than
  WebP because the mark is reused outside a browser, where WebP is not
  dependable. npm renders the README, so the logo reaches the package page that
  way; `package.json` has no icon field to set instead.
- `gui/icons/agent-fleet.svg` is the panel's line mark (a root agent and its
  direct subagents), not the Bastion logo; the host draws it as an icon.

Where the mark appears, and where it deliberately does not:

- **The panel header does not.** That line is data — agents, running, needs you,
  tokens, cost — and it has a documented drop order at narrow widths. A bright
  tile would read before the numbers it sits beside.
- **The composer pill and the session panel menu item cannot.** Both take a host
  `IconName`, which is a closed union of host icons, so neither accepts artwork.
- The 0.2.2 Solid side-panel tab carried a 32² PNG of the mark; that
  implementation is on `legacy-0.2.x`.

## Card anatomy

A card is three fixed-height rows (20px, 18px, 20px) with a 1px gap, 8px radius
and `6px 6px 5px 8px` padding. The whole card body is one open button; the
status mark and the disclosure sit above it so their tooltips and clicks work.

1. **Identity** — `[agent badge] Session title ……… Duration [status mark]`.
   The badge is capitalized agent text in an 18px-tall, 5px-radius chip
   (`--bn-layer-2`, inset 0.5px `--bn-border-strong`, 11px), capped at 62% width
   and ellipsized. Below 300px of card content width the badge is capped at 48%.
   The title is the stored session title with the native ` (@agent subagent)`
   suffix removed, so follow-ups do not rename the card. The duration uses the
   shared duration format with tabular numerals and sits immediately before the
   mark in the same trailing cluster, so it stays right-aligned while the title
   truncates naturally. It never leaves the row at narrow widths. The status mark
   is 16×16 and right-aligned.
2. **Work** — `Task • Activity ……… +added −removed`.
   The task is the newest delegation description for a subagent, or the first
   line of its latest user prompt for the orchestrator; never the session title.
   The orchestrator prompt is the native display text with native mention spans
   removed when they still match. The details carry the full task text. The
   activity is the live, concise tool description. The `•` separator only appears
   when both exist, so a task followed by a diff but no activity never draws one.
   The task is capped at 50%; the ticker takes the rest and clips, so current
   activity keeps priority over task text. The session's cumulative net
   `+added −removed` counters sit at the trailing edge after the ticker with the
   existing success/danger tones, tooltip and accessible name; they leave the
   row only at ≤300px (see Narrow width).
3. **Meta** — `[logo] Model Effort ……… tokens cost context-ring chevron`.
   The provider mark sits in a 14px optical box, 4px from the model name; a
   provider with no vendored mark shows no logo. The model name uses the base
   text color and the effort the panel's faint tone, so the variant reads as
   secondary; it stays on the same row, 4px away, as unprefixed `Medium`. Effort
   is the model variant actually observed on the latest assistant message, never
   inferred from the model name. Metrics are right-aligned with an 8px gap and
   tabular numbers. The token metric is the cumulative session total,
   including reasoning and cache reads and writes; the chevron is a 24×24
   disclosure button that rotates 180° when open. At wide card widths a 14px slot
   is reserved for the context ring even when the ring is absent. Duration lives
   in row 1 and the line counts in row 2, so this row carries only the usage
   metrics and the disclosure.

The disclosure reveals a definition list (72px label column) in three groups:
Agent, Session, Task and Now; then Provider, Model, Model ID, Cost, Time and
Changes; then Context, Total tokens, Input, Output, Reasoning, Cache read and Cache write. A
row appears only when its value exists. A 1px `--bn-border` rule separates two
neighboring groups only when both have rows; an empty group is skipped, so a
sparse card never starts or ends with a divider. The rule keeps 8px above and
6px below it, more than the 2px row gap, so the groups read as blocks rather than
as extra rows. The Provider row's mark and catalog display name come from the
host's location provider store (the same list/sync adapter as agents and models);
an unknown provider falls back to its id. The Agent row always carries the full
agent name, since the badge may be truncated. The task shows the full available
text, without a nested scrollbar. In the details, duration and cost are hidden
only when unknown.

Activity wording is generated from the tool part. A tool-provided description
wins; otherwise: `Reading <file>`, `Writing <file>`, `Editing <file>`,
`Searching files`, `Fetching <host>`, `Searching the web`,
`Delegating to <agent>`, `Loading <name> skill`, `Asking a question`,
`Using <name>`. Shell commands are classified from the command head into
`Running tests`, `Installing packages`, `Building`, `Linting`, `Formatting`,
`Type-checking`, `Checking changes`, `Updating git`, `Searching files`,
`Listing files`, `Reading files`, `Fetching a URL`, falling back to
`Running Shell`. `Thinking…`, `Writing response…`, `Starting…`, `Working…` and
`Retrying request…` cover the rest. A running agent always shows an activity:
once the last part has finished, the card says `Working…` instead of leaving the
previous tool on screen or going blank. The raw command, pattern, path contents
and file contents are never shown. Waiting appends `…` to its reason; task and
prompt text appear only in the task row, the details, the lane labels and the
lane tooltip.

### Rolling metrics

Cost and the cumulative token totals, on the cards and in the header, roll like an
odometer. The whole formatted value (`$1.24`, `~$1.24`, `<$0.01`, `12.8k tok`) is
the accessible name; the digit cells take no name of their own. Every digit has its
own cell at rest too, so a roll shifts nothing, and only the digits that changed
roll, each inside its cell's `clip` (contract 1.22 has no `clip-path`), over 440ms
on `--bn-ease`. Cells are matched from the end, so `999 tok` to `1.0k tok` rolls
only the digit that stays a digit. A value that changes mid-roll continues from
where the digit is. Nothing rolls on mount, on a family change, in a hidden panel
or a row out of view, when the formatted value is unchanged, or under reduced
motion. The estimate `~`, the `<$0.01` form and the list-price tooltip are
unchanged.

## Status marks

The card follows the marks OpenCode puts on a session tab, never a word pill.

| Status  | Mark                          | Color                            | Accessible name                                           |
| ------- | ----------------------------- | -------------------------------- | --------------------------------------------------------- |
| Running | Soft Radar canvas, 14×14      | `icon-weak`; `icon-base` in dark | `Running`, or `Running: Retrying (attempt N)`             |
| Waiting | 7px dot                       | `--bn-warn`                      | `Needs you: Waiting for permission` / `… for your answer` |
| Failed  | 7px dot                       | `--bn-danger`                    | `Failed: rate limit` (safe category only)                 |
| Done    | `check-small`, 14×14          | `--bn-icon-muted`                | `Done`                                                    |
| Unknown | 7px hollow ring, 1.5px border | `--bn-icon-muted`                | `Unknown`, or `Unknown: Interrupted`                      |

Waiting and failed share a dot shape and differ by tone and by their accessible
name, which is also the tooltip. A real status change settles the new glyph in
from scale 0.6 with a fade over 260ms. It never animates on mount, and a fleet
revision that leaves the primitive status unchanged animates nothing — the status
memo is the rule, not the fleet object. It does not animate at all when motion is
reduced.

The running mark is a 14×14 `ui.canvas` of 25 2pt rounded-square dots on the
reference 16pt grid (1, 4, 7, 10, 13 on both axes). Its phase is the wall clock
modulo 1.8 s, so a lit head sweeps clockwise around each ring at one 1.8 s turn
whatever rate the host redraws at: dots rest at 0.2 opacity and light to 1 with
the reference's fading trail, and the centre dot stays at 0.64. One shared timer
chain at about 30 steps a second redraws every running card while the panel is
drawn, the window is shown and a member is running; it stops when any of those
(or motion) drops.

Status evidence is fixed:

| Status  | Evidence                                                     |
| ------- | ------------------------------------------------------------ |
| Waiting | pending permission or form for that session                  |
| Running | executing or a running background job, not waiting           |
| Failed  | idle outcome `failed`, or the last assistant message's error |
| Done    | idle outcome `succeeded`                                     |
| Unknown | idle without outcome, `interrupted`, or missing data         |

A background job is a shell, subagent or other job the host still lists after a
turn moved on: the TUI's `data.job.list`, the GUI's job route. A job below the
cards counts for the nearest card above it. When it is all that is left, the
activity line reads `Background shell`, `2 background shells`,
`Background subagent` or `Background job`; the elapsed time and the lane block
stay closed at the turn's end, and no clock runs for it. An unreadable job list
changes nothing.

A disconnected host cannot confirm a live state: Running and Needs you fall back
to Unknown until the connection returns. Recorded cost, tokens, task and timeline
stay visible. A lane block that was live closes at the last observed assistant
activity with status Unknown, and no end is invented at disconnect time.

The composer pill shows above the routed session's composer whenever the module
is on and the window is wide enough, from the main agent alone on: a session
that has not delegated yet reads `1 agent`. It shows the agent count and the
most actionable state: waiting (`warning`), then failed (`danger`), then
running; once everything is done it is `success` with a check, and an unknown
member keeps it neutral with the stack icon. A brand-new session whose status is
not known yet gets that neutral line, never an invented state.

## Elevation means live

- **Live cards** sit at `--bn-raised`.
- **Finished cards** recede onto the sunken surface with a 0.5px hairline
  (`0 0 0 0.5px --bn-border-base`). Text keeps its tone; only the surface moves.
- **The routed card** adds an inset 1px ring at 60% focus color.
- Hover and press use the native overlay tokens, and only when the card can open.
- Focus is a 2px `--bn-focus` outline outside the card.

There is no other surface elevation: tooltips use
`--v2-elevation-floating` with the raised token as fallback. If a surface needs
more elevation than that, the layout is probably wrong.

## Fleet connectors

The root card connects to each child card with one SVG elbow:

- Spine at x = 10.5; corner radius 8; node circle radius 3 at the root card's
  bottom; stroke width 1.5, round caps.
- Active runs are `--bn-wire` (accent at 85%); finished runs and the tail below
  the last active card are `--bn-wire-quiet`.
- Child cards are indented 22px (`.bn-branch`); the card list has a 6px gap.
- Geometry is measured from layout offsets, not client rects, so indentation and
  wrapping never desynchronize the wires. While cards glide, the wires glide with
  them (`data-bn-gliding`).

A beam is a 5px accent dot with a 2px 22% glow, travelling for 680ms along the
wire from the orchestrator to the agent that received a delegation, or back when
that agent returned a result. Beams exist only for transitions observed while
the panel is live: hydration of an existing family produces none, and each beam
expires after 900ms. No beam is rendered when motion is reduced.

## Agent Lanes

Agent Lanes is the timeline below the cards. Each session gets one lane on a
shared time axis; the orchestrator is first, children follow by first execution
start, and the order is stable.

### Truthful blocks

- An **execution block** starts at the first assistant turn after the previous
  `idle` message and ends at the next `idle`; its status is that idle's outcome.
- A running session has one open block that extends to `now`; waiting applies
  only to that live block.
- Gaps are only between an `idle` marker and the next execution start — confirmed
  inactivity. Tool calls inside one execution never split it.
- No block, label, connector or tick is drawn past the now line; live work ends at
  `now`.
- History is read from the durable transcripts on reopen.
- Past waiting is not drawn: OpenCode does not persist waiting intervals.
- A handoff is a root `subagent` call with a confirmed `metadata.sessionID`. It
  lands on the child block running at call time, else the next block to start. A
  second call to the same child is a follow-up. There are no child→child
  connectors and no inference from overlapping time.
- Only a real user prompt labels an orchestrator block. Internal synthetic
  messages from plugins and host continuations never become a block label, block
  text or lane-tip value; a block without one falls back to the lane title.

### Geometry

| Measurement                       | Value                                                                             |
| --------------------------------- | --------------------------------------------------------------------------------- |
| Time-axis height                  | 22px                                                                              |
| Lane height                       | 28px                                                                              |
| Block height / top inset          | 20px / 4px                                                                        |
| Lane label column                 | 92px, sticky left                                                                 |
| Block radius                      | 4px                                                                               |
| Region minimum / default height   | 96px / 176px                                                                      |
| Lanes bar height                  | 36px                                                                              |
| Scale control                     | 24px high, fit-content, no outer padding; items 24px high with 8px inline padding |
| Room kept for cards when dragging | 160px                                                                             |
| Keyboard resize step              | 24px (`Home` = minimum, `End` = maximum)                                          |

The time axis and agent names are sticky, so both stay visible while the region
scrolls in either direction. The region is collapsible from its 36px bar and
resizable from a 9px handle above it; dragging is instant, collapsing animates
240ms.

### Block appearance

| Block   | Surface                                                               | Meaning                   |
| ------- | --------------------------------------------------------------------- | ------------------------- |
| Done    | layer 02, inset 1px border                                            | neutral, finished         |
| Running | accent at 16% over the panel, 42% inset edge, bright 2px leading edge | live, reaching for now    |
| Waiting | warning, same treatment                                               | live, blocked on the user |
| Failed  | danger, same treatment                                                | ended badly               |
| Unknown | transparent, dashed 1px `--bn-border-strong`                          | no confirming outcome     |

A live block's width extends to `now` with a 1000ms linear transition, so it
grows at the current scale's rate (one pixel per second at the Detail floor). A
new block draws in with a 320ms clip-path wipe; its label fades in over 240ms
after an 80ms delay. Focus is the standard 2px focus outline.

### Labels inside a block

The label is a layer over its own block:

- It starts at the block's left edge and is clipped inside the block, up to a 6px
  gap before the next block on that lane. The clamp follows the block's own
  animating width, so a live edge and its label never separate.
- It uses the full tone (`--bn-text` for running/waiting/failed, `--bn-muted` for
  done and unknown) and ellipsizes when the text does not fit.
- A block narrower than three characters plus inline padding (26px) shows no
  label; below that a clipped word says nothing. The full text stays in the
  tooltip.
- The lane label itself is the agent name, ellipsized at 92px; the session title
  is the tooltip. Nothing else is drawn on a lane: a watermark behind the blocks
  read as stray text where the blocks left gaps.

### Handoff curves

A connector starts at the call's exact x on the orchestrator lane, at that lane's
vertical center, and lands at the left edge of the child block at its center. A
follow-up inserted inside the child block's duration lands at the call's exact x,
still mid-height. Starting at the call, not at the source block's right edge,
keeps the line from bending backwards to a child block that started after it; the
source block lookup identifies the origin for emphasis only.

It is one bounded cubic with a horizontal tangent at each end; there are no
elbows. The control handles are clamped inside the plot, and at the live now
boundary the departing handle points back into the plot, so a curve never draws
in the future.

- Delegations dash `2 3`; follow-ups dash `0.5 3`.
- Connectors are quiet at rest: `--bn-muted` at 1px and 48% opacity. When either
  endpoint block is hovered or keyboard-focused, the connector turns accent at
  100%.
- The connector layer is above blocks and below labels. A new connector draws
  along its path once over 220ms and never redraws on later updates; reduced
  motion skips the draw-in.
- There is no caret or marker on the child block: the curve itself shows where
  the call landed.

### Fit and Detail

- **Detail** is linear and right-anchored: now (or the last end when idle) sits at
  the right inset and history grows to the left. Its scale is fixed at the zoom
  the user picked, from `[40, 20, 10, 5, 2, 1]` px/s, default 5. Only the zoom-in
  and zoom-out buttons next to the scale control change it; each step moves one
  rung and the ends are disabled. One pixel per second is the floor: below it a
  minute-long block cannot carry its label.
- **Fit** maps the whole session into the visible width on a logarithmic age
  scale: `x = START_PAD + width × (1 − ln(1 + age/knee) / ln(1 + span/knee))`,
  with `knee = clamp(span/60, 5s, 300s)`. Recent minutes keep their room and
  older history compresses toward the left.
- A short session leaves its empty time before the first block, never after now.
  Detail grows a canvas wider than the viewport once its span at the picked zoom
  outgrows the width; the region scrolls horizontally.
- The panel opens in Detail. A long session therefore opens at the right edge and
  scrolls back through history; picking Fit shows the whole session.
- The last picked Detail zoom is remembered per window and applied on the next
  mount and after a restart.

The scale control is the native compact segmented control, built from a real
radio group rather than ARIA-styled buttons. Its container is 24px high and
fit-content with no outer padding, a 6px radius, a `--bn-layer` (native layer 01)
background and a 0.5px inset `--bn-border-base` hairline instead of a border. One
indicator span sits behind the labels, using `--bn-surface` (native base), a
0.5px `--bn-border-strong` hairline and the same 6px radius. It follows the
selected item's position and width over about 150ms without bounce, never
animates on first mount, and jumps under reduced motion. Items take their own
label's width, 24px high with 8px inline padding, 12px at weight 440, tabular
numerals, a transparent background and no per-item shadow; the selected label
uses `--bn-text` and the others stay `--bn-muted`. The group keeps one Tab stop,
arrow/Home/End movement and a 2px inset focus ring. The 36px Lanes bar keeps the
control centered, so 6px of clearance sits above and below it.

The Detail zoom-in and zoom-out buttons sit to its right, 24px square with the
same radius and quiet color, and are disabled at the ends of the ladder.

Fit maps age, so positions change as time advances. A position settles over 160ms,
and only when its whole-pixel value changes, so subpixel drift does not cause
constant micro-animation.
The live block's leading edge keeps its one-second width animation (see above).
When the lanes region is collapsed, the canvas is frozen: positions do not advance
or animate.
Detail leaves closed blocks fixed; only live blocks, the axis end and the now
label move.

The header shows the total span with the shared duration format. Detail ticks
stay at least 64px apart, choosing from 5s, 10s, 15s, 30s, 1m, 2m, 5m, 10m, 15m,
30m, 1h and 2h. Fit ticks are ages of 10s, 30s, 1m, 2m, 5m, 10m, 15m, 30m, 1h,
2h and 4h, labelled `−10m`, at least 44px apart. The `now` label keeps 64px of
room before the now line.

### Region behaviour

- Only the card list scrolls vertically; the header stays and the lanes dock
  below.
- The lanes region scrolls independently in both directions. A wheel scrolls the
  lanes, or time when every lane fits; Shift makes it time. 0.2.2 had thin
  scrollbars on hover; the native region has none (see Contract 1.22 gaps).
- The resize handle shows a 24×3 grip at rest, with a stronger state on hover,
  drag and focus.
- It follows the newest work while the user is at the right edge. Once the user
  scrolls back, updates leave the view alone. Picking a scale or stepping the
  zoom re-pins; scrolling back pauses live-follow and the right edge resumes it.
- Dragging the handle is instant; collapse/expand animates the height. Both are
  keyboard accessible through the separator role.

### Lane tooltip

Hovering or focusing a block opens a popover table:

| Field                                                       | Content                                                                                                                                                          |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Provenance                                                  | One row per handoff kind that landed on the block: `Delegated by` for a delegation, `Follow-up from` for a follow-up; the value is the orchestrator agent's name |
| Task (`Prompt` only on a root block with a recorded prompt) | The full task or prompt; falls back through the block's label to the lane title, `Not recorded` only when none exists                                            |
| Status                                                      | The status label                                                                                                                                                 |
| Started                                                     | Local clock time, with an ISO `datetime`                                                                                                                         |
| Duration                                                    | Block end minus start, shared duration format                                                                                                                    |

The popover is a manual popover placed above the block when possible, else
below, clamped to the viewport and to the scroller's frame. It is at most 340px
wide; long text scrolls within 144px/42dvh. `Escape` dismisses it, returning
focus to the block when focus was inside the tooltip. Hover inspection ignores
touch pointers.

## Resource Monitor header

The Resource Monitor's Desktop form is one line in the session header: a CPU and
a RAM mark next to their values, with two 60 s charts and the group breakdown as
a preview on hover and in a popover on click or Enter. It keeps the module quiet — no resting surface and no motion.

- The line is 12px with a 1 line-height at weight 440 and tabular numerals;
  set in the host's own face (`font: inherit`) because the readout sits beside
  the session title. The CPU half uses `--v2-text-text-base`; RAM is
  `--v2-text-text-muted`, 7px after it on the same baseline inside a transparent
  button whose 22px target is symmetric 5px/6px padding, never a fixed height: a
  fixed height pinned the text to the box top. The readout offers its text
  baseline to the title row (`align-self: baseline`), so a baseline-aligned row
  puts both on one line.
- The host icon set has no CPU or memory mark, so `MetricIcon` draws two: a
  16px box with 1.5px `currentColor` strokes, round joins and no fill, 12px on
  screen, the same weight as the host's small icons. Every other control uses
  the host's `Icon`: `chevron-right`/`chevron-down` on a group, and
  `expand`/`collapse` for the one header button that opens or closes all groups.
  That button is 22px, carries a `Tooltip` naming the action, and its
  `aria-label` repeats it.
- Hover shows the breakdown as a read-only preview, which stays 250 ms after the
  pointer leaves; a click or Enter opens the popover, whose rows take presses. It
  closes on `Escape`, which returns focus to the button, or on a click outside.
  The button reports the open state, and its label repeats the values the line
  shows, so the text is not the only accessible name. The host draws the focus
  ring.
- The popover sits 4px under the button, right-aligned, and is the same rectangle
  the hover preview occupies: 340px wide, 8px across and 6px down of padding,
  6px radius, `--v2-background-bg-layer-01` with a base border. Those are the
  host rich-tooltip's own numbers, measured in Desktop 2.6, so going from the
  preview to the popover moves and resizes nothing. It appears with the data; it
  does not animate in, because the values changed, not the surface.
- Two charts stack over one shared 60 s axis: CPU above RAM. Each is a 34px
  line, 1.5px accent stroke, over three light vertical rules and a top and
  bottom rule, with `60s` and `now` under the pair. The left scale shows the
  window's own peak and `0`; the peak is formatted like the value it scales
  (`6.3%`, `1.2 GB`) and a window with no value above zero draws the flat
  baseline and says `0%`. The word "peak" stays in each chart's accessible name
  (`CPU over the last 60 seconds, peak 6.3%`), since the visible scale labels
  only the number. The numbers around the
  charts stay machine-normalized (100% = every core); only the y-axis is local.
  A run of unknown samples leaves a gap; the line is never drawn through it.
  Each chart is a labelled `role="img"`, since the drawing alone conveys the
  shape.
- The breakdown lists its groups in the fixed order, skipping Unattributed while
  it has no rows, each with its own CPU and private-memory subtotal right-aligned
  in fixed columns. A group starts **collapsed** and keeps its own chevron; its
  rows appear only when the user opens it. Rows are one process each, ever, and
  every level is ordered by private memory, largest first, with a parent always
  above its children: a larger child stays nested under its parent instead of
  rising into a branch of its own. A child row draws a tree rail back to its
  parent, a 14px base plus 7px per level (21px at depth 1), capped at six levels
  so a deep wrapper chain cannot eat the label column, in the theme's muted
  colour; the row's title names its depth. A row's name is the configured
  name when a plugin, endpoint, MCP server or harness matched. An unnamed
  Electron/Chromium child takes its role from flags in its own command line —
  `--type=renderer` is `Window`, `--type=gpu-process` is `GPU`,
  `--type=crashpad-handler` is `Crash reporter`, and a utility's
  `--utility-sub-type` names its service (`Network service`, `Audio service`,
  `Storage service`); any other utility is `Utility`, and a process with no known
  flag, including an unknown `--type`, is `exe · pid` — never a guessed owner and
  never the full command line. The pid is secondary text: `--bn-rm-faint` in the
  GUI, the theme's muted colour in the TUI.
  - OpenCode: the Desktop processes, then one
    `Server + JS plugins (shared runtime)` row whose second line lists the
    loaded plugin names (no per-plugin numbers, D10), then each process a
    plugin launched as its own row. The list is cut with an ellipsis when it
    does not fit; a host tooltip on hover or focus shows it whole.
  - Agent harnesses and MCP servers: one row per process or instance. A
    configured remote MCP is one row with `<name>` and `remote` right-aligned
    where the CPU and RAM numbers would be, because there is nothing local to
    measure.
  - Shared services: one row per service; the group name already says shared,
    so no row repeats a badge.
  - Unattributed.
- An empty group shows `—` for both columns, never `0 B`, and has no chevron: it
  stays in the list and stays disabled. Unattributed is the one exception — it is
  hidden while it has no rows. There are no note lines under the totals.
- Expanded groups are remembered per device in `localStorage` under
  `bn.resource-monitor.groups` — presentation only, like the lanes zoom. Fresh
  storage means every group starts collapsed.
- Before the first sample nothing renders; a stale stream shows `—` instead of
  frozen numbers. Compact mode keeps the CPU mark and value and leaves RAM to
  the popover.
- The TUI form is the footer line plus a details dialog: the same two series as
  labelled sparklines with their peak, and the same fixed-column groups. The
  dialog opens with keys: `↑`/`↓` walks the groups and the rows of an open one,
  `space` toggles the selected group (a no-op on a row) and `a` opens or closes
  every group, all named in the dialog's key hints. A TUI group starts
  collapsed too, and its open state lives in the host's durable store, so it
  survives a restart; an empty group shows `—`, and Unattributed is hidden until
  it has rows. Rows keep Desktop's order; a child is indented under its parent,
  and a remote MCP row says `remote` in its number columns. The label
  column is sized from the dialog, which follows the terminal's columns, and a
  cut keeps the ` · pid N`. The list keeps a fourteen-line window that follows
  the selected row, with `…` where it is cut, so a group with dozens of rows
  never pushes the dialog off the screen. The selection is one `›` in the mark
  column, for a group and for a row, so a group keeps showing `▾` or `▸` whether
  selected or not; both glyphs take one cell, so the columns never shift.
- The 0.2.2 stylesheet named these `bn-rm-*` classes under `.bn-rm`; the native
  view draws the same structure with `ui` nodes and passes the same host tokens
  directly, so no rule can reach outside the widget.

## Motion

Motion answers "what changed":

| Event                                          | Motion                                                                                                                                                                                                                                |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Activity text changes                          | Old line leaves up and the new rises from below, 70% of the row: 220ms in, 180ms out, on the frame loop, clipped to keep the row height                                                                                               |
| Card joins, or moves (including into Finished) | A move is FLIP from its old position: 240ms move ease. An arrival slides in from the pane's right edge with a fade: 280ms ease-out, 40ms stagger capped at 160ms; its wire fades in on the rail. A card moved to Finished is not remounted, so its open details and keyboard focus stay |
| Status changes                                 | A real change settles the mark from scale 0.6 over 260ms; a fleet revision with the same status animates nothing                                                                                                                      |
| Cost or token metric changes                   | Only changed digits roll, clipped to their cell, over 440ms; no roll on mount or an unchanged formatted value                                                                                                                         |
| Details open/close                             | Height and fade together, 260ms in / 240ms out on the frame loop: the height is clipped to the estimated content while it opens, reversible midway, and the cards and wires below move with it. The chevron rotates 0–180° over 160ms |
| Block appears                                  | Clip-path wipe, 320ms                                                                                                                                                                                                                 |
| Connector appears                              | Draws along its path once, 220ms                                                                                                                                                                                                      |
| Delegation or result                           | Beam travels the wire, 680ms                                                                                                                                                                                                          |
| Scale selection                                | Indicator slides in about 150ms with no bounce; no first-mount animation                                                                                                                                                              |
| Fit scale                                      | Positions settle over 160ms, only on whole-pixel changes                                                                                                                                                                              |

Easing tokens: `--bn-ease` `cubic-bezier(0.2, 0, 0, 1)` for state changes,
`--bn-ease-out` `cubic-bezier(0.23, 1, 0.32, 1)` for arrivals, `--bn-ease-move`
`cubic-bezier(0.77, 0, 0.175, 1)` for moves. Hover and small state changes use
120–160ms. The Soft Radar is the only loop; nothing else repeats, and nothing
animates merely because the panel opened: entrance flags are set only after mount
and only for elements created later.

Streamed activity (text that only grew or shrank) and changes that arrive while a
slide is still running update in place, so bursts never stack animations.

### Reduced motion

Reduced motion comes from either the host (`data-motion="reduce"` on the root
element) or the OS preference. When it is on:

- the ticker does not slide and does not keep a leaving line;
- no beams are rendered;
- the Soft Radar holds its phase-0 frame (head at 12 o'clock) and its wake never runs;
- details open and close without height or fade motion and the chevron jumps to its end angle;
- FLIP, status-change and rolling-metric animations are skipped;
- the scale indicator jumps to the selected item;
- all animations and transitions in the panel collapse to 0.001ms.

Layout is unchanged. Reduced motion is not a different layout.

## Accessibility

- Every interactive element has a visible focus indicator in `--bn-focus`; the
  card outline sits outside, inner controls use `outline-offset: 0` or `-2px`,
  and the lanes scroller uses a 2px inset ring.
- Primary controls are at least 24px high: the card disclosure is 24×24, the lane
  toggle is 24px high, and the scale control and its items are 24px high with 8px
  inline padding. The scale radio group is one Tab stop with arrow/Home/End
  movement and a 2px inset focus ring. The header "needs you" chip keeps its 22px
  height, and the resize handle is a 9px-tall drag strip with a 24×3 grip.
- Cost and token metrics expose the exact formatted value to assistive
  technology; the rolling digit layer is `aria-hidden` and is not a live region.
- A card is an `article` with a full-card button labelled
  `Open <agent>, <title>, <status>` (the title is omitted when absent); the routed
  card sets `aria-current`. The button is disabled when the session is missing, so
  the card is not a dead tab stop that does nothing.
- The card's disclosure is a 24×24 focusable frame with `role="button"` whose
  label names the card and its state (`Show details for …` / `Hide details for …`);
  a frame has no `expanded` state, so the label carries the relation. In 0.2.2 the
  disclosure carried `aria-expanded`/`aria-controls` and the closed content was
  `inert` and `aria-hidden`; the native view has none of those props and builds
  the details content only while opening or open (see Contract 1.22 gaps).
- The header's "N need you" control is a button that cycles focus through waiting
  cards and has a descriptive `aria-label`.
- Agent Lanes is a labelled region with a tab stop; blocks are focusable
  `role="img"` elements labelled `<agent>: <task>, <status>`. In 0.2.2 they also
  referenced the open tooltip with `aria-details`, and the resize handle was a
  `separator` with `aria-valuemin`/`max`/`now`; contract 1.22 has neither, so the
  handle is a labelled group (see Contract 1.22 gaps).
- Color is never the only signal: status marks use shape (radar, dot, check,
  ring) and always carry an accessible name; waiting and failed share the dot but
  differ by tone and label. The line count has an `aria-label` that includes the
  file count; the context ring states percent and tokens.
- Decorative layers (wires, axis, ticks, grid) carry no accessible content.
- Lane tooltips open on hover, and from the keyboard with the arrow keys; the card's details
  repeat the same task, timing and usage data.

## Narrow width and overflow

The drops below are behaviour and stay; the mechanism was 0.2.2's container
queries (`container: bn-card / inline-size`, tag `v0.2.2`), and the native view
makes them from the width it is handed. Row 1 keeps its duration and status
mark, and row 3 gives way in this order:

1. At ≤330px: hide the cost (it remains in the details).
2. At ≤300px: hide the `+added −removed` counts from row 2 (they remain in the
   details), tighten the third row's 10px gap and 8px metric gap to 6px, and
   shrink the effort label to a 3ch minimum.
3. Only then does the model name ellipsize.
4. At ≤280px: hide the context ring (its value is still in the details and the
   tooltip).

The duration never drops from row 1; after the cost, diff counts and ring have
given way, the model name ellipsizes. The agent badge is capped at 62% (48% below
300px) and the title ellipsizes; the task is capped at 50%. The panel's vertical
rhythm never depends on text length: every row is a fixed height.

The header drops by its own width too. At ≤330px
its running count leaves first, because the cards already carry the status mark
and the pill repeats the count; the agent count, the family token total and the
family cost stay on one fixed-height line.

The lanes region does not squeeze: in Detail it scrolls horizontally with sticky
labels and axis, which is why the panel is usable at 320px.

## Show only what data supports

- A value with no evidence is absent; it is not replaced by a guess or a
  placeholder. Zero appears only when zero is the measured value. No invented
  percentages, statuses or model names.
- **Cost**: each loaded completed request is priced on its own route. Bastion
  pages the family's native message history, so older requests are included.
  OpenCode's recorded cost wins; a zero-cost request is estimated from the host's
  own model rates, else models.dev list prices, applying the request's own
  context tier. The session total is the reported cumulative cost plus estimates
  for its loaded zero-cost requests. `~` marks a value with estimates, so a free
  model's zero has none. A zero-cost request on `opencode`, `opencode-go` or
  `commandcode` is priced the same way without `~`: they meter usage in dollars,
  and OpenCode reports a request its plan covers as a charge of 0. models.dev
  lists coding and token plans (`*-plan`) at zero, like free models, so their
  models are priced at their maker's own API price instead, with `~`; one with no
  known maker price has no cost. No panel text
  explains `~`: Desktop has the tooltip, and the TUI shows the same words while
  the pointer is on a `~` cost. The 2.6
  GUI prices from the server's `prices.table` (models.dev list prices) as well,
  so it marks its estimates the same way. A compaction that names no model (a
  failed one never does) is estimated by the compaction agent's model, else the
  nearest earlier assistant's, else the session's. The cost
  tooltip says the value covers loaded messages and may be incomplete: title,
  generate and reverted usage has no message, so token totals are not a
  completeness proof. If a zero-cost request cannot be priced, cost is absent
  rather than understated. A session with no reported cost, no loaded usage
  evidence and zero ledger tokens is a measured $0; loaded usage can still
  produce an estimate, and positive ledger usage with no loaded message is
  absent. The header total is the reported family total plus only the estimated
  share of each member, so nothing is counted twice; a member with no reported
  cost contributes its estimate once. It covers the family OpenCode knows about
  for the routed root: readiness proves those members are loaded, not that every
  nested agent was discovered, so a cold grandchild missing from the host index
  is not included until the host registers it. If any member cannot be priced,
  or a zero-native-cost member's records report a recorded cost the native base
  omits, the total is absent. `claude-agent` is Anthropic CLI routing for
  subscription use. Its unversioned aliases are resolved from the host's model metadata and
  display name, never a hardcoded version, and priced with Anthropic list
  prices, so the estimate is an API-list-price equivalent, not subscription
  spend. It stays estimated (`~`) like any other estimate. An alias estimate
  uses the alias's current listed tariff, not the rate in effect when the
  request ran.
- **Context**: the latest token-bearing assistant over the context limit of the
  model that produced those tokens. No limit, zero limit or a completed
  compaction means no ring.
- **Tokens**: cumulative per-session usage as OpenCode reports it. The total is
  non-cached input plus output, reasoning and cache reads/writes, each counted
  once; cache tokens are not added to input again. The family total sums loaded
  family sessions once each, so a child that also appears as a descendant is
  counted once; the header title says so. A session with any invalid counter has
  no token metric and makes the family total absent; zero is shown when zero is
  the measured value. The context ring still measures the latest token-bearing
  assistant against its model's limit; it is not the cumulative total.
- **Changes**: the session's own cumulative diff, asked from its first user
  message to its newest after a turn completes, so the card shows the whole
  session rather than its newest turn. The line counts and the file count come
  from the same diff: `files` counts distinct real paths, and a truncation
  sentinel (`more`) is not a file and contributes no lines. A sentinel marks the
  diff partial: the card labels the line count and the Changes row partial, and
  the tooltip explains that the directory listing was truncated. It is not exact
  per-agent attribution when agents edit the same files, and the card says so in
  a tooltip.
- **Effort**: only the observed model variant, else absent.
- **Status**: only the evidence table above; everything else is Unknown.
- **Lanes**: only durable transcript evidence; past waiting is not drawn, and a
  handoff is drawn only for a confirmed child session id.
- **Titles**: the native subagent suffix is stripped; an absent title collapses
  to just the agent badge.
