import { createRequire } from "node:module";

import { describe, expect, it } from "vitest";

import {
  type FleetReadData,
  type FleetReadInput,
  buildFleetRead,
  buildLanesRead,
} from "../../src/modules/agent-fleet/data/read";
import { providerMark } from "../../src/modules/agent-fleet/model/provider-mark";
import type { LanesView } from "../../src/modules/agent-fleet/model/types";
import type { SessionMessageInfo } from "@opencode/client/promise";
import { formatMemory } from "../../src/modules/resource-monitor/model/format";
import {
  makeAgent,
  makeAssistant,
  makeModel,
  makeProvider,
  makeSession,
  makeTokens,
  makeUser,
} from "../modules/agent-fleet/fixtures";

const require = createRequire(import.meta.url);

/**
 * The names the window half requires from the generated bundle, with the source's own types: the
 * artifact is built from these modules, so a drift in either direction is a type error here.
 */
interface ModelBundle {
  readonly buildFleetRead: typeof buildFleetRead;
  readonly buildLanesRead: typeof buildLanesRead;
  readonly providerMark: typeof providerMark;
  readonly monitor: { readonly formatMemory: typeof formatMemory };
}

// SAFETY: `gui/lib/model.bundle.js` is generated CommonJS (`vite.gui-model.config.ts`), so a
// runtime require is the only loader; the interface above repeats the surface this test consults
// with the source's types, and the comparisons below check it by behavior.
const bundle = require("../../gui/lib/model.bundle.js") as ModelBundle;

const ROOT = makeSession({ id: "ses_root", title: "Port the view", agent: "build", cost: 0.5 });
const CHILD = makeSession({
  id: "ses_child",
  parentID: "ses_root",
  title: "Fix the parser (@fixer subagent)",
  agent: "fixer",
  created: 2_000,
  idle: 9_000,
  cost: 0,
});

const MESSAGES = new Map<string, readonly SessionMessageInfo[]>([
  ["ses_root", [makeUser(1_100, "Port the view")]],
  [
    "ses_child",
    [
      makeUser(2_100, "Fix the parser"),
      makeAssistant({
        created: 2_200,
        completed: 8_000,
        tokens: makeTokens({ input: 40, output: 12 }),
      }),
    ],
  ],
]);

const DATA: FleetReadData = {
  session: {
    get: (sessionID) => [ROOT, CHILD].find((info) => info.id === sessionID),
    root: (sessionID) => (sessionID === CHILD.id ? ROOT.id : sessionID),
    family: () => [ROOT.id, CHILD.id],
    cost: (sessionID) => [ROOT, CHILD].find((info) => info.id === sessionID)?.cost ?? 0,
    status: (sessionID) => (sessionID === ROOT.id ? "running" : "idle"),
    message: { list: (sessionID) => MESSAGES.get(sessionID) ?? [] },
    permission: { list: () => [] },
    form: { list: () => [] },
  },
  location: {
    agent: { list: () => [makeAgent({ id: "build", name: "build" })] },
    model: { list: () => [makeModel({ providerID: "anthropic", modelID: "claude" })] },
    provider: { list: () => [makeProvider({ id: "anthropic", name: "Anthropic" })] },
  },
};

const INPUT: FleetReadInput = {
  data: DATA,
  root: ROOT,
  children: [CHILD],
  descendants: [],
  currentID: CHILD.id,
  connected: true,
  complete: true,
  lines: () => undefined,
  prices: undefined,
};

const LANES_INPUT = { data: DATA, root: ROOT, children: [CHILD] };

describe("gui/lib/model.bundle.js", () => {
  it("derives the same fleet and lanes as the TypeScript import it was built from", () => {
    const fleet = bundle.buildFleetRead(INPUT);
    const lanes: LanesView = bundle.buildLanesRead(LANES_INPUT, fleet);

    expect(fleet).toEqual(buildFleetRead(INPUT));
    expect(lanes).toEqual(buildLanesRead(LANES_INPUT, fleet));
  });

  it("carries the rest of the surface the view requires", () => {
    expect(bundle.providerMark("google-vertex")).toBe(providerMark("google-vertex"));
    expect(bundle.providerMark("someone-new")).toBeUndefined();
    expect(bundle.monitor.formatMemory(1_536)).toBe(formatMemory(1_536));
  });
});
