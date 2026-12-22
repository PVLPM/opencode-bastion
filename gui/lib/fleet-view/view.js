// What Agent Fleet's panel says, for the Rune half: the words a card, the header and the lane strip
// show, and the memo versions that decide when they are built again. Pure — it takes the view model
// the bundled model returns (`gui/lib/model.bundle.js`) plus the clock and the width a render was
// given, and returns strings, so a test reads exactly what a card would show without building a node.
//
// The status words are the bundle's (`status-words`), not this file's: there is no local
// `statusTip`/`statusLabel` layer here any more, and nothing reads one. A value the host does not
// have stays absent rather than becoming a zero: no usage prints no tokens, an unknown cost prints
// nothing, and a member's duration exists only while it is live or once it has an end.

const {
  COST_EXPLANATION,
  formatClock,
  formatDuration,
  formatElapsed,
  formatTokens,
  padClockHour,
  statusLabel,
} = require("../model.bundle.js");

/**
 * The bundle names its view models only through what it builds, so the types come off the builders
 * (`live.js` derives its transcript the same way).
 *
 * @typedef {typeof import("../model.bundle.js")} ModelBundle
 * @typedef {ReturnType<ModelBundle["buildFleetRead"]>} FleetView
 * @typedef {FleetView["root"]} AgentView
 * @typedef {NonNullable<AgentView["lines"]>} LineStats
 * @typedef {import("../model.bundle.js").LaneBox} Lane
 * @typedef {import("../model.bundle.js").BlockBox} LaneBlock
 * @typedef {import("../fleet/tip.js").TipRow} TipRow
 * @typedef {Readonly<{ used: number, limit: number }>} Context
 * @typedef {Readonly<{ Date: I18nService["Date"], Number: I18nService["Number"] }>} ClockI18n
 */

/** The panel's words for a family with no routed session. */
const NO_SESSION = "No session.";

/** The token figures' scope, as the header and the cards both say it. */
const TOKENS_TIP =
  "Total tokens this session has consumed, including reasoning and cache reads and writes";
const FAMILY_TOKENS_TIP = "Known family token total for loaded sessions";

/**
 * The root first, then the live children, then the finished ones: the order the panel draws, and the
 * one its header counts.
 *
 * @param {FleetView | undefined} fleet
 * @returns {AgentView[]}
 */
function members(fleet) {
  if (fleet === undefined) return [];
  return [fleet.root, ...fleet.active, ...fleet.inactive];
}

/**
 * @param {number} count
 * @returns {string}
 */
function familyCount(count) {
  return `${count} ${count === 1 ? "agent" : "agents"}`;
}

/**
 * @param {number} count
 * @returns {string}
 */
function runningCount(count) {
  return `${count} running`;
}

/**
 * @param {number} count
 * @returns {string}
 */
function waitingCount(count) {
  return `${count} ${count === 1 ? "needs" : "need"} you`;
}

/**
 * What a member needing you is called for assistive technology: the actionable words, with the
 * count of them waiting, as the header button's name says them.
 *
 * @param {number} count
 * @returns {string}
 */
function waitingLabel(count) {
  return `Go to the next agent that needs you, ${count} waiting`;
}

/**
 * What an agent is doing right now, distinct from its task: the live tool description while it
 * runs, what blocks it while it waits (its `statusDetail` verbatim), and the safe failure
 * category once it failed — never a provider's message. Finished work has no current activity.
 *
 * @param {AgentView} agent
 * @returns {string | undefined}
 */
function activityOf(agent) {
  switch (agent.status) {
    case "running":
      return agent.activity;
    case "waiting":
      return agent.statusDetail ?? agent.activity;
    case "failed":
      return agent.errorKind === undefined ? agent.statusDetail : `Failed: ${agent.errorKind}`;
    case "unknown":
      return agent.statusDetail;
    case "done":
      return undefined;
  }
}

/**
 * A live member's duration counts up to `now`; a finished one stops at its last activity, and a
 * finished member with no end has no duration at all.
 *
 * @param {AgentView} agent
 * @param {number} now
 * @returns {string | undefined}
 */
function elapsedOf(agent, now) {
  const live = agent.status === "running" || agent.status === "waiting";
  return formatElapsed(agent.startedAt, agent.endedAt, now, live);
}

/**
 * The card's accessible name: who it is, what it is called, and its status word. A missing title
 * is left out rather than invented, so a bare session reads as one.
 *
 * @param {AgentView} agent
 * @returns {string}
 */
function openLabel(agent) {
  const subject = agent.title === undefined ? agent.agent : `${agent.agent}, ${agent.title}`;
  return `Open ${subject}, ${statusLabel(agent.status)}`;
}

/**
 * The cost's tooltip, for a card and for the header alike: the bundle's one explanation of what a
 * figure that mixes the host's recorded cost with list-price estimates may claim.
 *
 * @returns {string}
 */
function moneyTip() {
  return COST_EXPLANATION;
}

/**
 * The context summary the ring and the details share: the share, then the two numbers it came
 * from. Nothing when the limit is unknown or zero; zero used is a measured 0%.
 *
 * @param {Context} context
 * @returns {string | undefined}
 */
function contextSummaryOf(context) {
  const percent = contextPercent(context);
  if (percent === undefined) return undefined;
  return `${percent}% · ${formatTokens(context.used)} of ${formatTokens(context.limit)}`;
}

/**
 * @param {Context} context
 * @returns {number | undefined} undefined when there is no limit to be a share of
 */
function contextPercent(context) {
  if (context.limit <= 0) return undefined;
  return Math.round(Math.min(100, (Math.max(0, context.used) / context.limit) * 100));
}

/**
 * The ring's tooltip: the summary under its name.
 *
 * @param {Context} context
 * @returns {string}
 */
function contextTip(context) {
  const summary = contextSummaryOf(context);
  return summary === undefined ? "" : `Context ${summary}`;
}

/**
 * The ring's accessible name: the share spelled out, then the two numbers in tokens.
 *
 * @param {Context} context
 * @returns {string}
 */
function contextLabel(context) {
  const percent = contextPercent(context);
  const share = percent === undefined ? "Context" : `Context ${percent} percent`;
  return `${share}: ${formatTokens(context.used)} of ${formatTokens(context.limit)} tokens`;
}

/**
 * The changed lines and the file count behind them, as the card's counters read in their name —
 * with the truncation said aloud, because a partial listing is not the whole diff.
 *
 * @param {LineStats} lines
 * @returns {string}
 */
function filesLabel(lines) {
  const files = `${lines.files} ${lines.files === 1 ? "file" : "files"}`;
  return `${lines.added} lines added, ${lines.removed} removed, ${files}${lines.truncated ? ", partial" : ""}`;
}

/**
 * The diff counters' tooltip: what the counts are, and — for a truncated listing — that
 * overlapping edits can appear in more than one agent.
 *
 * @param {boolean} truncated
 * @returns {string}
 */
function diffTip(truncated) {
  return truncated
    ? "Session file diff — partial: the directory listing was truncated. Overlapping edits can appear in more than one agent."
    : "Session file diff — overlapping edits can appear in more than one agent.";
}

/**
 * One instant as the interface language writes clocks (U3): the host's `I18n.Date` with the hour
 * padded the way 0.2.2's own formatter padded it, in that language's digits. A host with no
 * `I18n` falls back to the fixed 24-hour clock — the one fallback the design names, never a guess
 * at a locale.
 *
 * @param {ClockI18n | undefined} i18n
 * @param {number} ms
 * @returns {string}
 */
function clockText(i18n, ms) {
  if (!Number.isFinite(ms)) return "";
  if (i18n !== undefined && i18n.Date !== undefined && i18n.Number !== undefined) {
    const hour = new Date(ms).getHours();
    return padClockHour(
      i18n.Date(ms, "time"),
      [i18n.Number(hour % 12 || 12), i18n.Number(hour)],
      i18n.Number(0),
    );
  }
  const at = new Date(ms);
  const pad = (/** @type {number} */ value) => String(value).padStart(2, "0");
  return `${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

/**
 * The lane tip's 24-hour clock, including seconds as 0.2.2 drew it. Host digits are kept when
 * available; the bundle owns the clock and padding formatters.
 *
 * @param {ClockI18n | undefined} i18n
 * @param {number} ms
 * @returns {string}
 */
function laneClock(i18n, ms) {
  return formatClock(ms, (timestamp) => {
    const at = new Date(timestamp);
    const number = (/** @type {number} */ value) => {
      if (i18n === undefined || i18n.Number === undefined) {
        return String(value).padStart(2, "0");
      }
      const text = i18n.Number(value);
      return padClockHour(text, [text], i18n.Number(0));
    };
    return `${number(at.getHours())}:${number(at.getMinutes())}:${number(at.getSeconds())}`;
  });
}

/**
 * A lane block's tooltip: who ran it, how it ended, when it started, how long it took and the
 * prompt it answered. This is one of the two places prompt text is allowed (the other is the lane
 * label); the lanes tip itself is T5b's.
 *
 * @param {Lane} lane
 * @param {LaneBlock} block
 * @param {ClockI18n | undefined} i18n
 * @returns {readonly TipRow[]}
 */
function blockTip(lane, block, i18n) {
  return [
    {
      label: lane.root && block.text !== undefined ? "Prompt" : "Task",
      value: block.text ?? block.label ?? lane.title ?? "Not recorded",
    },
    { label: "Status", value: statusLabel(block.status) },
    { label: "Started", value: laneClock(i18n, block.start) },
    { label: "Duration", value: formatDuration(Math.max(0, block.end - block.start)) },
  ];
}

/**
 * Every field of one card, plus the second a live duration reads, the scheme its tokens resolve in,
 * and whether its details are open and have ever been opened. A finished card's version stays still
 * while a sibling's clock advances. It names each field the card's subtree reads, one at a time, as
 * a nested array the host compares exactly: the full task text is named only while the details
 * block that draws it is open, so a long prompt does not make every version carry it.
 *
 * @param {AgentView} agent
 * @param {number} now
 * @param {boolean} dark
 * @param {number} width
 * @param {boolean} detailsOpen
 * @param {boolean} detailsRevealed
 * @returns {import("../memo-version.js").MemoVersion}
 */
function memberVersion(agent, now, dark, width, detailsOpen, detailsRevealed) {
  const live = agent.status === "running" || agent.status === "waiting";
  const second = live ? Math.floor(now / 1000) : 0;
  return [
    agent.sessionID,
    agent.agent,
    agent.title,
    agent.model?.providerID,
    agent.model?.modelID,
    agent.model?.providerName,
    agent.model?.name,
    agent.effort,
    agent.status,
    agent.statusDetail,
    agent.activity,
    agent.task,
    detailsOpen ? agent.taskText : "",
    agent.startedAt,
    agent.endedAt,
    agent.tokens?.input,
    agent.tokens?.output,
    agent.tokens?.reasoning,
    agent.tokens?.cacheRead,
    agent.tokens?.cacheWrite,
    agent.tokens?.total,
    agent.cost?.usd,
    agent.cost?.estimated,
    agent.context?.used,
    agent.context?.limit,
    agent.lines?.added,
    agent.lines?.removed,
    agent.lines?.files,
    agent.lines?.truncated,
    agent.errorKind,
    agent.current,
    second,
    dark,
    width,
    detailsOpen,
    detailsRevealed,
  ];
}

module.exports = {
  FAMILY_TOKENS_TIP,
  NO_SESSION,
  TOKENS_TIP,
  activityOf,
  blockTip,
  clockText,
  contextLabel,
  contextPercent,
  contextSummaryOf,
  contextTip,
  diffTip,
  elapsedOf,
  familyCount,
  filesLabel,
  memberVersion,
  members,
  moneyTip,
  openLabel,
  runningCount,
  waitingCount,
  waitingLabel,
};
