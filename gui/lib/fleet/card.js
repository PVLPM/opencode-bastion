// One Agent Fleet card, drawn from a bundle `AgentView` with the contract's nodes and semantic
// tokens only. Three fixed rows — identity, work, meta — and, once it has been opened, a details
// block that mounts on the first expand and stays mounted. The whole card body is the press target
// that opens its session; the details chevron is the one control inside it that does not.
//
// The narrow drops are pure width decisions (`dropsAt`), so a test reads them without building a
// node: at 330pt the cost leaves the meta row, at 300pt the diff counts leave the work row, the
// effort shrinks and the badge gives ground, and at 280pt the context ring leaves. The duration in
// row one never leaves. What a card shows is only what the model carries: a value the host does
// not report is drawn as nothing, never as a zero.

const {
  formatMoney,
  formatTokenMetric,
  formatTokens,
  providerMark,
  statusTip,
} = require("../model.bundle.js");
const {
  TOKENS_TIP,
  activityOf,
  clockText,
  contextLabel,
  contextPercent,
  contextSummaryOf,
  contextTip,
  diffTip,
  elapsedOf,
  filesLabel,
  moneyTip,
  openLabel,
} = require("../fleet-view/view.js");

/**
 * @typedef {typeof import("../model.bundle.js")} ModelBundle
 * @typedef {ReturnType<ModelBundle["buildFleetRead"]>["root"]} AgentView
 * @typedef {NonNullable<AgentView["lines"]>} LineStats
 * @typedef {import("../fleet-view/view.js").ClockI18n} ClockI18n
 * @typedef {Readonly<{
 *   now: number,
 *   dark: boolean,
 *   content: number,
 *   openable: boolean,
 *   open: (sessionID: string) => void,
 *   i18n: ClockI18n | undefined,
 *   detailsOpen: boolean,
 *   detailsRevealed: boolean,
 *   toggleDetails: (sessionID: string) => void,
 * }>} CardAt
 * @typedef {Readonly<{
 *   cost: boolean,
 *   diff: boolean,
 *   ring: boolean,
 *   badgeShare: number,
 *   effortShrunk: boolean,
 * }>} Drops
 * @typedef {Readonly<{
 *   task: string | undefined,
 *   activity: string | undefined,
 *   separator: boolean,
 * }>} Work
 */

/**
 * What the card's own content width drops, and nothing else decides it. `cost`, `diff` and `ring`
 * say whether each piece still shows; the badge's share of row one and the effort's shrink are
 * the 300pt step's other half, exactly as 0.2.2's container queries spelled them.
 *
 * @param {number} width the card content's width, the container the rows lay out in
 * @returns {Drops}
 */
function dropsAt(width) {
  return {
    cost: width > 330,
    diff: width > 300,
    ring: width > 280,
    badgeShare: width <= 300 ? 0.48 : 0.62,
    effortShrunk: width <= 300,
  };
}

/**
 * Row two's words: the task line and the activity, and whether the "•" between them has two
 * things to separate. The separator appears only when task and activity both exist.
 *
 * @param {AgentView} agent
 * @returns {Work}
 */
function workOf(agent) {
  const task = agent.task;
  const activity = activityOf(agent);
  return { task, activity, separator: task !== undefined && activity !== undefined };
}

/**
 * @param {string} value
 * @returns {string}
 */
function capitalize(value) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

// Frozen node styles, shared by every node that carries them (the host decodes a frozen props
// object once and copies the node after that).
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
const CARD_CURRENT = Object.freeze({ ...CARD, border: "border-focus" });
const ROW_HEAD = Object.freeze({ gap: 6, align: "center", h: 20 });
const ROW_WORK = Object.freeze({ gap: 4, align: "center", h: 18 });
const ROW_META = Object.freeze({ gap: 8, align: "center", h: 20 });
/** One frame border side. */
const FRAME_BORDER = 1;
/**
 * A collapsed card's height: its vertical padding, its three fixed rows, the two gaps between them
 * and both frame borders. The card-wire geometry reads this instead of a second literal.
 */
const COLLAPSED_HEIGHT =
  CARD.pt + CARD.pb + ROW_HEAD.h + ROW_WORK.h + ROW_META.h + CARD.gap * 2 + FRAME_BORDER * 2;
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
const TICKER = Object.freeze({ h: 18, clip: true, grow: 1 });
const TICKER_LINE = Object.freeze({ h: 18 });
const MODEL = Object.freeze({ size: 11, color: "text-base", noWrap: true, truncate: true });
const EFFORT = Object.freeze({ size: 11, color: "text-faint", noWrap: true });
const ADDED = Object.freeze({ size: 11, color: "status-success", tabular: true });
const REMOVED = Object.freeze({ size: 11, color: "status-danger", tabular: true });
const FILES = Object.freeze({ gap: 4, align: "center" });
const MARK = Object.freeze({ w: 16, h: 16, center: true });
const DOT = Object.freeze({ w: 7, h: 7, radius: 4 });
const RING_BOOK = Object.freeze({ w: 7, h: 7, radius: 4, border: "icon-weak", borderWidth: 1.5 });
const DETAILS = Object.freeze({ gap: 4, pt: 6 });
const DETAIL_ROW = Object.freeze({ gap: 8, align: "start" });
const DETAIL_LABEL = Object.freeze({ size: 11, color: "text-weak", w: 72 });
const DETAIL_VALUE = Object.freeze({ size: 11, color: "text-base", grow: 1 });
const DETAIL_VALUE_WAITING = Object.freeze({ ...DETAIL_VALUE, color: "status-warning" });
const DETAIL_VALUE_FAILED = Object.freeze({ ...DETAIL_VALUE, color: "status-danger" });
const DETAIL_RULE = Object.freeze({ h: 1, fill: "border-weak", my: 4 });
const OPEN_KEYS = ["Enter"];
const SETTLE = Object.freeze({});

/**
 * The status mark: the plugin's own marks, never a word pill. Running is the Soft Radar, waiting
 * and failed are 7pt dots, done a quiet check, and unknown a hollow ring. The glyph is keyed by
 * the status it draws, so a change settles in place instead of rebuilding the card.
 *
 * @param {UiLibrary} ui
 * @param {AgentView} agent
 * @param {boolean} dark
 * @returns {UiNode}
 */
function statusMark(ui, agent, dark) {
  const tip = statusTip(agent);
  let glyph;
  if (agent.status === "running") {
    glyph = ui.icon(
      "radar",
      { size: 14, color: dark ? "icon-base" : "icon-weak" },
      { key: "running" },
    );
  } else if (agent.status === "waiting") {
    glyph = ui.box(DOT, { key: "waiting", fill: "status-warning" });
  } else if (agent.status === "failed") {
    glyph = ui.box(DOT, { key: "failed", fill: "status-danger" });
  } else if (agent.status === "done") {
    glyph = ui.icon("check-small", { size: 14, color: "icon-weak" }, { key: "done" });
  } else {
    glyph = ui.box(RING_BOOK, { key: "unknown" });
  }
  // The glyph swaps inside a presence box keyed by the status it draws, so a change settles in
  // place while an unchanged status rebuilds nothing.
  const settled = ui.box(
    SETTLE,
    { key: agent.status, enter: "fade scale:0.6 spring:0.26", exit: "fade" },
    [glyph],
  );
  return ui.box(MARK, { key: "mark", role: "img", label: tip, help: tip }, [settled]);
}

/**
 * Row one: who it is, what it is called, how long it has run, and its mark at the trailing edge.
 *
 * @param {UiLibrary} ui
 * @param {AgentView} agent
 * @param {CardAt} at
 * @param {Drops} drops
 * @returns {UiNode}
 */
function headRow(ui, agent, at, drops) {
  const children = [
    ui.badge({
      key: "agent",
      text: agent.agent,
      maxW: Math.max(24, Math.floor(at.content * drops.badgeShare)),
    }),
  ];
  if (agent.title === undefined) children.push(ui.spacer({ key: "gap" }));
  else children.push(ui.text(agent.title, TITLE, { key: "title", grow: 1 }));
  const elapsed = elapsedOf(agent, at.now);
  if (elapsed !== undefined) children.push(ui.text(elapsed, DURATION, { key: "elapsed" }));
  children.push(statusMark(ui, agent, at.dark));
  return ui.row(ROW_HEAD, { key: "head" }, children);
}

/**
 * The host's cumulative line counts for the session, with the file count and the partial mark
 * behind them in its name.
 *
 * @param {UiLibrary} ui
 * @param {LineStats} lines
 * @returns {UiNode}
 */
function filesRow(ui, lines) {
  const label = filesLabel(lines);
  return ui.row(FILES, { key: "files", role: "img", label, help: diffTip(lines.truncated) }, [
    ui.text(`+${lines.added}`, ADDED, { key: "added" }),
    ui.text(`−${lines.removed}`, REMOVED, { key: "removed" }),
  ]);
}

/**
 * Row two: the last prompt line (at most half the row), the activity ticker, and the changed-file
 * counts. The ticker is a clipped row whose line is keyed by its own words, so a new activity
 * leaves upward while the next rises in, and the card never changes height.
 *
 * @param {UiLibrary} ui
 * @param {AgentView} agent
 * @param {CardAt} at
 * @param {Drops} drops
 * @returns {UiNode}
 */
function workRow(ui, agent, at, drops) {
  const work = workOf(agent);
  const children = [];
  if (work.task !== undefined) {
    children.push(ui.text(work.task, TASK, { key: "task", maxW: Math.floor(at.content / 2) }));
  }
  if (work.separator) {
    children.push(ui.text("•", SEPARATOR, { key: "separator", role: "none" }));
  }
  if (work.activity !== undefined) {
    /** @type {UiTextProps} */
    let style = ACTIVITY;
    if (agent.status === "waiting") style = ACTIVITY_WAITING;
    if (agent.status === "failed") style = ACTIVITY_FAILED;
    children.push(
      ui.box(TICKER, { key: "ticker" }, [
        ui.box(
          TICKER_LINE,
          {
            key: work.activity,
            enter: "slide-up fade spring:0.22",
            exit: "slide-up fade spring:0.18",
          },
          [ui.text(work.activity, style, { key: "line" })],
        ),
      ]),
    );
  }
  const lines = agent.lines;
  if (lines !== undefined && (lines.added > 0 || lines.removed > 0) && drops.diff) {
    children.push(filesRow(ui, lines));
  }
  return ui.row(ROW_WORK, { key: "work" }, children);
}

/**
 * Row three: the provider mark, the model and its effort, then the usage metrics and the details
 * chevron. The cost leaves at 330 and the ring at 280; the effort shrinks at 300.
 *
 * @param {UiLibrary} ui
 * @param {AgentView} agent
 * @param {CardAt} at
 * @param {Drops} drops
 * @returns {UiNode}
 */
function metaRow(ui, agent, at, drops) {
  const children = [];
  const model = agent.model;
  if (model !== undefined) {
    const mark = providerMark(model.providerID);
    if (mark !== undefined) children.push(ui.icon(mark, { size: 14 }, { key: "provider-mark" }));
    children.push(
      ui.text(model.name, MODEL, { key: "model", maxW: Math.max(24, Math.floor(at.content / 2)) }),
    );
    if (agent.effort !== undefined) {
      const effortProps = drops.effortShrunk
        ? { key: "effort", maxW: 21, truncate: true }
        : { key: "effort" };
      children.push(ui.text(capitalize(agent.effort), EFFORT, effortProps));
    }
  }
  children.push(ui.spacer({ key: "gap" }));
  if (agent.tokens !== undefined) {
    children.push(
      ui.metric({
        key: "tokens",
        value: agent.tokens.total,
        text: formatTokenMetric(agent.tokens.total),
        animate: true,
        size: 11,
        color: "text-weak",
        help: TOKENS_TIP,
      }),
    );
  }
  if (agent.cost !== undefined && drops.cost) {
    children.push(
      ui.metric({
        key: "cost",
        value: agent.cost.usd,
        text: formatMoney(agent.cost),
        animate: true,
        size: 11,
        color: "text-base",
        help: moneyTip(agent.cost),
      }),
    );
  }
  const context = agent.context;
  const percent = context === undefined || context.limit <= 0 ? undefined : contextPercent(context);
  if (context !== undefined && percent !== undefined && percent > 0 && drops.ring) {
    children.push(
      ui.progressCircle({
        key: "context",
        percentage: percent,
        appearance: "compact",
        size: 14,
        strokeWidth: 2,
        track: "surface-4",
        progress: percent >= 85 ? "status-warning" : "icon-base",
        label: contextLabel(context),
        help: contextTip(context),
      }),
    );
  }
  const who = agent.title === undefined ? agent.agent : `${agent.agent}, ${agent.title}`;
  const toggle = () => {
    at.toggleDetails(agent.sessionID);
  };
  children.push(
    ui.frame(
      {
        key: "details-rotate",
        rotate: at.detailsOpen ? 180 : 0,
        keys: OPEN_KEYS,
        onKey: toggle,
      },
      [
        ui.iconButton({
          key: "details",
          icon: "chevron-down",
          pressed: at.detailsOpen,
          expanded: at.detailsOpen,
          size: "small",
          label: `${at.detailsOpen ? "Hide" : "Show"} details for ${who}`,
          onPress: toggle,
        }),
      ],
    ),
  );
  return ui.row(ROW_META, { key: "meta" }, children);
}

/**
 * One details row: its label at a fixed width, then the value it names.
 *
 * @param {UiLibrary} ui
 * @param {string} label
 * @param {UiNode} value
 * @returns {UiNode}
 */
function detailRow(ui, label, value) {
  return ui.row(DETAIL_ROW, { key: label }, [ui.text(label, DETAIL_LABEL, { key: "name" }), value]);
}

/**
 * @param {UiLibrary} ui
 * @param {string} words
 * @param {UiTextProps} style
 * @returns {UiNode}
 */
function detailText(ui, words, style) {
  return ui.text(words, style, { key: "value" });
}

/**
 * The details block: three groups — who it is and what it is doing, what it ran on and what it
 * changed, and the token counts. Built only while open; the mount that first opens it stays, so
 * closing can animate out with nothing inside.
 *
 * @param {UiLibrary} ui
 * @param {AgentView} agent
 * @param {CardAt} at
 * @returns {UiNode}
 */
function detailsBlock(ui, agent, at) {
  // The mount stays after the first open so the exit can fade, but a closed one must not measure:
  // the card's 1 pt gap would still sit above this empty node, and the wire's fixed card metrics
  // assume a collapsed card. The negative margin takes that gap back.
  if (!at.detailsOpen) return ui.box({ key: "details", h: 0, mt: -1 });
  const activity = activityOf(agent);
  const group1 = [detailRow(ui, "Agent", detailText(ui, agent.agent, DETAIL_VALUE))];
  if (agent.title !== undefined) {
    group1.push(detailRow(ui, "Session", detailText(ui, agent.title, DETAIL_VALUE)));
  }
  const taskText = agent.taskText === undefined ? undefined : agent.taskText.trim();
  if (taskText !== undefined && taskText !== "") {
    group1.push(detailRow(ui, "Task", detailText(ui, taskText, DETAIL_VALUE)));
  }
  if (activity !== undefined) {
    /** @type {UiTextProps} */
    let style = DETAIL_VALUE;
    if (agent.status === "waiting") style = DETAIL_VALUE_WAITING;
    if (agent.status === "failed") style = DETAIL_VALUE_FAILED;
    group1.push(detailRow(ui, "Now", detailText(ui, activity, style)));
  }

  const lines = agent.lines;
  const detailsChanges =
    lines !== undefined && (lines.added > 0 || lines.removed > 0 || lines.files > 0)
      ? lines
      : undefined;
  const hasModelGroup =
    agent.model !== undefined ||
    agent.cost !== undefined ||
    agent.startedAt !== undefined ||
    detailsChanges !== undefined;
  /** @type {UiNode[]} */
  const group2 = [];
  if (agent.model !== undefined) {
    const mark = providerMark(agent.model.providerID);
    const providerChildren = [];
    if (mark !== undefined) providerChildren.push(ui.icon(mark, { size: 14 }, { key: "mark" }));
    providerChildren.push(ui.text(agent.model.providerName, DETAIL_VALUE, { key: "name" }));
    group2.push(
      detailRow(ui, "Provider", ui.row(DETAIL_ROW, { key: "provider" }, providerChildren)),
    );
    const modelWords =
      agent.effort === undefined
        ? agent.model.name
        : `${agent.model.name} ${capitalize(agent.effort)}`;
    group2.push(detailRow(ui, "Model", detailText(ui, modelWords, DETAIL_VALUE)));
  }
  if (agent.cost !== undefined) {
    const words = `${formatMoney(agent.cost)}${agent.cost.estimated ? " · estimated at list price" : ""}`;
    group2.push(detailRow(ui, "Cost", detailText(ui, words, DETAIL_VALUE)));
  }
  if (agent.startedAt !== undefined) {
    const elapsed = elapsedOf(agent, at.now);
    const words = `${clockText(at.i18n, agent.startedAt)}${agent.endedAt === undefined ? "" : ` – ${clockText(at.i18n, agent.endedAt)}`}${elapsed === undefined ? "" : ` · ${elapsed}`}`;
    group2.push(detailRow(ui, "Time", detailText(ui, words, DETAIL_VALUE)));
  }
  if (detailsChanges !== undefined) {
    const words = `+${detailsChanges.added} −${detailsChanges.removed} • ${detailsChanges.files} ${detailsChanges.files === 1 ? "file" : "files"}${detailsChanges.truncated ? " · partial" : ""}`;
    group2.push(detailRow(ui, "Changes", detailText(ui, words, DETAIL_VALUE)));
  }

  const summary = agent.context === undefined ? undefined : contextSummaryOf(agent.context);
  const hasUsageGroup = summary !== undefined || agent.tokens !== undefined;
  /** @type {UiNode[]} */
  const group3 = [];
  if (summary !== undefined) {
    group3.push(detailRow(ui, "Context", detailText(ui, summary, DETAIL_VALUE)));
  }
  if (agent.tokens !== undefined) {
    const tokens = agent.tokens;
    group3.push(
      detailRow(ui, "Total tokens", detailText(ui, formatTokens(tokens.total), DETAIL_VALUE)),
    );
    group3.push(detailRow(ui, "Input", detailText(ui, formatTokens(tokens.input), DETAIL_VALUE)));
    group3.push(detailRow(ui, "Output", detailText(ui, formatTokens(tokens.output), DETAIL_VALUE)));
    group3.push(
      detailRow(ui, "Reasoning", detailText(ui, formatTokens(tokens.reasoning), DETAIL_VALUE)),
    );
    group3.push(
      detailRow(ui, "Cache read", detailText(ui, formatTokens(tokens.cacheRead), DETAIL_VALUE)),
    );
    group3.push(
      detailRow(ui, "Cache write", detailText(ui, formatTokens(tokens.cacheWrite), DETAIL_VALUE)),
    );
  }

  /** @type {UiNode[]} */
  const sections = [ui.col({ key: "group-1", gap: 4 }, group1)];
  if (hasModelGroup) {
    sections.push(ui.box(DETAIL_RULE, { key: "rule-2" }));
    sections.push(ui.col({ key: "group-2", gap: 4 }, group2));
  }
  if (hasUsageGroup) {
    sections.push(ui.box(DETAIL_RULE, { key: "rule-3" }));
    sections.push(ui.col({ key: "group-3", gap: 4 }, group3));
  }
  return ui.col(DETAILS, { key: "details", layout: true, enter: "fade", exit: "fade" }, sections);
}

/**
 * One agent's card. The whole card is the press target that opens its session, so nothing inside
 * it is pressable on its own except the details chevron, whose press toggles the details and
 * never opens the session.
 *
 * @param {UiLibrary} ui
 * @param {AgentView} agent
 * @param {CardAt} at
 * @returns {UiNode}
 */
function buildCard(ui, agent, at) {
  const drops = dropsAt(at.content);
  const live = agent.status === "running" || agent.status === "waiting";
  const open = () => {
    if (at.openable) at.open(agent.sessionID);
  };
  /** @type {UiFrameProps} */
  const props = {
    key: agent.sessionID,
    role: "button",
    label: openLabel(agent),
    layout: true,
    enter: "fade",
    exit: "fade",
    keys: OPEN_KEYS,
    onPress: open,
    onKey: open,
  };
  if (!at.openable) props.disabled = true;
  if (agent.current) props.selected = true;
  // Only a live card is raised. A finished one takes the frame's own fill, so the property is
  // absent rather than an explicit `undefined`, which the contract's optional shape does not take.
  if (live) props.fill = "surface-1";
  if (at.openable) {
    props.hover = "surface-2";
    props.press = "surface-3";
  }
  const sections = [
    headRow(ui, agent, at, drops),
    workRow(ui, agent, at, drops),
    metaRow(ui, agent, at, drops),
  ];
  if (at.detailsRevealed) sections.push(detailsBlock(ui, agent, at));
  return ui.frame(agent.current ? CARD_CURRENT : CARD, props, sections);
}

module.exports = { COLLAPSED_HEIGHT, buildCard, dropsAt, workOf };
