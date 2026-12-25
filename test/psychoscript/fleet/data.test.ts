import { createRequire } from "node:module";

import { describe, expect, it, vi } from "vitest";

import {
  type FleetReadData,
  type FleetReadInput,
  buildFleetRead,
} from "../../../src/modules/agent-fleet/data/read";
import type { JobRef } from "../../../src/modules/agent-fleet/model/background";
import type { SessionInfo } from "@opencode/client/promise";
import { createStubHost, type Json, type StubHost, type StubSession } from "../stub-host";

// The GUI data adapter's own contract, driven through the stub host: one shared entry per session,
// one paged walk with no cursor latch, the gate, the holder registry, a revert's re-page, and the
// reads that must carry a version. No DOM, no rendering, no timer: the adapter's passes are handed a
// queue, so a test settles exactly as many as it wants and sees every request in order.

const require = createRequire(import.meta.url);

/** The adapter's surface, as far as this file drives it. */
interface FleetData extends FleetReadData {
  readonly start: () => void;
  readonly changed: Readonly<{ Version: () => number }>;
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
        jobs: ReadonlyArray<JobRef> | undefined;
      }>
    | undefined;
  readonly background: () => ReadonlyMap<string, string>;
  readonly root: () => string | null;
  readonly diff: (
    sessionID: string,
    range: Readonly<{ from: string; to: string; at: number }> | undefined,
  ) => ReadonlyArray<Json> | undefined;
}

interface FleetDataModule {
  readonly createFleetData: (
    ctx: StubHost["ctx"],
    spawn: (run: () => Promise<void>) => void,
    wait: () => Promise<void>,
  ) => FleetData;
}

// SAFETY: gui/lib/fleet/data.js is plain CommonJS, so a runtime require is the only loader; the
// declared shape repeats its `module.exports`, and every test below checks it by behavior.
const { createFleetData } = require("../../../gui/lib/fleet/data.js") as FleetDataModule;

const ROOT = "ses_root";
const CHILD = "ses_child";
const GRANDCHILD = "ses_grandchild";
const SERVER = "local";

const ROOT_GET = `/api/session/${ROOT}`;
const FAMILY = `/api/session?parentID=${ROOT}&limit=200`;
const HEAD = `/api/session/${ROOT}/message?limit=50&order=desc`;
const GRANDCHILD_HEAD = `/api/session/${GRANDCHILD}/message?limit=50&order=desc`;

/** The list route one parent down: what the descendant walk asks every family session for. */
function nestedOf(parentID: string): string {
  return `/api/session?parentID=${parentID}&limit=200`;
}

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

interface AnswerValues {
  readonly id: string;
  readonly parentID?: string;
  readonly title?: string;
  readonly agent?: string;
  readonly cost?: number;
  readonly tokens?: Tokens;
  readonly created?: number;
  readonly idle?: number;
  readonly outcome?: "succeeded" | "failed" | "interrupted";
  readonly revert?: Readonly<{ messageID: string }>;
  /** The 2.6.4 get/list answers may carry no `location` at all; the throw that proved it is carry-over 6. */
  readonly omitLocation?: boolean;
}

/** The usage counts a session's record or one completed turn carries. */
type Tokens = Readonly<{
  input: number;
  output: number;
  reasoning: number;
  cache: Readonly<{ read: number; write: number }>;
}>;

/** One `Session.Info` as the list and get routes answer it: the fields this file seeds. */
interface SessionWire {
  id: string;
  projectID: string;
  cost: number;
  tokens: Tokens;
  time: { created: number; updated: number; idle?: number };
  location?: { directory: string };
  parentID?: string;
  title?: string;
  agent?: string;
  outcome?: "succeeded" | "failed" | "interrupted";
  revert?: { messageID: string };
}

/** One `Session.Info` as the list and get routes answer it: the server's own fields. */
function answer(values: AnswerValues): Json {
  const created = values.created ?? 1_000;
  const info: SessionWire = {
    id: values.id,
    projectID: "project",
    cost: values.cost ?? 0,
    tokens: values.tokens ?? { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created, updated: created },
    location: { directory: "/work" },
  };
  if (values.parentID !== undefined) info.parentID = values.parentID;
  if (values.title !== undefined) info.title = values.title;
  if (values.agent !== undefined) info.agent = values.agent;
  if (values.idle !== undefined) info.time = { created, updated: created, idle: values.idle };
  if (values.outcome !== undefined) info.outcome = values.outcome;
  if (values.omitLocation === true) delete info.location;
  if (values.revert !== undefined) info.revert = { messageID: values.revert.messageID };
  // SAFETY: the wire answer is this file's own synthetic `Session.Info`, so its plain data is JSON.
  return info as unknown as Json;
}

/**
 * One transcript or family page, as the server answers it: newest first for `order=desc`, and a
 * cursor that is always present, its ends null when there is no page on that side.
 */
function page(items: ReadonlyArray<Json>, next: string | undefined): Json {
  return { data: items, cursor: { previous: null, next: next ?? null } };
}

/** One `Session.Info` as the get route answers it: the record is wrapped in `data`. */
function one(values: AnswerValues): Json {
  return { data: answer(values) };
}

/** A user message, the id a diff range and a turn anchor both use. */
function user(id: string, created: number): Json {
  return { id, type: "user", time: { created }, text: `prompt ${id}` };
}

/** An assistant message; `completed` is what makes its turn finished. */
function assistant(
  id: string,
  created: number,
  completed?: number,
  tokens?: Tokens,
  content: ReadonlyArray<Json> = [],
): Json {
  const time = completed === undefined ? { created } : { created, completed };
  return {
    id,
    type: "assistant",
    time,
    model: { id: "claude", providerID: "anthropic" },
    tokens: tokens ?? { input: 10, output: 5, reasoning: 2, cache: { read: 3, write: 1 } },
    cost: 0,
    content: [...content],
  };
}

/** One tool part of a message: the copy rule weighs nothing but its state's own status. */
function toolPart(id: string, status: "streaming" | "running" | "completed" | "error"): Json {
  return {
    id,
    type: "tool",
    name: "read",
    state: { status, input: {}, metadata: {} },
    time: { created: 1, ran: 2 },
  };
}

interface Harness {
  readonly host: StubHost;
  readonly data: FleetData;
  /** Runs every pass the adapter scheduled, in order, until there are none left. */
  readonly settle: () => Promise<void>;
  /**
   * Starts the next scheduled pass and hands back its promise without waiting for it. A pass the host
   * left on the wire keeps running when its page answers, so the test acts while it is between pages.
   */
  readonly startNext: () => Promise<void>;
}

interface Setup {
  readonly sessions?: ReadonlyArray<StubSession>;
  readonly routed?: string;
  readonly hostWindows?: number;
  /** Holds another window's `Changed` for the shared entries until the test delivers it. */
  readonly holdStoreChanged?: boolean;
  /** The yield the family pass takes between adoption batches; a bare turn by default. */
  readonly wait?: () => Promise<void>;
  /** Seeds the server's answers through the stub, before the adapter starts. */
  readonly seed?: (host: StubHost) => void;
}

/**
 * One window: the stub host, the adapter it drives, and the queue its passes run from. `settle` runs
 * every queued pass, one after another; the adapter starts nothing on its own, which is how a page is
 * intercepted mid-wire.
 */
function setup(options: Setup): Harness {
  const queue: Array<() => Promise<void>> = [];
  const host = createStubHost({
    settings: { agentFleet: true, resourceMonitor: false },
    sessions: options.sessions ?? [session(ROOT, undefined)],
    routed: options.routed ?? ROOT,
    hostWindows: options.hostWindows ?? 1,
    holdStoreChanged: options.holdStoreChanged ?? false,
  });
  const data = createFleetData(
    host.ctx,
    (run) => {
      queue.push(run);
    },
    options.wait ?? (async () => {}),
  );
  options.seed?.(host);
  return {
    host,
    data,
    settle: async () => {
      for (;;) {
        const next = queue.shift();
        if (next === undefined) return;
        await next();
      }
    },
    startNext: () => {
      const next = queue.shift();
      if (next === undefined) throw new Error("no pass is scheduled");
      return next();
    },
  };
}

/** The names the adapter wrote: `fleet.history.v2.<server>|<session>`, one per session. */
function historyName(sessionID: string): string {
  return `fleet.history.v2.${SERVER}|${sessionID}`;
}

/** The read of a family's running jobs. */
function jobsOf(root: string): string {
  return `/api/experimental/job?sessionID=${root}&descendants=true&status=running`;
}

/**
 * One `messagesVersion` as the 2.6 host reports it: a hash of the session's messages
 * (session.rs:372-404), so its numeric order says nothing about which read is the later one.
 */
const VERSION_A = 7_310_445_902_114_233;
const VERSION_B = 902_114_233_445_071;

/** The two instants the stamp tests use: the entry's own request, and one issued before it. */
const LATER = 1_700_000_000_000;
const EARLIER = LATER - 1_500;

/** A ledger with no records: what an entry written before anything was thinned holds. */
const NO_USAGE: Json = {
  models: [],
  model: [],
  cost: [],
  input: [],
  output: [],
  reasoning: [],
  cacheRead: [],
  cacheWrite: [],
  aggregated: [],
};

/** The value an entry holds once its session is released: present, and describing nothing. */
const EMPTIED: Json = {
  list: [],
  oldest: null,
  newest: null,
  count: 0,
  complete: false,
  revert: null,
  requested: 0,
  dropped: [],
  usage: {
    models: [],
    model: [],
    cost: [],
    input: [],
    output: [],
    reasoning: [],
    cacheRead: [],
    cacheWrite: [],
    aggregated: [],
  },
};

/**
 * Runs one test on a fixed clock, so a page's stamp is the instant the test says it is: the adapter
 * stamps every page with `Date.now()` taken just before its request goes out.
 */
async function withClock<T>(ms: number, run: () => Promise<T>): Promise<T> {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(ms);
    return await run();
  } finally {
    vi.useRealTimers();
  }
}

/** One session's shared entry, as another window would read it. */
function entryOf(host: StubHost, sessionID: string): Record<string, Json> | undefined {
  const held = host.store(historyName(sessionID)).Get();
  return held === undefined ? undefined : (held as Record<string, Json>);
}

/** The transcript paths a test asked for, in order: the family pass reads other routes. */
function transcripts(host: StubHost): ReadonlyArray<string> {
  return host.requests().filter((path) => path.includes("/message?"));
}

/** One family of a root and two children, seeded on the wire and in the store. */
function familyOf(): Setup {
  return {
    sessions: [session(ROOT, undefined), session(CHILD, ROOT)],
    seed: (host) => {
      host.answer(ROOT_GET, one({ id: ROOT, title: "Port the view", agent: "build" }));
      host.answer(FAMILY, page([answer({ id: CHILD, parentID: ROOT, agent: "build" })], undefined));
      // A child is asked for children of its own, even when it has none: that is how a nested
      // session is found at all.
      host.answer(nestedOf(CHILD), page([], undefined));
    },
  };
}

/** A route that priced nothing: the tokens are reported, the native cost is zero. */
const FREE_TOKENS: Tokens = {
  input: 1_000_000,
  output: 0,
  reasoning: 0,
  cache: { read: 0, write: 0 },
};

/** A route with no usage at all, whose estimate is therefore the measured zero. */
const NO_TOKENS: Tokens = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } };

/**
 * The deepest shape a family takes: a root and its child, both with no usage, and the child's own
 * subagent, which reports a million input tokens at a native cost of zero and carries the same usage
 * in its one completed turn. Every transcript it needs is seeded, so a test that settles pages all
 * three.
 */
function grandchildFamily(): Setup {
  return {
    sessions: [session(ROOT, undefined), session(CHILD, ROOT), session(GRANDCHILD, CHILD)],
    seed: (host) => {
      host.answer(ROOT_GET, one({ id: ROOT, tokens: NO_TOKENS }));
      host.answer(
        FAMILY,
        page([answer({ id: CHILD, parentID: ROOT, tokens: NO_TOKENS })], undefined),
      );
      host.answer(
        nestedOf(CHILD),
        page([answer({ id: GRANDCHILD, parentID: CHILD, tokens: FREE_TOKENS })], undefined),
      );
      host.answer(nestedOf(GRANDCHILD), page([], undefined));
      host.answer(HEAD, page([], undefined));
      host.answer(`/api/session/${CHILD}/message?limit=50&order=desc`, page([], undefined));
      host.answer(GRANDCHILD_HEAD, page([assistant("msg_g", 10, 11, FREE_TOKENS)], undefined));
    },
  };
}

describe("the family read", () => {
  it("reads the root's own record, then the list by parentID, then its cursor", async () => {
    const { host, data, settle } = setup({
      sessions: [session(ROOT, undefined), session(CHILD, ROOT)],
      seed: (stub) => {
        stub.answer(ROOT_GET, one({ id: ROOT, title: "Port the view" }));
        stub.answer(FAMILY, page([answer({ id: CHILD, parentID: ROOT })], "c1"));
        stub.answer(
          `${FAMILY}&cursor=c1`,
          page([answer({ id: "ses_child2", parentID: ROOT })], undefined),
        );
        stub.answer(nestedOf(CHILD), page([], undefined));
        stub.answer(nestedOf("ses_child2"), page([], undefined));
        stub.answer(jobsOf(ROOT), { data: [] });
      },
    });
    data.start();
    await settle();

    expect(host.requests().slice(0, 3)).toEqual([ROOT_GET, FAMILY, `${FAMILY}&cursor=c1`]);
    const family = data.family();
    expect(family?.root.id).toBe(ROOT);
    expect(family?.children.map((child) => child.id)).toEqual([CHILD, "ses_child2"]);
    expect(family?.complete).toBe(true);
    expect(host.unanswered()).toEqual([]);
  });

  // Carry-over 6 (2.6.4): a direct mount of `createFleetData` logged `TypeError: Cannot read
  // properties of undefined (reading 'directory')` once per window after `start()`, because the
  // get and list answers carry no `location` to read a directory off. The read must settle with a
  // usable member whose location is simply absent, and a catalog read for it must answer nothing.
  it("tolerates a session record whose answer carries no location", async () => {
    const { data, settle } = setup({
      sessions: [session(ROOT, undefined), session(CHILD, ROOT)],
      seed: (stub) => {
        stub.answer(ROOT_GET, one({ id: ROOT, omitLocation: true }));
        stub.answer(
          FAMILY,
          page([answer({ id: CHILD, parentID: ROOT, omitLocation: true })], undefined),
        );
        stub.answer(nestedOf(CHILD), page([], undefined));
      },
    });

    data.start();
    await settle();

    const family = data.family();
    expect(family?.root.id).toBe(ROOT);
    expect(family?.root.location).toBeUndefined();
    expect(family?.children[0]?.location).toBeUndefined();
    expect(data.location.agent.list(family?.root.location)).toBeUndefined();
  });

  it("pages a descendant's transcript once, and counts its tokens with the family's", async () => {
    const { host, data, settle } = setup(grandchildFamily());
    data.start();
    data.panel(true);
    await settle();

    const family = data.family();
    expect(family?.children.map((child) => child.id)).toEqual([CHILD]);
    expect(family?.descendants.map((record) => record.id)).toEqual([GRANDCHILD]);
    expect(family?.descendants[0]?.tokens).toEqual(FREE_TOKENS);
    // One record and one transcript, both the grandchild's: it is a family session like any other.
    expect(
      transcripts(host).filter((path) => path.startsWith(`/api/session/${GRANDCHILD}/`)),
    ).toEqual([GRANDCHILD_HEAD]);

    expect(family === undefined).toBe(false);
    if (family === undefined) return;
    const input: FleetReadInput = {
      data,
      root: family.root,
      children: [...family.children],
      descendants: [...family.descendants],
      currentID: family.currentID,
      connected: family.connected,
      complete: family.complete,
      lines: () => undefined,
      prices: undefined,
    };
    // The root's and the child's zero counts, and the grandchild's million input tokens.
    expect(buildFleetRead(input).totalTokens).toBe(1_000_000);
  });

  it("prices the family from a descendant's zero-cost usage, once its transcript is paged", async () => {
    const { data, settle } = setup(grandchildFamily());
    data.start();
    data.panel(true);
    await settle();

    const family = data.family();
    expect(family === undefined).toBe(false);
    if (family === undefined) return;
    const view = buildFleetRead({
      data,
      root: family.root,
      children: [...family.children],
      descendants: [...family.descendants],
      currentID: family.currentID,
      connected: family.connected,
      complete: family.complete,
      lines: () => undefined,
      prices: { anthropic: { models: { claude: { cost: { input: 3, output: 15 } } } } },
    });
    // A million input tokens at $3/M: the grandchild's native cost is zero, so the family's total is
    // an estimate rather than unknown (P56), and only the loaded usage is priced.
    expect(view.totalCost).toEqual({ usd: 3, estimated: true });
  });

  it("runs one family read at a time, and one more for the changes that arrived meanwhile", async () => {
    const { host, data, settle } = setup(familyOf());
    data.start();
    // A streaming turn fires one change per message: all of them land while the first read is on
    // the wire, and none of them queues a walk of its own.
    host.change(ROOT);
    host.change(ROOT);
    await settle();

    expect(host.requests().filter((path) => path === ROOT_GET).length).toBe(2);
    expect(host.requests().filter((path) => path === FAMILY).length).toBe(2);

    // The child is named only once that read commits, so its own changes are read from here on: three
    // of them cost the read the first one starts and the one that absorbs the rest.
    host.change(CHILD);
    host.change(CHILD);
    host.change(CHILD);
    await settle();

    expect(host.requests().filter((path) => path === ROOT_GET).length).toBe(4);
    expect(host.requests().filter((path) => path === FAMILY).length).toBe(4);
  });

  it("reads again after a pass whose spawn threw", async () => {
    const queue: Array<() => Promise<void>> = [];
    const host = createStubHost({
      settings: { agentFleet: true, resourceMonitor: false },
      sessions: [session(ROOT, undefined)],
      routed: ROOT,
      hostWindows: 1,
      holdStoreChanged: false,
    });
    host.answer(ROOT_GET, one({ id: ROOT, title: "Port the view" }));
    host.answer(FAMILY, page([], undefined));
    let fail = true;
    const data = createFleetData(
      host.ctx,
      (run) => {
        if (fail) {
          fail = false;
          throw new Error("spawn failed");
        }
        queue.push(run);
      },
      async () => {},
    );

    // A scheduler that throws synchronously never runs the pass, so its own finally cannot
    // release the read guard.
    expect(() => data.start()).toThrow("spawn failed");
    host.change(ROOT);
    for (;;) {
      const next = queue.shift();
      if (next === undefined) break;
      await next();
    }

    // The guard was released: the change was read instead of being swallowed as "already reading".
    expect(host.requests().filter((path) => path === ROOT_GET).length).toBe(1);
    expect(data.session.get(ROOT)?.title).toBe("Port the view");
  });

  it("applies a family record only when the read that carried it commits", async () => {
    const { host, data, settle } = setup(familyOf());
    data.start();
    await settle();
    expect(data.session.get(ROOT)?.title).toBe("Port the view");

    // The next read answers a newer root record, then fails on the family list below it.
    host.answer(ROOT_GET, one({ id: ROOT, title: "Renamed", cost: 0.5 }));
    host.refuse(FAMILY);
    host.change(ROOT);
    await settle();

    // Nothing of that half-read reached the records the view reads: the committed family stands.
    expect(data.session.get(ROOT)?.title).toBe("Port the view");
    expect(data.session.get(ROOT)?.cost).toBe(0);
    expect(data.family()?.children.map((child) => child.id)).toEqual([CHILD]);
  });

  it("commits nothing from a family read a route change overtook", async () => {
    const other = "ses_other";
    const { host, data, settle } = setup({
      sessions: [session(ROOT, undefined), session(CHILD, ROOT), session(other, undefined)],
      seed: (stub) => {
        stub.answer(ROOT_GET, one({ id: ROOT, title: "Port the view" }));
        stub.answer(FAMILY, page([answer({ id: CHILD, parentID: ROOT })], undefined));
        stub.answer(nestedOf(CHILD), page([], undefined));
        stub.answer(`/api/session/${other}`, one({ id: other }));
        stub.answer(nestedOf(other), page([], undefined));
        stub.answer(jobsOf(other), { data: [] });
      },
    });
    host.answer(`/api/session/${other}/message?limit=50&order=desc`, page([], undefined));
    // The route moves while the walk below the children is on the wire: the root's record and its
    // list have both answered by then, so only the guard keeps them out of the records.
    host.tap((path) => {
      if (path === nestedOf(CHILD)) host.routeTo(other);
    });
    data.start();
    data.panel(true);
    await settle();

    // The old family's root and child were answered, and neither reached the records or the walk.
    expect(data.session.get(ROOT)).toBeUndefined();
    expect(data.session.get(CHILD)).toBeUndefined();
    expect(transcripts(host)).toEqual([`/api/session/${other}/message?limit=50&order=desc`]);

    // The family the window routes now was read and committed, so nothing was left half-read.
    expect(data.family()?.root.id).toBe(other);
    expect(data.family()?.children).toEqual([]);
    expect(host.requests().filter((path) => path === nestedOf(other)).length).toBe(1);
    expect(host.unanswered()).toEqual([]);
  });

  it("keeps the family and its held entries when the routed member changes inside it", async () => {
    const { host, data, settle } = setup(familyOf());
    host.answer(HEAD, page([user("msg1", 10)], undefined));
    host.answer(`/api/session/${CHILD}/message?limit=50&order=desc`, page([], undefined));
    data.start();
    data.panel(true);
    await settle();
    const asked = host.requests().length;
    const rootVersion = host.store(historyName(ROOT)).Version();
    const childVersion = host.store(historyName(CHILD)).Version();

    // Opening a child card routes to the child of the same family: the family is kept whole.
    host.routeTo(CHILD);
    await settle();
    expect(data.family()?.currentID).toBe(CHILD);
    expect(data.family()?.children.map((child) => child.id)).toEqual([CHILD]);

    // Closing it routes back to the root.
    host.routeTo(ROOT);
    await settle();
    expect(data.family()?.currentID).toBe(ROOT);

    // No entry was released and no transcript was paged again.
    expect(host.requests().length).toBe(asked);
    expect(host.store(historyName(ROOT)).Version()).toBe(rootVersion);
    expect(host.store(historyName(CHILD)).Version()).toBe(childVersion);
    expect(entryOf(host, ROOT)?.count).toBe(1);
  });

  it("answers a session's own family root, whatever family the route shows", async () => {
    const other = "ses_other";
    const { host, data, settle } = setup({
      sessions: [session(ROOT, undefined), session(CHILD, ROOT), session(other, undefined)],
      seed: (stub) => {
        stub.answer(ROOT_GET, one({ id: ROOT }));
        stub.answer(FAMILY, page([answer({ id: CHILD, parentID: ROOT })], undefined));
        stub.answer(nestedOf(CHILD), page([], undefined));
        stub.answer(nestedOf(other), page([], undefined));
      },
    });
    host.answer(HEAD, page([], undefined));
    host.answer(`/api/session/${CHILD}/message?limit=50&order=desc`, page([], undefined));
    data.start();
    data.panel(true);
    await settle();

    // The walk answers for the root and for a child alike, and it answers for a session of another
    // family with that family's root, not with the one on screen.
    expect(data.session.root(ROOT)).toBe(ROOT);
    expect(data.session.root(CHILD)).toBe(ROOT);
    expect(data.session.root(other)).toBe(other);
    // A session this window has never loaded has no chain to walk, so it is its own root.
    expect(data.session.root("ses_unknown")).toBe("ses_unknown");
  });

  it("bounds the family-root walk on a parent cycle", async () => {
    const a = "ses_a";
    const { data, settle } = setup({
      sessions: [session(a, a)],
      routed: a,
      seed: (stub) => {
        stub.answer(`/api/session/${a}`, one({ id: a }));
        stub.answer(`/api/session?parentID=${a}&limit=200`, page([], undefined));
      },
    });
    data.start();
    await settle();

    // A session that is its own parent is not a chain: the route roots the family on it, once.
    expect(data.family()?.root.id).toBe(a);
  });

  it("names one store value per session, never an aggregate", async () => {
    const { host, data, settle } = setup(familyOf());
    host.answer(HEAD, page([user("msg1", 1)], undefined));
    host.answer(`/api/session/${CHILD}/message?limit=50&order=desc`, page([], undefined));
    data.start();
    data.panel(true);
    await settle();

    expect(host.values().toSorted()).toEqual(
      [historyName(ROOT), historyName(CHILD), "fleet.holders.v1"].toSorted(),
    );
  });
});

describe("the paged walk", () => {
  it("writes one complete page per Set, with the ends and the count that describe it", async () => {
    await withClock(LATER, async () => {
      const { host, data, settle } = setup(familyOf());
      host.answer(HEAD, page([assistant("msg2", 20, 21), user("msg1", 10)], "c1"));
      host.answer(
        `/api/session/${ROOT}/message?limit=50&cursor=c1`,
        page([user("msg0", 5)], undefined),
      );
      host.answer(`/api/session/${CHILD}/message?limit=50&order=desc`, page([], undefined));
      data.start();
      data.panel(true);
      await settle();

      const entry = entryOf(host, ROOT);
      expect(entry?.list).toEqual([user("msg0", 5), user("msg1", 10), assistant("msg2", 20, 21)]);
      expect(entry?.oldest).toEqual({ id: "msg0", time: 5 });
      expect(entry?.newest).toEqual({ id: "msg2", time: 20 });
      expect(entry?.count).toBe(3);
      expect(entry?.complete).toBe(true);
      expect(entry?.revert).toBe(null);
      // The instant the request the held copies came from was issued: the only thing that orders two
      // copies of one message.
      expect(entry?.requested).toBe(LATER);
      // Two pages, two writes, and the child's empty page is its own single write.
      expect(host.store(historyName(ROOT)).Version()).toBe(2);
    });
  });

  it("asks for the transcript newest-first, with order on the first page only", async () => {
    const { host, data, settle } = setup(familyOf());
    host.answer(HEAD, page([user("msg1", 10)], "c1"));
    host.answer(
      `/api/session/${ROOT}/message?limit=50&cursor=c1`,
      page([user("msg0", 5)], undefined),
    );
    host.answer(`/api/session/${CHILD}/message?limit=50&order=desc`, page([], undefined));
    data.start();
    data.panel(true);
    await settle();

    expect(transcripts(host)).toEqual([
      HEAD,
      `/api/session/${ROOT}/message?limit=50&cursor=c1`,
      `/api/session/${CHILD}/message?limit=50&order=desc`,
    ]);
  });

  it("redraws for the walk's first page and its last, not every page between", async () => {
    const { host, data, settle } = setup(familyOf());
    host.answer(HEAD, page([user("msg4", 40)], "c1"));
    host.answer(`/api/session/${ROOT}/message?limit=50&cursor=c1`, page([user("msg3", 30)], "c2"));
    host.answer(
      `/api/session/${ROOT}/message?limit=50&cursor=c2`,
      page([user("msg2", 20)], undefined),
    );
    host.answer(`/api/session/${CHILD}/message?limit=50&order=desc`, page([], undefined));
    data.start();
    data.panel(true);
    const before = data.changed.Version();
    await settle();

    // The family read redraws once, the child's one-page walk once, and the root's three pages
    // only for the first and the last: a redraw per page would be six.
    expect(data.changed.Version() - before).toBe(4);
    // Every page still landed, so the entry is the whole history.
    expect(entryOf(host, ROOT)?.list).toEqual([
      user("msg2", 20),
      user("msg3", 30),
      user("msg4", 40),
    ]);
    expect(entryOf(host, ROOT)?.complete).toBe(true);
  });

  it("shares a frozen list, the value the model remembers derivations by", async () => {
    const { host, data, settle } = setup(familyOf());
    host.answer(HEAD, page([user("msg1", 10)], undefined));
    host.answer(`/api/session/${CHILD}/message?limit=50&order=desc`, page([], undefined));
    data.start();
    data.panel(true);
    await settle();

    expect(Object.isFrozen(entryOf(host, ROOT)?.list)).toBe(true);
    expect(Object.isFrozen(data.session.message.list(ROOT))).toBe(true);
  });

  it("holds no tool output in the shared entry", async () => {
    const output = "synthetic file contents ".repeat(40);
    const { host, data, settle } = setup(familyOf());
    host.answer(
      HEAD,
      page(
        [
          assistant("msg1", 10, 11, undefined, [
            {
              id: "call-1",
              type: "tool",
              name: "read",
              state: {
                status: "completed",
                input: { filePath: "src/a.ts" },
                content: [{ type: "text", text: output }],
                metadata: {},
              },
              time: { created: 10, ran: 11, completed: 12 },
            },
          ]),
        ],
        undefined,
      ),
    );
    host.answer(`/api/session/${CHILD}/message?limit=50&order=desc`, page([], undefined));
    data.start();
    data.panel(true);
    await settle();

    expect(JSON.stringify(entryOf(host, ROOT)?.list)).not.toContain("synthetic file contents");
    expect(entryOf(host, ROOT)?.count).toBe(1);
  });

  it("yields between adoption batches, so a large family is not one long run", async () => {
    const children = Array.from({ length: 16 }, (_, index) => session(`ses_child${index}`, ROOT));
    let yields = 0;
    const { data, settle } = setup({
      sessions: [session(ROOT, undefined), ...children],
      wait: async () => {
        yields += 1;
      },
      seed: (stub) => {
        stub.answer(ROOT_GET, one({ id: ROOT }));
        stub.answer(
          FAMILY,
          page(
            children.map((child) => answer({ id: child.id, parentID: ROOT })),
            undefined,
          ),
        );
        for (const child of children) {
          stub.answer(nestedOf(child.id), page([], undefined));
          stub.answer(`/api/session/${child.id}/message?limit=50&order=desc`, page([], undefined));
        }
      },
    });
    data.start();
    data.panel(true);
    await settle();

    // Seventeen sessions, eight adopted per batch: two yields.
    expect(yields).toBe(2);
    expect(data.family()?.children.length).toBe(16);
  });

  it("stops at a last page whose cursor is present with a null next", async () => {
    const { host, data, settle } = setup(familyOf());
    host.answer(HEAD, page([user("msg1", 10)], undefined));
    host.answer(`/api/session/${CHILD}/message?limit=50&order=desc`, page([], undefined));
    const asked = new Map<string, number>();
    const repeated: string[] = [];
    host.tap((path) => {
      const count = (asked.get(path) ?? 0) + 1;
      asked.set(path, count);
      // The server's last page answers `{previous: null, next: null}`; asking it again is the bug
      // this test names, and a refusal on the second ask ends that loop instead of hanging.
      if (count > 1) {
        repeated.push(path);
        host.refuse(path);
      }
    });
    data.start();
    data.panel(true);
    await settle();

    expect(repeated).toEqual([]);
    expect(entryOf(host, ROOT)?.complete).toBe(true);
  });

  it("adopts a complete entry and fetches only what is newer than its newest", async () => {
    const { host, data, settle } = setup(familyOf());
    host.store(historyName(ROOT)).Set({
      list: [user("msg1", 10)],
      oldest: { id: "msg1", time: 10 },
      newest: { id: "msg1", time: 10 },
      count: 1,
      complete: true,
      revert: null,
      requested: EARLIER,
      dropped: [],
      usage: NO_USAGE,
    });
    // `msg0` is older than what the entry holds: a catch-up stops at `msg1` and never takes it.
    host.answer(HEAD, page([user("msg2", 30), user("msg1", 10), user("msg0", 5)], "older"));
    host.answer(`/api/session/${CHILD}/message?limit=50&order=desc`, page([], undefined));
    data.start();
    data.panel(true);
    await settle();

    expect(transcripts(host)).toEqual([HEAD, `/api/session/${CHILD}/message?limit=50&order=desc`]);
    const entry = entryOf(host, ROOT);
    expect(entry?.list).toEqual([user("msg1", 10), user("msg2", 30)]);
    expect(entry?.complete).toBe(true);
  });

  it("drops a held entry whose head no longer carries its newest message", async () => {
    const { host, data, settle } = setup(familyOf());
    host.store(historyName(ROOT)).Set({
      list: [user("msg0", 5), user("msg1", 10)],
      oldest: { id: "msg0", time: 5 },
      newest: { id: "msg1", time: 10 },
      count: 2,
      complete: true,
      revert: null,
      requested: EARLIER,
      dropped: [],
      usage: NO_USAGE,
    });
    host.answer(HEAD, page([user("msg2", 30)], undefined));
    host.answer(`/api/session/${CHILD}/message?limit=50&order=desc`, page([], undefined));
    data.start();
    data.panel(true);
    await settle();

    expect(entryOf(host, ROOT)?.list).toEqual([user("msg2", 30)]);
    expect(entryOf(host, ROOT)?.count).toBe(1);
  });

  it("pages nothing while the panel is closed or the window hidden", async () => {
    const { host, data, settle } = setup(familyOf());
    host.answer(HEAD, page([user("msg1", 10)], undefined));
    host.answer(`/api/session/${CHILD}/message?limit=50&order=desc`, page([], undefined));
    data.start();
    await settle();

    expect(transcripts(host)).toEqual([]);
    expect(entryOf(host, ROOT)?.count).toBe(0);

    host.show(false);
    data.panel(true);
    await settle();
    expect(transcripts(host)).toEqual([]);

    host.show(true);
    await settle();
    expect(transcripts(host)).toEqual([HEAD, `/api/session/${CHILD}/message?limit=50&order=desc`]);
  });

  it("drops a held entry whose revert changed, and pages it again", async () => {
    const seed = familyOf();
    const { host, data, settle } = setup({
      ...seed,
      seed: (stub) => {
        seed.seed?.(stub);
        stub.answer(ROOT_GET, one({ id: ROOT, revert: { messageID: "msg9" } }));
      },
    });
    host.store(historyName(ROOT)).Set({
      list: [user("msg1", 10)],
      oldest: { id: "msg1", time: 10 },
      newest: { id: "msg1", time: 10 },
      count: 1,
      complete: true,
      revert: { messageID: "msg1" },
      requested: EARLIER,
      dropped: [],
      usage: NO_USAGE,
    });
    const seeded = host.store(historyName(ROOT)).Version();
    host.answer(HEAD, page([user("msg2", 30)], undefined));
    host.answer(`/api/session/${CHILD}/message?limit=50&order=desc`, page([], undefined));
    data.start();
    data.panel(true);
    await settle();

    // The entry was released to empty and then written again from the head, and the old array was
    // never merged into the new one.
    expect(host.store(historyName(ROOT)).Version()).toBe(seeded + 2);
    expect(entryOf(host, ROOT)?.list).toEqual([user("msg2", 30)]);
    expect(entryOf(host, ROOT)?.revert).toEqual({ messageID: "msg9" });
  });

  it("stops the pager whose entry another window moved while its page was on the wire", async () => {
    const { host, data, settle } = setup(familyOf());
    host.answer(HEAD, page([assistant("msg2", 20, 21), user("msg1", 10)], "c1"));
    host.answer(
      `/api/session/${ROOT}/message?limit=50&cursor=c1`,
      page([user("msg0", 5)], undefined),
    );
    host.answer(`/api/session/${CHILD}/message?limit=50&order=desc`, page([], undefined));
    let moved = false;
    host.tap((path) => {
      if (moved || !path.includes("cursor=c1")) return;
      moved = true;
      // Another window finished the walk while this page was in flight.
      host.store(historyName(ROOT)).Set({
        list: [user("msg0", 5), user("msg1", 10), assistant("msg2", 20, 21)],
        oldest: { id: "msg0", time: 5 },
        newest: { id: "msg2", time: 20 },
        count: 3,
        complete: true,
        revert: null,
        requested: LATER,
        dropped: [],
        usage: NO_USAGE,
      });
    });
    data.start();
    data.panel(true);
    await settle();

    expect(moved).toBe(true);
    expect(entryOf(host, ROOT)?.oldest).toEqual({ id: "msg0", time: 5 });
    expect(entryOf(host, ROOT)?.count).toBe(3);
  });

  // A session routed or spawned before its first message is walked while its transcript is empty.
  // The entry that walk leaves is complete and holds nothing to anchor a later head on.
  it("reads what lands after a walk that found the session empty", async () => {
    const { host, data, settle } = setup({
      seed: (stub) => {
        stub.answer(ROOT_GET, one({ id: ROOT }));
        stub.answer(FAMILY, page([], undefined));
        stub.answer(HEAD, page([], undefined));
      },
    });
    data.start();
    data.panel(true);
    await settle();
    expect(entryOf(host, ROOT)).toMatchObject({ count: 0, complete: true });

    host.answer(HEAD, page([assistant("msg2", 20), user("msg1", 10)], "c1"));
    host.answer(`/api/session/${ROOT}/message?limit=50&cursor=c1`, page([], undefined));
    data.refresh(ROOT);
    await settle();

    expect(entryOf(host, ROOT)).toMatchObject({ count: 2, complete: true });
    expect(entryOf(host, ROOT)?.newest).toEqual({ id: "msg2", time: 20 });
  });

  it("reads the other sessions after one session's walk threw, and retries it next trigger", async () => {
    const { host, data, settle } = setup(familyOf());
    host.answer(HEAD, page([user("msg1", 10)], undefined));
    host.answer(
      `/api/session/${CHILD}/message?limit=50&order=desc`,
      page([user("msg2", 20)], undefined),
    );
    let broken = true;
    host.tap((path) => {
      if (broken && path === HEAD) throw new Error("synthetic read failure");
    });
    data.start();
    data.panel(true);
    await expect(settle()).rejects.toThrow("synthetic read failure");
    await settle();
    expect(entryOf(host, CHILD)).toMatchObject({ count: 1, complete: true });

    broken = false;
    data.refresh(ROOT);
    await settle();
    expect(entryOf(host, ROOT)).toMatchObject({ count: 1, complete: true });
  });

  // A read that never answers would hold the one walk slot for the life of the window.
  it("asks the host to time out every read it waits for", async () => {
    const { host, data, settle } = setup(familyOf());
    host.answer(HEAD, page([], undefined));
    host.answer(`/api/session/${CHILD}/message?limit=50&order=desc`, page([], undefined));
    const timeouts = new Set<number | undefined>();
    host.tap((_path, options) => {
      timeouts.add(options?.timeout);
    });
    data.start();
    data.panel(true);
    await settle();
    expect([...timeouts]).toEqual([60]);
  });

  it("walks a session again when the entry it adopted was emptied under its head read", async () => {
    const { host, data, settle } = setup(familyOf());
    // This window adopts a complete entry, which is what a catch-up asks the head for.
    host.store(historyName(ROOT)).Set({
      list: [user("msg1", 10)],
      oldest: { id: "msg1", time: 10 },
      newest: { id: "msg1", time: 10 },
      count: 1,
      complete: true,
      revert: null,
      requested: EARLIER,
      dropped: [],
      usage: NO_USAGE,
    });
    host.answer(HEAD, page([user("msg2", 30), user("msg1", 10)], "c1"));
    host.answer(
      `/api/session/${ROOT}/message?limit=50&cursor=c1`,
      page([user("msg0", 5)], undefined),
    );
    host.answer(`/api/session/${CHILD}/message?limit=50&order=desc`, page([], undefined));
    let emptied = false;
    host.tap((path) => {
      if (emptied || path !== HEAD) return;
      emptied = true;
      // Another window's revert released the shared entry while this head page was on the wire.
      host.store(historyName(ROOT)).Set(EMPTIED);
      // Hiding the window ends the walk after that page, so what the entry holds next is the merge's.
      host.show(false);
    });
    data.start();
    data.panel(true);
    await settle();

    // The merge does not relabel the emptied entry complete with nothing in it: that would latch the
    // session as walked for every window from then on.
    expect(emptied).toBe(true);
    expect(entryOf(host, ROOT)?.complete).toBe(false);
    expect(entryOf(host, ROOT)?.list).toEqual([user("msg1", 10), user("msg2", 30)]);

    // So the walk starts over from the head, and reaches the session's start.
    host.show(true);
    await settle();
    expect(transcripts(host).filter((path) => path === HEAD)).toHaveLength(2);
    expect(entryOf(host, ROOT)?.list).toEqual([
      user("msg0", 5),
      user("msg1", 10),
      user("msg2", 30),
    ]);
    expect(entryOf(host, ROOT)?.complete).toBe(true);
  });

  it("merges against the stored entry, not the copy a late delivery still fills", async () => {
    // The host reports another window's write when it gets to it, so this window's mirror can still
    // hold the entry that write replaced.
    const { host, data, settle } = setup({ ...familyOf(), holdStoreChanged: true });
    // Another window finished this session's walk: this one adopts a complete entry and catches up.
    host.store(historyName(ROOT)).Set({
      list: [user("msg1", 10)],
      oldest: { id: "msg1", time: 10 },
      newest: { id: "msg1", time: 10 },
      count: 1,
      complete: true,
      revert: null,
      requested: EARLIER,
      dropped: [],
      usage: NO_USAGE,
    });
    host.answer(HEAD, page([user("msg2", 30), user("msg1", 10)], "c1"));
    host.answer(
      `/api/session/${ROOT}/message?limit=50&cursor=c1`,
      page([user("msg0", 5)], undefined),
    );
    host.answer(`/api/session/${CHILD}/message?limit=50&order=desc`, page([], undefined));
    host.tap((path) => {
      if (path !== HEAD) return;
      // Another window's revert emptied the entry while this head page was on the wire, and the
      // delivery of that write has not reached this window yet.
      host.store(historyName(ROOT)).Set(EMPTIED);
    });
    data.start();
    data.panel(true);
    await settle();

    // The merge started from the emptied value, so the page it carried is no finished history: the
    // walk goes on to the session's start instead of writing pre-revert content back as complete.
    expect(transcripts(host).filter((path) => path.startsWith(`/api/session/${ROOT}/`))).toEqual([
      HEAD,
      `/api/session/${ROOT}/message?limit=50&cursor=c1`,
    ]);
    expect(entryOf(host, ROOT)?.list).toEqual([
      user("msg0", 5),
      user("msg1", 10),
      user("msg2", 30),
    ]);
    expect(entryOf(host, ROOT)?.complete).toBe(true);

    // The write the host had not reported yet catches this window's own copy up to what the walk
    // merged against: the value the merge read is the one that ends here.
    host.deliverStoreChanged();
    expect(data.session.message.list(ROOT)).toEqual([
      user("msg0", 5),
      user("msg1", 10),
      user("msg2", 30),
    ]);
  });

  it("keeps the revert mark a page was requested under, so the next head read drops it", async () => {
    const { host, data, settle, startNext } = setup(familyOf());
    const older = `/api/session/${ROOT}/message?limit=50&cursor=c1`;
    host.answer(HEAD, page([user("msg1", 10)], "c1"));
    host.answer(older, page([user("msg0", 5)], undefined));
    host.answer(`/api/session/${CHILD}/message?limit=50&order=desc`, page([], undefined));
    data.start();
    data.panel(true);
    // The family pass commits the root's record, which stages no revert, and queues the walk.
    await startNext();
    // The walk's head page answers at once; its second page is the one left on the wire.
    host.holdNextRequest(older);
    const parked = startNext();
    // The revert lands while that page is out. Only a read of the family moves the record, so this is
    // the revert arriving between one page's request and its merge.
    host.answer(ROOT_GET, one({ id: ROOT, revert: { messageID: "msg1" } }));
    host.change(ROOT);
    await settle();
    host.answerRequest();
    await parked;

    // The page was requested before the revert, so the entry it wrote keeps that era's mark: the
    // newer revert is never stamped onto content gathered before it.
    expect(entryOf(host, ROOT)).toMatchObject({ count: 2, complete: true, revert: null });

    // And so the next head read drops the entry and pages the session again: the revert rewrote the
    // history, and what was gathered before it is not part of the new one.
    host.answer(HEAD, page([user("msg1", 30)], undefined));
    host.change(ROOT);
    await settle();

    expect(entryOf(host, ROOT)?.list).toEqual([user("msg1", 30)]);
    expect(entryOf(host, ROOT)).toMatchObject({ count: 1, revert: { messageID: "msg1" } });
  });

  // The head page predates the change, so the change is still unread when that walk ends.
  it("reads the head again for a change that arrived while it was on the wire", async () => {
    const { host, data, settle, startNext } = setup(familyOf());
    host.answer(HEAD, page([user("msg1", 10)], undefined));
    host.answer(`/api/session/${CHILD}/message?limit=50&order=desc`, page([], undefined));
    data.start();
    data.panel(true);
    await startNext();
    host.holdNextRequest(HEAD);
    const parked = startNext();
    host.change(ROOT);
    await settle();
    host.answerRequest();
    await parked;
    host.answer(HEAD, page([user("msg2", 20), user("msg1", 10)], undefined));
    await settle();

    expect(entryOf(host, ROOT)).toMatchObject({ count: 2 });
  });

  it("stops a walk whose session left the family while its page was on the wire", async () => {
    const { host, data, settle, startNext } = setup(grandchildFamily());
    const older = `/api/session/${GRANDCHILD}/message?limit=50&cursor=g1`;
    host.answer(GRANDCHILD_HEAD, page([assistant("msg_g", 10, 11, FREE_TOKENS)], "g1"));
    host.answer(older, page([user("msg_older", 5)], undefined));
    data.start();
    data.panel(true);
    // The family pass names the root, its child and the child's own subagent, and queues their walks.
    await startNext();
    host.holdNextRequest(older);
    await startNext();
    // The job read the family pass asked for once its walk was queued.
    await startNext();
    await startNext();
    const parked = startNext();
    // The subagent leaves the list while that page is out, so the read that drops it releases its
    // entry and this window no longer holds it.
    host.answer(nestedOf(CHILD), page([], undefined));
    host.change(ROOT);
    await settle();
    const released = host.store(historyName(GRANDCHILD)).Version();
    host.answerRequest();
    await parked;
    await settle();

    // The released entry stands: the walk writes nothing back into a session the family dropped.
    expect(host.store(historyName(GRANDCHILD)).Version()).toBe(released);
    expect(entryOf(host, GRANDCHILD)?.count).toBe(0);
  });

  it("starts no walk of the new family while a superseded one is still in flight", async () => {
    const other = "ses_other";
    const otherHead = `/api/session/${other}/message?limit=50&order=desc`;
    const { host, data, settle, startNext } = setup({
      sessions: [session(ROOT, undefined), session(CHILD, ROOT), session(other, undefined)],
      seed: (stub) => {
        stub.answer(ROOT_GET, one({ id: ROOT }));
        stub.answer(FAMILY, page([answer({ id: CHILD, parentID: ROOT })], undefined));
        stub.answer(nestedOf(CHILD), page([], undefined));
        stub.answer(`/api/session/${other}`, one({ id: other }));
        stub.answer(nestedOf(other), page([], undefined));
      },
    });
    host.answer(HEAD, page([user("msg1", 10)], undefined));
    host.answer(`/api/session/${CHILD}/message?limit=50&order=desc`, page([], undefined));
    host.answer(otherHead, page([], undefined));
    data.start();
    data.panel(true);
    await startNext(); // the root's family read commits and queues its walks
    host.holdNextRequest(HEAD);
    const parked = startNext(); // the root's walk is now parked on its head page
    host.routeTo(other);
    await settle(); // the new family read; its walk must wait for the one in flight

    // The old walk has not resolved yet, so nothing may walk the new family: a second walk
    // started here would later be un-marked by the old one's finally and start a third.
    expect(transcripts(host).filter((path) => path === otherHead)).toEqual([]);

    host.answerRequest();
    await parked;
    await settle();
    // Once it resolves, exactly one walk of the new family runs.
    expect(transcripts(host).filter((path) => path === otherHead)).toEqual([otherHead]);
  });

  it("takes no copy from the answer to a request issued before the entry's", async () => {
    await withClock(EARLIER, async () => {
      // The session's own `messagesVersion` is a hash, so its numeric order means nothing here.
      const { host, data, settle } = setup({
        ...familyOf(),
        sessions: [session(ROOT, undefined, VERSION_A), session(CHILD, ROOT)],
      });
      const settled = assistant("msg2", 20, 21, undefined, [toolPart("tool_1", "completed")]);
      const running = assistant("msg2", 20, undefined, undefined, [toolPart("tool_1", "running")]);
      // This window asks for the head at EARLIER. While that page is on the wire, another window's
      // request — issued later, at LATER — lands its own page in the shared entry.
      host.tap((path) => {
        if (path !== HEAD) return;
        vi.setSystemTime(LATER);
        host.store(historyName(ROOT)).Set({
          list: [settled],
          oldest: { id: "msg2", time: 20 },
          newest: { id: "msg2", time: 20 },
          count: 1,
          complete: true,
          revert: null,
          requested: LATER,
          dropped: [],
          usage: NO_USAGE,
        });
      });
      host.answer(HEAD, page([running], undefined));
      data.start();
      data.panel(true);
      await settle();

      // The answer describes an instant before the entry's own request, so its copy is dropped: the
      // settled tool stands, and the entry's stamp does not move back to the page's.
      expect(entryOf(host, ROOT)?.list).toEqual([settled]);
      expect(entryOf(host, ROOT)?.requested).toBe(LATER);
    });
  });

  it.each([
    { name: "the same instant", issued: LATER },
    { name: "a later one", issued: LATER + 1 },
  ])("replaces the held copies with a page requested at $name", async ({ issued }) => {
    await withClock(issued, async () => {
      // A hash again: `messagesVersion` moves when a message lands, and its value is not an order.
      const { host, data, settle } = setup({
        ...familyOf(),
        sessions: [session(ROOT, undefined, VERSION_B), session(CHILD, ROOT)],
      });
      const completed = assistant("msg2", 20, 21, undefined, [toolPart("tool_1", "completed")]);
      // A retry rewrites the step and clears its message's completion: the page a request issued at or
      // after the entry's answers is the only one that can say so.
      const retried = assistant("msg2", 20, undefined, undefined, [toolPart("tool_1", "running")]);
      host.store(historyName(ROOT)).Set({
        list: [completed],
        oldest: { id: "msg2", time: 20 },
        newest: { id: "msg2", time: 20 },
        count: 1,
        complete: true,
        revert: null,
        requested: LATER,
        dropped: [],
        usage: NO_USAGE,
      });
      host.answer(HEAD, page([retried], undefined));
      data.start();
      data.panel(true);
      await settle();

      expect(entryOf(host, ROOT)?.list).toEqual([retried]);
      expect(entryOf(host, ROOT)?.requested).toBe(issued);
    });
  });

  it("drops a page whose family changed while it was on the wire", async () => {
    const other = "ses_other";
    const { host, data, settle } = setup({
      sessions: [session(ROOT, undefined), session(other, undefined)],
      seed: (stub) => {
        stub.answer(ROOT_GET, one({ id: ROOT }));
        stub.answer(FAMILY, page([], undefined));
        stub.answer(`/api/session/${other}`, one({ id: other }));
        stub.answer(`/api/session?parentID=${other}&limit=200`, page([], undefined));
      },
    });
    host.answer(HEAD, page([user("msg1", 10)], undefined));
    host.tap((path) => {
      if (path === HEAD) host.routeTo(other);
    });
    data.start();
    data.panel(true);
    await settle();

    expect(entryOf(host, ROOT)?.count).toBe(0);
    expect(data.family()?.root.id).toBe(other);
  });
});

it("walks again after a pass whose spawn threw", async () => {
  const queue: Array<() => Promise<void>> = [];
  const host = createStubHost({
    settings: { agentFleet: true, resourceMonitor: false },
    sessions: [session(ROOT, undefined)],
    routed: ROOT,
    hostWindows: 1,
    holdStoreChanged: false,
  });
  host.answer(ROOT_GET, one({ id: ROOT }));
  host.answer(FAMILY, page([], undefined));
  host.answer(HEAD, page([user("msg1", 10)], undefined));
  let spawns = 0;
  const data = createFleetData(
    host.ctx,
    (run) => {
      spawns += 1;
      // The family read's pass is the first spawn; the walk it starts is the second, and it throws.
      if (spawns === 2) throw new Error("spawn failed");
      queue.push(run);
    },
    async () => {},
  );
  data.start();
  data.panel(true);
  const first = queue.shift();
  if (first === undefined) throw new Error("no pass is scheduled");
  await expect(first()).rejects.toThrow("spawn failed");

  // The failed walk released its slot, so a later change still walks.
  host.change(ROOT);
  for (;;) {
    const next = queue.shift();
    if (next === undefined) break;
    await next();
  }
  expect(transcripts(host)).toContain(HEAD);
});

describe("the holder registry", () => {
  it("adds this window's token on mount and keeps the family's window out of the entry", async () => {
    const { host, data, settle } = setup(familyOf());
    host.answer(HEAD, page([], undefined));
    host.answer(`/api/session/${CHILD}/message?limit=50&order=desc`, page([], undefined));
    data.start();
    await settle();

    expect(host.store("fleet.holders.v1").Get()).toEqual({ [ROOT]: ["token-1"] });
  });

  it("prunes the tokens the host's window count says cannot all be live", async () => {
    const { host, data, settle } = setup({ ...familyOf(), hostWindows: 3 });
    host.answer(HEAD, page([], undefined));
    host.answer(`/api/session/${CHILD}/message?limit=50&order=desc`, page([], undefined));
    data.start();
    await settle();

    // Two windows died without disposing and left their tokens behind: with room for two, the
    // newest foreign token is kept and the oldest is the one dropped.
    host.store("fleet.holders.v1").Set({ [ROOT]: ["dead", "token-1", "dead2"] });
    host.closeWindow(2);

    expect(host.store("fleet.holders.v1").Get()).toEqual({ [ROOT]: ["token-1", "dead2"] });

    // Down to one live window the prune is exact: this window's token and nothing else.
    host.closeWindow(1);

    expect(host.store("fleet.holders.v1").Get()).toEqual({ [ROOT]: ["token-1"] });
  });

  it("releases the family's entries when the last window leaves, naming its members", async () => {
    const watcher = "ses_watcher";
    const { host, data, settle } = setup({
      ...familyOf(),
      sessions: [session(ROOT, undefined), session(CHILD, ROOT), session(watcher, undefined)],
      routed: ROOT,
    });
    host.answer(HEAD, page([user("msg1", 10)], undefined));
    host.answer(`/api/session/${CHILD}/message?limit=50&order=desc`, page([], undefined));
    host.answer(`/api/session?parentID=${watcher}&limit=200`, page([], undefined));
    host.answer(`/api/session/${watcher}`, one({ id: watcher }));
    data.start();
    data.panel(true);
    await settle();
    expect(entryOf(host, ROOT)?.count).toBe(1);

    // Another window shows the family, so this one only takes its token out.
    host.store("fleet.holders.v1").Set({ [ROOT]: ["token-1", "other"] });
    host.routeTo(watcher);
    await settle();
    expect(entryOf(host, ROOT)?.count).toBe(1);

    // Now it is the last one: the root and the child the list names are released.
    host.routeTo(ROOT);
    await settle();
    host.store("fleet.holders.v1").Set({ [ROOT]: ["token-1"] });
    host.routeTo(watcher);
    await settle();

    // This window now shows the watcher's family, and its own token went with it.
    expect(host.store("fleet.holders.v1").Get()).toEqual({ [watcher]: ["token-1"] });
    expect(entryOf(host, ROOT)?.count).toBe(0);
    expect(entryOf(host, CHILD)?.count).toBe(0);
  });

  it("releases the family's entries and its holder when the half disposes", async () => {
    const { host, data, settle } = setup(familyOf());
    host.answer(HEAD, page([user("msg1", 10)], undefined));
    host.answer(`/api/session/${CHILD}/message?limit=50&order=desc`, page([], undefined));
    data.start();
    data.panel(true);
    await settle();
    expect(entryOf(host, ROOT)?.count).toBe(1);
    expect(host.store("fleet.holders.v1").Get()).toEqual({ [ROOT]: ["token-1"] });

    host.dispose();

    // The host disconnects the connections afterwards, so the last window out writes on its way.
    expect(host.store("fleet.holders.v1").Get()).toEqual({});
    expect(entryOf(host, ROOT)?.count).toBe(0);
    expect(entryOf(host, CHILD)?.count).toBe(0);
  });

  it("reaps a member the family list no longer names", async () => {
    const { host, data, settle } = setup(familyOf());
    host.answer(HEAD, page([user("msg1", 10)], undefined));
    host.answer(`/api/session/${CHILD}/message?limit=50&order=desc`, page([], undefined));
    data.start();
    data.panel(true);
    await settle();
    expect(entryOf(host, CHILD)?.count).toBe(0);

    // The child leaves the list: the next read of the family drops its entry.
    host.answer(FAMILY, page([], undefined));
    host.change(ROOT);
    await settle();

    expect(data.family()?.children).toEqual([]);
    expect(host.store(historyName(CHILD)).Get()).toMatchObject({ count: 0, complete: false });
  });

  it("releases a descendant's entry with the family, though another window walked it", async () => {
    const { host, data, settle } = setup(grandchildFamily());
    // Another window finished that walk, so this one only adopts the entry and never writes it.
    host.store(historyName(GRANDCHILD)).Set({
      list: [assistant("msg_g", 10, 11, FREE_TOKENS)],
      oldest: { id: "msg_g", time: 10 },
      newest: { id: "msg_g", time: 10 },
      count: 1,
      complete: true,
      revert: null,
    });
    data.start();
    await settle();
    expect(entryOf(host, GRANDCHILD)?.count).toBe(1);

    host.dispose();

    expect(host.store("fleet.holders.v1").Get()).toEqual({});
    expect(entryOf(host, GRANDCHILD)?.count).toBe(0);
  });
});

describe("a reconnect", () => {
  it("invalidates the reads and re-validates every held head once", async () => {
    const { host, data, settle } = setup(familyOf());
    host.answer(HEAD, page([user("msg1", 10)], undefined));
    host.answer(`/api/session/${CHILD}/message?limit=50&order=desc`, page([], undefined));
    data.start();
    data.panel(true);
    await settle();
    const before = transcripts(host).length;

    host.connected.fire(false);
    host.connected.fire(true);
    await settle();

    expect(host.invalidations()).toEqual(["/api/session"]);
    // Only the root's entry holds messages, so only its head is read again.
    expect(transcripts(host)).toEqual([
      HEAD,
      `/api/session/${CHILD}/message?limit=50&order=desc`,
      HEAD,
    ]);
    expect(transcripts(host).length).toBe(before + 1);
    expect(entryOf(host, ROOT)?.list).toEqual([user("msg1", 10)]);
  });

  it("re-reads the family, so an idle one carries no meta from before the gap", async () => {
    const { host, data, settle } = setup(familyOf());
    host.answer(HEAD, page([], undefined));
    host.answer(`/api/session/${CHILD}/message?limit=50&order=desc`, page([], undefined));
    data.start();
    await settle();
    expect(data.session.get(ROOT)?.cost).toBe(0);

    // Nothing in the window's own store moves for this: only a read of the family can see it.
    host.answer(
      ROOT_GET,
      one({ id: ROOT, title: "Port the view", cost: 0.5, outcome: "succeeded" }),
    );
    host.connected.fire(false);
    host.connected.fire(true);
    await settle();

    expect(data.session.get(ROOT)?.cost).toBe(0.5);
    expect(data.session.get(ROOT)?.outcome).toBe("succeeded");
    expect(host.requests().filter((path) => path === FAMILY).length).toBe(2);
  });
});

describe("the background jobs", () => {
  const JOBS = jobsOf(ROOT);
  const OTHER = "ses_other";
  const OTHER_JOBS = jobsOf(OTHER);

  function wireJob(sessionID: string, status = "running", id = "job-1") {
    return { id, kind: "shell", status, sessionID, command: "secret command", title: "secret" };
  }

  function listed(...jobs: ReadonlyArray<Json>): Json {
    return { data: [...jobs] };
  }

  function jobReads(host: StubHost): number {
    return host.requests().filter((path) => path.startsWith("/api/experimental/job")).length;
  }

  function event(host: StubHost, sessionID: string, status: string, id = "job-1"): void {
    host.emit("experimental.job.updated", { info: wireJob(sessionID, status, id) });
  }

  async function shown(jobs: Json | undefined, options: Setup = familyOf()): Promise<Harness> {
    const harness = setup(options);
    if (jobs !== undefined) harness.host.answer(JOBS, jobs);
    harness.data.start();
    await harness.settle();
    return harness;
  }

  it("asks once for the family's running jobs and keeps no command or title", async () => {
    const { host, data } = await shown(listed(wireJob(CHILD)));

    expect(host.requests().filter((path) => path === JOBS)).toHaveLength(1);
    expect(data.family()?.jobs).toStrictEqual([
      { id: "job-1", kind: "shell", status: "running", sessionID: CHILD },
    ]);
    expect([...data.background().keys()]).toStrictEqual([CHILD]);
    expect(host.requestMethods().every((method) => method === "GET")).toBe(true);
  });

  const unknown = [
    ["a host without the route", undefined],
    ["an answer that is no job list", { data: "nope" }],
  ] as const;

  for (const [name, jobs] of unknown) {
    it(`knows no jobs from ${name}`, async () => {
      const { data } = await shown(jobs);
      expect(data.family()?.jobs).toBeUndefined();
      expect(data.background().size).toBe(0);
    });
  }

  it("reads again on a job event and lets a finished job go", async () => {
    const harness = await shown(listed(wireJob(CHILD)));
    const { host, data, settle } = harness;
    const version = data.changed.Version();

    host.answer(JOBS, listed());
    event(host, CHILD, "completed");
    await settle();

    expect(jobReads(host)).toBe(2);
    expect(data.family()?.jobs).toStrictEqual([]);
    expect(data.changed.Version()).toBeGreaterThan(version);
  });

  it("forgets the list when a re-read fails", async () => {
    const { host, data, settle } = await shown(listed(wireJob(CHILD)));
    host.refuse(JOBS);
    event(host, CHILD, "completed");
    await settle();
    expect(data.family()?.jobs).toBeUndefined();
  });

  it("asks nothing for another family's job or for a running job it already holds", async () => {
    const options = familyOf();
    const { host, settle } = await shown(listed(wireJob(CHILD)), {
      ...options,
      sessions: [...(options.sessions ?? []), session(OTHER, undefined)],
    });

    event(host, OTHER, "running", "job-other");
    event(host, CHILD, "running");
    await settle();

    expect(jobReads(host)).toBe(1);
  });

  it("coalesces a burst into one read on the wire and one after it", async () => {
    const { host, data, settle, startNext } = await shown(listed());

    host.holdNextRequest(JOBS);
    event(host, ROOT, "running", "job-a");
    const first = startNext();
    event(host, ROOT, "running", "job-b");
    event(host, ROOT, "running", "job-c");
    event(host, CHILD, "running", "job-d");
    expect(jobReads(host)).toBe(2);
    host.answer(JOBS, listed(wireJob(ROOT)));
    host.answerRequest();
    await first;
    await settle();

    expect(jobReads(host)).toBe(3);
    expect(data.family()?.jobs).toHaveLength(1);
  });

  it("ignores an answer that arrives after the family changed", async () => {
    const options = familyOf();
    const harness = setup({
      ...options,
      sessions: [...(options.sessions ?? []), session(OTHER, undefined)],
    });
    const { host, data, settle, startNext } = harness;
    host.answer(JOBS, listed(wireJob(ROOT)));
    host.answer(`/api/session/${OTHER}`, one({ id: OTHER }));
    host.answer(nestedOf(OTHER), page([], undefined));
    host.answer(OTHER_JOBS, listed());
    host.holdNextRequest(JOBS);
    data.start();
    await startNext();
    const jobs = startNext();
    host.routeTo(OTHER);
    host.answerRequest();
    await jobs;
    await settle();

    expect(data.root()).toBe(OTHER);
    expect(data.family()?.jobs).toStrictEqual([]);
    expect(data.background().size).toBe(0);
  });

  it("drops its copy on a reconnect and reads the list again", async () => {
    const { host, data, settle } = await shown(listed(wireJob(CHILD)));

    host.connected.fire(false);
    host.answer(JOBS, listed());
    host.connected.fire(true);
    expect(data.background().size).toBe(0);
    await settle();

    expect(jobReads(host)).toBe(2);
    expect(data.family()?.jobs).toStrictEqual([]);
  });
});

describe("the requests one event costs", () => {
  const children = Array.from({ length: 20 }, (_, index) => `ses_child_${index}`);
  const family: Setup = {
    sessions: [session(ROOT, undefined), ...children.map((id) => session(id, ROOT))],
    seed: (host) => {
      host.answer(ROOT_GET, one({ id: ROOT }));
      host.answer(
        FAMILY,
        page(
          children.map((id) => answer({ id, parentID: ROOT })),
          undefined,
        ),
      );
      for (const id of [ROOT, ...children]) {
        host.answer(nestedOf(id), page([], undefined));
        host.answer(`/api/session/${id}/permission`, { data: [] });
        host.answer(`/api/session/${id}/form`, { data: [] });
      }
    },
  };
  const one_child = "ses_child_7";
  const its = [`/api/session/${one_child}/permission`, `/api/session/${one_child}/form`];
  const everyone = [ROOT, ...children].flatMap((id) => [
    `/api/session/${id}/permission`,
    `/api/session/${id}/form`,
  ]);

  it.each([
    ["permission.asked", { sessionID: one_child }, its],
    ["permission.replied", { sessionID: one_child }, its],
    ["form.created", { form: { sessionID: one_child } }, its],
    ["form.replied", { sessionID: one_child }, its],
    ["form.cancelled", { sessionID: one_child }, its],
    ["permission.asked", { sessionID: "ses_elsewhere" }, []],
    ["permission.asked", {}, everyone],
  ] as const)("%s with %o re-reads only what it names", async (type, payload, expected) => {
    const { host, data, settle } = setup(family);
    data.start();
    await settle();
    const readAll = () => {
      for (const id of [ROOT, ...children]) {
        data.session.permission.list(id);
        data.session.form.list(id);
      }
    };
    readAll();
    const before = host.resourceReads().length;

    host.emit(type, payload);
    readAll();
    expect(
      host
        .resourceReads()
        .slice(before)
        .map((read) => read.path),
    ).toEqual(expected);
  });
});

describe("a route the host loses for a moment", () => {
  it("keeps the family while the active tab still holds its session", async () => {
    const { host, data, settle } = setup(familyOf());
    data.start();
    await settle();
    const family = data.family();
    expect(family === undefined).toBe(false);

    host.loseRoute();
    expect(data.family()?.root.id).toBe(ROOT);
    host.routeTo(ROOT);
    await settle();
    expect(data.family()?.root.id).toBe(ROOT);
  });

  it("releases it when the tab closes after the route was lost", async () => {
    const { host, data, settle } = setup(familyOf());
    data.start();
    await settle();

    host.loseRoute();
    host.closeTab();
    expect(data.family()).toBeUndefined();
  });

  it("reads nothing again when the same session is routed back", async () => {
    const { host, data, settle } = setup(familyOf());
    data.start();
    await settle();
    const requests = host.requestMethods().length;

    host.loseRoute();
    host.routeTo(ROOT);
    await settle();
    expect(host.requestMethods()).toHaveLength(requests);
  });

  it("releases it once no active tab holds that session", async () => {
    const { host, data, settle } = setup(familyOf());
    data.start();
    await settle();

    host.routeTo(undefined);
    expect(data.family()).toBeUndefined();
  });
});

describe("the versioned reads", () => {
  it.each([
    ["permission", "permission.asked", "permission.replied"],
    ["form", "form.created", "form.replied"],
  ] as const)("re-reads a member's %s list when the server announces one and its reply", async (kind, asked, replied) => {
    const { host, data, settle } = setup(familyOf());
    const path = `/api/session/${CHILD}/${kind}`;
    host.answer(path, { data: [] });
    data.start();
    await settle();
    expect(data.session[kind].list(CHILD)).toEqual([]);
    const before = data.changed.Version();

    // A wait moves no `messagesVersion`: the event is the only sign of it (2.6.7).
    host.answer(path, { data: [{ id: "one" }] });
    host.emit(asked, { sessionID: CHILD });
    expect(data.changed.Version()).not.toBe(before);
    expect(data.session[kind].list(CHILD)).toEqual([{ id: "one" }]);

    host.answer(path, { data: [] });
    host.emit(replied, { sessionID: CHILD });
    expect(data.session[kind].list(CHILD)).toEqual([]);
  });

  it("reads an inbox that was still loading once it lands", async () => {
    const { host, data, settle } = setup(familyOf());
    host.answer(`/api/session/${CHILD}/permission`, { data: [{ id: "per_1" }] });
    data.start();
    await settle();

    host.holdResources(true);
    expect(data.session.permission.list(CHILD)).toBeUndefined();
    host.holdResources(false);
    expect(data.session.permission.list(CHILD)).toEqual([{ id: "per_1" }]);
  });

  it("keeps the last answer while the next one is on its way", async () => {
    const { host, data, settle } = setup(familyOf());
    host.answer(`/api/session/${CHILD}/permission`, { data: [{ id: "per_1" }] });
    data.start();
    await settle();
    expect(data.session.permission.list(CHILD)).toEqual([{ id: "per_1" }]);

    host.holdResources(true);
    host.emit("permission.asked", { sessionID: ROOT });
    expect(data.session.permission.list(CHILD)).toEqual([{ id: "per_1" }]);
  });

  it("reads a diff once per range, and reads a rejected range as unknown", async () => {
    const { host, data } = setup(familyOf());
    const path = `/api/session/${ROOT}/diff?from=msg1&to=msg3`;
    host.answer(path, { data: [{ file: "a.ts", additions: 2, deletions: 1 }] });

    expect(data.diff(ROOT, { from: "msg1", to: "msg3", at: 7 })?.length).toBe(1);
    expect(data.diff(ROOT, { from: "msg1", to: "msg3", at: 7 })?.length).toBe(1);
    expect(host.resourceReads()).toEqual([{ path, version: "0:7" }]);

    // The range spans a location change: the server refuses it, and unknown is not "no files".
    host.refuse(`/api/session/${ROOT}/diff?from=msg1&to=msg9`);
    expect(data.diff(ROOT, { from: "msg1", to: "msg9", at: 9 })).toBeUndefined();
  });
});

describe("the location catalogs", () => {
  it.each([
    "model",
    "agent",
    "provider",
  ] as const)("re-reads the %s catalog a starting server answered empty, once it is announced", async (catalog) => {
    const path = `/api/${catalog}?location[directory]=%2Fwork`;
    const { host, data, settle } = setup({
      ...grandchildFamily(),
      seed: (stub) => stub.answer(path, { data: [] }),
    });
    data.start();
    await settle();
    const list = () => data.location[catalog].list({ directory: "/work" });
    expect(list()).toEqual([]);

    const filled = [{ id: "one", name: "One" }];
    host.answer(path, { data: filled });
    expect(list()).toEqual([]);
    host.emit(`${catalog}.updated`);
    expect(list()).toEqual(filled);
  });
});

describe("the records the model reads", () => {
  it("hands the bundle the raw token counts, and sums nothing itself", async () => {
    const tokens = { input: 10, output: 5, reasoning: 2, cache: { read: 3, write: 1 } };
    const { host, data, settle } = setup({
      sessions: [session(ROOT, undefined)],
      seed: (stub) => {
        stub.answer(
          ROOT_GET,
          one({
            id: ROOT,
            agent: "build",
            title: "Port",
            tokens,
            idle: 500,
            outcome: "succeeded",
          }),
        );
        stub.answer(FAMILY, page([], undefined));
      },
    });
    host.answer(HEAD, page([user("msg1", 10), assistant("msg2", 20, 21)], undefined));
    data.start();
    data.panel(true);
    await settle();

    const family = data.family();
    expect(family === undefined).toBe(false);
    if (family === undefined) return;
    expect(data.session.get(ROOT)?.tokens).toEqual(tokens);
    const input: FleetReadInput = {
      data,
      root: family.root,
      children: [...family.children],
      descendants: [...family.descendants],
      currentID: family.currentID,
      connected: family.connected,
      complete: family.complete,
      lines: () => undefined,
      prices: undefined,
    };
    const view = buildFleetRead(input);
    // 10 + 5 + 2 + 3 + 1: `tokenTotal` in the bundle, never a number this adapter produced.
    expect(view.root.tokens?.total).toBe(21);
    expect(view.root.status).toBe("done");
  });
});

describe("read-only", () => {
  it("reads through the transport with GET, and calls no RPC method at all", async () => {
    const seed = grandchildFamily();
    const { host, data, settle } = setup({
      ...seed,
      seed: (stub) => {
        seed.seed?.(stub);
        stub.answer(`/api/session/${ROOT}/permission`, { data: [] });
        stub.answer(`/api/session/${ROOT}/form`, { data: [] });
        stub.answer(`/api/session/${ROOT}/diff?from=msg1&to=msg2`, { data: [] });
        stub.answer("/api/agent?location[directory]=%2Fwork", { data: [] });
        stub.answer("/api/model?location[directory]=%2Fwork", { data: [] });
        stub.answer("/api/provider?location[directory]=%2Fwork", { data: [] });
      },
    });
    data.start();
    data.panel(true);
    await settle();
    // Every read seam the adapter has, then the two triggers that re-read on their own. The three
    // location catalogs answer through `Server.Resource`, so each is asserted where it is read.
    data.session.permission.list(ROOT);
    data.session.form.list(ROOT);
    data.diff(ROOT, { from: "msg1", to: "msg2", at: 1 });
    expect(data.location.agent.list({ directory: "/work" })).toEqual([]);
    expect(data.location.model.list({ directory: "/work" })).toEqual([]);
    expect(data.location.provider.list({ directory: "/work" })).toEqual([]);
    host.change(ROOT);
    await settle();
    host.connected.fire(false);
    host.connected.fire(true);
    await settle();

    // A GET is the only method the transport ever saw, resource reads included, and the half has no
    // RPC method to call: the adapter writes nothing but its own `Store.Memory` entries.
    expect(new Set(host.requestMethods())).toEqual(new Set(["GET"]));
    expect(host.rpcMethods()).toEqual([]);
  });
});
