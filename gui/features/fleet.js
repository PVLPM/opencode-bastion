// Agent Fleet's two homes in a session: the side panel that draws the routed session's family, and
// the pill above the composer that says how it is doing and opens the panel. The panel key, title and
// pill id are fixed here so the command and the menu item address the same panel.
//
// The data half is `lib/fleet/`'s, unchanged: `collect.js` reads the host services it is given,
// `model.js` turns that snapshot into the view model, `geometry.js` places the lane blocks at a `now`
// this module passes in. This file only decides what to collect, when to redraw and how to draw it.
//
// Three rules the ports of this module have always kept, restated where they are made:
// - The one-second clock runs only while it can be seen to matter (`lib/fleet-view/clock.js`).
// - A value the host does not report is drawn as nothing at all, never as a zero.
// - The token figures say "last step": a session's usage is the last step's counts, not a total.
//
// Styles are the contract's semantic tokens and plain numbers; the theme resolves the colors, so
// light and dark need no branch here. What each subtree reads is in `lib/fleet-view/view.js`'s memo
// versions, and the clock and settings reads arrive from the window wiring as `deps`.

const { collectFleet } = require("../lib/fleet/collect");
const { LANE_HEIGHT, laneGeometry } = require("../lib/fleet/geometry");
const { formatDuration, formatMoney, formatTokenMetric } = require("../lib/fleet/format");
const { buildFleet } = require("../lib/fleet/model");
const { pillView } = require("../lib/fleet/pill");
const { clockWanted, createFleetClock } = require("../lib/fleet-view/clock");
const {
  NO_SESSION,
  activityOf,
  blockTip,
  contextPercent,
  contextTip,
  elapsedOf,
  familyCount,
  familyTokensTip,
  filesTip,
  headVersion,
  lanesVersion,
  members,
  memberVersion,
  moneyTip,
  openLabel,
  runningCount,
  statusTip,
  tokensTip,
  waitingCount,
} = require("../lib/fleet-view/view");

/**
 * @typedef {import("../lib/settings.js").SettingsView} SettingsView
 * @typedef {import("../lib/fleet/model.js").AgentStatus} AgentStatus
 * @typedef {import("../lib/fleet/geometry.js").BlockBox} BlockBox
 * @typedef {import("../lib/fleet/model.js").FleetView} FleetView
 * @typedef {import("../lib/fleet/model.js").Lane} Lane
 * @typedef {import("../lib/fleet/model.js").Member} Member
 * @typedef {Readonly<{ Version: () => number }>} Changed
 *
 * @typedef {Readonly<{ ui: UiLibrary, settings: SettingsView, changed: Changed }>} FleetDeps
 * @typedef {Readonly<{ now: number, width: number, content: number,
 *   open: (sessionID: string) => void }>} CardDraw
 * @typedef {Readonly<{ now: number, width: number, versions: ReadonlyArray<string>,
 *   open: (sessionID: string) => void }>} Draw
 */

const PANEL_ID = "fleet";
const PILL_ID = "fleet";
const MEMO = "fleet-panel";

/** Names the lanes' name column before the track; the geometry measures the track that is left. */
const GUTTER = 68;
/** The lanes section's own horizontal padding, matched to the card list's. */
const STRIP_PAD = 8;
/** One block's height inside a lane row, and the row the block sits in is `LANE_HEIGHT`. */
const BLOCK_HEIGHT = 14;
/** The card list's padding and a card's own: what a card's content loses from the pane's width. */
const LIST_INSET = 16;
const CARD_INSET = 14;
/** The branch's indent, which only a child card's content loses. */
const BRANCH_INDENT = 22;

// Frozen node styles: the host decodes a frozen props object once and copies the node after that
// (api.md UiLayoutProps), so every node that shares a style shares this object.
const PANEL = Object.freeze({ h: "full", gap: 0 });
const EMPTY = Object.freeze({ size: 12, color: "text-weak", pad: 12 });
const HEAD = Object.freeze({
  direction: "row",
  h: 34,
  px: 10,
  gap: 8,
  align: "center",
  border: "border-weak",
  borderSides: [0, 0, 1, 0],
});
const HEAD_COUNT = Object.freeze({ size: 12, weight: "medium", color: "text-strong" });
const HEAD_RUNNING = Object.freeze({ size: 11, color: "text-muted" });
const HEAD_SCOPE = Object.freeze({ size: 10, color: "text-faint" });
const LIST = Object.freeze({ gap: 6, px: STRIP_PAD, py: 8, grow: 1, scrollY: true });
const BRANCH = Object.freeze({ gap: 6, pl: BRANCH_INDENT });
const GROUP = Object.freeze({ gap: 6, align: "center", pt: 4, pl: 4 });
const GROUP_NAME = Object.freeze({ size: 10, color: "text-faint" });
const CARD = Object.freeze({
  direction: "col",
  gap: 1,
  pt: 6,
  pr: 6,
  pb: 5,
  pl: 8,
  radius: 8,
  border: "border-weak",
  focusable: true,
  cursor: "pointer",
});
const CARD_CURRENT = Object.freeze({ ...CARD, outline: "border-focus", outlineWidth: 1 });
const ROW = Object.freeze({ gap: 6, align: "center" });
const ROW_HEAD = Object.freeze({ ...ROW, h: 20 });
const ROW_WORK = Object.freeze({ ...ROW, h: 18, gap: 4 });
const ROW_META = Object.freeze({ ...ROW, h: 20, gap: 8 });
const TITLE = Object.freeze({ size: 12, color: "text-strong", noWrap: true, truncate: true });
const DURATION = Object.freeze({ size: 11, color: "text-weaker", tabular: true });
const TASK = Object.freeze({ size: 11, color: "text-weak", noWrap: true, truncate: true });
const SEPARATOR = Object.freeze({ size: 11, color: "text-faint" });
const ACTIVITY = Object.freeze({
  size: 11,
  color: "text-weak",
  noWrap: true,
  truncate: true,
  grow: 1,
});
const ACTIVITY_WAITING = Object.freeze({ ...ACTIVITY, color: "status-warning" });
const ACTIVITY_FAILED = Object.freeze({ ...ACTIVITY, color: "status-danger" });
const MODEL = Object.freeze({ size: 11, color: "text-base", noWrap: true, truncate: true });
const PROVIDER = Object.freeze({ size: 11, color: "text-weaker", noWrap: true, truncate: true });
const EFFORT = Object.freeze({ size: 11, color: "text-faint", noWrap: true });
const ADDED = Object.freeze({ size: 11, color: "status-success", tabular: true });
const REMOVED = Object.freeze({ size: 11, color: "status-danger", tabular: true });
const FILES = Object.freeze({ gap: 4, align: "center" });
const MARK = Object.freeze({ w: 16, h: 16, center: true });
const DOT_WAITING = Object.freeze({ w: 7, h: 7, radius: 4, fill: "status-warning" });
const DOT_FAILED = Object.freeze({ w: 7, h: 7, radius: 4, fill: "status-danger" });
const RING = Object.freeze({ w: 7, h: 7, radius: 4, border: "icon-weaker", borderWidth: 1.5 });
const DONE = Object.freeze({ size: 14, color: "icon-weaker" });
const RUNNING = Object.freeze({ size: 12 });
const LANES = Object.freeze({ gap: 0, px: STRIP_PAD, pb: STRIP_PAD });
const LANES_HEAD = Object.freeze({ gap: 6, align: "center", py: 4 });
const LANES_TITLE = Object.freeze({ size: 10, color: "text-muted" });
const LANES_SPAN = Object.freeze({ size: 10, color: "text-faint", tabular: true });
const STRIP = Object.freeze({ w: "full", clip: true });
const TICK_LABEL = Object.freeze({ size: 10, color: "text-faint", tabular: true, noWrap: true });
const TICK_MARK = Object.freeze({ w: 1, h: 5, fill: "border-base" });
const GRID = Object.freeze({ w: 1, fill: "border-weak" });
const NOW_LINE = Object.freeze({ w: 1, fill: "accent" });
const LANE_NAME = Object.freeze({ size: 10, color: "text-muted", noWrap: true, truncate: true });
const BLOCK = Object.freeze({ h: BLOCK_HEIGHT, radius: 3, clip: 3 });
const BLOCK_LABEL = Object.freeze({ size: 10, color: "text-base", noWrap: true, truncate: true });
/** The keys a focused card takes: Enter opens its session, as its `role: "button"` promises. */
const OPEN_KEYS = ["Enter"];

/** A lane block's fill: live work takes the accent tint, a failure its own, done and unknown recede. */
const BLOCK_FILL = Object.freeze({
  running: "accent-subtle",
  waiting: "accent-subtle",
  done: "surface-3",
  failed: "status-danger-bg",
  unknown: "surface-2",
});

/**
 * @param {string} value
 * @returns {string}
 */
function capitalize(value) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/**
 * What a card's content has to lay out in: the pane's width less the list's padding, the card's own,
 * and the branch's indent for a child. Floored so a very narrow pane still gets a usable box.
 *
 * @param {number} width
 * @param {boolean} root
 * @returns {number}
 */
function contentWidth(width, root) {
  const indent = root ? 0 : BRANCH_INDENT;
  return Math.max(80, width - LIST_INSET - CARD_INSET - indent);
}

/**
 * The status mark: the app's own marks, never a word pill (DESIGN.md "Status marks").
 *
 * @param {UiLibrary} ui
 * @param {Member} member
 * @returns {UiNode}
 */
function statusMark(ui, member) {
  const tip = statusTip(member);
  let glyph;
  if (member.status === "running") {
    glyph = ui.loader(RUNNING);
  } else if (member.status === "waiting") {
    glyph = ui.box(DOT_WAITING);
  } else if (member.status === "failed") {
    glyph = ui.box(DOT_FAILED);
  } else if (member.status === "done") {
    glyph = ui.icon("check-small", DONE);
  } else {
    glyph = ui.box(RING);
  }
  return ui.box(MARK, { key: "mark", role: "img", label: tip, help: tip }, [glyph]);
}

/**
 * Row one: who it is, what it is called, how long it has run, and its mark at the trailing edge.
 *
 * @param {UiLibrary} ui
 * @param {Member} member
 * @param {CardDraw} at
 * @returns {UiNode}
 */
function headRow(ui, member, at) {
  // The badge keeps 62% of the row, 48% where the content is narrow, so the duration and mark hold
  // their place at the trailing edge while a long agent name ellipsizes.
  const badge = at.content <= 300 ? 0.48 : 0.62;
  const children = [];
  // No name is invented for a session the host reports no agent for: the title takes the row.
  if (member.agentName !== undefined) {
    children.push(
      ui.badge({ key: "agent", text: member.agentName, maxW: Math.floor(at.content * badge) }),
    );
  }
  if (member.title === undefined) children.push(ui.spacer({ key: "gap" }));
  else children.push(ui.text(member.title, TITLE, { key: "title", grow: 1 }));
  const elapsed = elapsedOf(member, at.now);
  if (elapsed !== undefined) children.push(ui.text(elapsed, DURATION, { key: "elapsed" }));
  children.push(statusMark(ui, member));
  return ui.row(ROW_HEAD, { key: "head" }, children);
}

/**
 * The host's cumulative line counts for the session, with the file count behind them in its name.
 *
 * @param {UiLibrary} ui
 * @param {import("../lib/fleet/model.js").ChangedFiles} changed
 * @returns {UiNode}
 */
function filesRow(ui, changed) {
  const tip = filesTip(changed);
  return ui.row(FILES, { key: "files", role: "img", label: tip, help: tip }, [
    ui.text(`+${changed.added}`, ADDED, { key: "added" }),
    ui.text(`−${changed.removed}`, REMOVED, { key: "removed" }),
  ]);
}

/**
 * Row two: the last prompt line, the activity while there is one, and the changed-file counts. The
 * prompt takes at most half the row, so the activity keeps the room the port has always given it.
 *
 * @param {UiLibrary} ui
 * @param {Member} member
 * @param {CardDraw} at
 * @returns {UiNode}
 */
function workRow(ui, member, at) {
  const children = [];
  const task = member.lastPrompt === undefined ? undefined : member.lastPrompt.line;
  if (task !== undefined) {
    children.push(ui.text(task, TASK, { key: "task", maxW: Math.floor(at.content / 2) }));
  }
  const activity = activityOf(member);
  // The separator only separates two things that are both there.
  if (task !== undefined && activity !== undefined) {
    children.push(ui.text("•", SEPARATOR, { key: "separator", role: "none" }));
  }
  if (activity !== undefined) {
    // The activity line's color follows the status: one style, swapped for the state's tone.
    /** @type {UiTextProps} */
    let style = ACTIVITY;
    if (member.status === "waiting") style = ACTIVITY_WAITING;
    if (member.status === "failed") style = ACTIVITY_FAILED;
    children.push(ui.text(activity, style, { key: "activity" }));
  }
  if (member.changedFiles !== undefined) children.push(filesRow(ui, member.changedFiles));
  return ui.row(ROW_WORK, { key: "work" }, children);
}

/**
 * Row three: the model and its provider, the effort actually observed, then the usage metrics. Cost
 * leaves at 330 and the context ring at 280, the two steps the frozen card drops them at; the
 * duration stays in row one throughout.
 *
 * @param {UiLibrary} ui
 * @param {Member} member
 * @param {CardDraw} at
 * @returns {UiNode}
 */
function metaRow(ui, member, at) {
  const children = [];
  const model = member.model;
  if (model !== undefined) {
    const name = model.name ?? model.modelID;
    children.push(ui.text(name, MODEL, { key: "model", maxW: Math.floor(at.content / 2) }));
    children.push(ui.text(model.providerName ?? model.providerID, PROVIDER, { key: "provider" }));
  }
  if (member.effort !== undefined) {
    children.push(ui.text(capitalize(member.effort), EFFORT, { key: "effort" }));
  }
  children.push(ui.spacer({ key: "gap" }));
  if (member.usage !== undefined) {
    children.push(
      ui.metric({
        key: "tokens",
        value: member.usage.total,
        text: formatTokenMetric(member.usage.total),
        size: 11,
        color: "text-weak",
        help: tokensTip(member.usage.total),
      }),
    );
  }
  if (member.cost !== undefined && at.width > 330) {
    children.push(
      ui.metric({
        key: "cost",
        value: member.cost.usd,
        text: formatMoney(member.cost),
        size: 11,
        color: "text-base",
        help: moneyTip(member.cost),
      }),
    );
  }
  if (member.context !== undefined && at.width > 280) {
    const tip = contextTip(member.context);
    children.push(
      ui.progressCircle({
        key: "context",
        percentage: contextPercent(member.context),
        appearance: "compact",
        size: 14,
        label: tip,
        help: tip,
      }),
    );
  }
  return ui.row(ROW_META, { key: "meta" }, children);
}

/**
 * One agent's card. The whole card is the press target that opens its session, so nothing inside it
 * is pressable on its own and no click lands on a control that does nothing.
 *
 * @param {UiLibrary} ui
 * @param {Member} member
 * @param {CardDraw} at
 * @returns {UiNode}
 */
function card(ui, member, at) {
  const live = member.status === "running" || member.status === "waiting";
  const label = openLabel(member);
  const open = () => {
    at.open(member.id);
  };
  /** @type {UiFrameProps} */
  const props = {
    key: member.id,
    role: "button",
    label,
    keys: OPEN_KEYS,
    onPress: open,
    onKey: open,
  };
  // Only a live card is raised. A finished one takes the frame's own fill, so the property is
  // absent rather than an explicit `undefined`, which the contract's optional shape does not take.
  if (live) props.fill = "surface-1";
  return ui.frame(member.current ? CARD_CURRENT : CARD, props, [
    headRow(ui, member, at),
    workRow(ui, member, at),
    metaRow(ui, member, at),
  ]);
}

/**
 * The header: how many agents, then the ones running and the ones that need you, then the family's
 * last-step tokens and its cost. The running count leaves first at a narrow width, so the agent
 * count and the usage pair keep their room; the scope word stays with the token figure it qualifies.
 *
 * @param {UiLibrary} ui
 * @param {FleetView} fleet
 * @param {number} width
 * @returns {UiNode}
 */
function header(ui, fleet, width) {
  const all = members(fleet);
  let running = 0;
  let waiting = 0;
  for (const member of all) {
    if (member.status === "running") running += 1;
    if (member.status === "waiting") waiting += 1;
  }
  const children = [ui.text(familyCount(all.length), HEAD_COUNT, { key: "count" })];
  if (running > 0 && width > 330) {
    children.push(ui.text(runningCount(running), HEAD_RUNNING, { key: "running" }));
  }
  if (waiting > 0) {
    children.push(
      ui.pill({
        key: "waiting",
        text: waitingCount(waiting),
        icon: "circle-exclamation",
        tone: "warning",
      }),
    );
  }
  children.push(ui.spacer({ key: "gap" }));
  if (fleet.latestStepTokens !== undefined) {
    children.push(
      ui.metric({
        key: "tokens",
        value: fleet.latestStepTokens,
        text: formatTokenMetric(fleet.latestStepTokens),
        size: 12,
        color: "text-chrome",
        help: familyTokensTip(fleet.latestStepTokens),
      }),
    );
    children.push(ui.text("last step", HEAD_SCOPE, { key: "scope" }));
  }
  if (fleet.totalCost !== undefined && width > 330) {
    children.push(
      ui.metric({
        key: "cost",
        value: fleet.totalCost.usd,
        text: formatMoney(fleet.totalCost),
        size: 12,
        color: "text-chrome",
        help: moneyTip(fleet.totalCost),
      }),
    );
  }
  return ui.frame(HEAD, { key: "head" }, children);
}

/**
 * The child cards, with the "Finished" heading after the last live one. A family with nothing
 * finished draws no heading, so the list never ends with a divider between itself and nothing.
 *
 * @param {UiLibrary} ui
 * @param {FleetView} fleet
 * @param {ReadonlyArray<UiNode>} cards
 * @returns {UiNode[]}
 */
function branch(ui, fleet, cards) {
  if (fleet.inactive.length === 0) return [...cards];
  const finished = ui.row(GROUP, { key: "finished" }, [
    ui.text("Finished", GROUP_NAME, { key: "name" }),
    ui.text(String(fleet.inactive.length), GROUP_NAME, { key: "count" }),
  ]);
  return [...cards.slice(0, fleet.active.length), finished, ...cards.slice(fleet.active.length)];
}

/**
 * One lane block, pinned on its lane's row. Its label sits inside only where the geometry says there
 * is room for it, and the tooltip carries the provenance and the whole prompt.
 *
 * @param {UiLibrary} ui
 * @param {Lane} lane
 * @param {BlockBox} block
 * @param {number} top
 * @returns {UiNode}
 */
function blockNode(ui, lane, block, top) {
  const tip = blockTip(lane, block);
  const children = [];
  if (block.label !== undefined && block.labelWidth > 0) {
    children.push(ui.text(block.label, BLOCK_LABEL, { key: "label", maxW: block.labelWidth }));
  }
  return ui.box(
    BLOCK,
    {
      key: block.id,
      pin: { left: GUTTER + block.x, top },
      w: block.width,
      fill: BLOCK_FILL[block.status],
      label: tip,
      help: tip,
    },
    children,
  );
}

/**
 * The lane strip: one lane per session on one shared axis, the root first, with the age markers
 * above it and the now line where live work ends. Fit is the scale here: it holds the whole session
 * in the pane, and this change adds no control to step a zoom (DESIGN.md "Fit and Detail").
 *
 * @param {UiLibrary} ui
 * @param {FleetView} fleet
 * @param {number} now
 * @param {number} width
 * @returns {UiNode | undefined}
 */
function lanesSection(ui, fleet, now, width) {
  const track = Math.max(60, width - 2 * STRIP_PAD - GUTTER);
  const geometry = laneGeometry(fleet.lanes, now, track, "fit");
  if (geometry === undefined) return undefined;
  // The band above the first lane is whatever the geometry left over `lanes.length` rows.
  const axis = geometry.height - geometry.lanes.length * LANE_HEIGHT;
  const children = [];
  for (const tick of geometry.ticks) {
    const left = GUTTER + tick.x;
    children.push(
      ui.text(tick.label, TICK_LABEL, { key: `tick-${tick.key}`, pin: { left, top: 2 } }),
    );
    children.push(ui.box(TICK_MARK, { key: `mark-${tick.key}`, pin: { left, top: axis - 7 } }));
    children.push(
      ui.box(GRID, {
        key: `grid-${tick.key}`,
        pin: { left, top: axis },
        h: geometry.height - axis,
      }),
    );
  }
  for (const [index, lane] of geometry.lanes.entries()) {
    const top = axis + index * LANE_HEIGHT + Math.floor((LANE_HEIGHT - BLOCK_HEIGHT) / 2);
    if (lane.agent !== undefined) {
      children.push(
        ui.text(lane.agent, LANE_NAME, {
          key: `name-${lane.sessionID}`,
          pin: { left: 0, top: top + 2 },
          maxW: GUTTER - 8,
        }),
      );
    }
    for (const block of lane.blocks) children.push(blockNode(ui, lane, block, top));
  }
  if (geometry.nowX !== undefined) {
    children.push(
      ui.box(NOW_LINE, {
        key: "now",
        pin: { left: GUTTER + geometry.nowX, top: 0 },
        h: geometry.height,
      }),
    );
  }
  return ui.col(LANES, { key: "lanes" }, [
    ui.row(LANES_HEAD, { key: "lanes-head" }, [
      ui.text("Lanes", LANES_TITLE, { key: "name" }),
      ui.spacer({ key: "gap" }),
      ui.text(formatDuration(geometry.span), LANES_SPAN, { key: "span" }),
    ]),
    ui.box(STRIP, { key: "strip", h: geometry.height }, children),
  ]);
}

/**
 * The panel, drawn from one snapshot: the header, the family's cards and the lanes.
 *
 * @param {UiLibrary} ui
 * @param {FleetView} fleet
 * @param {Draw} at
 * @returns {UiNode}
 */
function familyPanel(ui, fleet, at) {
  const rows = members(fleet);
  const nodes = ui.each(
    rows,
    "id",
    (_member, index) => at.versions[index] ?? "",
    (member, index) =>
      card(ui, member, {
        now: at.now,
        width: at.width,
        content: contentWidth(at.width, index === 0),
        open: at.open,
      }),
  );
  const list = [];
  if (nodes[0] !== undefined) list.push(nodes[0]);
  const children = nodes.slice(1);
  if (children.length > 0) {
    list.push(ui.col(BRANCH, { key: "branch" }, branch(ui, fleet, children)));
  }
  const sections = [header(ui, fleet, at.width), ui.col(LIST, { key: "cards" }, list)];
  const lanes = lanesSection(ui, fleet, at.now, at.width);
  if (lanes !== undefined) sections.push(lanes);
  return ui.col(PANEL, { key: "panel" }, sections);
}

/**
 * @param {UiLibrary} ui
 * @returns {UiNode}
 */
function emptyPanel(ui) {
  return ui.col(PANEL, { key: "panel" }, [ui.text(NO_SESSION, EMPTY, { key: "empty" })]);
}

/**
 * How many members can still change without the host saying so: the live children plus a live root.
 *
 * @param {FleetView | undefined} fleet
 * @returns {number}
 */
function liveMembers(fleet) {
  if (fleet === undefined) return 0;
  const rootLive = fleet.root.status === "running" || fleet.root.status === "waiting";
  return fleet.active.length + (rootLive ? 1 : 0);
}

/**
 * @param {WindowContext} ctx
 * @param {FleetDeps} deps
 * @returns {Contribution}
 */
function register(ctx, deps) {
  // Everything the drawing needs, and nothing this file can supply itself: the host's nodes and the
  // shared settings view keep their one home in the window wiring. A caller that has handed over
  // only some of it gets the contributions registered and inert.
  const ui = deps === undefined ? undefined : deps.ui;
  const shared =
    deps === undefined || deps.settings === undefined || deps.changed === undefined
      ? undefined
      : { settings: deps.settings, changed: deps.changed };
  const Layout = ctx.GetService("Layout");
  const Tabs = ctx.GetService("Tabs");
  const System = ctx.GetService("System");
  const Server = ctx.GetService("Server");
  const Sessions = ctx.GetService("Sessions");
  const Models = ctx.GetService("Models");
  const Timeline = ctx.GetService("Timeline");
  const Diff = ctx.GetService("Diff");
  // Fired once per tick and once per connection change: the panel rebuilds, and nothing else in
  // the window does.
  const redraw = ctx.CreateSignal();
  const clock = createFleetClock({
    after: (seconds, run) => task.delay(seconds, run),
    stop: (handle) => {
      task.cancel(handle);
    },
    fire: () => {
      redraw.Fire();
    },
  });
  /** Whether the panel's tab drew the last frame, which is what the clock redraws. */
  let drawing = false;
  // Optimistic for one reason only: this half reached the server for its settings before the window
  // mounted it, so a connected host is evidence rather than an assumption. The signal keeps it
  // current from there, and the model drops every live status while it says otherwise.
  let connected = true;
  Server.Connected.Connect((value) => {
    connected = value;
    redraw.Fire();
  });

  /**
   * The module toggle, read from the one settings source. An uncommitted view has no value to offer:
   * the window mounts this half only after an answer, and a contribution mounted from defaults would
   * show a state the server does not have.
   *
   * @returns {boolean}
   */
  function enabled() {
    if (shared === undefined) return false;
    return shared.settings.committed() && shared.settings.values().agentFleet;
  }

  /**
   * The routed session's family, as one snapshot. The pill asks without the diff service: it draws
   * no changed files, and the session's diff read is the one host read worth sparing a callback the
   * host runs on every session change.
   *
   * @param {boolean} withDiffs
   * @returns {FleetView | undefined}
   */
  function fleetNow(withDiffs) {
    if (!enabled()) return undefined;
    const services = withDiffs
      ? { Sessions, Models, Timeline, Diff, connected }
      : { Sessions, Models, Timeline, connected };
    const data = collectFleet(services);
    return data === undefined ? undefined : buildFleet(data);
  }

  /**
   * @param {string} sessionID
   * @returns {void}
   */
  function open(sessionID) {
    Tabs.Open({ sessionId: sessionID });
  }

  /**
   * @param {FleetView | undefined} fleet
   * @returns {void}
   */
  function followClock(fleet) {
    clock.sync(clockWanted({ enabled: enabled(), drawing, live: liveMembers(fleet) }));
  }

  // A withdrawn half keeps no wake: the next window's clock starts its own.
  ctx.Disposing.Connect(() => {
    clock.dispose();
  });

  ctx.AddComposerPill({
    id: PILL_ID,
    // Pill lines are words for the family's most actionable state, never for a time, so this reads
    // no clock: nothing shows before the orchestrator delegates, and nothing while the module is off
    // or a narrow window offers no side panel to open.
    show: () => {
      if (!enabled() || Layout.Narrow()) return undefined;
      const shown = pillView(fleetNow(false));
      if (shown === undefined) return undefined;
      /** @type {ComposerPillView} */
      const line = { label: shown.label, icon: shown.icon };
      // A family that is still working has no tone, so the property is absent rather than an
      // explicit `undefined`, which the contract's optional shape does not take.
      if (shown.tone !== undefined) line.tone = shown.tone;
      return line;
    },
    // The capsule is the shortcut to the panel: it opens the same panel the command and the menu row
    // do, so there is no menu of one row to open first.
    run: () => {
      Layout.OpenPanel(PANEL_ID);
    },
  });

  return ctx.AddPanel({
    id: PANEL_ID,
    title: "Agent Fleet",
    description: "The routed session's agents, their usage and their lanes",
    // The `session.panel` row is this port's placement, and it carries the command's keybind. A
    // launcher defaults to true, so leaving it set would list the same panel a second time in the +
    // menu and the New tab view.
    launcher: false,
    // The panel is a side pane, and this repository's command and menu row already treat a narrow
    // window as offering no side pane (features/command.js, features/menu-item.js): a `mobile` view
    // here would put a panel where those two deliberately show nothing.
    enabled: () => enabled(),
    // The tab left the strip: nothing draws the clock any more, so its wake goes now rather than
    // when the next frame happens not to arrive.
    onClose: () => {
      drawing = false;
      clock.sync(false);
    },
    render: (view, props) => {
      // Without the host's nodes and the shared view the panel has nothing to draw and nothing true
      // to draw it from: no frame, no clock, and no memo to keep.
      if (ui === undefined || shared === undefined) {
        drawing = false;
        clock.sync(false);
        return null;
      }
      drawing = props.active === true;
      if (!enabled()) {
        clock.sync(false);
        return null;
      }
      const now = System.Now();
      const dark = view.dark === true;
      const width = props.width;
      const fleet = fleetNow(true);
      followClock(fleet);
      const rows = members(fleet);
      const versions = rows.map((member) => memberVersion(member, now, dark, width));
      // Everything the frame draws: the answer's version, this second's, and each subtree's own
      // inputs. The theme is in every one of them, because every token resolves through it.
      const version = `${shared.changed.Version()}:${redraw.Version()}:${headVersion(fleet, dark, width)}:${lanesVersion(fleet, now, dark, width)}:${versions.join("|")}`;
      if (fleet === undefined) {
        return view.Memo(MEMO, version, () => emptyPanel(ui));
      }
      const at = { now, width, versions, open };
      return view.Memo(MEMO, version, () => familyPanel(ui, fleet, at));
    },
  });
}

module.exports = { PANEL_ID, register };
