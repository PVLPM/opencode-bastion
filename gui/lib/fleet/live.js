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
// - **Forward only, once each.** Delivery is batched and lossy: a dormant plugin's events are
//   buffered (256, oldest dropped) and replayed when the window next wakes. So a part moves along
//   the transcript's own ladder and never back, an event is applied once by its
//   `(type, message, tool)` key, and an event whose assistant message the read has already moved
//   past is dropped.
// - **A batch fires no beam.** A beam is an observation of a transition while someone could see
//   it, so a delivery of more than one event, a hidden window and the first delivery after a wake
//   all update the state and advance the detector without creating one.
// - **The overlay is dropped by a version, not by an event.** A step boundary names the
//   `messagesVersion` it saw; the adapter re-reads that session once, and the overlay for it is
//   dropped only once the landed page carries the message completed.
//
// The event payload shapes are the design's assumed ones (§3.4.2, read off the public session-event
// manifest); the live probe (T3b) confirms them against the real host. Every one is read through
// the `Payload` typedef below and written through `project`, so a shape correction is one typedef
// and one projection rather than a hunt through the layer.

const { detectBeams, subagentCalls } = require("../model.bundle.js");

/** One prefix covers every event the projection reads: filtering by type in JS keeps one listener. */
const SESSION_EVENTS = "session.";

/** The three tool namespaces, spelled once: `session.tool.input.started` and its neighbours. */
const TOOL_EVENTS = "session.tool.";

/**
 * The two namespaces a text or reasoning part's events live in: the ones whose part carries no id,
 * only the message and the ordinal its events number it with (`session-event.ts:406-490`).
 */
const LINE_EVENTS = Object.freeze(["session.text.", "session.reasoning."]);

/**
 * `ToolState`'s forward-only order: `streaming < running < completed | error`, and a settled part
 * never moves again (`session-message.ts:137-172`).
 */
const RANK = Object.freeze({ streaming: 0, running: 1, completed: 2, error: 2 });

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
 * The events that end a step, whose version is what lets the overlay go (§3.4.2). A step's own
 * assistant message completing is what moves the session's `messagesVersion`, and an execution
 * ends the turn that message belongs to.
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
 * }>} Payload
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
 * One overlay text or reasoning part: its type, and for reasoning the two instants `deriveActivity`
 * reads it by (`activity.ts:231-233`). A text part carries no time of its own
 * (`session-message.ts:200-207`), and neither carries the part's `text` — the projection never
 * holds, and no row renders, a line's content (AGENTS.md).
 *
 * @typedef {Readonly<{ type: "text" }> |
 *   Readonly<{ type: "reasoning", time: Readonly<{ created: number, completed?: number }> }>} OverlayLine
 *
 * @typedef {OverlayTool | OverlayLine} OverlayPart
 *
 * One assistant message's overlay: the tool parts its events opened, by tool id, and the text and
 * reasoning ones, by the ordinal their events number them with. Two maps because the two kinds
 * advance by different fields — a status ladder against a single completion instant.
 *
 * @typedef {Readonly<{
 *   tools: Map<string, OverlayTool>,
 *   lines: Map<string, OverlayLine>,
 * }>} MessageOverlay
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
   * The root the projection currently describes. The next event names its own session's root, and one
   * that names another family is what drops what the projection held: the route itself is the
   * adapter's to read (§3.4.3 rule 3).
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

  /** Every part this window has seen live: a session's assistant messages, each with its overlay. */
  /** @type {Map<string, Map<string, MessageOverlay>>} */
  const parts = new Map();
  /** The digits a step's own events reported, which the read lands at its end. */
  /** @type {Map<string, Readonly<{ cost: number, tokens: Member["tokens"] }>>} */
  const digits = new Map();
  /** The events already applied, so a replay is a no-op (rule 2). */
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
    const created = { tools: new Map(), lines: new Map() };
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
    if (RANK[held.state.status] > RANK.running) return undefined;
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
    const key = type + "\n" + messageID + "\n" + toolID;
    if (seen.has(key)) return;
    const held = parts.get(payload.sessionID)?.get(messageID)?.tools.get(toolID);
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
      overlayOf(payload.sessionID, messageID).tools.set(toolID, opened);
      seen.add(key);
      wrote = true;
      return;
    }
    const next = project(type, held, payload, at);
    if (next === undefined) return;
    overlayOf(payload.sessionID, messageID).tools.set(toolID, next);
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
    if (!type.startsWith("session.reasoning.")) return held ?? { type: "text" };
    /** A line part's key carries its type, so a held copy here is the reasoning one. */
    const time = held?.type === "reasoning" ? held.time : undefined;
    if (!type.endsWith(".ended")) return held ?? { type: "reasoning", time: { created: at } };
    return { type: "reasoning", time: { created: time?.created ?? at, completed: at } };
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
    const key = type + "\n" + messageID + "\n" + ordinal;
    if (seen.has(key)) return;
    /** The part's whole identity: its type and the ordinal its events number it with. */
    const part = (type.startsWith("session.reasoning.") ? "reasoning" : "text") + "\n" + ordinal;
    const held = parts.get(payload.sessionID)?.get(messageID)?.lines.get(part);
    const next = lineState(type, held, at);
    if (next === held) return;
    overlayOf(payload.sessionID, messageID).lines.set(part, next);
    seen.add(key);
    wrote = true;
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
   * The step-boundary reconcile. The overlay for one assistant message goes only once the landed
   * page carries that message completed *and* the session's version has moved past the one the
   * boundary saw — a frame therefore never shows the overlay gone against a pre-step page. The
   * read is what moves the version; the event only says which version to wait for (§3.4.2).
   *
   * @param {string} sessionID
   * @returns {void}
   */
  function reconcile(sessionID) {
    const at = pending.get(sessionID);
    if (at === undefined) return;
    const version = Sessions.Get(sessionID)?.messagesVersion;
    if (version === undefined || version === at) return;
    const landed = transcript(sessionID);
    const messages = parts.get(sessionID);
    if (messages !== undefined) {
      for (const [messageID] of messages) {
        const message = landed.find((entry) => entry.id === messageID);
        if (message === undefined || message.type !== "assistant") continue;
        if (message.time?.completed === undefined) continue;
        messages.delete(messageID);
      }
      if (messages.size === 0) parts.delete(sessionID);
    }
    digits.delete(sessionID);
    pending.delete(sessionID);
  }

  /**
   * One assistant message's content with the overlay applied. A tool part both sides carry keeps the
   * further-along state and an equal state keeps the read's copy, because the version vouches for it
   * (§3.4.2). A text or reasoning part has no status to weigh, and the read's copy of it carries no
   * id either: the ordinal its events number it with is what pairs the two copies, and while the
   * message is open the overlay's is the further-along one (§3.4.2 change 3). A part only the overlay
   * carries follows at the end, in arrival order.
   *
   * @param {Assistant["content"]} content
   * @param {MessageOverlay} overlay
   * @returns {Array<Assistant["content"][number] | OverlayPart>}
   */
  function mergeContent(content, overlay) {
    /** @type {Array<Assistant["content"][number] | OverlayPart>} */
    const merged = [];
    /** The overlay's own parts a read copy already stands at, in its place. */
    const placed = new Set();
    /** How many text and reasoning parts the read has published: the ordinals the events number by. */
    const ordinals = { text: 0, reasoning: 0 };
    for (const part of content) {
      if (part.type !== "tool") {
        const ordinal = ordinals[part.type];
        ordinals[part.type] = ordinal + 1;
        const live = overlay.lines.get(part.type + "\n" + ordinal);
        if (live === undefined) {
          merged.push(part);
          continue;
        }
        placed.add(live);
        merged.push(live);
        continue;
      }
      const live = overlay.tools.get(part.id);
      if (live === undefined) {
        merged.push(part);
        continue;
      }
      placed.add(live);
      merged.push(RANK[live.state.status] > RANK[part.state.status] ? live : part);
    }
    for (const live of [...overlay.tools.values(), ...overlay.lines.values()]) {
      if (!placed.has(live)) merged.push(live);
    }
    return merged;
  }

  /**
   * One session's transcript with the overlay applied: the list the read published, each assistant
   * message carrying the parts the model then derives from unchanged.
   *
   * @param {string} sessionID
   * @returns {Transcript}
   */
  function merged(sessionID) {
    reconcile(sessionID);
    const list = transcript(sessionID);
    const messages = parts.get(sessionID);
    if (messages === undefined) return list;
    return list.map((message) => {
      if (message.type !== "assistant") return message;
      const overlay = messages.get(message.id);
      if (overlay === undefined) return message;
      // SAFETY: an overlay part carries the transcript's own tool tag and the four fields the
      // bundled model dereferences (§3.4.2); the variant fields no row reads stay the transcript's,
      // and this one assertion is where the merge crosses from a projection into a session message.
      return /** @type {TranscriptMessage} */ ({
        ...message,
        content: mergeContent(message.content, overlay),
      });
    });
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
      root: withDigits(routed.root),
      children: routed.children.map(withDigits),
      descendants: routed.descendants.map(withDigits),
      currentID: routed.currentID,
      complete: routed.complete,
      connected: routed.connected,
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
   * Whether a session is the routed family's root or one of its direct children: the cards and the
   * lanes are the only rows a tool part feeds, and the family list is what names them.
   *
   * @param {string} sessionID
   * @returns {boolean}
   */
  function inCards(sessionID) {
    const root = data.session.root(sessionID);
    return sessionID === root || data.session.family(root).includes(sessionID);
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
      const root = data.session.root(sessionID);
      if (root !== familyRoot) reset(root);
      if (isBoundary(event.type)) boundary(sessionID);
      else if (event.type === "session.usage.updated") usage(payload);
      else if (event.type.startsWith(TOOL_EVENTS) && inCards(sessionID)) {
        tool(event.type, payload, Date.now());
      } else if (isLine(event.type) && inCards(sessionID)) {
        line(event.type, payload, Date.now());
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
    if (familyRoot !== null) {
      const root = familyRoot;
      const hydrated = subagentCalls(transcript(root));
      const next = subagentCalls(merged(root));
      if (previous === undefined) previous = hydrated;
      if (!silent) {
        for (const beam of detectBeams(hydrated, previous, next)) onBeam(beam);
      }
      previous = next;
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
    subscription = Server.OnEvent(SESSION_EVENTS).Connect((event) => receive(event));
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
