// Agent Fleet's data adapter for the window half: the one place this window reads the routed
// family from the server, and the one copy of what it read. The bundled model derives every value
// the panel shows from these records (`buildFleetRead`/`buildLanesRead`); nothing here derives a
// view value, sums a token or words a status.
//
// Three rules shape this file (design §3.4.3, U1 and U6):
//
// - **The gate.** Only a window whose panel tab is selected and whose window is visible pages a
//   transcript. A window that is hidden, or has the panel closed, keeps what it already holds and
//   redraws it from memory.
// - **One paged walk, no cursor latch.** A session's history is read newest-first, a page at a time;
//   the walk stops at the first message id it already holds, or at the session's start. `order` is
//   legal on the first page only and never with a cursor, so nothing can ask for "the page below
//   message X": what a session holds is described by `oldest`/`newest`/`count`/`complete`, and a
//   resumed walk re-reads the pages it already holds instead of storing a position.
// - **One shared entry per session.** `Store.Memory("fleet.history.v2.<server>|<session>")` holds
//   `{list, oldest, newest, count, complete, revert, requested, dropped, usage}`, `requested` being
//   the instant the request the held copies came from was issued; every window of the app reads and
//   writes the same one, `Changed` reports another window's write, and one page is written once and
//   whole. The list is thinned: assistants no reader reaches are dropped, their ids stay in
//   `dropped` for the paging filter and their usage in `usage` as flat columns, so the entry follows
//   what the panel draws, not the transcript's length. A walk writes the head page and then once
//   when it ends, merging the pages below it in one pass. The last window to leave a family releases
//   its entries, and every registry write prunes the holders to the host's own count of open
//   windows. There is no owner key, heartbeat, timer, TTL or size cap here: a walk ends at the gate,
//   at the route or at the session's start, and an entry ends when the last window showing that
//   family goes away.
//
// Read order (§3.4): the route is read from the host before any listener is attached, and the passes
// start after them, so a `Sessions.Changed` that fires while the first page is on the wire re-reads
// instead of vanishing. Every read that answers "the newest state of X" is a `Server.Resource` keyed
// by a version; only the two paged walks use `Server.RequestAsync`, because a cursor cannot be spelled
// as one path.
//
// Background jobs are the one thing neither the store nor a transcript knows. The family's running
// jobs are read once when it is shown, again when an `experimental.job` event or a reconnect says
// they moved, one request on the wire at a time. Only ids, kinds, statuses and owners are kept.

const { rootOf, rootWalk } = require("./root.js");
const {
  EMPTY_LEDGER,
  thinMessages,
  withLedger,
  slimMessage,
  backgroundWork,
  jobRef,
  runningJobs,
} = require("../model.bundle.js");

/**
 * The message route's page size. A raw page is parsed inside the plugin VM and one tool output
 * can be tens of kilobytes, so a page is kept small: the walk costs a few more round trips, and
 * one page's peak memory stays a fraction of the heap.
 */
const PAGE = 50;

/** The family list's page size: its own default is the newest 50, which is not every family. */
const FAMILY_PAGE = 200;

/** One key per session, never a fleet-wide aggregate (R2-M3). v2: the entry is thinned and priced. */
const HISTORY = "fleet.history.v2.";

/** One registry of the windows showing each family (rule 5). */
const HOLDERS = "fleet.holders.v1";

/** What `Server.Invalidate` drops on a reconnect: the family list and every session read (§3.3). */
const SESSION_PREFIX = "/api/session";
const JOB_PATH = "/api/experimental/job?sessionID=";

/**
 * Every read here holds a slot until it answers, so each carries the host's own timeout: one that
 * never answers ends as a failed read and the next trigger asks again.
 */
const READ = Object.freeze({ timeout: 60 });

/**
 * The server's own word that a location's catalog changed. A server that is still starting answers
 * every catalog empty and announces each once filled, and `Models.Changed` speaks for the models only.
 */
const CATALOG_EVENTS = ["model.updated", "agent.updated", "provider.updated"];

/** A permission request or a question form, asked or answered: every event under these prefixes. */
const INBOX_EVENTS = ["permission.", "form."];

/**
 * @typedef {Readonly<{ directory: string }>} PublicLocation
 * @typedef {Readonly<{ id: string, providerID: string, variant: string | undefined }>} ModelRef
 * @typedef {Readonly<{ input: number, output: number, reasoning: number,
 *   cache: Readonly<{ read: number, write: number }> }>} TokenCounts
 * @typedef {Readonly<{ id: string, time: number }>} Stamp
 * @typedef {Readonly<{ messageID: string }>} RevertMark
 * @typedef {Readonly<{ from: string, to: string, at: number }>} DiffRange
 * @typedef {Readonly<{ id: string }>} PendingInput
 * @typedef {Readonly<{ file: string, additions: number, deletions: number,
 *   more: boolean | undefined }>} ChangedFile
 * @typedef {Readonly<{ id: string, name: string }>} AgentRecord
 * @typedef {Readonly<{ id: string, providerID: string, name: string,
 *   limit: Readonly<{ context: number }> }>} ModelRecord
 * @typedef {Readonly<{ id: string, name: string }>} ProviderRecord
 */

/**
 * One item of the session list or the session get route: `Session.Info`, whose public `location`
 * the 2.6.4 answers may omit altogether (carry-over 6: the mount that threw reading `directory`
 * off that absence). Absent — and, at runtime, `null` or a shape with no string directory — is
 * not a folder this window can name, so it stays absent all the way to the catalogs.
 *
 * @typedef {Readonly<{
 *   id: string,
 *   parentID: string | undefined,
 *   title: string | undefined,
 *   agent: string | undefined,
 *   model: ModelRef | undefined,
 *   location: PublicLocation | null | undefined,
 *   cost: number,
 *   tokens: TokenCounts,
 *   time: Readonly<{ created: number, updated: number, idle: number | undefined }>,
 *   outcome: "succeeded" | "failed" | "interrupted" | undefined,
 *   revert: RevertMark | undefined,
 * }>} SessionAnswer
 */

/**
 * A paged route's answer: its items and the cursor that reaches the next page. The cursor is
 * always present, and `next` is null on the last page, so "no next page" is null, not absence.
 *
 * @template T
 * @typedef {Readonly<{ data: readonly T[], cursor: Readonly<{ next: string | null | undefined }> }>} PageAnswer
 */

/**
 * A message as the transcript route returns it: the contract's own session message, taken from
 * the slimmer that reads it. This file reads its `id` and `time`; `slimMessage` keeps only what
 * the model reads of the rest before anything is stored.
 *
 * @typedef {Parameters<typeof slimMessage>[0]} Message
 */

/**
 * A member's record in the shape the bundled model reads: the server's `Session.Info` with `location`
 * as the public ref the list route returns. `revert` is kept because it is what tells this window its
 * held transcript was rewritten (rule 6).
 *
 * @typedef {Readonly<{
 *   id: string,
 *   parentID: string | undefined,
 *   title: string | undefined,
 *   agent: string | undefined,
 *   model: ModelRef | undefined,
 *   location: PublicLocation | undefined,
 *   cost: number,
 *   tokens: TokenCounts,
 *   time: Readonly<{ created: number, updated: number, idle: number | undefined }>,
 *   outcome: "succeeded" | "failed" | "interrupted" | undefined,
 *   revert: RevertMark | null,
 * }>} Member
 */

/**
 * What one session's shared entry holds: `list` chronological, the ids and times at its two ends,
 * whether the walk reached the session's start, the staged revert the walk ran against, and
 * `requested`: the instant the request its newest content came from was issued, which is the only
 * thing that orders two copies of one message.
 *
 * `list` is thinned: the assistants no reader still reaches are gone from it, `dropped` keeps
 * their ids (the paging filter must know them), and `usage` keeps their usage as flat columns,
 * so the cost is still counted without an object per message.
 *
 * @typedef {Readonly<{
 *   list: readonly Message[],
 *   oldest: Stamp | null,
 *   newest: Stamp | null,
 *   count: number,
 *   complete: boolean,
 *   revert: RevertMark | null,
 *   requested: number,
 *   dropped: readonly string[],
 *   usage: import("../model.bundle.js").UsageLedger,
 * }>} HistoryEntry
 */

/**
 * The routed family, in the shape `buildFleetRead` takes as its input, minus the two the view
 * supplies (`lines`, `prices`).
 *
 * @typedef {Readonly<{
 *   root: Member,
 *   children: readonly Member[],
 *   descendants: readonly Member[],
 *   currentID: string,
 *   complete: boolean,
 *   connected: boolean,
 *   jobs: readonly import("../model.bundle.js").JobRef[] | undefined,
 * }>} Family
 */

/**
 * The routed family's data adapter: the read seam the bundled assembly takes (`FleetReadData`), plus
 * the wiring the panel and its own passes need.
 *
 * @typedef {Readonly<{
 *   start: () => void,
 *   changed: Redraw,
 *   jobsChanged: Redraw,
 *   background: () => ReadonlyMap<string, string>,
 *   panel: (active: boolean) => void,
 *   refresh: (sessionID: string) => void,
 *   landed: () => number,
 *   family: () => Family | undefined,
 *   root: () => string | null,
 *   diff: (sessionID: string, range: DiffRange | undefined) => readonly ChangedFile[] | undefined,
 *   session: Readonly<{
 *     get: (sessionID: string) => Member | undefined,
 *     root: (sessionID: string) => string,
 *     family: (sessionID: string) => readonly string[],
 *     cost: (sessionID: string) => number,
 *     status: (sessionID: string) => "idle" | "running",
 *     message: Readonly<{ list: (sessionID: string) => readonly Message[] }>,
 *     permission: Readonly<{ list: (sessionID: string) => readonly PendingInput[] | undefined }>,
 *     form: Readonly<{ list: (sessionID: string) => readonly PendingInput[] | undefined }>,
 *   }>,
 *   location: Readonly<{
 *     agent: Readonly<{ list: (location: PublicLocation | undefined) => readonly AgentRecord[] | undefined }>,
 *     model: Readonly<{ list: (location: PublicLocation | undefined) => readonly ModelRecord[] | undefined }>,
 *     provider: Readonly<{ list: (location: PublicLocation | undefined) => readonly ProviderRecord[] | undefined }>,
 *   }>,
 * }>} FleetData
 */

/** The redraw and version signal: a view memo keys its version on it, and a listener follows it. */
/** @typedef {Readonly<{ Fire: () => void, Version: () => number,
 *   Connect: (callback: () => void) => Connection }>} Redraw */

/** Runs one pass on the host's own scheduler: `features/fleet.js` hands in `task.spawn`. */
/** @typedef {(run: () => Promise<void>) => void} Spawn */

/**
 * Yields one turn to the host's scheduler from inside a spawned pass: `features/fleet.js` hands in
 * `task.wait`. A render may never await it; a pass the host scheduled may.
 */
/** @typedef {() => Promise<unknown>} Wait */

/**
 * How many stored entries one pass adopts before it yields. Adopting reads each entry whole, so
 * a family of seventy is one long synchronous run without the yield.
 */
const ADOPT_BATCH = 8;

/**
 * The value a released entry holds: present, and describing nothing. Its stamp is 0 because no
 * request was ever issued for it, so every page is the newer one.
 */
/** @type {HistoryEntry} */
const EMPTY = Object.freeze({
  list: Object.freeze([]),
  oldest: null,
  newest: null,
  count: 0,
  complete: false,
  revert: null,
  requested: 0,
  dropped: Object.freeze([]),
  usage: EMPTY_LEDGER,
});

/**
 * The staged revert a member carries, or null: an applied revert leaves no mark.
 *
 * @param {Member | undefined} member
 * @returns {RevertMark | null}
 */
function markOf(member) {
  if (member === undefined) return null;
  return member.revert;
}

/**
 * Whether two staged reverts are the same one. A revert's `messageID` is what it is staged on, and a
 * rewrite moves it, so the rest of the mark adds nothing to the comparison.
 *
 * @param {RevertMark | null} a
 * @param {RevertMark | null} b
 * @returns {boolean}
 */
function sameMark(a, b) {
  return (a?.messageID ?? "") === (b?.messageID ?? "");
}

/**
 * The stamp one end of a list is described by.
 *
 * @param {Message | undefined} message
 * @returns {Stamp | null}
 */
function stampOf(message) {
  if (message === undefined) return null;
  return { id: message.id, time: message.time?.created ?? 0 };
}

/**
 * One entry whose list is a frozen value. The model remembers a derivation by list identity only
 * for a frozen list (an unfrozen one is the TUI's, mutated in place), so every list this window
 * keeps or hands on is frozen here, at the one boundary they cross.
 *
 * @param {HistoryEntry} entry
 * @returns {HistoryEntry}
 */
function frozenEntry(entry) {
  if (Object.isFrozen(entry.list)) return entry;
  return { ...entry, list: Object.freeze(withLedger([...entry.list], entry.usage)) };
}

/**
 * Whether two entries describe the same history: the same ends, count, completeness, request
 * stamp and revert mark. Only the list may differ, and the entry this window just wrote is the
 * same one, so its `Changed` echo can be told from another window's write.
 *
 * @param {HistoryEntry} a
 * @param {HistoryEntry} b
 * @returns {boolean}
 */
function sameEntry(a, b) {
  return (
    (a.oldest?.id ?? "") === (b.oldest?.id ?? "") &&
    (a.oldest?.time ?? 0) === (b.oldest?.time ?? 0) &&
    (a.newest?.id ?? "") === (b.newest?.id ?? "") &&
    (a.newest?.time ?? 0) === (b.newest?.time ?? 0) &&
    a.count === b.count &&
    a.complete === b.complete &&
    a.requested === b.requested &&
    a.dropped.length === b.dropped.length &&
    sameMark(a.revert, b.revert)
  );
}

/**
 * The folder a location names, or nothing when it names none: absent, `null`, and directory-less
 * locations all read as nothing, parsed once here at the boundary the answers arrive by.
 *
 * @param {PublicLocation | null | undefined} location
 * @returns {string | undefined}
 */
function directoryOf(location) {
  const directory = location?.directory;
  return Object.prototype.toString.call(directory) === "[object String]" ? directory : undefined;
}

/**
 * One session's record from a `Session.Info` answer: the same fields, with the location narrowed to
 * the folder and the revert mark normalised to "none" when the server leaves it out. A location the
 * answer does not carry — absent, `null`, or without a string directory — narrows to nothing: the
 * catalog reads answer nothing for it and the names fall back to the ids the record does carry.
 *
 * @param {SessionAnswer} info
 * @returns {Member}
 */
function memberOf(info) {
  const directory = directoryOf(info.location);
  return {
    id: info.id,
    parentID: info.parentID,
    title: info.title,
    agent: info.agent,
    model: info.model,
    location: directory === undefined ? undefined : { directory },
    cost: info.cost,
    tokens: info.tokens,
    time: { created: info.time.created, updated: info.time.updated, idle: info.time.idle },
    outcome: info.outcome,
    revert: info.revert ?? null,
  };
}

/**
 * @param {WindowContext} ctx
 * @param {Spawn} spawn
 * @param {Wait} wait
 * @returns {FleetData}
 */
function createFleetData(ctx, spawn, wait) {
  const Sessions = ctx.GetService("Sessions");
  const Tabs = ctx.GetService("Tabs");
  const Models = ctx.GetService("Models");
  const Server = ctx.GetService("Server");
  const Store = ctx.GetService("Store");
  const App = ctx.GetService("App");
  const System = ctx.GetService("System");

  /** The redraw and version signal every view memo reads. */
  const changed = ctx.CreateSignal();
  /** Moves only when the running jobs do: what the composer pill follows. */
  const jobsChanged = ctx.CreateSignal();
  /** This window's token in the holder registry: minted once, for the life of the half. */
  const token = System.RandomId();

  /** The routed family's identity. */
  /** @type {string | null} */
  let rootID = null;
  let routedID = "";
  let serverID = "";

  /** Versions folded into every resource key: a reconnect and a catalog change move them (§3.3). */
  let epoch = 0;
  let catalogVersion = 0;
  /**
   * How many requests and replies the server has announced, per session, and for those that named
   * none: no `messagesVersion` moves for a wait (2.6.7), so these version a session's two lists.
   *
   * @type {Map<string, number>}
   */
  const asked = new Map();
  let askedUnnamed = 0;

  /**
   * The cached reads whose answer was still on its way when a build asked, path to version, and how
   * many have landed since. The host redraws the window when one lands but moves no version of ours,
   * so a memoized view would keep what it drew without the answer.
   *
   * @type {Map<string, MemoVersion>}
   */
  const awaited = new Map();
  let landings = 0;

  /** The gate's own two inputs, and the connection the reads need (rule 1). */
  let panelActive = false;
  let visible = true;
  let connected = true;
  let ready = false;

  /** The ids the family list named, the root first: the cards and the lanes. */
  /** @type {string[]} */
  let members = [];
  /**
   * The generation of the walk in flight, 0 when none. A walk owns only its own generation, so one
   * a route change superseded cannot free the next walk's slot or start a second alongside it.
   */
  let walking = 0;
  /** The last walk generation handed out. */
  let walks = 0;

  /**
   * The ids whose transcripts this window pages: the family list's members and every session below
   * them. A descendant is never a card or a lane, but its transcript is what carries the usage its
   * route did not price, and the family's cost is unknown without it (P54, P56).
   *
   * @type {string[]}
   */
  let paged = [];

  /**
   * The sessions below the children, at any depth, by id: what `family()` hands the model as
   * descendants. Replaced whole by each family read, so a read that is superseded leaves nothing
   * behind.
   *
   * @type {Map<string, Member>}
   */
  let nested = new Map();

  /** Whether a family read is on the wire. Changes while one is are one more read, not a queue. */
  let reading = false;
  /** Whether a change arrived during that read: it costs exactly one more read once it settles. */
  let pending = false;

  /** The family's running jobs; undefined while unknown. */
  /** @type {readonly import("../model.bundle.js").JobRef[] | undefined} */
  let jobs;
  let jobsReading = false;
  let jobsPending = false;
  /** Whether the list is owed a read the next family pass makes: a new family, or a reconnect. */
  let jobsDue = false;
  /** Outdates the job read on the wire: a family change or a reconnect. */
  let jobsGeneration = 0;

  /** The sessions one pass has given up on, cleared by the next trigger. */
  const denied = new Set();
  /** Sessions whose head must be read again before the pass may sleep: a reconnect, a change. */
  const again = new Set();
  /** Those asked for since their walk began: the pages on the wire may predate the change. */
  const moved = new Set();

  /** @type {Map<string, Member>} */
  const meta = new Map();
  /** @type {Map<string, HistoryEntry>} */
  const entries = new Map();
  /** One `StoreValue` per key and one subscription per session, for this half's life. */
  const values = new Map();
  const followed = new Map();
  /** The ids this window wrote a page for: release names them as well as the family's members. */
  const wrote = new Set();

  const registry = /** @type {StoreValue<Record<string, string[]>>} */ (Store.Memory(HOLDERS, {}));

  /**
   * Whether a page may be read right now: the panel is selected, the window is visible, the server is
   * up and a family is routed (rule 1).
   *
   * @returns {boolean}
   */
  function gateOpen() {
    return panelActive && visible && connected && rootID !== null;
  }

  /**
   * One session's shared entry, created empty on first use. The name carries the server because two
   * servers can know the same session id.
   *
   * @param {string} sessionID
   * @returns {StoreValue<HistoryEntry>}
   */
  function entryValue(sessionID) {
    const name = HISTORY + serverID + "|" + sessionID;
    const known = values.get(name);
    if (known !== undefined) return known;
    const value = Store.Memory(name, EMPTY);
    values.set(name, value);
    return value;
  }

  /**
   * Keeps one session's entry and starts following it. `Get()` is called here and never near a render:
   * the array is O(history) to materialise, and the host hands it back whole.
   *
   * @param {string} sessionID
   * @returns {HistoryEntry}
   */
  function adopt(sessionID) {
    const held = entries.get(sessionID);
    if (held !== undefined) return held;
    const value = entryValue(sessionID);
    const entry = frozenEntry(value.Get());
    entries.set(sessionID, entry);
    // A complete entry already describes a walk another window finished, so this one paints it and
    // catches up from `newest` instead of walking the history again.
    if (entry.complete) again.add(sessionID);
    if (!followed.has(sessionID)) {
      followed.set(
        sessionID,
        value.Changed.Connect((next) => {
          // A released family's key is not this window's any more: its write must not resurrect an
          // entry the panel no longer shows.
          if (!paged.includes(sessionID)) return;
          // This window's own write echoes back: it is already the held entry, so it neither
          // replaces the list nor rebuilds the panel.
          const current = entries.get(sessionID);
          if (current !== undefined && sameEntry(current, next)) return;
          entries.set(sessionID, frozenEntry(next));
          changed.Fire();
        }),
      );
    }
    return entry;
  }

  /**
   * Stops following one session: its record, its entry and its subscription, all of them this
   * window's own.
   *
   * @param {string} sessionID
   * @returns {void}
   */
  function forget(sessionID) {
    entries.delete(sessionID);
    meta.delete(sessionID);
    wrote.delete(sessionID);
    const connection = followed.get(sessionID);
    if (connection !== undefined) {
      connection.Disconnect();
      followed.delete(sessionID);
    }
  }

  /**
   * Forgets one session and releases its entry: the value stays, describing nothing, because
   * `StoreValue` has no delete and no key listing (api.md:3286-3295).
   *
   * @param {string} sessionID
   * @returns {void}
   */
  function release(sessionID) {
    forget(sessionID);
    entryValue(sessionID).Set(EMPTY);
  }

  /**
   * Writes one page's worth of history: the whole value, once, with the ends, the count and the
   * request stamp that describe it. The list is thinned first (see `thinMessages`): the assistants
   * no reader reaches leave it for `dropped` and `usage`, so the entry's size follows what is
   * drawn, not the transcript's length. A value the entry already holds writes nothing, because
   * the host compares it. `fire` is the walk's: a long walk redraws for its first page and its
   * last, not for every page between.
   *
   * @param {string} sessionID
   * @param {readonly Message[]} list
   * @param {boolean} complete
   * @param {number} requested the instant the request this page came from was issued
   * @param {RevertMark | null} revert the member's mark at that same instant
   * @param {boolean} fire whether this write is one the panel redraws for
   * @param {HistoryEntry} prior the entry this list was merged against
   * @returns {void}
   */
  function write(sessionID, list, complete, requested, revert, fire, prior) {
    const thinned = thinMessages(list, prior.dropped, prior.usage, PAGE);
    const kept = Object.freeze(withLedger(thinned.kept, thinned.ledger));
    /** @type {HistoryEntry} */
    const entry = {
      list: kept,
      oldest: stampOf(kept[0]),
      newest: stampOf(kept[kept.length - 1]),
      count: kept.length,
      complete,
      // The mark its own request was issued under, never the record's mark now: a revert that landed
      // while the page was on the wire did not rewrite what that page carries, so stamping it here
      // would file pre-revert content as post-revert and no later `validate` could drop it.
      revert,
      requested,
      dropped: Object.freeze(thinned.dropped),
      usage: thinned.ledger,
    };
    entries.set(sessionID, entry);
    wrote.add(sessionID);
    entryValue(sessionID).Set(entry);
    if (fire) changed.Fire();
  }

  /**
   * The holder registry as plain data. It is this plugin's own value, written by windows running this
   * same code, so it is read as the shape it is.
   *
   * @returns {Record<string, string[]>}
   */
  function holdings() {
    return { ...registry.Get() };
  }

  /**
   * Drops the tokens the host's own count of open windows says cannot all be live, keeping this
   * window's and then the newest others: append order is the only order the set has, and the token
   * that joined last is the likeliest to still be live. A stale token costs a re-page, never a
   * wrong view, and dropping the oldest first is what makes the stale one the one dropped. When
   * the count is 1 the prune is exact: no other window exists (R7-5).
   *
   * @param {string[]} tokens
   * @returns {string[]}
   */
  function prune(tokens) {
    const live = Math.max(1, App.HostWindowCount());
    if (tokens.length <= live) return tokens;
    const kept = tokens.includes(token) ? [token] : [];
    const others = tokens.filter((held) => held !== token);
    const room = live - kept.length;
    return [...kept, ...(room > 0 ? others.slice(-room) : [])];
  }

  /**
   * Read, merge and write in one synchronous block: `Set` is whole-value with no compare-and-set, so
   * two windows mounting in one tick can lose one update, which costs that window a re-page and never
   * a corrupt view (rule 5). Every write prunes first.
   *
   * @param {Record<string, string[]>} next
   * @returns {void}
   */
  function commit(next) {
    /** @type {Record<string, string[]>} */
    const pruned = {};
    for (const [root, tokens] of Object.entries(next)) {
      const kept = prune(tokens);
      if (kept.length > 0) pruned[root] = kept;
    }
    registry.Set(pruned);
  }

  /**
   * Adds this window to a family's holders.
   *
   * @param {string} root
   * @returns {void}
   */
  function join(root) {
    const next = holdings();
    // A copy: the array came out of the store, and `Set` of the value it already holds writes
    // nothing (opencode.d.ts:8624), so pushing into it in place would change every window's read
    // without a write. The copy makes the new list a value the store does not hold yet.
    const tokens = [...(next[root] ?? [])];
    if (!tokens.includes(token)) tokens.push(token);
    next[root] = tokens;
    commit(next);
  }

  /**
   * Takes this window out of a family's holders and, when it was the last one, releases that family's
   * entries: the root, every id `Sessions.List()` names for it, every session below those, and every
   * id this window paged itself. A family nobody shows keeps no memory of its transcripts (rule 5).
   *
   * @param {string | null} root
   * @returns {void}
   */
  function leave(root) {
    if (root === null) return;
    /** Every id this family's entries can be under: the root, the list's members, and ours. */
    const named = new Set([root, ...paged, ...wrote]);
    for (const session of Sessions.List()) {
      if (session.parentId === root) named.add(session.id);
    }
    const next = holdings();
    const tokens = next[root];
    const remaining = tokens === undefined ? [] : tokens.filter((held) => held !== token);
    if (remaining.length > 0) {
      next[root] = remaining;
      commit(next);
    } else {
      delete next[root];
      commit(next);
    }
    // The last window out releases the entries; while another window still shows the family, it
    // keeps them and this one only stops following them.
    for (const sessionID of named) {
      if (remaining.length > 0) forget(sessionID);
      else release(sessionID);
    }
  }

  /**
   * One page of the transcript route: `order` on the first page only, `cursor` after it, both at the
   * documented ceiling. A failed read is no page: the walk stops and the next trigger tries again.
   * The page carries the instant its request was issued, taken just before the call, because that is
   * what orders it against every other page of the session (see `walk`), and the member's revert mark
   * as it stood at that same instant: a page describes the state its request asked about, not the one
   * the record reached while the page was on the wire. That instant is the wall clock: the contract
   * offers no monotonic source (`System.Now` is the wall clock too), so a step backwards makes pages
   * look earlier than the entry until the clock passes the stamp or the entry is released or
   * validated. New messages still land; only the replacing of held copies pauses.
   *
   * @param {string} sessionID
   * @param {string | null} cursor
   * @returns {Promise<Readonly<{ items: readonly Message[], next: string | undefined,
   *   at: number, revert: RevertMark | null }> | undefined>}
   */
  async function readPage(sessionID, cursor) {
    const base = SESSION_PREFIX + "/" + encodeURIComponent(sessionID) + "/message?limit=" + PAGE;
    const path =
      cursor === null ? base + "&order=desc" : base + "&cursor=" + encodeURIComponent(cursor);
    const at = Date.now();
    const revert = markOf(meta.get(sessionID));
    const answer = await Server.RequestAsync("GET", path, undefined, READ);
    if (!answer.ok) return undefined;
    // SAFETY: the transcript route answers `{ data, cursor: { next, previous } }`
    // (protocol message.ts:105-115) and every item is one of the session's messages.
    /** @type {PageAnswer<Message>} */
    const body = answer.json;
    // Slimmed at the boundary: the answer's whole messages never reach the entry or the store.
    return {
      items: body.data.map(slimMessage),
      next: body.cursor.next ?? undefined,
      at,
      revert,
    };
  }

  /**
   * One page of the family list. `limit` is always passed: omitted, the route answers the newest 50
   * (session.ts:117-120), which is not every family.
   *
   * @param {string} root
   * @param {string | null} cursor
   * @returns {Promise<Readonly<{ items: readonly Member[], next: string | undefined }> | undefined>}
   */
  async function readFamily(root, cursor) {
    const base = SESSION_PREFIX + "?parentID=" + encodeURIComponent(root) + "&limit=" + FAMILY_PAGE;
    const path = cursor === null ? base : base + "&cursor=" + encodeURIComponent(cursor);
    const answer = await Server.RequestAsync("GET", path, undefined, READ);
    if (!answer.ok) return undefined;
    // SAFETY: the list route answers `{ data, cursor: { next, previous } }` (protocol
    // session.ts:147-165), each item a `Session.Info`. Its `location` is public when it is there
    // and absent on the 2.6.4 answers that threw (carry-over 6); `memberOf` is what narrows it.
    /** @type {PageAnswer<SessionAnswer>} */
    const body = answer.json;
    return { items: body.data.map(memberOf), next: body.cursor.next ?? undefined };
  }

  /**
   * One session's waiting requests. `Server.Resource` is their only cache: a copy held here would
   * keep the empty answer of a read that had not landed yet.
   *
   * @param {string} sessionID
   * @returns {{ permissions: readonly PendingInput[] | undefined,
   *   forms: readonly PendingInput[] | undefined }}
   */
  function inbox(sessionID) {
    const base = SESSION_PREFIX + "/" + encodeURIComponent(sessionID);
    const version = epoch + ":" + askedUnnamed + ":" + (asked.get(sessionID) ?? 0);
    return {
      permissions: listAt(base + "/permission", version),
      forms: listAt(base + "/form", version),
    };
  }

  /**
   * One cached read, remembered while its answer is on its way (see `awaited`).
   *
   * @param {string} path
   * @param {MemoVersion} version
   * @returns {Resource}
   */
  function readAt(path, version) {
    const answer = Server.Resource(path, version);
    if (answer.status === "loading") awaited.set(path, version);
    else awaited.delete(path);
    return answer;
  }

  /**
   * One `{data: [...]}` read keyed by a version: undefined until a first answer lands or when the
   * server refused it, and the previous answer while a newer one is on its way. No version, no
   * call: a read without one would be cached for the window's life.
   *
   * @template T
   * @param {string} path
   * @param {MemoVersion} version
   * @returns {readonly T[] | undefined}
   */
  function listAt(path, version) {
    if (version === undefined || version === null) return undefined;
    const answer = readAt(path, version);
    if (answer.status === "error") return undefined;
    // SAFETY: every list route read through here answers `{ data: [...] }`: permissions
    // (permission.ts:118-121), forms (session.ts:901-904) and diffs (session.ts:683-697).
    /** @type {Readonly<{ data: readonly T[] }> | undefined} */
    const body = answer.json;
    return body === undefined ? undefined : body.data;
  }

  /**
   * One location-scoped catalog read, keyed by the catalog's own version. Those groups answer
   * `{location, data}` and select the location through the query, which is the one selector the
   * contract's resource options do not carry (§3.2). While a newer answer is on its way the host still
   * carries the last one, and a name it gave stays better than the raw id.
   *
   * @template T
   * @param {string} path
   * @param {PublicLocation | undefined} location
   * @returns {readonly T[] | undefined}
   */
  function catalogOf(path, location) {
    // A record with no folder to name has no catalog: absent, `null` and directory-less locations
    // all read as nothing here, the one place the reads share.
    const directory = directoryOf(location);
    if (directory === undefined) return undefined;
    const query = "?location[directory]=" + encodeURIComponent(directory);
    const answer = readAt(path + query, epoch + ":catalog:" + catalogVersion);
    if (answer.status === "error") return undefined;
    // SAFETY: the location-scoped catalogs answer `{ data: [...] }` (location.ts:34-36).
    /** @type {Readonly<{ data: readonly T[] }> | undefined} */
    const body = answer.json;
    return body?.data;
  }

  /**
   * One parent's children, every page of them: the same list route the family read uses, with its
   * own cursor. Undefined when a page fails or the read it belongs to went stale, which leaves the
   * family to the next trigger instead of committing half an answer.
   *
   * @param {string} parent
   * @param {() => boolean} current
   * @returns {Promise<readonly Member[] | undefined>}
   */
  async function readChildren(parent, current) {
    /** @type {Member[]} */
    const children = [];
    /** @type {string | null} */
    let cursor = null;
    for (;;) {
      const page = await readFamily(parent, cursor);
      if (page === undefined || !current()) return undefined;
      children.push(...page.items);
      if (page.next === undefined) return children;
      cursor = page.next;
    }
  }

  /**
   * The family pass: the root's own record, the list filtered by it, then the same list once per
   * session below those — the nested sessions feed cost and usage through their transcripts, and are
   * never cards or lanes (P54). It runs whether or not the panel is open, because the composer pill
   * reads the family, and a member the answer no longer names is released here and then (R7-4). One
   * pass runs at a time: a change that arrives while one is on the wire is one more read after it
   * settles, never a walk of its own, so a streaming turn costs one read per change batch instead of
   * one per message. A pass overtaken by a route change commits nothing, and no record reaches
   * `meta` before the guarded commit, so a superseded answer cannot overwrite a newer one.
   *
   * @param {string} root
   * @returns {void}
   */
  function readFamilyOf(root) {
    if (reading) {
      pending = true;
      return;
    }
    reading = true;
    /**
     * Whether this pass still describes the family the window routes: a route change while one of its
     * pages is on the wire outdates everything it awaited. `reading` is what keeps a second pass from
     * starting meanwhile, so the route is the only thing that can supersede this one.
     *
     * @returns {boolean}
     */
    const current = () => rootID === root;
    const run = async () => {
      try {
        const answer = await Server.RequestAsync(
          "GET",
          SESSION_PREFIX + "/" + encodeURIComponent(root),
          undefined,
          READ,
        );
        if (!current()) return;
        if (!answer.ok) return;
        // SAFETY: the get route answers `{ data: Session.Info }` (protocol session.ts:279-300). It
        // does not always carry a public `location` — the 2.6.4 mount this file once threw on read
        // one with none — so the claim is narrowed by `memberOf`, not assumed here.
        /** @type {Readonly<{ data: SessionAnswer }>} */
        const body = answer.json;
        const record = memberOf(body.data);
        const children = await readChildren(root, current);
        if (children === undefined) return;
        /** @type {Member[]} */
        const named = [record, ...children];
        /** The sessions below the children, in the order the walk reached them. */
        /** @type {Map<string, Member>} */
        const below = new Map();
        /** Every id the walk already accounts for, which is what keeps it from revisiting one. */
        const asked = new Set(named.map((member) => member.id));
        let frontier = children.map((member) => member.id);
        while (frontier.length > 0) {
          /** @type {string[]} */
          const next = [];
          for (const parent of frontier) {
            const found = await readChildren(parent, current);
            if (found === undefined) return;
            for (const member of found) {
              if (asked.has(member.id)) continue;
              asked.add(member.id);
              below.set(member.id, member);
              next.push(member.id);
            }
          }
          frontier = next;
        }
        if (!current()) return;
        /** Every session the answer names: the cards' set, and the ones below it. */
        const records = [...named, ...below.values()];
        for (const member of records) meta.set(member.id, member);
        reap(records);
        members = named.map((member) => member.id);
        nested = below;
        paged = [...members, ...below.keys()];
        ready = true;
        let adopted = 0;
        for (const sessionID of paged) {
          adopt(sessionID);
          adopted += 1;
          if (adopted % ADOPT_BATCH !== 0) continue;
          await wait();
          if (!current()) return;
        }
        changed.Fire();
        pump();
        if (jobsDue) readJobs();
      } finally {
        reading = false;
        // One more read covers every change that arrived meanwhile, and the route is the one to
        // read: a trigger during a pass is never queued per event.
        if (pending) {
          pending = false;
          if (rootID !== null) readFamilyOf(rootID);
        }
      }
    };
    try {
      spawn(run);
    } catch (error) {
      // A spawn that throws synchronously never runs the pass, so its own finally cannot release
      // the guard; without this, one failed start would stop every later family read.
      reading = false;
      throw error;
    }
  }

  /**
   * @param {readonly import("../model.bundle.js").JobRef[] | undefined} next
   * @returns {void}
   */
  function keepJobs(next) {
    /** @param {typeof jobs} list */
    const key = (list) =>
      list?.map((job) => job.id + " " + job.kind + " " + job.sessionID).join("\n");
    if (key(jobs) === key(next)) return;
    jobs = next;
    jobsChanged.Fire();
    changed.Fire();
  }

  /**
   * Reads the family's running jobs, one request at a time: what moves while one is on the wire is
   * one more read after it. A refused, failed or unexpected answer leaves them unknown.
   *
   * @returns {void}
   */
  function readJobs() {
    if (jobsReading) {
      jobsPending = true;
      return;
    }
    const root = rootID;
    if (root === null) return;
    jobsReading = true;
    jobsDue = false;
    const generation = jobsGeneration;
    const run = async () => {
      let answered;
      try {
        const answer = await Server.RequestAsync(
          "GET",
          JOB_PATH + encodeURIComponent(root) + "&descendants=true&status=running",
          undefined,
          READ,
        );
        if (answer.ok) answered = runningJobs(answer.json);
      } finally {
        jobsReading = false;
        if (generation === jobsGeneration) keepJobs(answered);
        if (jobsPending) {
          jobsPending = false;
          readJobs();
        }
      }
    };
    try {
      spawn(run);
    } catch (error) {
      jobsReading = false;
      throw error;
    }
  }

  /**
   * One job moved. A session the store places under another root is none of this family's, and a
   * progress report of a job already held changes nothing that is kept.
   *
   * @param {import("../model.bundle.js").JobRef | undefined} job
   * @returns {void}
   */
  function jobEvent(job) {
    if (rootID === null) return;
    if (job !== undefined) {
      const owner = held(job.sessionID) ? undefined : Sessions.Get(job.sessionID);
      if (owner !== undefined && owner !== null) {
        const walk = rootWalk(owner, (id) => Sessions.Get(id));
        if (walk.pending === undefined && walk.root.id !== rootID) return;
      }
      const known = jobs?.some((entry) => entry.id === job.id) === true;
      if (job.status === "running" && known && !jobsReading) return;
    }
    readJobs();
  }

  /**
   * Releases every entry of the previous family the answer no longer names: a member or a descendant
   * that left the list is released by the read that drops it, not by a sweep.
   *
   * @param {readonly Member[]} records
   * @returns {void}
   */
  function reap(records) {
    const keep = new Set(records.map((record) => record.id));
    for (const sessionID of [...paged, ...wrote]) {
      if (keep.has(sessionID)) continue;
      release(sessionID);
    }
  }

  /**
   * Rule 6: a staged revert that changed, or a head that no longer carries the message we hold newest,
   * describes a history that no longer exists. A revert can rewrite a message's text, so an id match
   * is not proof of equality: the entry is dropped and the walk starts over from the head.
   *
   * @param {string} sessionID
   * @param {HistoryEntry} prior
   * @param {readonly Message[]} head
   * @returns {void}
   */
  function validate(sessionID, prior, head) {
    const newest = prior.newest?.id;
    const dropped =
      (prior.count > 0 && !sameMark(prior.revert, markOf(meta.get(sessionID)))) ||
      (newest !== undefined && !head.some((message) => message.id === newest));
    if (!dropped) return;
    entries.set(sessionID, EMPTY);
    entryValue(sessionID).Set(EMPTY);
    changed.Fire();
  }

  /**
   * One session's history, from the head down. The head page is merged and written at once, so
   * the cards paint from the first read; the pages below it are gathered and merged in one pass
   * when the walk ends, so neither the merge nor the store traffic grows with the pages already
   * read, and the panel redraws for the first page and the last. The walk stops at the session's
   * start, at the gate closing, at a route change, or when the shared entry moved past it; the
   * instant a page's request was issued orders its copies, and it never schedules a read.
   *
   * @param {string} sessionID
   * @param {string} root
   * @returns {Promise<void>}
   */
  async function walk(sessionID, root) {
    moved.delete(sessionID);
    const prior = adopt(sessionID);
    let first = true;
    /** The oldest id the head write left, for the rule-4 comparison. */
    let written = "";
    /** The request stamp and revert mark the held copies came from. */
    let requested = 0;
    /** @type {RevertMark | null} */
    let revert = null;
    /** The pages below the head, newest first, merged once when the walk ends. */
    /** @type {Array<Readonly<{ items: readonly Message[], next: string | undefined,
     *   at: number, revert: RevertMark | null }>>} */
    const gathered = [];
    /** @type {string | null} */
    let cursor = null;
    for (;;) {
      const page = await readPage(sessionID, cursor);
      if (page === undefined) {
        denied.add(sessionID);
        return;
      }
      if (rootID !== root) return;
      // A session this window stopped showing is not this walk's to write: `forget` dropped its
      // record and its entry, so writing here would put back an entry nobody holds.
      if (!entries.has(sessionID)) return;
      if (!first) {
        // Rule 4 against this window's mirror: the entry moved past this pager while a page was
        // on the wire, so another window is ahead. It stops and re-adopts rather than writing a
        // value that would roll that back.
        const ahead = entries.get(sessionID);
        if (ahead !== undefined && (ahead.oldest?.id ?? "") !== written) {
          denied.add(sessionID);
          return;
        }
        gathered.push(page);
        // A request issued before the held copies' own describes an earlier instant: its stamp
        // is dropped, and the entry keeps the one it had (see the merge below).
        if (page.at >= requested) {
          requested = page.at;
          revert = page.revert;
        }
        if (page.next !== undefined && gateOpen() && rootID === root) {
          cursor = page.next;
          continue;
        }
        // The session's start, the gate closing or the route leaving: what was gathered is
        // merged and written once rather than lost, and redrawn.
        const held = entryValue(sessionID).Get();
        if ((held.oldest?.id ?? "") !== written) {
          denied.add(sessionID);
          return;
        }
        const ids = new Set(held.list.map((message) => message.id));
        for (const id of held.dropped) ids.add(id);
        /** The gathered messages the entry does not carry, newest first. */
        /** @type {Message[]} */
        const older = [];
        for (const gatheredPage of gathered) {
          for (const message of gatheredPage.items) {
            if (ids.has(message.id)) continue;
            ids.add(message.id);
            older.push(message);
          }
        }
        const list = [...older.toReversed(), ...held.list];
        write(sessionID, list, page.next === undefined, requested, revert, true, held);
        if (page.next === undefined) caughtUp(sessionID);
        return;
      }
      validate(sessionID, prior, page.items);
      first = false;
      /**
       * The store's value at this instant, read the way `adopt` reads it, and not the mirror the
       * subscription fills: `Changed` is delivered asynchronously ("Fires with the new value", the
       * contract's `StoreValue`), while `StoreService` promises one shared in-memory copy that
       * `Get` reads without waiting, so another window's write — an emptied entry included — can be
       * in the value while the mirror still holds what it replaced.
       */
      const held = entryValue(sessionID).Get();
      const ids = new Set(held.list.map((message) => message.id));
      for (const id of held.dropped) ids.add(id);
      const newest = held.newest?.id;
      /** Where the entry's newest sits in this page, or -1 when the page is below it. */
      const anchor = newest === undefined ? -1 : page.items.findIndex((item) => item.id === newest);
      // The walk reads downwards, so everything it gathered is reversed to reach a chronological
      // list. The held array stays in the middle, the page's newer messages in front of it.
      // Rule 7: a complete entry is caught up at the first id it already holds, so its walk keeps
      // only what is newer and nothing below that id; an incomplete one resumes below its oldest,
      // which is the history the rest of the page carries. Whether the entry is complete is the
      // value's own at this instant: another window may have emptied it while this page was on the
      // wire, and an emptied entry is no finished history — the walk restarts from the head instead
      // of writing nothing as that session's transcript.
      // A walk that found the session empty left nothing to anchor on, so no later head could count
      // as newer than it: such an entry is read as unwalked, or it would stay empty for good.
      const complete = held.complete && newest !== undefined;
      /** The messages newer than the entry's newest, in chronological order: the head page's own. */
      const newer =
        anchor < 0
          ? []
          : page.items
              .slice(0, anchor)
              .toReversed()
              .filter((message) => !ids.has(message.id));
      /** The history below the entry's newest this page adds, newest first until it is reversed. */
      const older = complete
        ? []
        : page.items.slice(anchor + 1).filter((message) => !ids.has(message.id));
      // A page carries a copy of every message it holds, but it is only as new as the moment its
      // request was issued, and the host's state only moves forward. So a request issued before the
      // entry's own describes an earlier instant: its copies are dropped and the held ones stand, and
      // the entry keeps its stamp and its revert mark, which are that earlier instant's. A request
      // issued at or after it is the entry's own instant or a later one, which replaces them — that is
      // what lets a step's completion, and a retry's cleared completion, both land (§3.4.2). Two
      // windows issue on the same clock, so this orders them too, but a tie — two requests in one
      // millisecond — is no order at all and resolves as replace: one of the two copies stands, and
      // nothing says which request saw the later host state, so the last write wins until a page
      // issued after both lands.
      const earlier = page.at < held.requested;
      requested = earlier ? held.requested : page.at;
      revert = earlier ? held.revert : page.revert;
      const carried = new Map(page.items.map((message) => [message.id, message]));
      const current = held.list.map((message) => {
        const copy = carried.get(message.id);
        return copy === undefined || earlier ? message : copy;
      });
      const list = [...older.toReversed(), ...current, ...newer];
      const reached = page.next === undefined;
      write(sessionID, list, complete || reached, requested, revert, true, held);
      written = list[0]?.id ?? "";
      if (reached || complete) {
        caughtUp(sessionID);
        return;
      }
      if (!gateOpen() || rootID !== root) return;
      cursor = page.next;
    }
  }

  /** @param {string} sessionID */
  function reread(sessionID) {
    again.add(sessionID);
    moved.add(sessionID);
  }

  /** @param {string} sessionID */
  function caughtUp(sessionID) {
    if (!moved.has(sessionID)) again.delete(sessionID);
  }

  /**
   * The next session of the family with something left to read, or undefined. A complete entry asks
   * for nothing; a reconnect or a change asks once more for the head of an entry it names.
   *
   * @returns {string | undefined}
   */
  function nextSession() {
    for (const sessionID of paged) {
      if (denied.has(sessionID)) continue;
      if (again.has(sessionID)) return sessionID;
      const entry = entries.get(sessionID);
      if (entry === undefined || !entry.complete) return sessionID;
    }
    return undefined;
  }

  /**
   * Advances the history pass: one session at a time, on the host's scheduler, only while the gate is
   * open. A pass that gave up on a session leaves it to the next trigger, never to a timer.
   *
   * @returns {void}
   */
  function step() {
    if (walking !== 0 || !gateOpen()) return;
    const sessionID = nextSession();
    const root = rootID;
    if (sessionID === undefined || root === null) return;
    const generation = (walks += 1);
    walking = generation;
    try {
      spawn(async () => {
        let settled = false;
        try {
          await walk(sessionID, root);
          settled = true;
        } finally {
          // A walk that threw is that session's failure alone: it is given up until the next
          // trigger, and the pass goes on to the others instead of meeting it first every time.
          if (!settled) denied.add(sessionID);
          // Only the walk still owning the slot may free it: a superseded one would otherwise
          // clear the marker of the walk that replaced it.
          if (walking === generation) walking = 0;
          if (walking === 0) step();
        }
      });
    } catch (error) {
      // A spawn that throws synchronously never starts the walk, so its own finally cannot free
      // the slot; without this, one failed start would block every later walk.
      if (walking === generation) walking = 0;
      throw error;
    }
  }

  /** Starts a pass, forgetting what the previous one gave up on. */
  function pump() {
    denied.clear();
    step();
  }

  /** The route generation: a parent read started for an older route never wins. */
  let routeGeneration = 0;
  /** The host's last route was none while its active tab still held the family. */
  let routeLost = false;

  /**
   * Whether a session belongs to the family this window already holds: its root, a card, or a
   * session below them. The held family is what keeps a member a member when the store no longer
   * loads it.
   *
   * @param {string} sessionID
   * @returns {boolean}
   */
  function held(sessionID) {
    return rootID !== null && (sessionID === rootID || paged.includes(sessionID));
  }

  /**
   * Shows one family: leaves the one on screen, clears what described it, adopts the new root and
   * starts its read. The routed id is kept whatever the root is.
   *
   * @param {string | null} root
   * @param {string} currentID
   * @param {string} server
   * @returns {void}
   */
  function showFamily(root, currentID, server) {
    leave(rootID);
    meta.clear();
    entries.clear();
    members = [];
    paged = [];
    nested = new Map();
    ready = false;
    jobsGeneration += 1;
    jobsDue = true;
    keepJobs(undefined);
    denied.clear();
    again.clear();
    moved.clear();
    rootID = root;
    routedID = currentID;
    serverID = server;
    if (root === null) {
      changed.Fire();
      return;
    }
    join(root);
    readFamilyOf(root);
    changed.Fire();
  }

  /**
   * Resolves the ancestors the window's store cannot walk, by asking the get route for one session
   * at a time. The answer is the family's root, or the furthest ancestor the store knew when a read
   * fails. A route that changed while a read was on the wire makes its answer stale: it is dropped,
   * never applied over the newer route.
   *
   * @param {string} start the routed session's id
   * @param {string} furthest the furthest ancestor the store could reach
   * @param {number} generation
   * @returns {void}
   */
  function resolveAncestors(start, furthest, generation) {
    spawn(async () => {
      let root = furthest;
      let id = start;
      const seen = new Set();
      for (;;) {
        if (generation !== routeGeneration) return;
        if (seen.has(id)) break;
        seen.add(id);
        const known = Sessions.Get(id);
        if (known !== null && known !== undefined) {
          root = known.id;
          if (known.parentId === undefined) break;
          id = known.parentId;
          continue;
        }
        const answer = await Server.RequestAsync(
          "GET",
          SESSION_PREFIX + "/" + encodeURIComponent(id),
          undefined,
          READ,
        );
        if (generation !== routeGeneration) return;
        if (!answer.ok) break;
        // SAFETY: the get route answers `{ data: Session.Info }` (protocol session.ts:279-300);
        // only the record's id and its parent are read here, and a body without them ends the walk.
        const body =
          /** @type {Readonly<{ data?: Readonly<{ id?: string, parentID?: string }> }>} */ (
            answer.json
          );
        const info = body?.data;
        if (info === undefined || info.id === undefined) break;
        root = info.id;
        if (info.parentID === undefined) break;
        id = info.parentID;
      }
      if (generation !== routeGeneration) return;
      showFamily(root, routedID, serverID);
    });
  }

  /**
   * The route changed: follow the family it names. A member of the family this window holds keeps
   * that family, so only the current id moves and no transcript is released or paged again. A
   * session outside it is rooted by walking the store's parent chain; when a parent is not loaded,
   * the get route names the ancestors before any family is shown. Reads are the host's own, so
   * this is the one part of `start` that runs before the listeners.
   *
   * @param {Session | null | undefined} session
   * @returns {void}
   */
  function route(session) {
    const routed = session ?? Sessions.Routed();
    // For about 100 ms, often after a click, the host answers no routed session and no open one
    // while it keeps showing the same session (2.6.7): the tab strip still says which. Releasing the
    // family here would blank the panel and read all of it again.
    routeLost = (routed === null || routed === undefined) && tabShows();
    if (routeLost) return;
    routeGeneration += 1;
    const generation = routeGeneration;
    if (routed === null || routed === undefined) {
      routedID = "";
      if (rootID === null) changed.Fire();
      else showFamily(null, "", "");
      return;
    }
    const walk = rootWalk(routed, (id) => Sessions.Get(id));
    // Opening another member of the held family keeps it. The family knows its members even when
    // the store no longer loads their records, and the store knows them before the family's own
    // read has named any.
    if (held(routed.id) || (walk.pending === undefined && walk.root.id === rootID)) {
      if (routedID === routed.id) return;
      routedID = routed.id;
      changed.Fire();
      return;
    }
    if (walk.pending === undefined) {
      showFamily(walk.root.id, routed.id, routed.serverId ?? "");
      return;
    }
    // The store cannot reach the family's root. Show no family until the server names it: the
    // child alone is not the family, and adopting it would release the real one.
    showFamily(null, routed.id, routed.serverId ?? "");
    resolveAncestors(routed.id, walk.root.id, generation);
  }

  /**
   * A request or a question was asked or answered. Only the named session's lists move, and only a
   * family member redraws; an event naming none moves every list. `form.created` carries its
   * session inside the form.
   *
   * @param {ServerEvent} event
   * @returns {void}
   */
  function inboxEvent(event) {
    // SAFETY: the `permission.*` and `form.*` payloads name their session at the top, or in the
    // `form` they carry; nothing else is read.
    const payload =
      /** @type {Readonly<{ sessionID?: string, form?: Readonly<{ sessionID?: string }> }>
       *   | undefined} */ (event.data);
    const sessionID = payload?.sessionID ?? payload?.form?.sessionID;
    if (sessionID === undefined) {
      askedUnnamed += 1;
      changed.Fire();
      return;
    }
    asked.set(sessionID, (asked.get(sessionID) ?? 0) + 1);
    const member =
      sessionID === rootID ||
      members.includes(sessionID) ||
      (rootID !== null && Sessions.Get(sessionID)?.parentId === rootID);
    if (member) changed.Fire();
  }

  /**
   * Whether the window's active tab holds the session the held family was routed from, or its root.
   *
   * @returns {boolean}
   */
  function tabShows() {
    if (routedID === "") return false;
    return Tabs.List().some(
      (tab) => tab.active && (tab.sessionId === routedID || tab.sessionId === rootID),
    );
  }

  /**
   * A connection changed. Coming back means every version is stale: the cached reads are dropped, the
   * held history is re-validated from each head rather than resumed from a cursor (§3.4.4), the
   * family and its nested records are read once, and the subscription and the registry are both left
   * alone. A family sitting idle through the gap keeps nothing stale on screen that way.
   *
   * @param {boolean} up
   * @returns {void}
   */
  function reconnect(up) {
    if (up === connected) return;
    connected = up;
    if (up) {
      Server.Invalidate(SESSION_PREFIX);
      epoch += 1;
      // A server restart loses jobs without an event, so the held list says nothing any more.
      jobsGeneration += 1;
      jobsDue = true;
      keepJobs(undefined);
      for (const [sessionID, entry] of entries) {
        if (entry.count > 0) reread(sessionID);
      }
      if (rootID !== null) readFamilyOf(rootID);
      pump();
    }
    changed.Fire();
  }

  /**
   * Reads the route, subscribes once for the half's life, then starts the passes (§3.4).
   *
   * @returns {void}
   */
  function start() {
    const routed = Sessions.Routed();
    Sessions.RoutedChanged.Connect((session) => route(session));
    // A tab that closes while the route is lost sends no further route event.
    Tabs.Changed.Connect(() => {
      if (routeLost) route(null);
    });
    Sessions.Changed.Connect((session) => {
      if (session.id !== rootID && !paged.includes(session.id)) return;
      // The list answers cost, usage, status and revert, and the head page carries a new message: both
      // re-read, and neither is re-armed by a timer.
      reread(session.id);
      if (rootID !== null) readFamilyOf(rootID);
      pump();
    });
    const recatalog = () => {
      catalogVersion += 1;
      changed.Fire();
    };
    Models.Changed.Connect(recatalog);
    for (const type of CATALOG_EVENTS) Server.OnEvent(type).Connect(recatalog);
    for (const type of INBOX_EVENTS) Server.OnEvent(type).Connect((event) => inboxEvent(event));
    Server.OnEvent("experimental.job").Connect((event) => jobEvent(jobRef(event.data?.info)));
    Server.Connected.Connect((up) => reconnect(up));
    App.VisibilityChanged.Connect((shown) => {
      visible = shown;
      if (shown) pump();
    });
    App.HostWindowClosed.Connect(() => commit(holdings()));
    ctx.Disposing.Connect(() => {
      leave(rootID);
      rootID = null;
      members = [];
      paged = [];
      nested = new Map();
      meta.clear();
      entries.clear();
      awaited.clear();
      jobsGeneration += 1;
      jobs = undefined;
    });
    route(routed);
    pump();
  }

  return {
    start,
    changed,
    jobsChanged,
    /**
     * The activity words of each card with a running background job, from the records this window
     * holds: an owner it cannot place counts for the root.
     *
     * @returns {ReadonlyMap<string, string>}
     */
    background: () =>
      backgroundWork(
        jobs,
        rootID ?? "",
        (id) => meta.get(id)?.parentID ?? Sessions.Get(id)?.parentId,
      ),
    /**
     * The root of the family the route shows, or null while it names none or its ancestors are
     * still being resolved: the one root the panel, the pill and the live layer read.
     *
     * @returns {string | null}
     */
    root: () => rootID,
    /**
     * How many awaited reads have landed: part of a memoized view's version. It asks again only for
     * the reads still on their way, so a settled view costs no read, and every landing within one
     * frame is one step: one rebuild per frame, not one per read.
     *
     * @returns {number}
     */
    landed() {
      let settled = false;
      for (const [path, version] of [...awaited]) {
        if (readAt(path, version).status !== "loading") settled = true;
      }
      if (settled) landings += 1;
      return landings;
    },
    /**
     * The panel's own `PanelProps.active`: the tab is selected, which is one of the gate's two inputs.
     *
     * @param {boolean} active
     * @returns {void}
     */
    panel(active) {
      if (panelActive === active) return;
      panelActive = active;
      changed.Fire();
      if (active) pump();
    },
    /**
     * One more head read of a session, the same one `Sessions.Changed` asks for and under the same
     * gate: the live layer's step boundary needs the version that moves when that step's own
     * assistant message completes, and no event may start a walk of its own (§3.4.2).
     *
     * @param {string} sessionID
     * @returns {void}
     */
    refresh(sessionID) {
      reread(sessionID);
      pump();
    },
    /**
     * The routed family, or undefined until its root's own record has landed.
     *
     * @returns {Family | undefined}
     */
    family() {
      const root = rootID === null ? undefined : meta.get(rootID);
      if (root === undefined) return undefined;
      const children = [];
      for (const sessionID of members) {
        if (sessionID === root.id) continue;
        const record = meta.get(sessionID);
        if (record !== undefined) children.push(record);
      }
      return {
        root,
        children,
        // The sessions below the children feed the family's cost and usage and nothing else: no card
        // and no lane of their own (P54).
        descendants: [...nested.values()],
        currentID: routedID === "" ? root.id : routedID,
        complete: ready,
        connected,
        jobs,
      };
    },
    /**
     * The files one range changed, read once per range and keyed by it. A range that spans a location
     * change is rejected by the server, and a rejected range reads as unknown — never as no files.
     *
     * @param {string} sessionID
     * @param {DiffRange | undefined} range
     * @returns {readonly ChangedFile[] | undefined}
     */
    diff(sessionID, range) {
      if (range === undefined) return undefined;
      const path =
        SESSION_PREFIX +
        "/" +
        encodeURIComponent(sessionID) +
        "/diff?from=" +
        encodeURIComponent(range.from) +
        "&to=" +
        encodeURIComponent(range.to);
      return listAt(path, epoch + ":" + range.at);
    },
    session: {
      /**
       * @param {string} sessionID
       * @returns {Member | undefined}
       */
      get: (sessionID) => meta.get(sessionID),
      /**
       * The root of the family a session belongs to: the family on screen for any member of it,
       * held or not loaded any more, and otherwise the furthest ancestor the window's store can
       * walk. A session the window has never loaded is its own root: the furthest ancestor it
       * knows is all there is.
       *
       * @param {string} sessionID
       * @returns {string}
       */
      root: (sessionID) => {
        if (rootID !== null && held(sessionID)) return rootID;
        const session = Sessions.Get(sessionID);
        return session === null || session === undefined
          ? sessionID
          : rootOf(session, (id) => Sessions.Get(id)).id;
      },
      /**
       * @param {string} sessionID
       * @returns {readonly string[]}
       */
      family: (sessionID) => members.filter((held) => held !== sessionID),
      /**
       * @param {string} sessionID
       * @returns {number}
       */
      cost: (sessionID) => meta.get(sessionID)?.cost ?? 0,
      /**
       * `running` is the host's own busy flag: a turn is running, not a reply streaming.
       *
       * @param {string} sessionID
       * @returns {"idle" | "running"}
       */
      status: (sessionID) => (Sessions.Get(sessionID)?.busy === true ? "running" : "idle"),
      message: {
        /**
         * @param {string} sessionID
         * @returns {readonly Message[]}
         */
        list: (sessionID) => entries.get(sessionID)?.list ?? EMPTY.list,
      },
      permission: {
        /**
         * @param {string} sessionID
         * @returns {readonly PendingInput[] | undefined}
         */
        list: (sessionID) => inbox(sessionID).permissions,
      },
      form: {
        /**
         * @param {string} sessionID
         * @returns {readonly PendingInput[] | undefined}
         */
        list: (sessionID) => inbox(sessionID).forms,
      },
    },
    location: {
      agent: {
        /**
         * @param {PublicLocation | undefined} location
         * @returns {readonly AgentRecord[] | undefined}
         */
        list: (location) => catalogOf("/api/agent", location),
      },
      model: {
        /**
         * @param {PublicLocation | undefined} location
         * @returns {readonly ModelRecord[] | undefined}
         */
        list: (location) => catalogOf("/api/model", location),
      },
      provider: {
        /**
         * @param {PublicLocation | undefined} location
         * @returns {readonly ProviderRecord[] | undefined}
         */
        list: (location) => catalogOf("/api/provider", location),
      },
    },
  };
}

module.exports = { createFleetData };
