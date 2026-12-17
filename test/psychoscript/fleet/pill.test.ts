import { describe, expect, it } from "vitest";

import type { AgentStatus } from "./fixtures";
// SAFETY: the CommonJS module's exports are declared in fixtures.ts and checked here by behavior.
import { fleetOf, pill, view } from "./fixtures";

// The composer pill's one line, ported from the frozen GUI's `src/modules/agent-fleet/gui/pill.ts`.

const done = view("done", "ses_a");
const running = view("running", "ses_b");
const waiting = view("waiting", "ses_c");
const failed = view("failed", "ses_d");
const unknown = view("unknown", "ses_e");
const root = (status: AgentStatus) => view(status, "ses_root");

describe("when the pill shows nothing", () => {
  it("shows nothing without a fleet", () => {
    expect(pill.pillView(undefined)).toBeUndefined();
  });

  it("shows nothing until the orchestrator delegates", () => {
    expect(pill.pillView(fleetOf(root("running")))).toBeUndefined();
    expect(pill.pillView(fleetOf(root("done")))).toBeUndefined();
  });
});

describe("the pill's line", () => {
  const families = [
    {
      name: "an idle family",
      fleet: fleetOf(root("done"), [], [done]),
      expected: { label: "2 agents", icon: "check-small", tone: "success" },
    },
    {
      name: "a busy family",
      fleet: fleetOf(root("running"), [running, view("running", "ses_f")]),
      expected: { label: "3 agents · 3 running", icon: "sessions-stack" },
    },
    {
      name: "a failure",
      fleet: fleetOf(root("done"), [], [done, failed]),
      expected: { label: "3 agents · 1 failed", icon: "circle-x", tone: "danger" },
    },
    {
      name: "a wait",
      fleet: fleetOf(root("running"), [waiting], []),
      expected: { label: "2 agents · 1 needs you", icon: "circle-exclamation", tone: "warning" },
    },
    {
      name: "two waits",
      fleet: fleetOf(root("done"), [waiting, view("waiting", "ses_g")]),
      expected: { label: "3 agents · 2 need you", icon: "circle-exclamation", tone: "warning" },
    },
    {
      name: "an unknown outcome and nothing else",
      fleet: fleetOf(root("done"), [], [unknown]),
      expected: { label: "2 agents", icon: "sessions-stack" },
    },
  ] as const;

  it.each(families)("writes %s", ({ fleet, expected }) => {
    expect(pill.pillView(fleet)).toStrictEqual(expected);
  });

  it("lets the most actionable state win: waiting, then failure, then running", () => {
    const loud = fleetOf(root("running"), [waiting, running], [failed, done]);
    expect(pill.pillView(loud)?.label).toBe("5 agents · 1 needs you");

    const failing = fleetOf(root("running"), [running], [failed]);
    expect(pill.pillView(failing)?.label).toBe("3 agents · 1 failed");

    const busy = fleetOf(root("running"), [running], [done]);
    expect(pill.pillView(busy)?.label).toBe("3 agents · 2 running");
  });

  it("counts the orchestrator too", () => {
    expect(pill.pillView(fleetOf(root("waiting"), [done]))?.label).toBe("2 agents · 1 needs you");
  });
});
