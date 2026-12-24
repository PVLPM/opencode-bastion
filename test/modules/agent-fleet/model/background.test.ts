import type { JsonValue, SessionInfo, SessionMessageInfo } from "@opencode/client/promise";
import { describe, expect, it } from "vitest";

import { buildFleetRead, buildLanesRead } from "../../../../src/modules/agent-fleet/data/read";
import {
  backgroundWork,
  jobRef,
  runningJobs,
  type JobRef,
} from "../../../../src/modules/agent-fleet/model/background";
import { isTicking } from "../../../../src/modules/agent-fleet/model/status";
import { createFakeHost } from "../data/fake-host";
import { makeAssistant, makeIdle, makeSession, makeUser } from "../fixtures";

const ROOT = "ses-root";
const CHILD = "ses-child";
const GRANDCHILD = "ses-grandchild";

const PARENTS = new Map([
  [CHILD, ROOT],
  [GRANDCHILD, CHILD],
]);

function job(sessionID: string, kind = "shell", status = "running", id = "job-1"): JobRef {
  return { id, kind, status, sessionID };
}

describe("the job route's answer", () => {
  const listed = { id: "j1", kind: "shell", status: "running", sessionID: ROOT };

  it("keeps only the id, kind, status and owner", () => {
    const jobs = runningJobs({
      data: [{ ...listed, command: "rm -rf /secret", title: "Secret", output: "token" }],
    });
    expect(jobs).toStrictEqual([listed]);
  });

  it("drops a job that is no longer running", () => {
    expect(runningJobs({ data: [{ ...listed, status: "completed" }] })).toStrictEqual([]);
  });

  const malformed: ReadonlyArray<readonly [string, JsonValue | undefined]> = [
    ["nothing", undefined],
    ["a bare list", [listed]],
    ["no data", { jobs: [] }],
    ["data that is no list", { data: {} }],
    ["an item that is no record", { data: ["shell"] }],
    ["an item with no owner", { data: [{ id: "j1", kind: "shell", status: "running" }] }],
    ["an item with a numeric kind", { data: [{ ...listed, kind: 1 }] }],
  ];

  for (const [name, answer] of malformed) {
    it(`reads ${name} as unknown`, () => {
      expect(runningJobs(answer)).toBeUndefined();
    });
  }

  it("reads one event's job the same way", () => {
    expect(jobRef({ ...listed, command: "secret", status: "error" })).toStrictEqual({
      ...listed,
      status: "error",
    });
    expect(jobRef({ kind: "shell" })).toBeUndefined();
  });
});

describe("background work by member", () => {
  const cases: ReadonlyArray<readonly [string, readonly JobRef[], Record<string, string>]> = [
    ["one shell", [job(ROOT)], { [ROOT]: "Background shell" }],
    ["two shells", [job(ROOT), job(ROOT)], { [ROOT]: "2 background shells" }],
    ["one subagent", [job(ROOT, "subagent")], { [ROOT]: "Background subagent" }],
    [
      "three subagents",
      [job(ROOT, "subagent"), job(ROOT, "subagent"), job(ROOT, "subagent")],
      { [ROOT]: "3 background subagents" },
    ],
    ["a video", [job(ROOT, "video")], { [ROOT]: "Background job" }],
    [
      "two other kinds",
      [job(ROOT, "image"), job(ROOT, "codemode")],
      { [ROOT]: "2 background jobs" },
    ],
    [
      "mixed kinds",
      [job(ROOT), job(ROOT, "subagent"), job(ROOT, "video")],
      { [ROOT]: "3 background jobs" },
    ],
    [
      "each owner its own",
      [job(ROOT, "subagent"), job(CHILD)],
      { [ROOT]: "Background subagent", [CHILD]: "Background shell" },
    ],
    ["a grandchild's for its child", [job(GRANDCHILD)], { [CHILD]: "Background shell" }],
    ["an owner nobody has loaded for the root", [job("ses-new")], { [ROOT]: "Background shell" }],
    ["a settled job for nobody", [job(ROOT, "shell", "cancelled")], {}],
  ];

  for (const [name, jobs, expected] of cases) {
    it(`counts ${name}`, () => {
      const work = backgroundWork(jobs, ROOT, (id) => PARENTS.get(id));
      expect(Object.fromEntries(work)).toStrictEqual(expected);
    });
  }

  it("survives a parent cycle", () => {
    const work = backgroundWork([job("ses-a")], ROOT, (id) => (id === "ses-a" ? "ses-b" : "ses-a"));
    expect([...work.keys()]).toStrictEqual([ROOT]);
  });
});

const ENDED: readonly SessionMessageInfo[] = [
  makeUser(1_000),
  makeAssistant({ created: 2_000, completed: 3_000 }),
  makeIdle("succeeded", undefined, 4_000),
];

interface Family {
  readonly childMessages?: readonly SessionMessageInfo[];
  readonly running?: readonly string[];
  readonly forms?: boolean;
  readonly jobs: readonly JobRef[] | undefined;
  readonly connected?: boolean;
}

function read(family: Family) {
  const root = makeSession({ id: ROOT, created: 500, idle: 4_000 });
  const child = makeSession({ id: CHILD, parentID: ROOT, created: 500, idle: 4_000 });
  const fake = createFakeHost({
    sessions: [
      { info: root, messages: ENDED, forms: [] },
      { info: child, messages: family.childMessages ?? ENDED },
    ],
  });
  for (const id of family.running ?? []) fake.setStatus(id, "running");
  if (family.forms === true) {
    fake.setForms(CHILD, [
      { id: "frm-1", sessionID: CHILD, title: "Pick", fields: [{ key: "choice", type: "string" }] },
    ]);
  }
  const children: SessionInfo[] = [child];
  const view = buildFleetRead({
    data: fake.data,
    root,
    children,
    descendants: [],
    currentID: ROOT,
    connected: family.connected ?? true,
    complete: true,
    lines: () => undefined,
    prices: undefined,
    jobs: family.jobs,
  });
  const lanes = buildLanesRead({ data: fake.data, root, children }, view);
  return { view, lanes, child: [...view.active, ...view.inactive][0] };
}

describe("a member with only background work left", () => {
  it("is running, among the active cards, with its time closed at the turn's end", () => {
    const { view, child, lanes } = read({ jobs: [job(CHILD)] });
    expect(view.active.map((agent) => agent.sessionID)).toStrictEqual([CHILD]);
    expect(child).toMatchObject({
      status: "running",
      background: true,
      activity: "Background shell",
      statusDetail: undefined,
      endedAt: 4_000,
    });
    expect(child === undefined ? undefined : isTicking(child)).toBe(false);
    expect(lanes.lanes[1]?.blocks).toMatchObject([{ end: 4_000, status: "done" }]);
  });

  it("stays as today without the job list", () => {
    for (const jobs of [undefined, []]) {
      const { view, child } = read({ jobs });
      expect(view.active).toStrictEqual([]);
      expect(child).toMatchObject({ status: "done", background: false, activity: undefined });
    }
  });

  it("waits for the user before it names a job", () => {
    const { child } = read({ jobs: [job(CHILD)], forms: true });
    expect(child).toMatchObject({ status: "waiting", background: false });
  });

  it("keeps its own activity and its clock while it executes", () => {
    const { child } = read({
      jobs: [job(CHILD)],
      running: [CHILD],
      childMessages: [makeUser(5_000), makeAssistant({ created: 6_000 })],
    });
    expect(child).toMatchObject({
      status: "running",
      background: false,
      activity: "Working…",
      endedAt: undefined,
    });
  });

  it("names the job for a root kept busy only by what runs below it", () => {
    const { view } = read({ jobs: [job(ROOT, "subagent")], running: [ROOT, CHILD] });
    expect(view.root).toMatchObject({
      status: "running",
      background: true,
      activity: "Background subagent",
      endedAt: 4_000,
    });
  });

  it("is demoted like any live status once disconnected", () => {
    const { child } = read({ jobs: [job(CHILD)], connected: false });
    expect(child).toMatchObject({ status: "unknown", activity: undefined });
  });
});
