// The composer pill's one line, ported from the frozen GUI's `src/modules/agent-fleet/gui/pill.ts`.
// Nothing shows until the orchestrator delegates, and the most actionable state wins: waiting, then
// failure, then running. The icons and tones are the host's own names, which is why they are strings
// here: the renderer passes them straight to `ctx.AddComposerPill`.

/**
 * @typedef {"circle-exclamation" | "circle-x" | "sessions-stack" | "check-small"} PillIcon
 * @typedef {"warning" | "danger" | "success"} PillTone
 * @typedef {Readonly<{ label: string, icon: PillIcon, tone?: PillTone }>} PillView
 * @typedef {import("./model.js").Member} Member
 * @typedef {import("./model.js").FleetView} FleetView
 */

/**
 * @param {readonly Member[]} agents
 * @param {import("./model.js").AgentStatus} status
 * @returns {number}
 */
function countStatus(agents, status) {
  let count = 0;
  for (const agent of agents) if (agent.status === status) count += 1;
  return count;
}

/**
 * @param {number} total
 * @returns {string}
 */
function head(total) {
  return `${total} ${total === 1 ? "agent" : "agents"}`;
}

/**
 * @param {FleetView | undefined} fleet
 * @returns {PillView | undefined}
 */
function pillView(fleet) {
  if (fleet === undefined) return undefined;
  const subagents = fleet.active.length + fleet.inactive.length;
  if (subagents === 0) return undefined;

  const members = [fleet.root, ...fleet.active, ...fleet.inactive];
  const total = members.length;
  const waiting = countStatus(members, "waiting");
  if (waiting > 0) {
    return {
      label: `${head(total)} · ${waiting} ${waiting === 1 ? "needs" : "need"} you`,
      icon: "circle-exclamation",
      tone: "warning",
    };
  }

  const failed = countStatus(members, "failed");
  if (failed > 0)
    return { label: `${head(total)} · ${failed} failed`, icon: "circle-x", tone: "danger" };

  const running = countStatus(members, "running");
  if (running > 0) return { label: `${head(total)} · ${running} running`, icon: "sessions-stack" };

  if (countStatus(members, "unknown") > 0) {
    return { label: head(total), icon: "sessions-stack" };
  }
  return { label: head(total), icon: "check-small", tone: "success" };
}

module.exports = { pillView };
