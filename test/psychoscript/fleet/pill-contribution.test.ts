import { afterEach, describe, expect, it } from "vitest";

import {
  T0,
  cardOf,
  mount,
  ofKind,
  texts,
  type FleetHost,
  type HostSession,
  type HostTurn,
} from "./panel-host";

// The composer pill's contract: what it says for each state of the family, when it says nothing at
// all, and where a press goes. The line itself is `lib/fleet/pill.js`'s and has its own tests; these
// read what the contribution hands the host.

const MODEL_FIELDS = { providerId: "anthropic", modelId: "claude" } as const;

function session(id: string, overrides: Partial<HostSession> = {}): HostSession {
  return {
    id,
    serverId: "local",
    title: "Ship the parser",
    agent: "build",
    status: "idle",
    busy: false,
    created: T0,
    updated: T0,
    ...MODEL_FIELDS,
    ...overrides,
  };
}

function child(id: string, overrides: Partial<HostSession> = {}): HostSession {
  return session(id, { parentId: "ses_root", agent: "fixer", ...overrides });
}

/** A finished run: the only success evidence a session record keeps. */
const ANSWERED: readonly HostTurn[] = [
  {
    messageId: "msg_user",
    role: "user",
    text: "Fix the parser",
    timestamp: T0,
    completed: true,
  },
  {
    messageId: "msg_reply",
    role: "assistant",
    text: "Fixed",
    timestamp: T0 + 10_000,
    completed: true,
  },
];

interface Case {
  readonly name: string;
  readonly listed: readonly HostSession[];
  readonly turns?: Readonly<Record<string, readonly HostTurn[]>>;
  readonly shown: Readonly<{ label: string; icon: string; tone?: string }>;
}

let running: FleetHost | undefined;

afterEach(() => {
  running?.tasks.remove();
  running = undefined;
});

function start(listed: readonly HostSession[], turns: Case["turns"] = {}): FleetHost {
  const host = mount({ routed: listed[0] ?? null, listed, turns });
  running = host;
  return host;
}

describe("the Agent Fleet pill", () => {
  const cases: readonly Case[] = [
    {
      name: "a waiting member outranks everything else",
      listed: [
        session("ses_root", { busy: true, status: "busy" }),
        child("ses_a", { status: "waiting-permission" }),
        child("ses_b", { status: "error", lastErrorStatus: 429 }),
      ],
      shown: { label: "3 agents · 1 needs you", icon: "circle-exclamation", tone: "warning" },
    },
    {
      name: "a failed member is next",
      listed: [
        session("ses_root", { busy: true, status: "busy" }),
        child("ses_a", { status: "error", lastErrorStatus: 429 }),
      ],
      shown: { label: "2 agents · 1 failed", icon: "circle-x", tone: "danger" },
    },
    {
      name: "a running member has no tone of its own",
      listed: [session("ses_root"), child("ses_a", { busy: true, status: "busy" })],
      shown: { label: "2 agents · 1 running", icon: "sessions-stack" },
    },
    {
      name: "a family that finished is a success",
      listed: [session("ses_root"), child("ses_a")],
      turns: { ses_root: ANSWERED, ses_a: ANSWERED },
      shown: { label: "2 agents", icon: "check-small", tone: "success" },
    },
    {
      name: "a member whose outcome is unknown keeps the capsule neutral",
      listed: [session("ses_root"), child("ses_a")],
      shown: { label: "2 agents", icon: "sessions-stack" },
    },
  ];

  for (const example of cases) {
    it(`shows ${example.name}`, () => {
      const host = start(example.listed, example.turns);

      // Strictly: a state with no tone of its own sends no `tone` key at all, rather than one
      // holding `undefined`, which the host's optional property does not accept.
      expect(host.show()).toStrictEqual(example.shown);
    });
  }

  it("shows nothing before the orchestrator delegates", () => {
    const host = start([session("ses_root", { busy: true, status: "busy" })]);

    expect(host.show()).toBeUndefined();
  });

  it("shows nothing in a narrow window, which offers no side panel to open", () => {
    const host = start([session("ses_root"), child("ses_a", { status: "waiting-permission" })]);

    host.narrow(true);

    expect(host.show()).toBeUndefined();
    expect(host.panel.enabled()).toBe(true);
    // The panel is a side pane: no narrow view was added, so a narrow window does not list it.
    expect(host.panel.mobile).toBeUndefined();
  });

  it("opens the fleet panel on a press, with no menu of one row in the way", () => {
    const host = start([session("ses_root"), child("ses_a")]);

    host.pill.run();

    expect(host.panelOpens()).toBe(1);
    expect(host.pill.id).toBe(host.panel.id);
  });

  it("reads the store's family on every answer, not the panel's last frame", () => {
    const host = start([session("ses_root"), child("ses_a", { busy: true, status: "busy" })]);
    // The pill draws no changed files, so it asks the collector without the diff service at all.
    host.files([{ path: "src/a.ts", status: "modified", added: 1, removed: 0 }]);
    expect(host.show()?.label).toBe("2 agents · 1 running");

    host.list([session("ses_root"), child("ses_a", { status: "waiting-permission" })]);
    expect(host.show()?.label).toBe("2 agents · 1 needs you");
  });
});

// The two contributions share a session and an id space; this keeps them addressed apart.
describe("the two contributions", () => {
  it("register one panel and one pill, and the panel draws the family it was given", () => {
    const host = start([session("ses_root"), child("ses_a")]);
    const drawn = host.render();

    expect(host.panel.id).toBe("fleet");
    expect(host.pill.id).toBe("fleet");
    expect(texts(drawn)).toContain("2 agents");
    expect(ofKind(drawn, "badge").map((badge) => badge.props.text)).toEqual(["Build", "Fixer"]);
    expect(cardOf(drawn, "ses_a")).toBeDefined();
  });
});
