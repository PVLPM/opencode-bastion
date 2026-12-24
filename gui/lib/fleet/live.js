// Agent Fleet's live layer for the window half: the window's one session-event subscription, and
// the one projection that turns what it delivers into the parts the bundled model reads (§3.4.2).
//
// The layer never reads. An event moves state and asks for a redraw; the versions stay the
// consistency path, and every value the panel shows still comes from the adapter
// (`gui/lib/fleet/data.js`), which this layer hands on with the projection applied. Four rules
// follow from the host's delivery contract, and each one is made here:
//
// - **One subscription.** `Server.OnEvent` pushes a listener per call for the whole life of the
//   window half, so a second call would deliver every event twice. `start` subscribes once and a
//   reconnect clears the projection, never the wiring (§3.4.4).
// - **Forward only, once each.** Delivery is lossy, not batched: a dormant plugin's events are
//   buffered (256, oldest dropped) and replayed when the window next wakes, while a hidden window
//   receives its events one at a time (and Desktop 2.6.6 masks streaming ticks for hidden
//   siblings). So a part moves along the transcript's own ladder and never back, an event is
//   applied once by its `(type, message, tool)` key, and an event whose assistant message the read
//   has already moved past is dropped.
// - **A batch fires no beam.** A beam is an observation of a transition while someone could see
//   it, so a delivery of more than one event, a hidden window and the first delivery after a wake
//   all update the state and advance the detector without creating one.
// - **The overlay stands in only while its message is open.** A step boundary names the
//   `messagesVersion` it saw and the adapter re-reads that session once; a message the read shows
//   completed is the read's, so what the events knew about it is dropped there and no event is what
//   does it. A part one read carried and a later read of the same message does not belongs to an
//   attempt that is gone, so the later read drops it too, and forgets the events it applied with it,
//   so a retry that reuses that place still shows from its own first event. The route is the
//   adapter's own record, so another family clears the projection when the route moves rather than
//   when an event happens to name it.
//
// The event payload shapes are the design's assumed ones (§3.4.2, read off the public session-event
// manifest); the live probe (T3b) confirms them against the real host. Every one is read through
// the `Payload` typedef below and written through `project`, so a shape correction is one typedef
// and one projection rather than a hunt through the layer.

const {
  detectBeams,
  jsonText,
  subagentCalls,
  TOOL_STATE_RANK,
  underOverlay,
} = require("../model.bundle.js");

/** One prefix covers every event the projection reads: filtering by type in JS keeps one listener. */
const SESSION_EVENTS = "session.";

/** The three tool namespaces, spelled once: `session.tool.input.started` and its neighbours. */
const TOOL_EVENTS = "session.tool.";

/** How long a beam waits for its child's card row before it is dropped unseen. */
const HELD_BEAM_MS = 10_000;

/** The most beams held at once while no card row exists for their child yet. */
const HELD_BEAM_MAX = 8;

/**
 * The two namespaces a text or reasoning part's events live in: the ones whose part carries no id,
 * only the message and the ordinal its events number it with (`session-event.ts:406-490`).
 */
const LINE_EVENTS = Object.freeze(["session.text.", "session.reasoning."]);

/**
 * Whether an event describes a text or reasoning part. Those parts carry no tool id and no status,
 * and only a reasoning one carries a time; the activity line's newest part is what they feed (P38).
 *
 * @param {string} type
 * @returns {boolean}
 */
function isLine(type) {
  return LINE_EVENTS.some((prefix) => type.startsWith(prefix));
}

/**
 * The events that end a step: each names the read the projection waits for (§3.4.2). A step's own
 * assistant message completing is what moves the session's `messagesVersion`, and an execution ends
 * the turn that message belongs to.
 *
 * @param {string} type
 * @returns {boolean}
 */
function isBoundary(type) {
  return (
    type === "session.step.ended" ||
    type === "session.step.failed" ||
    type.startsWith("session.execution.")
  );
}

/**
 * A tool part's place in its message's overlay: its tool id, under the namespace its own kind spells.
 *
 * @param {string} toolID
 * @returns {string}
 */
function toolKey(toolID) {
  return "tool:" + toolID;
}

/**
 * A text or reasoning part's place in its message's overlay: its type and the ordinal its events
 * number it with, which is its whole identity — such a part carries no id.
 *
 * @param {string} kind
 * @param {number} ordinal
 * @returns {string}
 */
function lineKey(kind, ordinal) {
  return kind + ":" + ordinal;
}

/**
 * The tail every `seen` key of one part shares: its message and the part's own identity, which is the
 * suffix of the key `toolKey` or `lineKey` spells for it. An event is applied once by its
 * `(type, message, tool)` key, so the type is the only part that varies, and one part's applied
 * events are what this tail finds again when a read drops the part.
 *
 * @param {string} messageID
 * @param {string} key the part's overlay key
 * @returns {string}
 */
function seenTail(messageID, key) {
  return "\n" + messageID + "\n" + key.slice(key.indexOf(":") + 1);
}

/**
 * The tool part an overlay holds under a key, if it holds one: a key says which kind it names, so the
 * other kind is never under it.
 *
 * @param {MessageOverlay} overlay
 * @param {string} key
 * @returns {OverlayTool | undefined}
 */
function toolAt(overlay, key) {
  const held = overlay.parts.get(key);
  return held === undefined || held.type !== "tool" ? undefined : held;
}

/**
 * @param {MessageOverlay} overlay
 * @param {string} key
 * @returns {OverlayLine | undefined}
 */
function lineAt(overlay, key) {
  const held = overlay.parts.get(key);
  return held === undefined || held.type === "tool" ? undefined : held;
}

/**
 * Whether the overlay's copy of a line part describes a later instant than the read's: a reasoning
 * part its events have ended while the read still has it open. Nothing else can be ahead of the read
 * here — a text part carries no time at all — so every other copy stays the read's.
 *
 * @param {Assistant["content"][number]} part
 * @param {OverlayLine} live
 * @returns {boolean}
 */
function laterLine(part, live) {
  if (part.type !== "reasoning" || live.type !== "reasoning") return false;
  if (live.time.completed === undefined) return false;
  return part.time?.completed === undefined;
}

/**
 * @typedef {import("./data.js").FleetData} Adapter
 * @typedef {Adapter & Readonly<{ refresh: (sessionID: string) => void }>} Data
 *
 * A transcript item as the bundled model reads it: the same list the adapter holds, typed by what
 * the model dereferences rather than by the two fields the adapter reads itself.
 *
 * @typedef {NonNullable<Parameters<typeof subagentCalls>[0]>[number]} TranscriptMessage
 * @typedef {readonly TranscriptMessage[]} Transcript
 * @typedef {Extract<TranscriptMessage, { type: "assistant" }>} Assistant
 * @typedef {Extract<Assistant["content"][number], { type: "tool" }>} ToolPart
 * @typedef {Extract<ToolPart["state"], { status: "running" }>} RunningState
 * @typedef {RunningState["input"]} ToolInput
 * @typedef {RunningState["metadata"]} ToolMetadata
 * @typedef {ReturnType<typeof detectBeams>[number]} Beam
 * @typedef {ReturnType<typeof subagentCalls>} Calls
 * @typedef {NonNullable<ReturnType<Data["session"]["get"]>>} Member
 *
 * The read seam: the adapter's own surface, with the transcript typed as the model reads it,
 * because the overlay merges into that one list and the view builds from it.
 *
 * @typedef {Omit<Data, "session"> & Readonly<{ session: Omit<Data["session"], "message"> &
 *   Readonly<{ message: Readonly<{ list: (sessionID: string) => Transcript }> }> }>} Seam
 *
 * One event's payload, as §3.4.2 assumes it: every event carries its session, a tool event its
 * assistant message, id and name, and a text or reasoning event its message and the ordinal of the
 * part it describes. Each remaining field is filled by the one event that carries it. No session
 * event carries a timestamp (`session-event.ts:29-31`).
 *
 * @typedef {Readonly<{
 *   sessionID: string,
 *   assistantMessageID: string | undefined,
 *   id: string | undefined,
 *   ordinal: number | undefined,
 *   name: string | undefined,
 *   input: ToolInput | undefined,
 *   metadata: ToolMetadata | undefined,
 *   cost: number | undefined,
 *   tokens: Member["tokens"] | undefined,
 *   inboxID: string | undefined,
 *   item: InboxItem | undefined,
 * }>} Payload
 *
 * The one thing the projection reads of an admitted inbox item: its kind, and for a subagent's
 * returned result the metadata that names the child. Its text and description are never read or
 * kept (AGENTS.md).
 *
 * @typedef {Readonly<{
 *   type: string,
 *   payload: Readonly<{
 *     metadata?: Readonly<{
 *       source?: Parameters<typeof jsonText>[0],
 *       childID?: Parameters<typeof jsonText>[0],
 *     }>,
 *   }> | undefined,
 * }>} InboxItem
 *
 * One overlay tool part's state: the transcript's own tag, with the input the events that reached it
 * carry. A streaming part's input is the raw fragment string (`session-message.ts:135-140`); every
 * state past it carries the input object and the metadata the later events filled (`:141-172`).
 *
 * @typedef {Readonly<{ status: "streaming", input: string }> |
 *   Readonly<{ status: "running" | "completed" | "error", input: ToolInput,
 *     metadata: ToolMetadata }>} OverlayState
 *
 * One overlay tool part: the transcript's own tool tag plus the four fields the model dereferences
 * (`activity.ts` reads `state.status`/`state.input`/`time`, `delegations.ts` reads
 * `state.metadata.sessionID` and `time`). The variant fields no row reads — a completed part's
 * `content`, an error part's `error` — are the transcript's to carry, not the projection's.
 *
 * @typedef {Readonly<{
 *   id: string,
 *   type: "tool",
 *   name: string,
 *   state: OverlayState,
 *   time: Readonly<{ created: number, ran?: number }>,
 * }>} OverlayTool
 *
 * One overlay text or reasoning part: the read's own part type and instant, and no text of its own —
 * `text` is empty because the projection holds no line's content (AGENTS.md) and no row reads it. A
 * text part carries no time (`session-message.ts:200-207`); `deriveActivity` words a reasoning one by
 * its two instants (`activity.ts:231-233`).
 *
 * @typedef {Readonly<{ type: "text", text: "" }> |
 *   Readonly<{ type: "reasoning", text: "",
 *     time: Readonly<{ created: number, completed?: number }> }>} OverlayLine
 *
 * @typedef {OverlayTool | OverlayLine} OverlayPart
 *
 * One assistant message's overlay: every part its events opened, each under a key its own kind spells
 * — a tool by its tool id, a line by its type and the ordinal its events number it with — in one map,
 * so the map's insertion order is the order the parts arrived. That order is what the merge appends a
 * part the read has not published in, and the activity line words the last part, so a tool opened
 * after a reasoning part has to stay after it (P38). `published` names the overlay keys a read has
 * carried, so a part of them a later read of the same message no longer carries is one the step
 * abandoned: that read drops it instead of appending it after its own parts, and forgets the key and
 * the events it applied with it — the events that open that key again belong to the new attempt, and
 * show from its first one until a read carries them.
 *
 * @typedef {Readonly<{ parts: Map<string, OverlayPart>, published: Set<string> }>} MessageOverlay
 *
 * The end of one delivery, as the host schedules it: `task.defer` runs at the end of the current
 * handler or event batch (`api.md:45-55`), which is what makes a batch countable.
 *
 * @typedef {(run: () => void) => void} Defer
 */

/**
 * @param {WindowContext} ctx
 * @param {Data} data the read seam the view builds from, and the adapter that owns it
 * @param {Defer} defer the host's own end-of-batch scheduling
 * @param {(beam: Beam) => void} onBeam what the view does with an observed transition
 * @returns {Readonly<{ fleet: Seam, start: () => void }>}
 */
function createFleetLive(ctx, data, defer, onBeam) {
  const Server = ctx.GetService("Server");
  const Sessions = ctx.GetService("Sessions");
  const App = ctx.GetService("App");

  /**
   * The root the projection currently describes. The route is the adapter's own record, so it is
   * read from there: a route that names another family drops what the projection held as it happens,
   * not when an event happens to name that family (§3.4.3 rule 3).
   */
  /** @type {string | null} */
  let familyRoot = null;
  /** The window's own visibility, latched from `App.VisibilityChanged` (`api.md:394`). */
  let visible = true;
  /** The first delivery after a wake or a restore is a batch, whatever it carries. */
  let woke = false;
  /** Whether the subscription is in place: one for the window half's life (§3.4.2 change 5). */
  let started = false;
  /** Whether this batch's `flush` is already queued. */
  let armed = false;
  /** How many events this batch delivered, and whether any of them wrote something. */
  let count = 0;
  let wrote = false;
  /** The state the beam detector compared against last, once a delivery has advanced it. */
  /** @type {Calls | undefined} */
  let previous;
  /** The subagent calls whose success reported the child still running: 2.6.7 background launches. */
  /** @type {Set<string>} */
  const launched = new Set();
  /** The child results this delivery carried, drained by its flush. */
  /** @type {Array<Readonly<{ childID: string, inboxID: string | undefined }>>} */
  let returns = [];
  /** Beams seen for a child whose card the family does not hold yet, waiting for its row. */
  /** @type {Array<Readonly<{ beam: Beam, at: number }>>} */
  let heldBeams = [];
  /** Numbers the inward beams of returned results that carry no inbox id. */
  let returnSerial = 0;

  /** Every part this window has seen live: a session's assistant messages, each with its overlay. */
  /** @type {Map<string, Map<string, MessageOverlay>>} */
  const parts = new Map();
  /** The digits a step's own events reported, which the read lands at its end. */
  /** @type {Map<string, Readonly<{ cost: number, tokens: Member["tokens"] }>>} */
  const digits = new Map();
  /**
   * The events already applied, so a replay is a no-op (rule 2). It grows for the window half's
   * life: one key per applied event, never bounded. The one prune is `mergeContent`'s, which forgets
   * an abandoned attempt's keys so that a retry reusing its place shows from its own first event;
   * a reconnect replay of those old events can then re-open that abandoned overlay row, and it is
   * the price of the retry working. Bounding the set would trade the replay guarantee for it.
   */
  /** @type {Set<string>} */
  const seen = new Set();
  /** For each session whose step ended: the `messagesVersion` that boundary saw. */
  /** @type {Map<string, number>} */
  const pending = new Map();
  /** The sessions this batch's boundaries asked a re-read for. */
  /** @type {Set<string>} */
  const rereading = new Set();
  /** The window half's event subscription, kept so the half's end can drop it. */
  /** @type {Connection | undefined} */
  let subscription;
  /**
   * Each session's overlay revision: one more number whenever a part of that session's overlay
   * changes. A merged list is remembered under the read and the revision it was built from.
   */
  /** @type {Map<string, number>} */
  const revisions = new Map();
  /** Each session's merged transcript, while its read and its revision both hold. */
  /** @type {Map<string, { base: Transcript, revision: number, list: Transcript }>} */
  const mergedLists = new Map();

  /**
   * One more revision of a session's overlay: every part write goes through here, so a merged
   * list is never handed out for an overlay it does not describe.
   *
   * @param {string} sessionID
   * @returns {void}
   */
  function bump(sessionID) {
    revisions.set(sessionID, (revisions.get(sessionID) ?? 0) + 1);
  }

  /**
   * Forgets everything the projection held. A disconnect, a route change and the half's own end all
   * mean the same thing: what an event said is no longer described by the records on screen, and
   * the next read repaints it (§3.4.4).
   *
   * @param {string | null} root
   * @returns {void}
   */
  function reset(root) {
    familyRoot = root;
    parts.clear();
    digits.clear();
    pending.clear();
    rereading.clear();
    revisions.clear();
    mergedLists.clear();
    launched.clear();
    returns = [];
    heldBeams = [];
    previous = undefined;
  }

  /**
   * One assistant message's overlay, created when the first event writes to it.
   *
   * @param {string} sessionID
   * @param {string} messageID
   * @returns {MessageOverlay}
   */
  function overlayOf(sessionID, messageID) {
    const known = parts.get(sessionID)?.get(messageID);
    if (known !== undefined) return known;
    /** @type {MessageOverlay} */
    const created = { parts: new Map(), published: new Set() };
    const messages = parts.get(sessionID) ?? new Map();
    messages.set(messageID, created);
    parts.set(sessionID, messages);
    return created;
  }

  /**
   * One event's payload, as this layer reads it.
   *
   * @param {ServerEvent} event
   * @returns {Payload}
   */
  function payloadOf(event) {
    // SAFETY: `ServerEvent.data` is `any` in the contract (`api.md:3133-3142`), and the session
    // events behind it are the design's assumed shapes until the live probe reports (§3.4.2).
    return /** @type {Payload} */ (event.data);
  }

  /**
   * One session's transcript as the model reads it. `data.js` types an item to the two fields it
   * reads itself; the route answers session messages, and every row here is derived from them
   * whole.
   *
   * @param {string} sessionID
   * @returns {Transcript}
   */
  function transcript(sessionID) {
    // SAFETY: the transcript route answers `SessionMessageInfo`s (protocol message.ts:105-115); the
    // adapter narrows its own copy to the fields it reads.
    return /** @type {Transcript} */ (data.session.message.list(sessionID));
  }

  /**
   * Whether the read already knows more than this event does: the transcript holds the event's
   * assistant message and is no longer at it, so a page written after the event was published what
   * the event has to say (rule 3).
   *
   * @param {string} sessionID
   * @param {string} messageID
   * @returns {boolean}
   */
  function stale(sessionID, messageID) {
    const list = transcript(sessionID);
    const newest = list[list.length - 1];
    if (newest === undefined || newest.id === messageID) return false;
    return list.some((message) => message.id === messageID);
  }

  /**
   * One tool part, moved forward by one event, or undefined when the event cannot move it. The ladder
   * is per part: a replayed `.input.started` after a `.success` is ignored, and an equal state only
   * fills the fields the event carries (§3.4.2).
   *
   * @param {string} type
   * @param {OverlayTool} held
   * @param {Payload} payload
   * @param {number} at the arrival clock
   * @returns {OverlayTool | undefined}
   */
  function project(type, held, payload, at) {
    if (TOOL_STATE_RANK[held.state.status] > TOOL_STATE_RANK.running) return undefined;
    // A session event carries a tool's input only once it is known, and a part that is not streaming
    // always has one (`session-message.ts:141-149`): an absent one is the empty object. A streaming
    // part knows neither yet.
    const known = held.state.status === "streaming" ? { input: {}, metadata: {} } : held.state;
    const input = payload.input ?? known.input;
    const metadata = payload.metadata ?? known.metadata;
    const time = { created: held.time.created, ran: held.time.ran ?? at };
    switch (type) {
      case "session.tool.called":
      case "session.tool.progress":
        return { ...held, state: { status: "running", input, metadata }, time };
      case "session.tool.success":
        return { ...held, state: { status: "completed", input, metadata }, time };
      case "session.tool.failed":
        return { ...held, state: { status: "error", input, metadata }, time };
      default:
        return undefined;
    }
  }

  /**
   * One tool event, projected into its part. Nothing here reads: the part lands in the overlay, and
   * `merged` is what the model sees it through (§3.4.2).
   *
   * @param {string} type
   * @param {Payload} payload
   * @param {number} at
   * @returns {void}
   */
  function tool(type, payload, at) {
    const { assistantMessageID: messageID, id: toolID, name } = payload;
    if (messageID === undefined || toolID === undefined) return;
    if (stale(payload.sessionID, messageID)) return;
    const place = toolKey(toolID);
    const key = type + seenTail(messageID, place);
    if (seen.has(key)) return;
    const overlay = parts.get(payload.sessionID)?.get(messageID);
    const held = overlay === undefined ? undefined : toolAt(overlay, place);
    if (held === undefined) {
      // `.input.started` is the one event that names a part, and every later event needs that name
      // to classify it: a batch whose oldest events were dropped opens nothing, as 0.2.2 did.
      if (type !== "session.tool.input.started" || name === undefined) return;
      /** @type {OverlayTool} */
      const opened = {
        id: toolID,
        type: "tool",
        name,
        state: { status: "streaming", input: "" },
        time: { created: at },
      };
      overlayOf(payload.sessionID, messageID).parts.set(place, opened);
      bump(payload.sessionID);
      seen.add(key);
      wrote = true;
      return;
    }
    const next = project(type, held, payload, at);
    if (next === undefined) return;
    // 2.6.7's subagent tool returns as soon as its child is launched, with `metadata.status` still
    // "running": that success is the launch, not the child returning. The call keeps looking
    // running to the beam detector until the child's result reaches the root's inbox instead.
    if (
      type === "session.tool.success" &&
      held.name === "subagent" &&
      next.state.status === "completed" &&
      next.state.metadata["status"] === "running"
    ) {
      launched.add(toolID);
    }
    overlayOf(payload.sessionID, messageID).parts.set(place, next);
    bump(payload.sessionID);
    seen.add(key);
    wrote = true;
  }

  /**
   * One line part, moved forward by one event. A reasoning part opens on its `started` and its
   * fragments and completes once on its `ended`, so a replay cannot clear that completion. A text part
   * has no state to advance at all: the activity line words it by its message's own `completed`
   * (`activity.ts:235-236`), so every event of one text part says the same thing.
   *
   * @param {string} type
   * @param {OverlayLine | undefined} held
   * @param {number} at
   * @returns {OverlayLine}
   */
  function lineState(type, held, at) {
    if (!type.startsWith("session.reasoning.")) return held ?? { type: "text", text: "" };
    /** A line part's key carries its type, so a held copy here is the reasoning one. */
    const time = held?.type === "reasoning" ? held.time : undefined;
    if (!type.endsWith(".ended")) {
      return held ?? { type: "reasoning", text: "", time: { created: at } };
    }
    return { type: "reasoning", text: "", time: { created: time?.created ?? at, completed: at } };
  }

  /**
   * One text or reasoning event, projected into its part. The events number the parts they describe
   * (`ordinal`) because such a part carries no id, and no text is ever held: the part is its type and,
   * for reasoning, the instants it started and ended. Nothing here reads (§3.4.2).
   *
   * @param {string} type
   * @param {Payload} payload
   * @param {number} at
   * @returns {void}
   */
  function line(type, payload, at) {
    const { assistantMessageID: messageID, ordinal } = payload;
    if (messageID === undefined || ordinal === undefined) return;
    if (stale(payload.sessionID, messageID)) return;
    /** The part's whole identity: its type and the ordinal its events number it with. */
    const kind = type.startsWith("session.reasoning.") ? "reasoning" : "text";
    const place = lineKey(kind, ordinal);
    const key = type + seenTail(messageID, place);
    if (seen.has(key)) return;
    const overlay = parts.get(payload.sessionID)?.get(messageID);
    const held = overlay === undefined ? undefined : lineAt(overlay, place);
    const next = lineState(type, held, at);
    if (next === held) return;
    overlayOf(payload.sessionID, messageID).parts.set(place, next);
    bump(payload.sessionID);
    seen.add(key);
    wrote = true;
  }

  /**
   * One `session.inbox.enqueued` delivery for the root: when it admits a synthetic subagent
   * result, the child that returned is queued for this delivery's flush. Only the item's kind and
   * its metadata's `source` and `childID` are read; the item's text and description are never
   * read, kept or logged.
   *
   * @param {Payload} payload
   * @returns {void}
   */
  function returned(payload) {
    const item = payload.item;
    if (item === undefined || item.type !== "synthetic") return;
    const metadata = item.payload === undefined ? undefined : item.payload.metadata;
    if (metadata === undefined || metadata.source !== "subagent") return;
    const childID = jsonText(metadata.childID);
    if (childID === undefined || childID === "") return;
    const inboxID = payload.inboxID;
    if (inboxID !== undefined) {
      const key = "session.inbox.enqueued\n" + inboxID;
      if (seen.has(key)) return;
      seen.add(key);
    }
    returns.push({ childID, inboxID });
  }

  /**
   * `session.usage.updated`: the digits a step has reached so far. The root, a direct child and a
   * descendant all report it — the family's own cost is summed from these, and the transcript that
   * carries a descendant's usage is its own (§3.4.2).
   *
   * @param {Payload} payload
   * @returns {void}
   */
  function usage(payload) {
    const { cost, tokens } = payload;
    if (cost === undefined || tokens === undefined) return;
    if (!inFamily(payload.sessionID)) return;
    digits.set(payload.sessionID, { cost, tokens });
    wrote = true;
  }

  /**
   * A step or an execution boundary. Its version names what the overlay may be dropped against, and
   * the re-read that produces that version is asked for here: one per session per delivery, so a
   * batch of boundaries costs one read (§3.4.2).
   *
   * @param {string} sessionID
   * @returns {void}
   */
  function boundary(sessionID) {
    if (!inFamily(sessionID)) return;
    const version = Sessions.Get(sessionID)?.messagesVersion;
    // A session the window's own store does not hold has no version to name, and nothing but the
    // read can say what it completed: that reconcile waits for a boundary that can.
    if (version === undefined) return;
    pending.set(sessionID, version);
    rereading.add(sessionID);
  }

  /**
   * The step-boundary reconcile: the digits a step's events reported are dropped once a page newer
   * than the boundary that named them has landed, because that page carries the same numbers itself.
   * The read is what moves the version; the event only says which version to wait for (§3.4.2).
   *
   * @param {string} sessionID
   * @returns {void}
   */
  function reconcile(sessionID) {
    const at = pending.get(sessionID);
    if (at === undefined) return;
    const version = Sessions.Get(sessionID)?.messagesVersion;
    if (version === undefined || version === at) return;
    digits.delete(sessionID);
    pending.delete(sessionID);
  }

  /**
   * One open assistant message's content with the overlay applied. A tool part both sides carry keeps
   * the further-along state and an equal state keeps the read's copy, which is the one carrying the
   * transcript's own fields. A text or reasoning part carries no status to weigh: the read's copy
   * stands, and the overlay's only takes its place when the events have ended a reasoning part the
   * read still has open. A part only the overlay carries follows at the end, in arrival order, so the
   * order the events opened parts in is the order the activity line reads them in (P38) — unless a
   * read has carried it before and this one does not: a retry rewrites the step's parts, and the tool
   * of the attempt it abandoned must not word the line any more.
   *
   * @param {Assistant} message
   * @param {MessageOverlay} overlay
   * @returns {Array<Assistant["content"][number] | OverlayPart>}
   */
  function mergeContent(message, overlay) {
    /** @type {Array<Assistant["content"][number] | OverlayPart>} */
    const merged = [];
    /** The overlay's keys this read carries a copy of, in its place. */
    const placed = new Set();
    /** How many text and reasoning parts the read has published: the ordinals the events number by. */
    const ordinals = { text: 0, reasoning: 0 };
    for (const part of message.content) {
      if (part.type === "tool") {
        const key = toolKey(part.id);
        const live = toolAt(overlay, key);
        if (live === undefined) {
          merged.push(part);
          continue;
        }
        placed.add(key);
        overlay.published.add(key);
        merged.push(
          TOOL_STATE_RANK[live.state.status] > TOOL_STATE_RANK[part.state.status] ? live : part,
        );
        continue;
      }
      const ordinal = ordinals[part.type];
      ordinals[part.type] = ordinal + 1;
      const key = lineKey(part.type, ordinal);
      const live = lineAt(overlay, key);
      if (live === undefined) {
        merged.push(part);
        continue;
      }
      placed.add(key);
      overlay.published.add(key);
      merged.push(laterLine(part, live) ? live : part);
    }
    /** The keys a read has carried before and this one does not: the attempt that wrote them is gone. */
    const gone = [];
    for (const [key, live] of overlay.parts) {
      if (placed.has(key)) continue;
      if (overlay.published.has(key)) {
        gone.push(key);
        continue;
      }
      merged.push(live);
    }
    for (const key of gone) {
      overlay.parts.delete(key);
      // The key is the abandoned attempt's, so the next event that opens it is the new one's: keeping
      // it published would drop that part on every read until one carries it.
      overlay.published.delete(key);
      // The events that opened it are that attempt's too, and this is what forgets them: a new
      // attempt reuses the place, and its first event would otherwise read as a replay of the old
      // one's and leave the part showing only from a later event spelled differently. The scan is
      // over the whole `seen` set, once per abandoned part; abandoned parts are rare, so it stays.
      const tail = seenTail(message.id, key);
      for (const event of seen) {
        if (event.endsWith(tail)) seen.delete(event);
      }
    }
    return merged;
  }

  /**
   * One session's transcript with the overlay applied: the list the read published, each open
   * assistant message carrying the parts the model then derives from unchanged. A message the read
   * shows completed is the read's own: the overlay for it is dropped here, where the read says so,
   * so a stale line can never outlive the message it described (§3.4.2).
   *
   * The answer is one frozen list per read and overlay revision: the panel rebuilds many times
   * from one transcript, and the model remembers a derivation by list identity. It is linked to
   * the read it overlays (`underOverlay`), so a derivation an open message cannot change reuses
   * the read's own answer.
   *
   * @param {string} sessionID
   * @returns {Transcript}
   */
  function merged(sessionID) {
    reconcile(sessionID);
    const base = transcript(sessionID);
    const messages = parts.get(sessionID);
    if (messages === undefined) return base;
    const revision = revisions.get(sessionID) ?? 0;
    const held = mergedLists.get(sessionID);
    if (held !== undefined && held.base === base && held.revision === revision) {
      return held.list;
    }
    const list = underOverlay(
      base,
      base.map((message) => {
        if (message.type !== "assistant") return message;
        const overlay = messages.get(message.id);
        if (overlay === undefined) return message;
        if (message.time?.completed !== undefined) {
          messages.delete(message.id);
          return message;
        }
        // SAFETY: the parts are the transcript's own, apart from a settled tool part's variant fields —
        // `state.content`, `state.error` — which the read carries and the projection must not: no row
        // reads them, and this is the one place a projected part becomes part of a session message.
        return /** @type {TranscriptMessage} */ ({
          ...message,
          content: mergeContent(message, overlay),
        });
      }),
    );
    Object.freeze(list);
    mergedLists.set(sessionID, { base, revision, list });
    return list;
  }

  /**
   * The subagent calls the beam detector compares: the merged transcript's own, plus the calls of
   * steps whose assistant message the read has not carried yet. On 2.6.7 a step's tool events
   * reach the window before the head read carries its assistant message, so the overlay is the
   * only place the call exists until the step ends; without it a delegation is first seen once it
   * has already completed and the outward beam is never observed.
   *
   * @param {string} sessionID
   * @returns {Calls}
   */
  function callsOf(sessionID) {
    const base = merged(sessionID);
    const messages = parts.get(sessionID);
    if (messages === undefined || messages.size === 0) return subagentCalls(base);
    /** @type {Set<string>} */
    const known = new Set();
    for (const message of base) {
      if (message.type === "assistant") known.add(message.id);
    }
    /** @type {TranscriptMessage[]} */
    const pending = [];
    for (const [id, overlay] of messages) {
      if (known.has(id)) continue;
      // SAFETY: `subagentCalls` reads only a message's type and each tool part's id, name, state
      // status and metadata.sessionID; an overlay tool part carries those, and a line part of the
      // overlay is not a subagent tool part and is skipped as a read's own line part is.
      pending.push(
        /** @type {TranscriptMessage} */ (
          /** @type {unknown} */ ({ id, type: "assistant", content: [...overlay.parts.values()] })
        ),
      );
    }
    if (pending.length === 0) return subagentCalls(base);
    return subagentCalls([...base, ...pending]);
  }

  /**
   * The calls as the beam detector reads them: a background launch stays "running" until its
   * result comes back. Its success carries `metadata.status: "running"` (the child was launched,
   * not finished), so that completion is no inward beam; the return is observed in the root's
   * inbox instead (`returned`).
   *
   * @param {string} sessionID
   * @returns {Calls}
   */
  function detectorCalls(sessionID) {
    const calls = callsOf(sessionID);
    /** @type {Calls | undefined} */
    let settled;
    for (const [toolID, call] of calls) {
      if (call.status !== "completed" || !launched.has(toolID)) continue;
      if (settled === undefined) settled = new Map(calls);
      settled.set(toolID, { ...call, status: "running" });
    }
    return settled ?? calls;
  }

  /**
   * One record with the digits a step's events reported. The read lands them at the step's end, and
   * the overlay is gone by then, so the digits are the same numbers either way.
   *
   * @param {Member} record
   * @returns {Member}
   */
  function withDigits(record) {
    const reported = digits.get(record.id);
    if (reported === undefined) return record;
    return { ...record, cost: reported.cost, tokens: reported.tokens };
  }

  /**
   * The routed family, every record carrying the digits its step has reached.
   *
   * @returns {ReturnType<Data["family"]>}
   */
  function family() {
    const routed = data.family();
    if (routed === undefined || digits.size === 0) return routed;
    return {
      ...routed,
      root: withDigits(routed.root),
      children: routed.children.map(withDigits),
      descendants: routed.descendants.map(withDigits),
    };
  }

  /**
   * A session as the view reads it, with the step's digits on it.
   *
   * @param {string} sessionID
   * @returns {Member | undefined}
   */
  function session(sessionID) {
    const record = data.session.get(sessionID);
    return record === undefined ? undefined : withDigits(record);
  }

  /**
   * A session's cost: what its step has reported, else what the read last landed.
   *
   * @param {string} sessionID
   * @returns {number}
   */
  function cost(sessionID) {
    return digits.get(sessionID)?.cost ?? data.session.cost(sessionID);
  }

  /**
   * Whether a session belongs to the routed family at all, a descendant included. The adapter's
   * records are the membership test: it keeps exactly the root, the children and the sessions
   * below them (§3.4.2).
   *
   * @param {string} sessionID
   * @returns {boolean}
   */
  function inFamily(sessionID) {
    return data.session.get(sessionID) !== undefined;
  }

  /**
   * The root of the family the route names now, or null when it names none: the adapter owns the
   * resolved root, and its walk answers only while that root is still being resolved.
   *
   * @returns {string | null}
   */
  function routedRoot() {
    const root = data.root();
    if (root !== null) return root;
    const routed = Sessions.Routed();
    return routed === null || routed === undefined ? null : data.session.root(routed.id);
  }

  /**
   * Whether a session is the routed family's root or one of its direct children: the cards and the
   * lanes are the only rows a tool part feeds, and the family list is what names them.
   *
   * @param {string} sessionID
   * @returns {boolean}
   */
  function inCards(sessionID) {
    const root = data.session.root(sessionID);
    // A session whose family is not the one on screen has no card and no lane here, whatever it is
    // to its own family.
    if (root !== familyRoot) return false;
    return sessionID === root || data.session.family(root).includes(sessionID);
  }

  /**
   * Hands one observed beam to the view, or holds it while the child's card row has not landed:
   * the rail draws a beam only on a row it has, so a beam started before the family read names
   * the child would spend its 680 ms unseen. A hold is bounded in count and time and dropped when
   * the panel hides, the session changes or the projection resets.
   *
   * @param {Beam} beam
   * @returns {void}
   */
  function emit(beam) {
    if (inCards(beam.sessionID)) {
      onBeam(beam);
      return;
    }
    heldBeams = heldBeams.filter((held) => held.beam.id !== beam.id);
    if (heldBeams.length >= HELD_BEAM_MAX) heldBeams.shift();
    heldBeams.push({ beam, at: Date.now() });
  }

  /**
   * Releases the held beams whose child has a card now, and drops those past the hold bound. The
   * family read that adds the card fires `data.changed`, which is where this runs.
   *
   * @returns {void}
   */
  function releaseHeld() {
    if (heldBeams.length === 0) return;
    const at = Date.now();
    /** @type {Beam[]} */
    const ready = [];
    /** @type {Array<Readonly<{ beam: Beam, at: number }>>} */
    const waiting = [];
    for (const held of heldBeams) {
      if (at - held.at > HELD_BEAM_MS) continue;
      if (inCards(held.beam.sessionID)) ready.push(held.beam);
      else waiting.push(held);
    }
    heldBeams = waiting;
    for (const beam of ready) onBeam(beam);
  }

  /**
   * The inward beam for one returned result, identified by the inbox item that carried it so a
   * replay of that item cannot draw a second one.
   *
   * @param {Readonly<{ childID: string, inboxID: string | undefined }>} result
   * @returns {Beam}
   */
  function inward(result) {
    if (result.inboxID !== undefined) {
      return {
        id: `in:${result.childID}:${result.inboxID}`,
        sessionID: result.childID,
        direction: "in",
      };
    }
    returnSerial += 1;
    return {
      id: `in:${result.childID}:r${returnSerial}`,
      sessionID: result.childID,
      direction: "in",
    };
  }

  /**
   * One delivered event, applied to the projection. The delivery is closed at the end of the host's
   * own batch, where `defer` runs it, so the count a flush sees is the batch's.
   *
   * @param {ServerEvent} event
   * @returns {void}
   */
  function receive(event) {
    count += 1;
    const payload = payloadOf(event);
    const sessionID = payload.sessionID;
    if (sessionID !== undefined) {
      if (isBoundary(event.type)) boundary(sessionID);
      else if (event.type === "session.usage.updated") usage(payload);
      else if (event.type.startsWith(TOOL_EVENTS) && inCards(sessionID)) {
        tool(event.type, payload, Date.now());
      } else if (isLine(event.type) && inCards(sessionID)) {
        line(event.type, payload, Date.now());
      } else if (event.type === "session.inbox.enqueued" && sessionID === familyRoot) {
        returned(payload);
      }
    }
    if (armed) return;
    armed = true;
    defer(flush);
  }

  /**
   * The end of one delivery. What the batch is worth is decided here rather than per event: a batch
   * updates the state, advances the detector and fires no beam (change 4), and the redraw it asks
   * for is one.
   *
   * @returns {void}
   */
  function flush() {
    armed = false;
    const delivered = count;
    count = 0;
    const silent = !visible || woke || delivered > 1;
    woke = false;
    const arrived = returns;
    returns = [];
    if (familyRoot !== null) {
      const root = familyRoot;
      const hydrated = subagentCalls(transcript(root));
      const next = detectorCalls(root);
      if (previous === undefined) previous = hydrated;
      if (!silent) {
        for (const beam of detectBeams(hydrated, previous, next)) emit(beam);
        for (const result of arrived) emit(inward(result));
      }
      previous = next;
      releaseHeld();
    }
    for (const sessionID of rereading) data.refresh(sessionID);
    rereading.clear();
    if (!wrote) return;
    wrote = false;
    data.changed.Fire();
  }

  /** The half is going away: the subscription and the projection both end here. */
  function stop() {
    if (subscription !== undefined) subscription.Disconnect();
    subscription = undefined;
    armed = false;
    count = 0;
    reset(null);
  }

  /**
   * Subscribes once, for the window half's life. A reconnect clears the projection and keeps the
   * subscription: the host delivers that server's events to the same listener again, and a second
   * registration would double every event from then on (§3.4.2 change 5, §3.4.4).
   *
   * @returns {void}
   */
  function start() {
    if (started) return;
    started = true;
    reset(routedRoot());
    subscription = Server.OnEvent(SESSION_EVENTS).Connect((event) => receive(event));
    Sessions.RoutedChanged.Connect(() => {
      const root = routedRoot();
      if (root !== familyRoot) reset(root);
    });
    // A root the adapter resolves from the server lands after the route event: the projection
    // follows the adapter's answer, not the child it could not walk past.
    data.changed.Connect(() => {
      const root = routedRoot();
      if (root !== familyRoot) reset(root);
      else releaseHeld();
    });
    Server.Connected.Connect((up) => {
      if (up) {
        woke = true;
        return;
      }
      reset(familyRoot);
      data.changed.Fire();
    });
    App.VisibilityChanged.Connect((shown) => {
      visible = shown;
      if (shown) woke = true;
      else heldBeams = [];
    });
    ctx.Disposing.Connect(() => stop());
  }

  return Object.freeze({
    /** The read seam the view builds with: the adapter's surface, the projection applied. */
    fleet: {
      ...data,
      family,
      session: {
        ...data.session,
        get: session,
        cost,
        message: { ...data.session.message, list: merged },
      },
    },
    start,
  });
}

module.exports = { createFleetLive };
