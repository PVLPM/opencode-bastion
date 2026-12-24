import { describe, expect, it } from "vitest";

import { pillView } from "../../../../src/modules/agent-fleet/model/pill";
import type { AgentView, FleetView } from "../../../../src/modules/agent-fleet/model/types";

const STARTED = 1_700_000_000_000;

function agent(values: Partial<AgentView> & { readonly sessionID: string }): AgentView {
  const base: AgentView = {
    sessionID: values.sessionID,
    agent: "Orchestrator",
    title: undefined,
    model: undefined,
    effort: undefined,
    status: "running",
    statusDetail: undefined,
    background: false,
    activity: undefined,
    task: undefined,
    taskText: undefined,
    startedAt: STARTED,
    endedAt: undefined,
    tokens: undefined,
    cost: undefined,
    context: undefined,
    lines: undefined,
    errorKind: undefined,
    current: false,
  };
  return { ...base, ...values };
}

function fleetOf(root: AgentView, children: readonly AgentView[]): FleetView {
  const active: AgentView[] = [];
  const inactive: AgentView[] = [];
  for (const child of children) {
    if (child.status === "running" || child.status === "waiting") active.push(child);
    else inactive.push(child);
  }
  return { root, active, inactive, totalCost: undefined, totalTokens: undefined };
}

const ROOT = agent({ sessionID: "ses_root" });
const runningChild = (values: Partial<AgentView> = {}) =>
  agent({ sessionID: "ses_child_a", agent: "Fixer", ...values });
const waitingChild = (values: Partial<AgentView> = {}) =>
  agent({
    sessionID: "ses_child_b",
    agent: "Reviewer",
    status: "waiting",
    statusDetail: "Waiting for permission",
    ...values,
  });

interface Case {
  readonly name: string;
  readonly fleet: FleetView | undefined;
  readonly expected: ReturnType<typeof pillView>;
}

const cases: readonly Case[] = [
  {
    name: "returns nothing without a fleet",
    fleet: undefined,
    expected: undefined,
  },
  {
    name: "shows the main agent alone before it delegates",
    fleet: fleetOf(ROOT, []),
    expected: { label: "1 agent · 1 running", icon: "sessions-stack" },
  },
  {
    name: "reads a brand-new session's unknown status as a neutral count",
    fleet: fleetOf(agent({ sessionID: "ses_root", status: "unknown" }), []),
    expected: { label: "1 agent", icon: "sessions-stack" },
  },
  {
    name: "settles a finished main agent alone to done",
    fleet: fleetOf(agent({ sessionID: "ses_root", status: "done", endedAt: 2 }), []),
    expected: { label: "1 agent", icon: "check-small", tone: "success" },
  },
  {
    name: "reports running subagents",
    fleet: fleetOf(agent({ sessionID: "ses_root", status: "done", endedAt: 1 }), [runningChild()]),
    expected: { label: "2 agents · 1 running", icon: "sessions-stack" },
  },
  {
    name: "puts waiting before running",
    fleet: fleetOf(ROOT, [runningChild(), waitingChild()]),
    expected: { label: "3 agents · 1 needs you", icon: "circle-exclamation", tone: "warning" },
  },
  {
    name: "counts plural waiting grammatically",
    fleet: fleetOf(ROOT, [
      waitingChild(),
      waitingChild({ sessionID: "ses_child_c", agent: "Planner" }),
    ]),
    expected: { label: "3 agents · 2 need you", icon: "circle-exclamation", tone: "warning" },
  },
  {
    name: "reports a failure when nothing needs the user",
    fleet: fleetOf(ROOT, [runningChild({ status: "failed", endedAt: 2 })]),
    expected: { label: "2 agents · 1 failed", icon: "circle-x", tone: "danger" },
  },
  {
    name: "settles to a done state when nothing runs",
    fleet: fleetOf(agent({ sessionID: "ses_root", status: "done", endedAt: 2 }), [
      runningChild({ status: "done", endedAt: 2 }),
    ]),
    expected: { label: "2 agents", icon: "check-small", tone: "success" },
  },
  {
    name: "stays neutral when an outcome is unknown",
    fleet: fleetOf(
      agent({ sessionID: "ses_root", status: "unknown", statusDetail: "Interrupted" }),
      [runningChild({ status: "done", endedAt: 2 })],
    ),
    expected: { label: "2 agents", icon: "sessions-stack" },
  },
];

describe("pillView", () => {
  for (const testCase of cases) {
    it(testCase.name, () => {
      expect(pillView(testCase.fleet)).toEqual(testCase.expected);
    });
  }
});
