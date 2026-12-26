// The composer pill contribution: the capsule above the routed session's composer that says how
// its family is doing and opens the fleet panel. Its line is the bundle's `pillView`; its fleet is
// built from records alone — `Sessions.List()` for membership, busy and detailed status, plus the
// family list's `outcome`/`time` — never a message page, and never gated on the panel being open.
// The one thing records do not carry, a running background job, comes from the data adapter.
//
// `show` is synchronous and side-effect free: the family list is a `Server.Resource` ticket keyed
// by a signal this half fires on `Sessions.Changed`, so what it reads is the host's cached answer,
// not a request it starts. A member whose outcome has not landed reads unknown rather than a
// false success, and a child the app's store has not seen yet does not count — exactly as 0.2.2
// read the same store.

const { deriveStatus, liveStatus, pillView } = require("../model.bundle.js");
const { createRecovery } = require("../recover.js");

/**
 * @typedef {NonNullable<Parameters<typeof pillView>[0]>} FleetView
 * @typedef {FleetView["root"]} AgentView
 * @typedef {AgentView["status"]} AgentStatus
 *
 * One session as the window's store holds it, trimmed to what the pill reads.
 * @typedef {Readonly<{
 *   id: string,
 *   parentId?: string | undefined,
 *   title?: string | undefined,
 *   agent?: string | undefined,
 *   busy: boolean,
 *   status?: string | undefined,
 *   created?: number | undefined,
 *   updated?: number | undefined,
 *   lastErrorStatus?: number | undefined,
 * }>} SessionRecord
 *
 * One family-list answer's item, trimmed to its outcome and its idle time.
 * @typedef {Readonly<{
 *   id: string,
 *   outcome: "succeeded" | "failed" | "interrupted" | undefined,
 *   time: Readonly<{ idle: number | undefined }>,
 * }>} OutcomeRecord
 *
 * @typedef {Readonly<{ enabled: () => boolean, panelId: string,
 *   root: () => string | null, background: () => ReadonlyMap<string, string>,
 *   jobsChanged: Readonly<{ Version: () => number }>,
 *   requests: (sessionID: string) => number,
 *   requestsChanged: Readonly<{ Version: () => number }> }>} PillOptions
 */

/**
 * @param {string} value
 * @returns {string}
 */
function capitalize(value) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/**
 * One member's status from the record evidence the pill already holds. A current session error is
 * represented as terminal evidence at its last update so the shared model, not a second precedence
 * list, decides it against the family record's outcome timestamp.
 *
 * @param {SessionRecord} session
 * @param {"succeeded" | "failed" | "interrupted" | undefined} outcome
 * @param {number | undefined} [idleAt]
 * @param {boolean} [connected]
 * @returns {AgentStatus}
 */
function statusOf(session, outcome, idleAt, connected = true) {
  const base = {
    running: session.status === "busy" || session.busy === true,
    permissions: session.status === "waiting-permission" ? 1 : 0,
    forms: session.status === "waiting-question" ? 1 : 0,
    info: { outcome, time: { idle: idleAt } },
  };
  if (session.status === "error") {
    // A current record error postdates every cached outcome: without an update time there is no
    // clock sample at all, so it sorts after any outcome rather than behind the session's birth.
    const at = session.updated ?? Number.MAX_SAFE_INTEGER;
    /** @type {{ type: string, message: string, status?: number }} */
    const error = { type: "Error", message: "" };
    if (session.lastErrorStatus !== undefined) error.status = session.lastErrorStatus;
    return liveStatus(
      deriveStatus({ ...base, messages: [], currentError: { at, error } }).status,
      connected,
    );
  }
  return liveStatus(deriveStatus({ ...base, messages: [] }).status, connected);
}

/**
 * One member as the bundle's pill reads it: the status, and nothing the pill's line does not use.
 *
 * @param {SessionRecord} session
 * @param {"succeeded" | "failed" | "interrupted" | undefined} outcome
 * @param {number | undefined} idleAt
 * @param {string} currentID
 * @param {boolean} connected
 * @param {boolean} background whether a background job of this member is still running
 * @returns {AgentView}
 */
function memberView(session, outcome, idleAt, currentID, connected, background) {
  const own = statusOf(session, outcome, idleAt, connected);
  // A running job keeps a member running; one that waits for the user still says so.
  const working = background && connected && own !== "waiting";
  return {
    sessionID: session.id,
    agent: capitalize(session.agent ?? "agent"),
    title: session.title,
    model: undefined,
    effort: undefined,
    status: working ? "running" : own,
    // The pill counts statuses and draws no clock, so it never asks which kind of running.
    background: false,
    statusDetail: undefined,
    activity: undefined,
    task: undefined,
    taskText: undefined,
    startedAt: session.created,
    endedAt: idleAt,
    tokens: undefined,
    cost: undefined,
    context: undefined,
    lines: undefined,
    errorKind: undefined,
    current: session.id === currentID,
  };
}

/**
 * Registers the pill. The contribution is inert while the module is off or the window is narrow,
 * and it shows only above the routed session's own composer. A press opens the fleet panel for
 * the session the pill sits above.
 *
 * @param {WindowContext} ctx
 * @param {PillOptions} options
 * @returns {Contribution}
 */
function attachPill(ctx, options) {
  const Sessions = ctx.GetService("Sessions");
  const Server = ctx.GetService("Server");
  const Layout = ctx.GetService("Layout");
  const Console = ctx.GetService("Console");
  // The family list's version: a script signal fired by the sessions this window holds, so the
  // resource ticket moves exactly when a member's record does.
  const familyVersion = ctx.CreateSignal();
  // The pill's own boundary: a throw in `show` would cost the host's whole plugin half, so it
  // stays here and is retried through the family signal with a bounded back-off
  // (`lib/recover.js`). The signal moves the resource ticket, so the retry reads fresh data.
  const recovery = createRecovery({
    log: (error) => Console.Error(error),
    retry: () => familyVersion.Fire(),
    after: (seconds, run) => task.delay(seconds, run),
    stop: (handle) => task.cancel(handle),
  });
  ctx.Disposing.Connect(() => recovery.dispose());
  // The host's connection state, latched from its signal: `show` is synchronous, and the signal is
  // an event source with no current-value read, so the last report is what the pill holds. It
  // starts connected, the state a window that just mounted is in.
  let connected = true;
  Server.Connected.Connect((up) => {
    connected = up;
    familyVersion.Fire();
  });
  Sessions.Changed.Connect((session) => {
    // The pill reads one family: the routed root and its direct children. Another session's
    // change moves nothing it draws, and refiring for every change would cost every window two
    // Server.Resource reads each time.
    if (session === null || session === undefined) return;
    const root = options.root();
    if (root === null) return;
    if (session.id !== root && session.parentId !== root) return;
    familyVersion.Fire();
  });
  // A family's changes go unheard while another is routed, so coming back reads it again.
  Sessions.RoutedChanged.Connect(() => familyVersion.Fire());

  /**
   * One cached family read, or nothing while it loads or the server refuses it. No version, no
   * call: a read without one would be cached for the window half's life.
   *
   * @param {string} path
   * @returns {unknown}
   */
  function readFamily(path) {
    const answer = Server.Resource(path, familyVersion.Version());
    if (answer.status !== "ready") return undefined;
    return answer.json;
  }

  /**
   * The routed family as the pill reads it. The root alone is a family: the pill shows for the
   * main agent before it delegates, and grows as subagents appear. The root is the adapter's
   * resolved one, so the pill names the family even when the store no longer loads the parent the
   * route came from.
   *
   * @param {Session} routed
   * @param {boolean} connected
   * @returns {FleetView | undefined}
   */
  function pillFleet(routed, connected) {
    const rootID = options.root();
    if (rootID === null) return undefined;
    const children = Sessions.List().filter((session) => session.parentId === rootID);
    // The root's record may have left the store once the route moved to a child: the list still
    // names it, and a record with only its id reads as an unknown status, never a false one.
    /** @type {SessionRecord} */
    const root = Sessions.Get(rootID) ??
      Sessions.List().find((session) => session.id === rootID) ?? { id: rootID, busy: false };

    /** @type {Map<string, OutcomeRecord>} */
    const outcomes = new Map();
    // SAFETY: the get route answers `{ data: Session.Info }` (protocol session.ts:279-300); only
    // its outcome and idle time are read here, and a shape without them simply names no outcome.
    const rootAnswer = /** @type {Readonly<{ data: OutcomeRecord }> | undefined} */ (
      readFamily("/api/session/" + encodeURIComponent(root.id))
    );
    if (rootAnswer !== undefined) outcomes.set(root.id, rootAnswer.data);
    // SAFETY: the list route answers `{ data, cursor }` (protocol session.ts:147-165), one page
    // of it being the pill's whole read; only each item's outcome and idle time are read here.
    const page = /** @type {Readonly<{ data?: readonly OutcomeRecord[] }> | undefined} */ (
      readFamily("/api/session?parentID=" + encodeURIComponent(root.id) + "&limit=200")
    );
    for (const item of page?.data ?? []) outcomes.set(item.id, item);
    const work = options.background();
    // The host marks a parent as waiting for its child's request (2.6.7), so while a member holds
    // one, only its holder waits. With none in sight the host's own word stands: the request may be
    // deeper than the family. Only a member the host calls waiting is asked for its lists.
    const waiting = [root, ...children].filter(
      (session) => session.status?.startsWith("waiting") === true,
    );
    const holders = new Set(
      waiting.flatMap((session) => (options.requests(session.id) > 0 ? [session.id] : [])),
    );

    /**
     * @param {SessionRecord} session
     * @returns {SessionRecord}
     */
    function ownWait(session) {
      if (holders.size === 0 || !waiting.includes(session)) return session;
      return {
        status: holders.has(session.id) ? "waiting-permission" : "busy",
        busy: session.busy,
        id: session.id,
        agent: session.agent,
        title: session.title,
        created: session.created,
      };
    }

    /**
     * @param {SessionRecord} session
     * @returns {AgentView}
     */
    function viewOf(session) {
      const record = outcomes.get(session.id);
      const idle = record?.time?.idle;
      const busy = work.has(session.id);
      return memberView(ownWait(session), record?.outcome, idle, routed.id, connected, busy);
    }
    /** @type {AgentView[]} */
    const active = [];
    /** @type {AgentView[]} */
    const inactive = [];
    for (const child of children) {
      const view = viewOf(child);
      if (view.status === "running" || view.status === "waiting") active.push(view);
      else inactive.push(view);
    }
    return { root: viewOf(root), active, inactive, totalCost: undefined, totalTokens: undefined };
  }

  return ctx.AddComposerPill({
    id: "agent-status",
    show: (props) => {
      // The host runs `show` again when this moves: a job changes no session record.
      options.jobsChanged.Version();
      options.requestsChanged.Version();
      if (recovery.blocked()) return undefined;
      return recovery.guard(
        () => {
          if (!options.enabled()) return undefined;
          if (Layout.Narrow()) return undefined;
          const routed = Sessions.Routed();
          if (routed === null || routed === undefined) return undefined;
          if (props !== null && props !== undefined && props.sessionId !== routed.id)
            return undefined;
          const shown = pillView(pillFleet(routed, connected));
          if (shown === undefined) return undefined;
          /** @type {ComposerPillView} */
          const line = { label: shown.label, icon: shown.icon, title: "Agent Status" };
          // A family still working has no tone, so the property stays absent rather than present
          // with `undefined`, which the contract's optional shape does not take.
          if (shown.tone !== undefined) line.tone = shown.tone;
          return line;
        },
        () => undefined,
      );
    },
    run: (props) => {
      const sessionId = props === null || props === undefined ? undefined : props.sessionId;
      Layout.OpenPanel(options.panelId, sessionId === undefined ? undefined : { sessionId });
    },
  });
}

/**
 * Registers the palette command. The plugin declares no keybinding; the host may provide one.
 *
 * @param {WindowContext} ctx
 * @param {Readonly<{ id: string, panelId: string }>} options
 * @returns {Contribution}
 */
function attachCommand(ctx, options) {
  const Layout = ctx.GetService("Layout");
  return ctx.AddCommand({
    id: options.id,
    title: "Open Agent Fleet",
    description: "Show the orchestrator and its subagents in the side region",
    keywords: "agents subagents fleet status orchestrator",
    section: "navigation",
    group: "Navigation",
    requiresSession: true,
    // A side panel without a narrow view is not offered in a narrow window.
    enabled: () => !Layout.Narrow(),
    run: () => {
      Layout.OpenPanel(options.panelId);
    },
  });
}

/**
 * Registers the session panel row, including the host-provided command shortcut when one exists.
 *
 * @param {WindowContext} ctx
 * @param {Readonly<{ id: string, panelId: string, keybind: string }>} options
 * @returns {Contribution}
 */
function attachMenuItem(ctx, options) {
  const Layout = ctx.GetService("Layout");
  return ctx.AddMenuItem({
    menu: "session.panel",
    id: options.id,
    title: "Agent Fleet",
    description: "The routed session's agents, their usage and their lanes",
    icon: "sessions-stack",
    keybind: options.keybind,
    when: () => !Layout.Narrow(),
    // The routed session's fleet, as 0.2.2's openFleet: the menu row names a session, but the
    // panel it opens follows the route, so a row for another session never shows the wrong fleet.
    run: () => {
      Layout.OpenPanel(options.panelId);
    },
  });
}

module.exports = { attachCommand, attachMenuItem, attachPill, statusOf };
