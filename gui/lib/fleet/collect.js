// What the panel needs, gathered from contract 1.21's services. Every host call goes through the
// injected `services`, so a test drives it with fakes and the window half supplies the real ones
// (`ctx.GetService("Sessions")` and friends). Nothing here draws, caches or keeps time: it returns
// one snapshot, and `model.js` turns it into the view model.
//
// Which source answers which question, and why the bridge stays unused:
// - The family: `Sessions.Routed()` names the window's session, `Sessions.List()` the sessions, and
//   `parentId` links a subagent. Viewing a child keeps the whole fleet, so the root is the routed
//   session's parent when it has one.
// - Model and provider names, and the context limit: `Models.Get`.
// - The last prompt, turn times and lane blocks: `Timeline.Turns`. The turn's `timestamp` is a real
//   message time, which is what `Session.updated` is not: that field changes when any part of the
//   record does, so it never stands in for activity.
// - Changed files: the session's own cumulative diff, not one turn's. `Diff.Summary(sessionId)`
//   says whether the read stands, and `Diff.Files(sessionId)` carries the paths and their line
//   counts, so the count and the paths come from one diff. A `turn` document reports the newest
//   prompt only, which understates every multi-turn member and holds a host document open per
//   member per refresh.
// - Family totals: sessions under the root at any depth are gathered too, because the host's
//   cumulative cost and the token sum include them; they never become a card or a lane.
// - Connection state: the window half passes `connected`, so the model can stop claiming a live
//   status once the host cannot confirm it (DESIGN.md:209).
// - Usage: `Session.usage` is the *last step's* counts. A cumulative total exists only in the
//   message history, which contract 1.21 serves over `Server.Resource` and never as a whole-session
//   number; summing a `limit=200` window would undercount older turns while calling itself a
//   session total, and paging every message of every agent on every refresh is not something a
//   read-only panel should do. The numbers therefore say what they are (`scope: "last-step"`) and
//   the collector calls no bridge path.
// - Cost: `Session.cost` is USD for a session *and its subagents*, with no per-agent split. The one
//   outside source is a price table, which is an injected fetcher (`services.price`) and not wired
//   here: enabling it means an `Http.FetchAsync` capability and the maintainer's decision to add a
//   network request, so this module takes the answer if it is given one and invents nothing if not.

/** @type {ReadonlyArray<SessionState>} */
const STATES = Object.freeze(["idle", "busy", "waiting-permission", "waiting-question", "error"]);

/**
 * @typedef {import("./model.js").ChangedFiles} ChangedFiles
 * @typedef {import("./model.js").DescendantData} DescendantData
 * @typedef {import("./model.js").FileChange} FileChange
 * @typedef {import("./model.js").FleetData} FleetData
 * @typedef {import("./model.js").MemberData} MemberData
 * @typedef {import("./model.js").Money} Money
 * @typedef {import("./model.js").SessionState} SessionState
 * @typedef {import("./model.js").TokenCounts} TokenCounts
 * @typedef {import("./model.js").Turn} Turn
 * @typedef {Readonly<{ providerID: string | undefined, modelID: string | undefined,
 *   usage: TokenCounts | undefined }>} PriceSpec
 * @typedef {(spec: PriceSpec) => number | undefined} PriceLookup
 * @typedef {Readonly<{
 *   Routed: () => unknown,
 *   List: () => unknown,
 * }>} SessionsService
 * @typedef {Readonly<{ Get: (providerID: string, modelID: string) => unknown }>} ModelsService
 * @typedef {Readonly<{
 *   Turns: (sessionID: string) => unknown,
 * }>} TimelineService
 * @typedef {Readonly<{
 *   Summary: (sessionId: string) => unknown,
 *   Files: (sessionId: string) => unknown,
 * }>} DiffService
 * @typedef {Readonly<{
 *   Sessions: SessionsService,
 *   Models?: ModelsService,
 *   Timeline?: TimelineService,
 *   Diff?: DiffService,
 *   settings?: Readonly<{ agentFleet?: boolean }>,
 *   price?: PriceLookup,
 *   connected?: boolean,
 * }>} FleetServices
 */

/**
 * A host record. The contract's sessions are plain objects here, but a native wrapper from another
 * runtime reports its own class to `Object.prototype.toString`, and failing closed on one of those
 * blanked the whole panel; object-ness is the test, and every field is validated on its own.
 *
 * @param {unknown} value
 * @returns {value is { readonly [key: string]: unknown }}
 */
function isRecord(value) {
  return value !== null && value !== undefined && !Array.isArray(value) && Object(value) === value;
}

/**
 * Only a real string is text: a JSON object may carry a null `toString`, which makes `String` throw.
 *
 * @param {unknown} value
 * @returns {string | undefined}
 */
function asText(value) {
  if (Object.prototype.toString.call(value) !== "[object String]") return undefined;
  return String(value);
}

/**
 * @param {unknown} value
 * @returns {number | undefined}
 */
function asNumber(value) {
  // `Number` rather than the narrowed value: `Number.isFinite` takes an `unknown`, so the value it
  // approves is the one to read back as a number.
  return Number.isFinite(value) ? Number(value) : undefined;
}

/**
 * A counter the host reports as a whole, non-negative number, or undefined.
 *
 * @param {unknown} value
 * @returns {number | undefined}
 */
function asCount(value) {
  const count = asNumber(value);
  return count !== undefined && count >= 0 ? count : undefined;
}

/**
 * An epoch-millisecond reading. Zero means "unknown" in `TurnSummary.timestamp`, so it is no time.
 *
 * @param {unknown} value
 * @returns {number | undefined}
 */
function asTime(value) {
  const time = asNumber(value);
  return time !== undefined && time > 0 ? time : undefined;
}

/**
 * @param {unknown} value
 * @returns {SessionState | undefined}
 */
function stateOf(value) {
  const state = asText(value);
  if (state === undefined) return undefined;
  // The known state itself, not the string that matched it: only a listed state is a session state.
  return STATES.find((known) => known === state);
}

/**
 * @param {unknown} value
 * @returns {TokenCounts | undefined}
 */
function tokenCounts(value) {
  if (!isRecord(value)) return undefined;
  const input = asCount(value.input);
  const output = asCount(value.output);
  const reasoning = asCount(value.reasoning);
  const cacheRead = asCount(value.cacheRead);
  const cacheWrite = asCount(value.cacheWrite);
  if (
    input === undefined ||
    output === undefined ||
    reasoning === undefined ||
    cacheRead === undefined ||
    cacheWrite === undefined
  ) {
    return undefined;
  }
  return { input, output, reasoning, cacheRead, cacheWrite };
}

/**
 * `null` is the contract's "the catalog does not list it", and undefined is ours.
 *
 * @param {ModelsService | undefined} Models
 * @param {string | undefined} providerID
 * @param {string | undefined} modelID
 * @returns {import("./model.js").ModelInfo | undefined}
 */
function modelInfo(Models, providerID, modelID) {
  if (Models === undefined || providerID === undefined || modelID === undefined) return undefined;
  const info = Models.Get(providerID, modelID);
  if (info === null || info === undefined) return undefined;
  const limit = asNumber(isRecord(info) ? info.contextLimit : undefined);
  return {
    providerID,
    modelID,
    providerName: isRecord(info) ? asText(info.providerName) : undefined,
    name: isRecord(info) ? asText(info.modelName) : undefined,
    contextLimit: limit !== undefined && limit > 0 ? limit : undefined,
  };
}

/**
 * The ordered turns of one session, in the shape this module's model reads.
 *
 * @param {TimelineService | undefined} Timeline
 * @param {string} sessionID
 * @returns {Turn[]}
 */
function turnsOf(Timeline, sessionID) {
  if (Timeline === undefined) return [];
  const reported = Timeline.Turns(sessionID);
  if (!Array.isArray(reported)) return [];
  const turns = [];
  for (const turn of reported) {
    if (!isRecord(turn)) continue;
    const messageID = asText(turn.messageId);
    const role = asText(turn.role);
    if (messageID === undefined || role === undefined) continue;
    turns.push({
      messageID,
      role,
      text: asText(turn.text) ?? "",
      timestamp: asTime(turn.timestamp) ?? 0,
      completed: turn.completed === true,
    });
  }
  return turns;
}

/**
 * @param {unknown} reported
 * @returns {FileChange | undefined}
 */
function fileChange(reported) {
  if (!isRecord(reported)) return undefined;
  const path = asText(reported.path);
  const status = asText(reported.status);
  if (path === undefined || status === undefined) return undefined;
  return {
    path,
    status,
    added: asCount(reported.added) ?? 0,
    removed: asCount(reported.removed) ?? 0,
  };
}

/**
 * @param {unknown} reported
 * @returns {readonly FileChange[]}
 */
function fileChanges(reported) {
  if (!Array.isArray(reported)) return [];
  const files = [];
  for (const entry of reported) {
    const file = fileChange(entry);
    if (file !== undefined) files.push(file);
  }
  return files;
}

/**
 * The line totals of the same file list, so the count and the paths cannot disagree. A workspace
 * that changed nothing is an empty answer, not a changed-files reading, so it stays absent.
 *
 * @param {readonly FileChange[]} files
 * @returns {ChangedFiles | undefined}
 */
function summarize(files) {
  if (files.length === 0) return undefined;
  let added = 0;
  let removed = 0;
  for (const file of files) {
    added += file.added;
    removed += file.removed;
  }
  return { files, added, removed };
}

/**
 * The session's own cumulative diff: the summary says whether the read stands, and the file list is
 * the one set of changes both the paths and the line totals come from (DESIGN.md:676). Nothing is
 * opened, so nothing is held open behind a refresh, and the read does not depend on which turn
 * finished last.
 *
 * @param {DiffService | undefined} Diff
 * @param {string} sessionID
 * @returns {ChangedFiles | undefined}
 */
function changedFilesOf(Diff, sessionID) {
  if (Diff === undefined) return undefined;
  const summary = Diff.Summary(sessionID);
  if (!isRecord(summary) || asText(summary.status) !== "ready") return undefined;
  return summarize(fileChanges(Diff.Files(sessionID)));
}

/**
 * The injected price table's answer for one member's last step, labelled as the estimate it is.
 *
 * @param {PriceLookup | undefined} price
 * @param {PriceSpec} spec
 * @returns {Money | undefined}
 */
function estimateOf(price, spec) {
  if (price === undefined || spec.usage === undefined) return undefined;
  const usd = asCount(price(spec));
  return usd === undefined ? undefined : { usd, estimated: true };
}

/**
 * @param {FleetServices} services
 * @param {{ [key: string]: unknown }} record
 * @param {string} id
 * @returns {MemberData}
 */
function memberData(services, record, id) {
  // The model that produced the last step outranks the one the session is set to: the numbers
  // belong to the one that ran.
  const providerID = asText(record.usageProviderId) ?? asText(record.providerId);
  const modelID = asText(record.usageModelId) ?? asText(record.modelId);
  const usage = tokenCounts(record.usage);
  return {
    id,
    title: asText(record.title),
    agentID: asText(record.agent),
    state: stateOf(record.status),
    busy: record.busy === true,
    lastErrorStatus: asCount(record.lastErrorStatus),
    cost: asCount(record.cost),
    usage,
    usageAt: asTime(record.usageCreated),
    created: asTime(record.created),
    updated: asTime(record.updated),
    // The host's own change counters: what a memo of this member keys on.
    version: asCount(record.version),
    messagesVersion: asCount(record.messagesVersion),
    providerID,
    modelID,
    variant: asText(record.variant),
    model: modelInfo(services.Models, providerID, modelID),
    turns: turnsOf(services.Timeline, id),
    changedFiles: changedFilesOf(services.Diff, id),
    estimate: estimateOf(services.price, { providerID, modelID, usage }),
  };
}

/**
 * One nested session's share of the family totals. It is not a card: no transcript, model or diff is
 * read for it, so a deep family costs the same host reads as a flat one.
 *
 * @param {FleetServices} services
 * @param {{ [key: string]: unknown }} record
 * @param {string} id
 * @returns {DescendantData}
 */
function descendantData(services, record, id) {
  const providerID = asText(record.usageProviderId) ?? asText(record.providerId);
  const modelID = asText(record.usageModelId) ?? asText(record.modelId);
  const usage = tokenCounts(record.usage);
  return {
    id,
    cost: asCount(record.cost),
    usage,
    estimate: estimateOf(services.price, { providerID, modelID, usage }),
  };
}

/**
 * The root's family on one server: its direct subagents, which become cards and lanes, and every
 * session nested under those, which the host's cumulative cost and tokens already include and which
 * therefore feed the totals only. Each session appears once, even if the list repeats it.
 *
 * @param {readonly unknown[]} listed
 * @param {{ [key: string]: unknown }} root
 * @param {string} rootID
 * @returns {Readonly<{ children: { [key: string]: unknown }[],
 *   descendants: { [key: string]: unknown }[] }>}
 */
function familyOf(listed, root, rootID) {
  const serverID = asText(root.serverId);
  const byParent = new Map();
  for (const entry of listed) {
    if (!isRecord(entry)) continue;
    const id = asText(entry.id);
    const parentID = asText(entry.parentId);
    if (id === undefined || id === rootID || parentID === undefined) continue;
    if (serverID !== undefined && asText(entry.serverId) !== serverID) continue;
    const siblings = byParent.get(parentID) ?? [];
    siblings.push(entry);
    byParent.set(parentID, siblings);
  }
  const children = [];
  const descendants = [];
  const seen = new Set([rootID]);
  let frontier = [rootID];
  let depth = 0;
  while (frontier.length > 0) {
    const next = [];
    for (const parentID of frontier) {
      for (const entry of byParent.get(parentID) ?? []) {
        const id = asText(entry.id);
        if (id === undefined || seen.has(id)) continue;
        seen.add(id);
        if (depth === 0) children.push(entry);
        else descendants.push(entry);
        next.push(id);
      }
    }
    frontier = next;
    depth += 1;
  }
  return { children, descendants };
}

/**
 * What the host reports for the whole family: the root session's cost, subagents included.
 *
 * @param {MemberData} root
 * @returns {Money | undefined}
 */
function familyCostOf(root) {
  if (root.cost === undefined) return undefined;
  return { usd: root.cost, estimated: false };
}

/**
 * The member the panel shows for a session it could not read. An explicit empty fleet keeps the
 * panel visible and empty instead of silently blank, and claims nothing about the session.
 *
 * @param {boolean} connected
 * @returns {FleetData}
 */
function emptyFleet(connected) {
  const root = {
    id: "",
    title: undefined,
    agentID: undefined,
    state: undefined,
    busy: false,
    lastErrorStatus: undefined,
    cost: undefined,
    usage: undefined,
    usageAt: undefined,
    created: undefined,
    updated: undefined,
    version: undefined,
    messagesVersion: undefined,
    providerID: undefined,
    modelID: undefined,
    variant: undefined,
    model: undefined,
    turns: [],
    changedFiles: undefined,
    estimate: undefined,
  };
  return {
    root,
    children: [],
    descendants: [],
    currentID: "",
    hasSubagents: false,
    familyCost: undefined,
    connected,
  };
}

/**
 * The routed session's family, as data for `buildFleet`. Undefined only when there is nothing to
 * show: the Agent Fleet module is off, or the window routes no session at all.
 *
 * @param {FleetServices} services
 * @returns {FleetData | undefined}
 */
function collectFleet(services) {
  if (services.settings !== undefined && services.settings.agentFleet === false) return undefined;
  const connected = services.connected !== false;
  const routed = services.Sessions.Routed();
  if (!isRecord(routed)) return undefined;
  const routedID = asText(routed.id);
  if (routedID === undefined) return emptyFleet(connected);

  const listed = services.Sessions.List();
  const list = Array.isArray(listed) ? listed : [];
  // Viewing a subagent keeps the whole fleet: its parent is the root.
  const parentID = asText(routed.parentId);
  let root = routed;
  if (parentID !== undefined) {
    for (const entry of list) {
      if (isRecord(entry) && asText(entry.id) === parentID) {
        root = entry;
        break;
      }
    }
  }
  const rootID = asText(root.id) ?? routedID;
  const family = familyOf(list, root, rootID);
  const rootData = memberData(services, root, rootID);
  const children = family.children.map((record) =>
    memberData(services, record, asText(record.id) ?? rootID),
  );
  const descendants = family.descendants.map((record) =>
    descendantData(services, record, asText(record.id) ?? rootID),
  );
  return {
    root: rootData,
    children,
    descendants,
    currentID: routedID,
    hasSubagents: children.length > 0,
    familyCost: familyCostOf(rootData),
    connected,
  };
}

module.exports = { collectFleet };
