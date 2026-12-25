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
const { radarOps } = require("./radar.js");
const { rollingText } = require("./rolling.js");

/** This plugin's id: the namespace its own icon names resolve under. */
const PLUGIN_ID = "opencode-bastion";

/**
 * One of this plugin's own icons, named explicitly. A bare name resolves against the window's
 * icon set, which a virtual list's lazily built row does not carry; the contract's
 * `<plugin>:<name>` form (IconName) always does. The app's own icons keep their bare names.
 *
 * @param {string} name
 * @returns {string}
 */
function ownIcon(name) {
  return `${PLUGIN_ID}:${name}`;
}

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
 *   detailsProgress: number,
 *   detailsRotate: number,
 *   markPhase: number,
 *   markInk: string,
 *   toggleDetails: (sessionID: string) => void,
 *   ticker?: import("./content-motion.js").TickerView | undefined,
 *   reels?: Readonly<{
 *     tokens: ReadonlyMap<number, import("./content-motion.js").Reel>,
 *     cost: ReadonlyMap<number, import("./content-motion.js").Reel>,
 *   }> | undefined,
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
  w: "full",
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
const ROW_WORK = Object.freeze({ gap: 5, align: "center", h: 18 });
const ROW_META = Object.freeze({ gap: 10, align: "center", h: 20 });
const MODEL_GROUP = Object.freeze({ gap: 4, align: "center" });
const METRICS_GROUP = Object.freeze({ gap: 8, align: "center" });
/** One frame border side. */
const FRAME_BORDER = 1;
/**
 * A collapsed card's height: its vertical padding, its three fixed rows, the two gaps between them
 * and both frame borders. The card-wire geometry reads this instead of a second literal.
 */
const COLLAPSED_HEIGHT =
  CARD.pt + CARD.pb + ROW_HEAD.h + ROW_WORK.h + ROW_META.h + CARD.gap * 2 + FRAME_BORDER * 2;
const TITLE = Object.freeze({
  size: 13,
  weight: 530,
  color: "text-chrome",
  noWrap: true,
  truncate: true,
});
const DURATION = Object.freeze({ size: 12, color: "text-muted", tabular: true });
const TASK = Object.freeze({ size: 12, color: "text-muted", noWrap: true, truncate: true });
const SEPARATOR = Object.freeze({ size: 12, color: "text-muted" });
const ACTIVITY = Object.freeze({
  size: 12,
  color: "text-muted",
  noWrap: true,
  truncate: true,
  grow: 1,
});
const ACTIVITY_WAITING = Object.freeze({ ...ACTIVITY, color: "status-warning" });
const ACTIVITY_FAILED = Object.freeze({ ...ACTIVITY, color: "status-danger" });
const TICKER = Object.freeze({ h: 18, clip: true, grow: 1 });
const TICKER_LINE = Object.freeze({ direction: "row", align: "center", w: "full", h: 18 });
/** The leaving line lies over the entering one, as 0.2.2's absolutely positioned `__prev` did. */
const TICKER_OVER = Object.freeze({ left: 0, top: 0, right: 0 });
const MODEL = Object.freeze({ size: 12, color: "text-chrome", noWrap: true, truncate: true });
const EFFORT = Object.freeze({ size: 12, color: "text-muted", noWrap: true });
const ADDED = Object.freeze({ size: 12, color: "status-success", tabular: true });
const REMOVED = Object.freeze({ size: 12, color: "status-danger", tabular: true });
const FILES = Object.freeze({ gap: 4, align: "center" });
const MARK = Object.freeze({ w: 16, h: 16, center: true, mr: 3 });
const DOT = Object.freeze({ w: 7, h: 7, radius: 4 });
const RING_BOOK = Object.freeze({ w: 7, h: 7, radius: 4, border: "icon-weak", borderWidth: 1.5 });
const NO_REELS = Object.freeze(new Map());
const RADAR_VIEW = Object.freeze([16, 16]);
const DETAILS = Object.freeze({
  direction: "col",
  w: "full",
  gap: 2,
  pt: 6,
  mt: 4,
  mr: 2,
  mb: 2,
  border: "border-weak",
  borderSides: [1, 0, 0, 0],
});
const DETAIL_ROW = Object.freeze({ gap: 8, align: "start" });
const DETAIL_LABEL = Object.freeze({ size: 12, color: "text-muted", w: 72 });
const DETAIL_VALUE = Object.freeze({ size: 12, color: "text-chrome", grow: 1, wrap: true });
const DETAIL_VALUE_WAITING = Object.freeze({ ...DETAIL_VALUE, color: "status-warning" });
const DETAIL_VALUE_FAILED = Object.freeze({ ...DETAIL_VALUE, color: "status-danger" });
const DETAIL_RULE = Object.freeze({ h: 1, fill: "border-weak", mt: 6, mb: 4 });
const DETAIL_GROUP_GAP = 2;
/** One 12pt text line: the host's 15pt line height, read from the live card's 13-row details. */
const DETAIL_LINE = 15;
/** A rule's room: its 1pt line and the margins around it. */
const DETAIL_RULE_HEIGHT = DETAIL_RULE.h + DETAIL_RULE.mt + DETAIL_RULE.mb;
/** The details frame's own vertical room before its first row: top padding, top margin, bottom
 * margin and the top border. The frame loop keeps the margins, so this is the open-state value. */
const DETAILS_CHROME = DETAILS.pt + DETAILS.mt + DETAILS.mb + FRAME_BORDER;
/** A detail row's value column: the card's padding and borders, the details right margin, the
 * 72pt label column and the row's 8pt gap. */
const DETAIL_VALUE_INSET = 16 + DETAILS.mr + DETAIL_LABEL.w + DETAIL_ROW.gap;
/** One line of slack in the height estimate. Over-estimating only lets the open reach its full
 * height before the eased tail ends; under-estimating would leave content clipped at the end. */
const DETAIL_SLACK = DETAIL_LINE;
const OPEN_KEYS = ["Enter"];
const TOGGLE_KEYS = ["Enter", "Space"];
const SETTLE = Object.freeze({});

/**
 * The status mark: the plugin's own marks, never a word pill. Running is the Soft Radar drawn
 * as one 14pt canvas of 25 dots whose opacities come from its wall-clock phase (1.8s per turn,
 * still on the first frame under reduced motion); waiting and failed are 7pt dots, done a quiet
 * check, and unknown a hollow ring. The glyph is keyed by the status it draws, so a change
 * settles in place instead of rebuilding the card.
 *
 * @param {UiLibrary} ui
 * @param {AgentView} agent
 * @param {CardAt} at
 * @returns {UiNode}
 */
function statusMark(ui, agent, at) {
  const tip = statusTip(agent);
  let glyph;
  if (agent.status === "running") {
    /** @type {UiCanvasProps} */
    const drawing = {
      key: "running",
      viewBox: [...RADAR_VIEW],
      w: 14,
      h: 14,
    };
    // Assigned after the literal: the anti-slop rule bans "shape" in symbol names, and the
    // contract's own property name is the only one the host reads.
    drawing.shapes = radarOps(at.markPhase, at.markInk);
    glyph = ui.canvas(drawing);
  } else if (agent.status === "waiting") {
    glyph = ui.box(DOT, { key: "waiting", fill: "status-warning" });
  } else if (agent.status === "failed") {
    glyph = ui.box(DOT, { key: "failed", fill: "status-danger" });
  } else if (agent.status === "done") {
    glyph = ui.icon(ownIcon("check-small"), { size: 14, color: "icon-weak" }, { key: "done" });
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
  children.push(statusMark(ui, agent, at));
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
 * The activity words in their clipped 18pt window. While a new activity settles, the old line
 * leaves upward over it as the new one rises from below.
 *
 * @param {UiLibrary} ui
 * @param {AgentView} agent
 * @param {string | undefined} activity
 * @param {CardAt["ticker"]} slide
 * @returns {UiNode | undefined} undefined when there are no words to show
 */
function tickerBox(ui, agent, activity, slide) {
  /** @type {UiTextProps} */
  let style = ACTIVITY;
  if (agent.status === "waiting") style = ACTIVITY_WAITING;
  if (agent.status === "failed") style = ACTIVITY_FAILED;
  const lines = [];
  if (slide?.leaving !== undefined) {
    const props = {
      key: "leaving",
      role: /** @type {const} */ ("none"),
      pin: TICKER_OVER,
      offset: { x: 0, y: slide.outY },
      opacity: slide.outOpacity,
    };
    lines.push(ui.frame(TICKER_LINE, props, [ui.text(slide.leaving, style, { key: "line" })]));
  }
  if (activity !== undefined) {
    const props = {
      key: "current",
      offset: { x: 0, y: slide?.inY ?? 0 },
      opacity: slide?.inOpacity ?? 1,
    };
    lines.push(ui.frame(TICKER_LINE, props, [ui.text(activity, style, { key: "line" })]));
  }
  return lines.length === 0 ? undefined : ui.box(TICKER, { key: "ticker" }, lines);
}

/**
 * Row two: the last prompt line (at most half the row), the activity ticker, and the changed-file
 * counts. The card never changes height.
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
  const ticker = tickerBox(ui, agent, work.activity, at.ticker);
  if (ticker !== undefined) children.push(ticker);
  const lines = agent.lines;
  if (lines !== undefined && (lines.added > 0 || lines.removed > 0) && drops.diff) {
    // 0.2.2 puts the diff at the row's trailing edge; without a ticker to grow there, a spacer
    // takes that space instead.
    if (ticker === undefined) children.push(ui.spacer({ key: "gap" }));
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
    /** @type {UiNode[]} */
    const modelChildren = [];
    const mark = providerMark(model.providerID);
    if (mark !== undefined) {
      modelChildren.push(
        ui.icon(ownIcon(mark), { size: 14, color: "icon-weak" }, { key: "provider-mark" }),
      );
    }
    modelChildren.push(
      ui.text(model.name, MODEL, { key: "model", maxW: Math.max(24, Math.floor(at.content / 2)) }),
    );
    if (agent.effort !== undefined) {
      const effortProps = drops.effortShrunk
        ? { key: "effort", maxW: 21, truncate: true }
        : { key: "effort" };
      modelChildren.push(ui.text(capitalize(agent.effort), EFFORT, effortProps));
    }
    children.push(ui.row(MODEL_GROUP, { key: "model-group" }, modelChildren));
  }
  children.push(ui.spacer({ key: "gap" }));
  /** @type {UiNode[]} */
  const metrics = [];
  if (agent.tokens !== undefined) {
    metrics.push(
      rollingText(ui, {
        key: "tokens",
        text: formatTokenMetric(agent.tokens.total),
        reels: at.reels?.tokens ?? NO_REELS,
        color: "text-muted",
        help: TOKENS_TIP,
      }),
    );
  }
  if (agent.cost !== undefined && drops.cost) {
    metrics.push(
      rollingText(ui, {
        key: "cost",
        text: formatMoney(agent.cost),
        reels: at.reels?.cost ?? NO_REELS,
        color: "text-muted",
        help: moneyTip(),
      }),
    );
  }
  const context = agent.context;
  const percent = context === undefined || context.limit <= 0 ? undefined : contextPercent(context);
  if (context !== undefined && percent !== undefined && percent > 0 && drops.ring) {
    metrics.push(
      ui.progressCircle({
        key: "context",
        percentage: percent,
        appearance: "compact",
        size: 14,
        strokeWidth: 2,
        track: "border-strong",
        progress: percent >= 85 ? "status-warning" : "icon-weak",
        label: contextLabel(context),
        help: contextTip(context),
      }),
    );
  }
  const who = agent.title === undefined ? agent.agent : `${agent.agent}, ${agent.title}`;
  const toggle = () => {
    at.toggleDetails(agent.sessionID);
  };
  metrics.push(
    // 0.2.2's 24x24 disclosure: a plain hover fill, never the host icon button's pressed square
    // (`active = pressed || expanded` paints `surface-pressed`). A frame has no expanded state,
    // so the Show/Hide label carries it; the chevron rotates 180 degrees on open.
    ui.frame(
      {
        key: "details-toggle",
        role: "button",
        label: `${at.detailsOpen ? "Hide" : "Show"} details for ${who}`,
        w: 24,
        h: 24,
        ml: -2,
        radius: 5,
        center: true,
        focusable: true,
        cursor: "pointer",
        hover: "surface-hover",
        hoverTransition: 0.12,
        keys: TOGGLE_KEYS,
        onKey: toggle,
        onPress: toggle,
      },
      [
        ui.box(
          {
            key: "details-rotate",
            w: 14,
            h: 14,
            center: true,
            rotate: at.detailsRotate,
          },
          [ui.icon("chevron-down", { size: 14, color: "icon-weak" }, { key: "chevron" })],
        ),
      ],
    ),
  );
  children.push(ui.row(METRICS_GROUP, { key: "metrics" }, metrics));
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
 * changed, and the token counts. While the frame loop's progress runs it is clipped to a share of
 * its estimated height and fades with it; once opened, the mount stays at zero height with nothing
 * inside, so a closed card measures as collapsed.
 *
 * @param {UiLibrary} ui
 * @param {AgentView} agent
 * @param {CardAt} at
 * @returns {UiNode}
 */
function detailsBlock(ui, agent, at) {
  const progress = at.detailsProgress;
  // A closed mount that has never opened, or whose collapse has finished: no content and the
  // card's 1 pt gap taken back, so the card measures as collapsed.
  if (progress <= 0) {
    return ui.frame({ key: "details", h: 0, mt: -1, clip: true }, []);
  }
  const { sections, estimate } = detailsSections(ui, agent, at);
  /** @type {UiFrameProps} */
  const props = {
    ...DETAILS,
    key: "details",
    // The frame's own spacing opens with it: -1 + 5p joins the closed mount's -1pt to the open
    // block's 4pt margin, and the 2pt bottom margin follows the same progress.
    mt: -1 + 5 * progress,
    mb: 2 * progress,
    clip: true,
  };
  if (progress < 1) {
    // The virtual list measures its rows and the host snaps that vertical height, so the frame
    // loop carries it: a cap on the natural content height, never a fixed height. Over-estimating
    // lets the content reach its real height before the eased tail ends; at rest the cap is gone
    // and the frame measures its content.
    props.maxH = progress * (estimate + DETAIL_SLACK);
  }
  return ui.frame(props, [
    ui.frame(
      { key: "details-body", direction: "col", w: "full", gap: 2, opacity: progress },
      sections,
    ),
  ]);
}

/**
 * How many 12pt lines a wrapped value takes at `width`, estimated without font metrics: wide
 * glyphs take a full em, spaces a third, anything else a generous 8pt. Counting a line too many
 * only lets the open finish early; counting one too few would clip content, so the table errs
 * wide and the estimate carries one line of slack.
 *
 * @param {string} words
 * @param {number} width
 * @returns {number}
 */
function valueLines(words, width) {
  let lines = 0;
  for (const paragraph of words.split("\n")) {
    let used = 0;
    for (const char of paragraph) {
      const code = char.codePointAt(0) ?? 0;
      used += code >= 0x2e80 ? 12.5 : char === " " ? 3.6 : 8;
    }
    lines += Math.max(1, Math.ceil(used / width));
  }
  return lines;
}

/**
 * The lines inside a details block, with the height they take once open: 15pt a line, 2pt gaps,
 * the rules' room and the frame's own chrome. The value column's width sets how many lines a
 * wrapped value is counted as.
 *
 * @param {UiLibrary} ui
 * @param {AgentView} agent
 * @param {CardAt} at
 * @returns {Readonly<{ sections: UiNode[], estimate: number }>}
 */
function detailsSections(ui, agent, at) {
  const valueWidth = Math.max(1, at.content - DETAIL_VALUE_INSET);
  let extraLines = 0;
  /**
   * Counts the lines a value wraps to and returns the words unchanged.
   *
   * @param {string} words
   * @returns {string}
   */
  const count = (words) => {
    extraLines += valueLines(words, valueWidth) - 1;
    return words;
  };
  const activity = activityOf(agent);
  const group1 = [detailRow(ui, "Agent", detailText(ui, count(agent.agent), DETAIL_VALUE))];
  if (agent.title !== undefined) {
    group1.push(detailRow(ui, "Session", detailText(ui, count(agent.title), DETAIL_VALUE)));
  }
  const taskText = agent.taskText === undefined ? undefined : agent.taskText.trim();
  if (taskText !== undefined && taskText !== "") {
    group1.push(detailRow(ui, "Task", detailText(ui, count(taskText), DETAIL_VALUE)));
  }
  if (activity !== undefined) {
    /** @type {UiTextProps} */
    let style = DETAIL_VALUE;
    if (agent.status === "waiting") style = DETAIL_VALUE_WAITING;
    if (agent.status === "failed") style = DETAIL_VALUE_FAILED;
    group1.push(detailRow(ui, "Now", detailText(ui, count(activity), style)));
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
    if (mark !== undefined)
      providerChildren.push(
        ui.icon(ownIcon(mark), { size: 14, color: "icon-weak" }, { key: "mark" }),
      );
    providerChildren.push(ui.text(count(agent.model.providerName), DETAIL_VALUE, { key: "name" }));
    group2.push(
      detailRow(ui, "Provider", ui.row(DETAIL_ROW, { key: "provider", gap: 4 }, providerChildren)),
    );
    const modelWords =
      agent.effort === undefined
        ? agent.model.name
        : `${agent.model.name} ${capitalize(agent.effort)}`;
    group2.push(detailRow(ui, "Model", detailText(ui, count(modelWords), DETAIL_VALUE)));
    const route = `${agent.model.providerID}/${agent.model.modelID}`;
    group2.push(detailRow(ui, "Model ID", detailText(ui, count(route), DETAIL_VALUE)));
  }
  if (agent.cost !== undefined) {
    const words = `${formatMoney(agent.cost)}${agent.cost.estimated ? " · API-price equivalent" : ""}`;
    group2.push(detailRow(ui, "Cost", detailText(ui, count(words), DETAIL_VALUE)));
  }
  if (agent.startedAt !== undefined) {
    const elapsed = elapsedOf(agent, at.now);
    const words = `${clockText(at.i18n, agent.startedAt)}${agent.endedAt === undefined ? "" : ` – ${clockText(at.i18n, agent.endedAt)}`}${elapsed === undefined ? "" : ` · ${elapsed}`}`;
    group2.push(detailRow(ui, "Time", detailText(ui, count(words), DETAIL_VALUE)));
  }
  if (detailsChanges !== undefined) {
    const words = `+${detailsChanges.added} −${detailsChanges.removed} • ${detailsChanges.files} ${detailsChanges.files === 1 ? "file" : "files"}${detailsChanges.truncated ? " · partial" : ""}`;
    group2.push(detailRow(ui, "Changes", detailText(ui, count(words), DETAIL_VALUE)));
  }

  const summary = agent.context === undefined ? undefined : contextSummaryOf(agent.context);
  const hasUsageGroup = summary !== undefined || agent.tokens !== undefined;
  /** @type {UiNode[]} */
  const group3 = [];
  if (summary !== undefined) {
    group3.push(detailRow(ui, "Context", detailText(ui, count(summary), DETAIL_VALUE)));
  }
  if (agent.tokens !== undefined) {
    const tokens = agent.tokens;
    group3.push(
      detailRow(
        ui,
        "Total tokens",
        detailText(ui, count(formatTokens(tokens.total)), DETAIL_VALUE),
      ),
    );
    group3.push(
      detailRow(ui, "Input", detailText(ui, count(formatTokens(tokens.input)), DETAIL_VALUE)),
    );
    group3.push(
      detailRow(ui, "Output", detailText(ui, count(formatTokens(tokens.output)), DETAIL_VALUE)),
    );
    group3.push(
      detailRow(
        ui,
        "Reasoning",
        detailText(ui, count(formatTokens(tokens.reasoning)), DETAIL_VALUE),
      ),
    );
    group3.push(
      detailRow(
        ui,
        "Cache read",
        detailText(ui, count(formatTokens(tokens.cacheRead)), DETAIL_VALUE),
      ),
    );
    group3.push(
      detailRow(
        ui,
        "Cache write",
        detailText(ui, count(formatTokens(tokens.cacheWrite)), DETAIL_VALUE),
      ),
    );
  }

  /** @type {UiNode[]} */
  const sections = [ui.col({ key: "group-1", w: "full", gap: 2 }, group1)];
  if (hasModelGroup) {
    sections.push(ui.box(DETAIL_RULE, { key: "rule-2" }));
    sections.push(ui.col({ key: "group-2", w: "full", gap: 2 }, group2));
  }
  if (hasUsageGroup) {
    sections.push(ui.box(DETAIL_RULE, { key: "rule-3" }));
    sections.push(ui.col({ key: "group-3", w: "full", gap: 2 }, group3));
  }
  const rows = group1.length + group2.length + group3.length;
  const groups = 1 + (hasModelGroup ? 1 : 0) + (hasUsageGroup ? 1 : 0);
  // The body stacks the groups with one rule between each pair, and every row and body child
  // adds a 2pt gap. Checked against the live card: 13 one-line rows in three groups is 258pt.
  const gaps = (2 * groups - 2 + (rows - groups)) * DETAIL_GROUP_GAP;
  const estimate =
    DETAILS_CHROME + (rows + extraLines) * DETAIL_LINE + (groups - 1) * DETAIL_RULE_HEIGHT + gaps;
  return { sections, estimate };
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
    exit: "fade",
    keys: OPEN_KEYS,
    onPress: open,
    onKey: open,
  };
  if (!at.openable) props.disabled = true;
  if (agent.current) props.selected = true;
  // 0.2.2's CSS: a live card sits on layer 01 in dark and on the base in light; a finished card
  // recedes to the sunken surface, half of layer 01 over the base in dark and layer 01 in light.
  // The contract has no color-mix, so the dark half-step is a faint white over whatever base the
  // host's theme has.
  if (live) props.fill = at.dark ? "surface-1" : "bg-base";
  else props.fill = at.dark ? "#ffffff08" : "surface-1";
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
