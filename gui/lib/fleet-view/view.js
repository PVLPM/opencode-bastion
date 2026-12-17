// What Agent Fleet's panel says, for the Rune half: the words a card, the header and the lane strip
// show, and the memo versions that decide when they are built again. Pure — it
// takes the view model `lib/fleet/model.js` returns plus the clock and the width a render was given,
// and returns strings, so a test reads exactly what a card would show without building a node.
//
// Two rules run through it. A value the host does not have stays absent rather than becoming a zero:
// no usage prints no tokens, an unknown cost prints nothing, and a member's duration exists only
// while it is live or once it has an end. And the token numbers say their scope, because a session's
// usage is the last step's counts, not a running total (the model's `usageScope`).

const {
  formatClock,
  formatDuration,
  formatElapsed,
  formatMoney,
  formatTokenMetric,
  formatTokens,
} = require("../fleet/format");
const { statusLabel } = require("../fleet/model");

/**
 * @typedef {import("../fleet/model.js").AgentStatus} AgentStatus
 * @typedef {import("../fleet/model.js").FleetView} FleetView
 * @typedef {import("../fleet/model.js").Member} Member
 * @typedef {import("../fleet/model.js").Money} Money
 * @typedef {import("../fleet/model.js").TokenStats} TokenStats
 * @typedef {import("../fleet/model.js").ChangedFiles} ChangedFiles
 * @typedef {import("../fleet/model.js").Lane} Lane
 * @typedef {import("../fleet/geometry.js").BlockBox} BlockBox
 * @typedef {Readonly<{ used: number, limit: number }>} Context
 */

/** The panel's words for a family with no routed session. */
const NO_SESSION = "No session.";

/**
 * The root first, then the live children, then the finished ones: the order the panel draws, and the
 * one its header counts.
 *
 * @param {FleetView | undefined} fleet
 * @returns {Member[]}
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
 * The status mark's accessible name and tooltip: the safe category only, never a provider's message.
 *
 * @param {Member} member
 * @returns {string}
 */
function statusTip(member) {
  if (member.status === "waiting") {
    return member.statusDetail === undefined ? "Needs you" : `Needs you: ${member.statusDetail}`;
  }
  if (member.status === "failed") {
    return member.errorKind === undefined ? "Failed" : `Failed: ${member.errorKind}`;
  }
  return statusLabel(member.status);
}

/**
 * Row two's activity. A running agent always has one ("Starting…" before its first turn); a waiting
 * one says why; a failed one shows its safe category, which is the one thing it is doing.
 *
 * @param {Member} member
 * @returns {string | undefined}
 */
function activityOf(member) {
  if (member.activityLine !== undefined) return member.activityLine;
  if (member.status === "failed") return statusTip(member);
  return undefined;
}

/**
 * A live member's duration counts up to `now`; a finished one stops at its last activity, and a
 * finished member with no end has no duration at all.
 *
 * @param {Member} member
 * @param {number} now
 * @returns {string | undefined}
 */
function elapsedOf(member, now) {
  const live = member.status === "running" || member.status === "waiting";
  return formatElapsed(member.startedAt, member.endedAt, now, live);
}

/**
 * The card's accessible name. A missing agent name or title is left out rather than invented, so a
 * bare session reads as one.
 *
 * @param {Member} member
 * @returns {string}
 */
function openLabel(member) {
  const parts = [];
  if (member.agentName !== undefined) parts.push(member.agentName);
  if (member.title !== undefined) parts.push(member.title);
  return `Open ${parts.length === 0 ? "session" : parts.join(", ")}, ${member.statusLabel}`;
}

/**
 * @param {number} total
 * @returns {string}
 */
function tokensTip(total) {
  return `Last step: ${formatTokenMetric(total)}. Not a session total.`;
}

/**
 * @param {number} total
 * @returns {string}
 */
function familyTokensTip(total) {
  return `Known family total for its last step: ${formatTokenMetric(total)}. Not a session total.`;
}

/**
 * @param {Money} money
 * @returns {string}
 */
function moneyTip(money) {
  return money.estimated
    ? `Estimated at list price from the last step: ${formatMoney(money)}`
    : `Reported for the session and its subagents: ${formatMoney(money)}`;
}

/**
 * @param {Context} context
 * @returns {number}
 */
function contextPercent(context) {
  return Math.round(Math.min(100, (Math.max(0, context.used) / context.limit) * 100));
}

/**
 * The context ring's name: the share, then the two numbers it came from.
 *
 * @param {Context} context
 * @returns {string}
 */
function contextTip(context) {
  const used = formatTokens(context.used);
  return `Context ${contextPercent(context)}%: ${used} of ${formatTokens(context.limit)} tokens, from the last step`;
}

/**
 * The line counts and the file count behind them, as the card's row-two counters read.
 *
 * @param {ChangedFiles} changed
 * @returns {string}
 */
function filesTip(changed) {
  const files = changed.files.length;
  const counted = `${files} ${files === 1 ? "file" : "files"} changed`;
  return `${counted}: ${changed.added} lines added, ${changed.removed} removed`;
}

/**
 * A lane block's tooltip: who ran it, how it ended, when it started, how long it took and the prompt
 * it answered. This is one of the two places prompt text is allowed (the other is the lane label).
 *
 * @param {Lane} lane
 * @param {BlockBox} block
 * @returns {string}
 */
function blockTip(lane, block) {
  const parts = [];
  if (lane.agent !== undefined) parts.push(lane.agent);
  parts.push(statusLabel(block.status), formatClock(block.start));
  parts.push(
    block.end === undefined
      ? "no end recorded"
      : formatDuration(Math.max(0, block.end - block.start)),
  );
  const text = block.text ?? lane.title;
  if (text !== undefined && text !== "") parts.push(text);
  return parts.join(" · ");
}

/**
 * @param {boolean} dark
 * @returns {string}
 */
function scheme(dark) {
  return dark ? "dark" : "light";
}

/**
 * Every field of one card, plus the second its duration reads and the scheme its tokens resolve in.
 * A card draws nothing the model does not carry, so serializing the member covers exactly what its
 * subtree reads.
 *
 * @param {Member} member
 * @param {number} now
 * @param {boolean} dark
 * @param {number} width
 * @returns {string}
 */
function memberVersion(member, now, dark, width) {
  return `${JSON.stringify(member)}:${Math.floor(now / 1000)}:${scheme(dark)}:${width}`;
}

/**
 * @param {Money | undefined} money
 * @returns {string}
 */
function moneyKey(money) {
  return money === undefined ? "none" : `${money.usd}/${money.estimated}`;
}

/**
 * What the header draws: the counts, the family totals and the width its narrow form depends on.
 *
 * @param {FleetView | undefined} fleet
 * @param {boolean} dark
 * @param {number} width
 * @returns {string}
 */
function headVersion(fleet, dark, width) {
  if (fleet === undefined) return `none:${scheme(dark)}:${width}`;
  const all = members(fleet);
  let running = 0;
  let waiting = 0;
  for (const member of all) {
    if (member.status === "running") running += 1;
    if (member.status === "waiting") waiting += 1;
  }
  const tokens = fleet.latestStepTokens === undefined ? "none" : fleet.latestStepTokens;
  return `${all.length}:${running}:${waiting}:${tokens}:${moneyKey(fleet.totalCost)}:${scheme(dark)}:${width}`;
}

/**
 * What the lane strip draws: the blocks and their labels, the second the now line sits at, and the
 * width the track is measured for.
 *
 * @param {FleetView | undefined} fleet
 * @param {number} now
 * @param {boolean} dark
 * @param {number} width
 * @returns {string}
 */
function lanesVersion(fleet, now, dark, width) {
  if (fleet === undefined) return `none:${scheme(dark)}:${width}`;
  return `${JSON.stringify(fleet.lanes)}:${Math.floor(now / 1000)}:${scheme(dark)}:${width}`;
}

module.exports = {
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
  memberVersion,
  members,
  moneyTip,
  openLabel,
  runningCount,
  statusTip,
  tokensTip,
  waitingCount,
};
