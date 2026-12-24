import { createRequire } from "node:module";

import { describe, expect, it } from "vitest";

import { type FleetReadData, buildFleetRead } from "../../../src/modules/agent-fleet/data/read";
import { deriveActivity } from "../../../src/modules/agent-fleet/model/activity";
import { delegationCalls, subagentCalls } from "../../../src/modules/agent-fleet/model/delegations";
import type { Beam } from "../../../src/modules/agent-fleet/model/types";
import type { SessionInfo, SessionMessageAssistant } from "@opencode/client/promise";
import { createStubHost, type Json, type StubHost, type StubSession } from "../stub-host";

// The live layer's own contract, driven through the stub host: one session-event subscription and
// one projection, no request per event, the transcript's own forward-only ladder, and a beam only
// when a transition could be seen. The data adapter is the real one, so the projection is asserted
// where it lands — inside the messages the bundled model derives from.

const require = createRequire(import.meta.url);

/** The adapter's surface, as far as this file drives it. */
interface FleetData extends FleetReadData {
  readonly start: () => void;
  readonly panel: (active: boolean) => void;
  readonly refresh: (sessionID: string) => void;
  readonly family: () =>
    | Readonly<{
        root: SessionInfo;
        children: ReadonlyArray<SessionInfo>;
        descendants: ReadonlyArray<SessionInfo>;
        currentID: string;
        complete: boolean;
        connected: boolean;
      }>
    | undefined;
}

/**
 * The seam the live layer hands the view: the model's read surface, with the family records the
 * step's digits land on.
 */
interface FleetLiveSeam extends FleetReadData {
  readonly family: FleetData["family"];
}

/** The live layer's surface: that seam, and the one subscription that produces it. */
interface FleetLive {
  readonly fleet: FleetLiveSeam;
  readonly start: () => void;
}

interface LiveModule {
  readonly createFleetLive: (
    ctx: StubHost["ctx"],
    data: FleetData,
    defer: (run: () => void) => void,
    onBeam: (beam: Beam) => void,
  ) => FleetLive;
}

interface FleetDataModule {
  readonly createFleetData: (
    ctx: StubHost["ctx"],
    spawn: (run: () => Promise<void>) => void,
    wait: () => Promise<void>,
  ) => FleetData;
}

// SAFETY: both files are plain CommonJS, so a runtime require is the only loader; the declared
// shapes repeat their `module.exports`, and every test below checks them by behavior.
const { createFleetData } = require("../../../gui/lib/fleet/data.js") as FleetDataModule;
// SAFETY: as above: gui/lib/fleet/live.js exports one factory and no host module of its own.
const { createFleetLive } = require("../../../gui/lib/fleet/live.js") as LiveModule;

const ROOT = "ses_root";
const CHILD = "ses_child";
const GRANDCHILD = "ses_grandchild";
const OTHER = "ses_other";
const SERVER = "local";
/** The one assistant message the routed session is writing, and the tool inside it. */
const MESSAGE = "msg_answer";
const TOOL = "tool_1";

const ROOT_GET = `/api/session/${ROOT}`;
const FAMILY = `/api/session?parentID=${ROOT}&limit=200`;
const HEAD = `/api/session/${ROOT}/message?limit=50&order=desc`;

const STARTED = "session.tool.input.started";
const CALLED = "session.tool.called";
const PROGRESS = "session.tool.progress";
const SUCCESS = "session.tool.success";
const USAGE = "session.usage.updated";
const STEP_ENDED = "session.step.ended";
const EXECUTION_SUCCEEDED = "session.execution.succeeded";
const INBOX_ENQUEUED = "session.inbox.enqueued";
const REASONING_STARTED = "session.reasoning.started";
const REASONING_DELTA = "session.reasoning.delta";
const REASONING_ENDED = "session.reasoning.ended";
const TEXT_STARTED = "session.text.started";
const TEXT_ENDED = "session.text.ended";
/** The step whose assistant message carries a delegation on 2.6.7, absent from the read while it streams. */
const STEP_MESSAGE = "msg_delegation";

/** One server event, as a test hands it to the stub host's emitter. */
type Event = Readonly<{ type: string; data: Json }>;

/** One session as the window's own store holds it. */
function session(id: string, parentId: string | undefined, messagesVersion = 1): StubSession {
  return {
    id,
    parentId,
    serverId: SERVER,
    directory: "/work",
    busy: false,
    messagesVersion,
  };
}

type Tokens = Readonly<{
  input: number;
  output: number;
  reasoning: number;
  cache: Readonly<{ read: number; write: number }>;
}>;

const ZERO_TOKENS: Tokens = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } };

interface AnswerValues {
  readonly id: string;
  readonly parentID?: string;
  readonly agent?: string;
  readonly cost?: number;
  readonly tokens?: Tokens;
  readonly idle?: number;
}

/** One `Session.Info` as the list and get routes answer it: the fields this file seeds. */
type SessionWire = {
  id: string;
  projectID: string;
  cost: number;
  tokens: Tokens;
  time: { created: number; updated: number; idle?: number };
  location: { directory: string };
  parentID?: string;
  agent?: string;
};

/** One `Session.Info` as the list and get routes answer it. */
function answer(values: AnswerValues): Json {
  const created = 1_000;
  const time: SessionWire["time"] = { created, updated: created };
  if (values.idle !== undefined) time.idle = values.idle;
  const info: SessionWire = {
    id: values.id,
    projectID: "project",
    cost: values.cost ?? 0,
    tokens: values.tokens ?? { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
    time,
    location: { directory: "/work" },
  };
  if (values.parentID !== undefined) info.parentID = values.parentID;
  if (values.agent !== undefined) info.agent = values.agent;
  return info;
}

/** One transcript page: newest first, as `order=desc` answers it. */
function page(items: ReadonlyArray<Json>, next: string | undefined): Json {
  return { data: items, cursor: { previous: null, next: next ?? null } };
}

/** The assistant message the turn is writing; `completed` is what moves the session's version. */
function assistant(id: string, content: ReadonlyArray<Json>, completed: number | undefined): Json {
  return {
    id,
    type: "assistant",
    time: completed === undefined ? { created: 1_000 } : { created: 1_000, completed },
    agent: "build",
    model: { id: "claude", providerID: "anthropic" },
    content,
  };
}

/** One tool part of the transcript, in the shape the route answers it. */
function toolPart(
  id: string,
  name: string,
  status: "streaming" | "running" | "completed",
  input: Record<string, string>,
): Json {
  const state =
    status === "streaming"
      ? { status, input: "" }
      : status === "running"
        ? { status, input, metadata: {} }
        : { status, input, content: [{ type: "text", text: "done" }] };
  return { id, type: "tool", name, state, time: { created: 1_000, ran: 1_001 } };
}

interface Harness {
  readonly host: StubHost;
  readonly data: FleetData;
  readonly live: FleetLive;
  /** One delivery: a host batch of events, closed by the deferral the host runs at its end. */
  readonly deliver: (events: ReadonlyArray<Event>) => void;
  /** Runs every pass the adapter scheduled, in order, until there are none left. */
  readonly settle: () => Promise<void>;
  /** The transitions the projection reported, in order. */
  readonly beams: ReadonlyArray<Beam>;
}

interface Setup {
  readonly sessions?: ReadonlyArray<StubSession>;
  readonly seed?: (host: StubHost) => void;
}

/** One window: the stub host, the adapter it reads through, and the projection over it. */
async function started(options: Setup = {}): Promise<Harness> {
  const queue: Array<() => Promise<void>> = [];
  const deferred: Array<() => void> = [];
  const beams: Beam[] = [];
  const host = createStubHost({
    settings: { agentFleet: true, resourceMonitor: false },
    sessions: options.sessions ?? [session(ROOT, undefined), session(CHILD, ROOT)],
    routed: ROOT,
  });
  const data = createFleetData(
    host.ctx,
    (run) => {
      queue.push(run);
    },
    async () => {},
  );
  const live = createFleetLive(
    host.ctx,
    data,
    (run) => {
      deferred.push(run);
    },
    (beam) => {
      beams.push(beam);
    },
  );
  host.answer(ROOT_GET, { data: answer({ id: ROOT, agent: "build" }) });
  host.answer(FAMILY, page([answer({ id: CHILD, parentID: ROOT, agent: "build" })], undefined));
  host.answer(`/api/session?parentID=${CHILD}&limit=200`, page([], undefined));
  host.answer(`/api/session/${CHILD}/message?limit=50&order=desc`, page([], undefined));
  options.seed?.(host);
  data.start();
  live.start();
  data.panel(true);
  const settle = async (): Promise<void> => {
    for (;;) {
      const next = queue.shift();
      if (next === undefined) return;
      await next();
    }
  };
  await settle();
  return {
    host,
    data,
    live,
    deliver: (events) => {
      for (const event of events) host.emit(event.type, event.data);
      // `task.defer` runs at the end of the batch: this is that end.
      for (;;) {
        const next = deferred.shift();
        if (next === undefined) break;
        next();
      }
    },
    settle,
    beams,
  };
}

/** The routed session's transcript as the view hands it to the model. */
function messages(harness: Harness): ReturnType<FleetReadData["session"]["message"]["list"]> {
  return harness.live.fleet.session.message.list(ROOT);
}

/** The transcript reads the host was asked for, in order. */
function transcripts(harness: Harness): ReadonlyArray<string> {
  return harness.host.requests().filter((path) => path.includes("/message?"));
}

/** The activity line the bundled model derives from that transcript. */
function activity(harness: Harness): string | undefined {
  return deriveActivity(messages(harness), "running", undefined);
}

/** The whole fleet view, built from the seam the live layer hands the view. */
function view(harness: Harness): ReturnType<typeof buildFleetRead> {
  const family = harness.live.fleet.family();
  if (family === undefined) throw new Error("the family has not landed");
  return buildFleetRead({
    data: harness.live.fleet,
    root: family.root,
    children: [...family.children],
    descendants: [...family.descendants],
    currentID: family.currentID,
    connected: family.connected,
    complete: family.complete,
    lines: () => undefined,
    prices: undefined,
  });
}

/** The subagent tool's own events, as the server publishes them (§3.4.2's assumed shapes). */
function startedEvent(id = TOOL, name = "subagent", messageID = MESSAGE): Event {
  return { type: STARTED, data: { sessionID: ROOT, assistantMessageID: messageID, id, name } };
}

function calledEvent(input: Json, id = TOOL, messageID = MESSAGE): Event {
  return { type: CALLED, data: { sessionID: ROOT, assistantMessageID: messageID, id, input } };
}

function progressEvent(metadata: Json, id = TOOL, messageID = MESSAGE): Event {
  return { type: PROGRESS, data: { sessionID: ROOT, assistantMessageID: messageID, id, metadata } };
}

function successEvent(metadata: Json | undefined, id = TOOL, messageID = MESSAGE): Event {
  const content: Json = [{ type: "text", text: "done" }];
  return {
    type: SUCCESS,
    data:
      metadata === undefined
        ? { sessionID: ROOT, assistantMessageID: messageID, id, content }
        : { sessionID: ROOT, assistantMessageID: messageID, id, content, metadata },
  };
}

/**
 * One root inbox admission carrying a synthetic subagent result, as 2.6.7 publishes it. The text
 * is synthetic and never read by the projection; only the metadata's source and childID are.
 */
function subagentReturn(childID = CHILD, inboxID = "msg_return_1"): Event {
  return {
    type: INBOX_ENQUEUED,
    data: {
      inboxID,
      sessionID: ROOT,
      item: {
        type: "synthetic",
        payload: {
          text: '<background-result kind="subagent">child text</background-result>',
          description: "Pulse test",
          metadata: { source: "subagent", childID, agent: "build", state: "completed" },
        },
        delivery: "steer",
      },
    },
  };
}

/** A completed subagent tool part as the read carries it: its metadata is slimmed to the child. */
function subagentPart(id: string, childID: string): Json {
  return {
    id,
    type: "tool",
    name: "subagent",
    state: {
      status: "completed",
      input: { agent: "build", description: "Pulse test" },
      content: [{ type: "text", text: "done" }],
      metadata: { sessionID: childID },
    },
    time: { created: 1_000, ran: 1_001 },
  };
}

/**
 * One text or reasoning event: the message and the part's ordinal, which is all such a part gets
 * (`session-event.ts:406-490`). The ended events also carry the full text, which the layer must not
 * keep.
 */
function lineEvent(type: string, ordinal: number, text?: string): Event {
  const line = { sessionID: ROOT, assistantMessageID: MESSAGE, ordinal };
  return { type, data: text === undefined ? line : { ...line, text } };
}

function textPart(text: string): Json {
  return { type: "text", text };
}

/** One reasoning part as the read publishes it: its text, and the instants it was written between. */
function reasoningPart(created: number, completed: number | undefined): Json {
  const time = completed === undefined ? { created } : { created, completed };
  return { type: "reasoning", text: "weighing the options", time };
}

/** The step's own message content, as the model reads it. */
function contentOf(harness: Harness): ReadonlyArray<SessionMessageAssistant["content"][number]> {
  const message = messages(harness).find((entry) => entry.id === MESSAGE);
  if (message === undefined || message.type !== "assistant") return [];
  return message.content;
}

/** The last part of the step's own message: the newest part the activity line words. */
function lastPart(harness: Harness): SessionMessageAssistant["content"][number] | undefined {
  const content = contentOf(harness);
  return content[content.length - 1];
}

/** How many listeners the live layer holds; the data adapter has its own, for the catalogs. */
function sessionSubscriptions(harness: Harness): number {
  return harness.host.subscriptions().filter((entry) => entry.prefix === "session.").length;
}

describe("the live layer", () => {
  it("carries the part the activity line reads, through started, called and success", async () => {
    const harness = await started({
      seed: (host) => host.answer(HEAD, page([assistant(MESSAGE, [], undefined)], undefined)),
    });
    const before = harness.host.requests().length;

    harness.deliver([startedEvent()]);
    expect(subagentCalls(messages(harness)).get(TOOL)).toStrictEqual({
      toolID: TOOL,
      childID: undefined,
      status: "streaming",
    });
    // A streaming part has no input to word the line with: the tool's name is all there is.
    expect(activity(harness)).toBe("Delegating");

    harness.deliver([calledEvent({ agent: "build" })]);
    expect(subagentCalls(messages(harness)).get(TOOL)?.status).toBe("running");
    expect(activity(harness)).toBe("Delegating to Build");

    harness.deliver([successEvent(undefined)]);
    expect(subagentCalls(messages(harness)).get(TOOL)?.status).toBe("completed");
    // A settled part is no longer the line's subject; the agent itself still is.
    expect(activity(harness)).toBe("Working…");
    // The projection reads nothing: an event costs a map write, never a request.
    expect(harness.host.requests().length).toBe(before);
  });

  it("fires the dot on the first state that carries the child's id, and again when it settles", async () => {
    const harness = await started({
      seed: (host) => host.answer(HEAD, page([assistant(MESSAGE, [], undefined)], undefined)),
    });

    harness.deliver([startedEvent()]);
    harness.deliver([calledEvent({ agent: "build", description: "Port the view" })]);
    // Running without an id is not yet a delegation anyone can watch.
    expect(harness.beams).toStrictEqual([]);

    harness.deliver([progressEvent({ sessionID: CHILD, status: "running" })]);
    expect(harness.beams).toStrictEqual([
      { id: `out:${CHILD}:${TOOL}`, sessionID: CHILD, direction: "out" },
    ]);
    expect(delegationCalls(messages(harness))).toStrictEqual([
      {
        toolID: TOOL,
        childID: CHILD,
        agent: "build",
        description: "Port the view",
        // `time.ran` is the arrival clock of the event that put the part in running: no session
        // event carries a timestamp of its own (§3.4.2).
        at: expect.any(Number) as number,
      },
    ]);

    harness.deliver([successEvent({ sessionID: CHILD, status: "done" })]);
    expect(harness.beams.map((beam) => beam.direction)).toStrictEqual(["out", "in"]);
    expect(harness.beams[1]?.sessionID).toBe(CHILD);
  });

  it("moves a part forward only, and applies an event once", async () => {
    const harness = await started({
      seed: (host) => host.answer(HEAD, page([assistant(MESSAGE, [], undefined)], undefined)),
    });
    harness.deliver([startedEvent(), calledEvent({ agent: "build" })]);
    harness.deliver([successEvent({ sessionID: CHILD })]);

    const replayed = [
      startedEvent(),
      calledEvent({ agent: "build" }),
      successEvent({ sessionID: CHILD }),
      // An older event the projection has not seen yet is still older than a settled part.
      progressEvent({ sessionID: CHILD }),
    ];
    harness.deliver(replayed);

    expect(subagentCalls(messages(harness)).get(TOOL)?.status).toBe("completed");
    expect(activity(harness)).toBe("Working…");
    // Nothing settled twice: the settle its own delivery reported is the only beam.
    expect(harness.beams.map((beam) => beam.direction)).toStrictEqual(["in"]);
  });

  it("draws one outward beam for a 2.6.7 background launch and no inward beam", async () => {
    const harness = await started({
      seed: (host) => host.answer(HEAD, page([assistant(MESSAGE, [], undefined)], undefined)),
    });

    // The step's assistant message is not in the read yet: the tool events arrive first.
    harness.deliver([startedEvent(TOOL, "subagent", STEP_MESSAGE)]);
    harness.deliver([
      calledEvent({ agent: "build", description: "Pulse test" }, TOOL, STEP_MESSAGE),
    ]);
    expect(harness.beams).toStrictEqual([]);

    harness.deliver([progressEvent({ sessionID: CHILD, status: "running" }, TOOL, STEP_MESSAGE)]);
    expect(harness.beams).toStrictEqual([
      { id: `out:${CHILD}:${TOOL}`, sessionID: CHILD, direction: "out" },
    ]);

    // The success reports the child still running: it is the launch, not the child returning.
    harness.deliver([successEvent({ sessionID: CHILD, status: "running" }, TOOL, STEP_MESSAGE)]);
    expect(harness.beams).toStrictEqual([
      { id: `out:${CHILD}:${TOOL}`, sessionID: CHILD, direction: "out" },
    ]);
  });

  it("draws one inward beam when the child's result returns, and not for its launch", async () => {
    const harness = await started({
      seed: (host) => host.answer(HEAD, page([assistant(MESSAGE, [], undefined)], undefined)),
    });
    for (const event of [
      startedEvent(TOOL, "subagent", STEP_MESSAGE),
      calledEvent({ agent: "build", description: "Pulse test" }, TOOL, STEP_MESSAGE),
      progressEvent({ sessionID: CHILD, status: "running" }, TOOL, STEP_MESSAGE),
      successEvent({ sessionID: CHILD, status: "running" }, TOOL, STEP_MESSAGE),
    ]) {
      harness.deliver([event]);
    }
    expect(harness.beams.map((beam) => beam.direction)).toStrictEqual(["out"]);

    harness.deliver([subagentReturn(CHILD, "msg_return_1")]);
    expect(harness.beams).toStrictEqual([
      { id: `out:${CHILD}:${TOOL}`, sessionID: CHILD, direction: "out" },
      { id: `in:${CHILD}:msg_return_1`, sessionID: CHILD, direction: "in" },
    ]);

    // The same inbox item delivered again is a replay: no second result beam.
    harness.deliver([subagentReturn(CHILD, "msg_return_1")]);
    expect(harness.beams).toHaveLength(2);
  });

  it("draws the beams of a launch and a return whose events share a delivery", async () => {
    const harness = await started({
      seed: (host) => host.answer(HEAD, page([assistant(MESSAGE, [], undefined)], undefined)),
    });

    harness.deliver([
      startedEvent(TOOL, "subagent", STEP_MESSAGE),
      calledEvent({ agent: "build", description: "Pulse test" }, TOOL, STEP_MESSAGE),
      progressEvent({ sessionID: CHILD, status: "running" }, TOOL, STEP_MESSAGE),
      successEvent({ sessionID: CHILD, status: "running" }, TOOL, STEP_MESSAGE),
    ]);
    expect(harness.beams.map((beam) => beam.direction)).toStrictEqual(["out"]);

    harness.deliver([
      subagentReturn(CHILD, "msg_return_1"),
      startedEvent("tool_2", "subagent", STEP_MESSAGE),
    ]);
    expect(harness.beams.map((beam) => beam.direction)).toStrictEqual(["out", "in"]);
  });

  it("draws no second beam when the read lands carrying the call the overlay already showed", async () => {
    const harness = await started({
      seed: (host) => host.answer(HEAD, page([assistant(MESSAGE, [], undefined)], undefined)),
    });
    for (const event of [
      startedEvent(TOOL, "subagent", STEP_MESSAGE),
      calledEvent({ agent: "build", description: "Pulse test" }, TOOL, STEP_MESSAGE),
      progressEvent({ sessionID: CHILD, status: "running" }, TOOL, STEP_MESSAGE),
      successEvent({ sessionID: CHILD, status: "running" }, TOOL, STEP_MESSAGE),
    ]) {
      harness.deliver([event]);
    }
    expect(harness.beams.map((beam) => beam.direction)).toStrictEqual(["out"]);

    // The step ends and the head read lands with the completed call the overlay showed.
    harness.host.answer(
      HEAD,
      page([assistant(STEP_MESSAGE, [subagentPart(TOOL, CHILD)], 1_100)], undefined),
    );
    harness.deliver([{ type: STEP_ENDED, data: { sessionID: ROOT } }]);
    await harness.settle();
    // A later delivery over the settled read draws nothing for the same call.
    harness.deliver([successEvent({ sessionID: CHILD, status: "running" }, TOOL, STEP_MESSAGE)]);

    expect(harness.beams.map((beam) => beam.direction)).toStrictEqual(["out"]);
    expect(subagentCalls(messages(harness)).get(TOOL)?.status).toBe("completed");
  });

  it("draws no beam for a delegation that started before the window hydrated", async () => {
    const harness = await started({
      seed: (host) =>
        host.answer(
          HEAD,
          page([assistant(STEP_MESSAGE, [subagentPart(TOOL, CHILD)], 1_100)], undefined),
        ),
    });
    for (const event of [
      startedEvent(TOOL, "subagent", STEP_MESSAGE),
      calledEvent({ agent: "build", description: "Pulse test" }, TOOL, STEP_MESSAGE),
      progressEvent({ sessionID: CHILD, status: "running" }, TOOL, STEP_MESSAGE),
      successEvent({ sessionID: CHILD, status: "running" }, TOOL, STEP_MESSAGE),
      { type: STEP_ENDED, data: { sessionID: ROOT } },
    ]) {
      harness.deliver([event]);
    }
    await harness.settle();

    expect(harness.beams).toStrictEqual([]);
  });

  it("holds a beam until the child's card row lands, then draws it once", async () => {
    const harness = await started({
      seed: (host) => {
        host.answer(HEAD, page([assistant(MESSAGE, [], undefined)], undefined));
        // The family read has not discovered the child yet when the delegation runs.
        host.answer(FAMILY, page([], undefined));
      },
    });
    for (const event of [
      startedEvent(TOOL, "subagent", STEP_MESSAGE),
      calledEvent({ agent: "build", description: "Pulse test" }, TOOL, STEP_MESSAGE),
      progressEvent({ sessionID: CHILD, status: "running" }, TOOL, STEP_MESSAGE),
    ]) {
      harness.deliver([event]);
    }
    // No card row exists yet, so the beam is held instead of being spent unseen.
    expect(harness.beams).toStrictEqual([]);

    // The family read that names the child lands: the held beam is handed over.
    harness.host.answer(
      FAMILY,
      page([answer({ id: CHILD, parentID: ROOT, agent: "build" })], undefined),
    );
    harness.host.change(ROOT);
    await harness.settle();

    expect(harness.beams).toStrictEqual([
      { id: `out:${CHILD}:${TOOL}`, sessionID: CHILD, direction: "out" },
    ]);
  });

  it("drops a held beam when the panel hides or the route changes", async () => {
    const second = "ses_child_2";
    const harness = await started({
      sessions: [session(ROOT, undefined), session(CHILD, ROOT), session(OTHER, undefined)],
      seed: (host) => {
        host.answer(HEAD, page([assistant(MESSAGE, [], undefined)], undefined));
        host.answer(FAMILY, page([], undefined));
        host.answer(`/api/session?parentID=${second}&limit=200`, page([], undefined));
        host.answer(`/api/session/${second}/message?limit=50&order=desc`, page([], undefined));
        host.answer(`/api/session/${OTHER}`, { data: answer({ id: OTHER }) });
        host.answer(`/api/session?parentID=${OTHER}&limit=200`, page([], undefined));
        host.answer(`/api/session/${OTHER}/message?limit=50&order=desc`, page([], undefined));
      },
    });
    for (const event of [
      startedEvent(TOOL, "subagent", STEP_MESSAGE),
      calledEvent({ agent: "build", description: "Pulse test" }, TOOL, STEP_MESSAGE),
      progressEvent({ sessionID: CHILD, status: "running" }, TOOL, STEP_MESSAGE),
    ]) {
      harness.deliver([event]);
    }
    // The child has no card yet: the outward beam is held.
    expect(harness.beams).toStrictEqual([]);

    // Hiding drops the held beam: showing again does not draw the old one.
    harness.host.show(false);
    harness.host.show(true);
    harness.host.answer(
      FAMILY,
      page([answer({ id: CHILD, parentID: ROOT, agent: "build" })], undefined),
    );
    harness.host.change(ROOT);
    await harness.settle();
    expect(harness.beams).toStrictEqual([]);

    // A second delegation waits for another child the family does not name yet; a route change
    // drops that one too, so the family naming the child later draws nothing.
    harness.deliver([startedEvent("tool_2", "subagent", STEP_MESSAGE)]);
    harness.deliver([
      calledEvent({ agent: "build", description: "Follow-up" }, "tool_2", STEP_MESSAGE),
    ]);
    harness.deliver([
      progressEvent({ sessionID: second, status: "running" }, "tool_2", STEP_MESSAGE),
    ]);
    expect(harness.beams).toStrictEqual([]);
    harness.host.routeTo(OTHER);
    await harness.settle();
    harness.host.routeTo(ROOT);
    await harness.settle();
    harness.host.answer(
      FAMILY,
      page(
        [
          answer({ id: CHILD, parentID: ROOT, agent: "build" }),
          answer({ id: second, parentID: ROOT, agent: "build" }),
        ],
        undefined,
      ),
    );
    harness.host.change(ROOT);
    await harness.settle();
    expect(harness.beams).toStrictEqual([]);
  });

  it("drops an event the read has already moved past", async () => {
    const harness = await started({
      seed: (host) =>
        host.answer(
          HEAD,
          page(
            // `order=desc`: the newest item first, so the prompt is newer than the message the
            // event describes.
            [{ id: "msg_prompt", type: "user", text: "newer" }, assistant(MESSAGE, [], undefined)],
            undefined,
          ),
        ),
    });

    harness.deliver([startedEvent(), calledEvent({ agent: "build" })]);

    // The read knows a message newer than the one the event describes, so it has nothing to add.
    const assistantNow = messages(harness).find((message) => message.id === MESSAGE);
    expect(assistantNow?.type === "assistant" && assistantNow.content).toStrictEqual([]);
    expect(subagentCalls(messages(harness)).size).toBe(0);
  });

  it("keeps the further-along state through a landed read, and the read's copy at an equal one", async () => {
    const readPart = toolPart(TOOL, "subagent", "running", { agent: "read" });
    const harness = await started({
      seed: (host) =>
        host.answer(HEAD, page([assistant(MESSAGE, [readPart], undefined)], undefined)),
    });

    // Equal states: the version vouches for the read, so its copy is the one that shows.
    harness.deliver([startedEvent()]);
    harness.deliver([calledEvent({ agent: "live" })]);
    expect(calledToolInput(harness)).toStrictEqual({ agent: "read" });

    // Further along: the overlay has settled the part, and a read landing with it still running
    // must not roll that back.
    harness.deliver([successEvent(undefined)]);
    harness.host.setSession(session(ROOT, undefined));
    harness.host.change(ROOT);
    await harness.settle();
    expect(subagentCalls(messages(harness)).get(TOOL)?.status).toBe("completed");
  });

  it("words the reasoning part a step is still writing, and holds none of its text", async () => {
    const harness = await started({
      seed: (host) => host.answer(HEAD, page([assistant(MESSAGE, [], undefined)], undefined)),
    });
    // Between the step's own reads the activity line is whatever the events say the newest part is.
    expect(activity(harness)).toBe("Working…");

    harness.deliver([lineEvent(REASONING_STARTED, 0)]);
    expect(activity(harness)).toBe("Thinking…");

    harness.deliver([lineEvent(REASONING_ENDED, 0, "weighing the options")]);
    expect(activity(harness)).toBe("Working…");
    // The part is its type, its two instants and no text of the events': `text` is empty because the
    // projection holds no line's content, and no row reads it.
    const ended = lastPart(harness);
    expect(ended).toStrictEqual({
      type: "reasoning",
      text: "",
      time: { created: expect.any(Number) as number, completed: expect.any(Number) as number },
    });

    // Forward only: a replayed start and a fragment of the part that ended cannot reopen it.
    harness.deliver([lineEvent(REASONING_STARTED, 0), lineEvent(REASONING_DELTA, 0)]);
    expect(activity(harness)).toBe("Working…");
    expect(lastPart(harness)).toStrictEqual(ended);
  });

  it("words a text part as the response being written, and keeps the read's copy of it", async () => {
    const harness = await started({
      seed: (host) =>
        host.answer(
          HEAD,
          page([assistant(MESSAGE, [textPart("Port the view")], undefined)], undefined),
        ),
    });

    harness.deliver([lineEvent(TEXT_STARTED, 0)]);
    expect(activity(harness)).toBe("Writing response…");
    // The read's own copy stands at its ordinal: a text part carries no instant to be ahead with, so
    // the events add nothing to it. The history holds no part text (it is never drawn), so the copy
    // is the part's type with an empty string.
    expect(contentOf(harness).filter((part) => part.type === "text")).toStrictEqual([
      { type: "text", text: "" },
    ]);

    // A text part has no state, so its end says nothing its start did not.
    harness.deliver([lineEvent(TEXT_ENDED, 0, "Port the view")]);
    expect(activity(harness)).toBe("Writing response…");
    expect(lastPart(harness)).toStrictEqual({ type: "text", text: "" });
  });

  it("appends a text part the read has not published, with no text of its own", async () => {
    const harness = await started({
      seed: (host) => host.answer(HEAD, page([assistant(MESSAGE, [], undefined)], undefined)),
    });

    harness.deliver([lineEvent(TEXT_STARTED, 0)]);
    expect(activity(harness)).toBe("Writing response…");
    // A text part needs a `text` to be one, and the projection holds no content: empty, and read by
    // no row.
    expect(lastPart(harness)).toStrictEqual({ type: "text", text: "" });
  });

  it("hands out one merged list per overlay revision, and leaves other members' lists alone", async () => {
    const harness = await started({
      seed: (host) =>
        host.answer(HEAD, page([assistant(MESSAGE, [textPart("hi")], undefined)], undefined)),
    });
    const rootBefore = harness.live.fleet.session.message.list(ROOT);
    const childBefore = harness.live.fleet.session.message.list(CHILD);
    // Nothing has an overlay yet: the read's own list is the answer, not a copy of it.
    expect(harness.live.fleet.session.message.list(ROOT)).toBe(rootBefore);

    harness.deliver([lineEvent(TEXT_STARTED, 0)]);
    const rootAfter = harness.live.fleet.session.message.list(ROOT);
    expect(rootAfter).not.toBe(rootBefore);
    // One revision, one list: the panel rebuilds many times from the same transcript.
    expect(harness.live.fleet.session.message.list(ROOT)).toBe(rootAfter);
    // An event of one session is not a reason to rebuild another's transcript.
    expect(harness.live.fleet.session.message.list(CHILD)).toBe(childBefore);
  });

  it("appends the parts the read has not published in the order they arrived", async () => {
    const harness = await started({
      seed: (host) => host.answer(HEAD, page([assistant(MESSAGE, [], undefined)], undefined)),
    });

    // Reasoning, then a delegation. Both parts are the overlay's alone, and the activity line words
    // the last one, so the tool's own wording is the line's rather than "Thinking…".
    harness.deliver([lineEvent(REASONING_STARTED, 0)]);
    harness.deliver([startedEvent(), calledEvent({ agent: "build" })]);

    expect(activity(harness)).toBe("Delegating to Build");
    expect(contentOf(harness).map((part) => part.type)).toStrictEqual(["reasoning", "tool"]);
  });

  it("keeps the read's copy of a reasoning part the events would reopen", async () => {
    const harness = await started({
      seed: (host) =>
        host.answer(
          HEAD,
          page([assistant(MESSAGE, [reasoningPart(1_000, 1_100)], undefined)], undefined),
        ),
    });

    // The events say the part started; the read already has it ended. The read is further along, so
    // its copy stands and the line says what the read says.
    harness.deliver([lineEvent(REASONING_STARTED, 0)]);

    expect(activity(harness)).toBe("Working…");
    expect(lastPart(harness)).toStrictEqual({
      type: "reasoning",
      text: "",
      time: { created: 1_000, completed: 1_100 },
    });
  });

  it("drops the overlay only after a newer messagesVersion lands, one read per delivery", async () => {
    const harness = await started({
      seed: (host) => host.answer(HEAD, page([assistant(MESSAGE, [], undefined)], undefined)),
    });
    harness.deliver([startedEvent(), calledEvent({ agent: "build" }), successEvent(undefined)]);
    expect(subagentCalls(messages(harness)).get(TOOL)?.status).toBe("completed");
    const before = transcripts(harness).length;

    // Three boundaries in one delivery are one reconcile, and one head read.
    harness.deliver([
      { type: STEP_ENDED, data: { sessionID: ROOT } },
      { type: "session.step.failed", data: { sessionID: ROOT } },
      { type: EXECUTION_SUCCEEDED, data: { sessionID: ROOT } },
    ]);
    // Nothing is dropped on the event alone: the read it asked for has not landed yet.
    expect(subagentCalls(messages(harness)).get(TOOL)?.status).toBe("completed");
    await harness.settle();
    expect(transcripts(harness).length).toBe(before + 1);

    // The page that lands is still the step's own, and the version has not moved: the overlay stays.
    expect(subagentCalls(messages(harness)).get(TOOL)?.status).toBe("completed");

    // The step's assistant message completes, which is what moves the version; the read that lands
    // it is the one the overlay was waiting for.
    harness.host.setSession(session(ROOT, undefined, 2));
    // The landed page carries the completion and none of the overlay's parts, so the drop is
    // visible: the read's copy is all that is left of that message.
    harness.host.answer(HEAD, page([assistant(MESSAGE, [], 2_000)], undefined));
    harness.host.change(ROOT);
    await harness.settle();
    expect(subagentCalls(messages(harness)).size).toBe(0);

    // An event already applied cannot resurrect it: the dedupe key outlives the part it wrote.
    harness.deliver([startedEvent(), calledEvent({ agent: "build" })]);
    expect(subagentCalls(messages(harness)).size).toBe(0);
  });

  it("drops the parts of an attempt a later read no longer carries, and words the one it does", async () => {
    // The read's own tool is what the line words, and the events only move it forward.
    const asked = page(
      [assistant(MESSAGE, [toolPart(TOOL, "subagent", "running", { agent: "build" })], undefined)],
      undefined,
    );
    const harness = await started({ seed: (host) => host.answer(HEAD, asked) });
    harness.deliver([startedEvent(), calledEvent({ agent: "build" })]);
    expect(activity(harness)).toBe("Delegating to Build");

    // A retry rewrites the step: the read that answers it carries a new tool and no longer the one the
    // events opened, while the message is still open. Only the read can say the old part is gone, so
    // the attempt it belonged to stops wording the line.
    harness.host.answer(
      HEAD,
      page(
        [
          assistant(
            MESSAGE,
            [toolPart("tool_2", "subagent", "running", { agent: "plan" })],
            undefined,
          ),
        ],
        undefined,
      ),
    );
    harness.host.change(ROOT);
    await harness.settle();

    expect([...subagentCalls(messages(harness)).keys()]).toStrictEqual(["tool_2"]);
    expect(activity(harness)).toBe("Delegating to Plan");
  });

  it("shows the part a retried step opens with a start event at a reused ordinal", async () => {
    const harness = await started({
      seed: (host) =>
        host.answer(
          HEAD,
          page(
            [
              assistant(
                MESSAGE,
                [reasoningPart(1_000, 1_100), reasoningPart(1_200, 1_300)],
                undefined,
              ),
            ],
            undefined,
          ),
        ),
    });
    // The read carries a reasoning part at the ordinal the event opened, so it vouches for its key.
    harness.deliver([lineEvent(REASONING_STARTED, 1)]);
    expect(contentOf(harness).map((part) => part.type)).toStrictEqual(["reasoning", "reasoning"]);

    // A retry rewrites the step: the read that answers it carries one reasoning part, so the part the
    // events opened belonged to the abandoned attempt, and the events that opened it go with it.
    harness.host.answer(
      HEAD,
      page([assistant(MESSAGE, [reasoningPart(2_000, 2_100)], undefined)], undefined),
    );
    harness.host.change(ROOT);
    await harness.settle();
    expect(contentOf(harness).map((part) => part.type)).toStrictEqual(["reasoning"]);

    // The current attempt starts its own part at that same ordinal. A `started` is the event that
    // opens one, and it shows now rather than only from a delta the retry happens to spell otherwise.
    harness.deliver([lineEvent(REASONING_STARTED, 1)]);
    expect(activity(harness)).toBe("Thinking…");
    expect(contentOf(harness).map((part) => part.type)).toStrictEqual(["reasoning", "reasoning"]);
  });

  it("projects a part only for a card, and the digits for the whole family", async () => {
    const harness = await started({
      sessions: [
        session(ROOT, undefined),
        session(CHILD, ROOT),
        session(GRANDCHILD, CHILD),
        // A session this window's own store holds, which the family list never names.
        session(OTHER, undefined),
      ],
      seed: (host) => {
        host.answer(HEAD, page([assistant(MESSAGE, [], undefined)], undefined));
        // The child has a subagent of its own: a descendant, whose transcript the adapter pages for
        // its usage and which no card or lane ever shows.
        host.answer(
          `/api/session?parentID=${CHILD}&limit=200`,
          page([answer({ id: GRANDCHILD, parentID: CHILD })], undefined),
        );
        // The child's transcript is refused: its walk is denied, and only a fresh pass would ask
        // again — which is what makes a boundary's own cost countable below.
        host.refuse(`/api/session/${CHILD}/message?limit=50&order=desc`);
        // The walk asks a descendant for children of its own before it commits the family.
        host.answer(`/api/session?parentID=${GRANDCHILD}&limit=200`, page([], undefined));
        host.answer(
          `/api/session/${GRANDCHILD}/message?limit=50&order=desc`,
          page([assistant(MESSAGE, [], undefined)], undefined),
        );
      },
    });

    harness.deliver([
      {
        type: STARTED,
        data: { sessionID: GRANDCHILD, assistantMessageID: MESSAGE, id: TOOL, name: "subagent" },
      },
      {
        ...startedEvent(),
        data: { sessionID: OTHER, assistantMessageID: MESSAGE, id: TOOL, name: "subagent" },
      },
      { type: USAGE, data: { sessionID: OTHER, cost: 9, tokens: ZERO_TOKENS } },
      { type: USAGE, data: { sessionID: GRANDCHILD, cost: 1.5, tokens: ZERO_TOKENS } },
    ]);

    // A boundary for a session the family does not name asks for nothing: it starts no read of its
    // own, and it does not hand the adapter the fresh pass that would retry a denied walk.
    const reads = harness.host.requests().length;
    harness.deliver([{ type: STEP_ENDED, data: { sessionID: OTHER } }]);
    await harness.settle();
    expect(harness.host.requests().length).toBe(reads);

    // A descendant has no card: its tool parts are nobody's row, and nothing is projected for them.
    expect(subagentCalls(harness.live.fleet.session.message.list(GRANDCHILD)).size).toBe(0);
    // Its digits are the family's, though: they are what the family's own cost is summed from.
    expect(harness.live.fleet.session.cost(GRANDCHILD)).toBe(1.5);
    // And a session the family does not name is neither.
    expect(harness.live.fleet.session.get(OTHER)).toBeUndefined();
    expect(harness.live.fleet.session.cost(OTHER)).toBe(0);
    expect(harness.beams).toStrictEqual([]);
  });

  it("fires no beam for a hidden window, a replay, or the first delivery after a wake", async () => {
    const harness = await started({
      seed: (host) => host.answer(HEAD, page([assistant(MESSAGE, [], undefined)], undefined)),
    });

    // Hidden: the transitions arrive while nobody could see them.
    harness.host.show(false);
    for (const event of [
      startedEvent(),
      calledEvent({ agent: "build" }),
      progressEvent({ sessionID: CHILD }),
    ]) {
      harness.deliver([event]);
    }
    expect(harness.beams).toStrictEqual([]);
    // The batch moved the state all the same: only the observation was withheld.
    expect(subagentCalls(messages(harness)).get(TOOL)?.childID).toBe(CHILD);

    // The first delivery after the window is shown again is the wake, whatever it carries: this one
    // settles a call nobody watched finish.
    harness.host.show(true);
    harness.deliver([successEvent({ sessionID: CHILD })]);
    expect(harness.beams).toStrictEqual([]);
    expect(subagentCalls(messages(harness)).get(TOOL)?.status).toBe("completed");

    // A replay of state the layer already holds says nothing new, and draws nothing.
    harness.deliver([successEvent({ sessionID: CHILD })]);
    expect(harness.beams).toStrictEqual([]);

    // And the layer is live again: the next transition anyone can watch draws its dot.
    harness.deliver([startedEvent("tool_2")]);
    harness.deliver([calledEvent({ agent: "build" }, "tool_2")]);
    harness.deliver([progressEvent({ sessionID: CHILD }, "tool_2")]);
    expect(harness.beams).toStrictEqual([
      { id: `out:${CHILD}:tool_2`, sessionID: CHILD, direction: "out" },
    ]);
  });

  it("clears the projection on a disconnect and keeps its one subscription", async () => {
    const harness = await started({
      seed: (host) => host.answer(HEAD, page([assistant(MESSAGE, [], undefined)], undefined)),
    });
    harness.deliver([startedEvent(), calledEvent({ agent: "build" })]);
    expect(subagentCalls(messages(harness)).size).toBe(1);

    harness.host.connected.fire(false);
    expect(subagentCalls(messages(harness)).size).toBe(0);
    // A gap invalidates state, not wiring (§3.4.4): the one listener is still there.
    expect(sessionSubscriptions(harness)).toBe(1);

    harness.host.connected.fire(true);
    harness.deliver([startedEvent()]);
    // After a reconnect the first delivery is a batch even when it carries one event.
    expect(harness.beams).toStrictEqual([]);
    expect(sessionSubscriptions(harness)).toBe(1);
  });

  it("drops the projection when the route names another family", async () => {
    const harness = await started({
      sessions: [session(ROOT, undefined), session(CHILD, ROOT), session(OTHER, undefined)],
      seed: (host) => {
        host.answer(HEAD, page([assistant(MESSAGE, [], undefined)], undefined));
        host.answer(`/api/session/${OTHER}`, { data: answer({ id: OTHER }) });
        host.answer(`/api/session?parentID=${OTHER}&limit=200`, page([], undefined));
        host.answer(`/api/session/${OTHER}/message?limit=50&order=desc`, page([], undefined));
      },
    });
    harness.deliver([startedEvent()]);
    expect(subagentCalls(messages(harness)).size).toBe(1);

    // The window shows another session: what the projection held described records that are no
    // longer on screen, and the route itself is what drops it — no event has to name that family.
    harness.host.routeTo(OTHER);
    await harness.settle();

    // Back in the first family, the step's own read is all that is left of it.
    harness.host.routeTo(ROOT);
    await harness.settle();
    expect(subagentCalls(messages(harness)).size).toBe(0);
    expect(contentOf(harness)).toStrictEqual([]);

    // One subscription, whatever the route did.
    expect(sessionSubscriptions(harness)).toBe(1);
  });

  it("adds no value of its own: with no event, the seam is the adapter's own view", async () => {
    const harness = await started({
      seed: (host) => host.answer(HEAD, page([assistant(MESSAGE, [], undefined)], undefined)),
    });
    const family = harness.live.fleet.family();
    if (family === undefined) throw new Error("the family has not landed");

    // Every value the versions can produce is produced without an event: the projection is an
    // overlay on the read, never a source of its own.
    expect(view(harness)).toStrictEqual(
      buildFleetRead({
        data: harness.data,
        root: family.root,
        children: [...family.children],
        descendants: [...family.descendants],
        currentID: family.currentID,
        connected: family.connected,
        complete: family.complete,
        lines: () => undefined,
        prices: undefined,
      }),
    );
  });
});

/** The input the merged transcript's own part carries. */
function calledToolInput(harness: Harness): Json | undefined {
  const message = messages(harness).find((entry) => entry.id === MESSAGE);
  if (message === undefined || message.type !== "assistant") return undefined;
  for (const part of message.content) {
    if (part.type !== "tool" || part.id !== TOOL) continue;
    if (part.state.status !== "running") return undefined;
    return part.state.input;
  }
  return undefined;
}
