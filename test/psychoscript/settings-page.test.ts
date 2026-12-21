import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

import { recordingUi, nodesOfKind, type Node, type Props } from "./stub-ui";

// The settings page is plain CommonJS, so the test loads it the same way and records the nodes its
// real render builds. No host module is mocked.
const require = createRequire(import.meta.url);

type Settings = Readonly<{ agentFleet: boolean; resourceMonitor: boolean }>;
type ModuleId = keyof Settings;

interface PageSettings {
  readonly values: () => Settings;
  readonly loading: () => boolean;
  readonly committed: () => boolean;
  readonly readFailed: () => boolean;
  readonly saveFailed: () => boolean;
  readonly set: (id: ModuleId, on: boolean) => Promise<void>;
}

interface PageView {
  readonly Memo: (key: string, version: number, build: () => Node | null) => Node | null;
}

interface PageSpec {
  readonly render: (view: PageView) => Node | null;
}

interface PageDeps {
  readonly ui: ReturnType<typeof recordingUi>["ui"];
  readonly settings: PageSettings;
  readonly changed: Readonly<{ Version: () => number }>;
}

interface PageContext {
  readonly AddSettingsPage: (spec: PageSpec) => void;
}

interface PageModule {
  readonly register: (ctx: PageContext, deps: PageDeps) => void;
}

// SAFETY: gui/features/settings-page.js is plain CommonJS, so a runtime require is the only
// loader; the declared shape repeats what it reads and is checked against behavior by these tests.
const pageModule = require("../../gui/features/settings-page.js") as PageModule;

const VALUES: Settings = { agentFleet: false, resourceMonitor: true };
const BOTH_ON: Settings = { agentFleet: true, resourceMonitor: true };
const ROW_IDS = ["bastion-agent-fleet", "bastion-resource-monitor"];
const LABELS = ["Agent Fleet", "Resource Monitor"];

interface State {
  readonly committed: boolean;
  readonly loading: boolean;
  readonly readFailed: boolean;
  readonly saveFailed: boolean;
}

interface Drawn {
  readonly rows: ReadonlyArray<Props>;
  readonly switches: ReadonlyArray<Props>;
  readonly lines: ReadonlyArray<Props>;
}

/** Renders the registered page through its real render with one recording UI. */
function drawn(
  state: State,
  values: Settings = VALUES,
  set: (id: ModuleId, on: boolean) => Promise<void> = () => Promise.resolve(),
): Drawn {
  const recorded = recordingUi();
  const specs: PageSpec[] = [];
  pageModule.register(
    {
      AddSettingsPage: (spec) => {
        specs.push(spec);
      },
    },
    {
      ui: recorded.ui,
      settings: {
        values: () => values,
        loading: () => state.loading,
        committed: () => state.committed,
        readFailed: () => state.readFailed,
        saveFailed: () => state.saveFailed,
        set,
      },
      changed: { Version: () => 0 },
    },
  );

  const spec = specs[0];
  if (spec === undefined) throw new Error("Bastion registered no settings page");
  spec.render({ Memo: (_key, _version, build) => build() });

  const tree = recorded.tree();
  return {
    rows: nodesOfKind(tree, "settingsRow").map((node) => node.props),
    switches: nodesOfKind(tree, "switch").map((node) => node.props),
    lines: nodesOfKind(tree, "text").map((node) => node.props),
  };
}

const IDLE = { committed: true, loading: false, readFailed: false, saveFailed: false };

describe("the Bastion settings page", () => {
  it("draws the reference row ids and one labelled switch per module", () => {
    const page = drawn(IDLE);

    expect(page.rows.map((row) => row.id)).toEqual(ROW_IDS);
    expect(page.switches.map((node) => node.label)).toEqual(LABELS);
    expect(page.switches.map((node) => node.disabled)).toEqual([false, false]);
    expect(page.switches.map((node) => node.checked)).toEqual([
      VALUES.agentFleet,
      VALUES.resourceMonitor,
    ]);
  });

  it("draws both switches off and disabled until the first value arrives", () => {
    const page = drawn(
      { committed: false, loading: true, readFailed: false, saveFailed: false },
      BOTH_ON,
    );

    expect(page.switches.map((node) => node.checked)).toEqual([false, false]);
    expect(page.switches.map((node) => node.disabled)).toEqual([true, true]);
  });

  it.each([
    { committed: false, loading: true, readFailed: false, saveFailed: false },
    { committed: false, loading: false, readFailed: true, saveFailed: false },
    { committed: true, loading: false, readFailed: false, saveFailed: true },
  ])("draws no read or write status line for %j", (state) => {
    // 0.2.2 logs these failures; it does not add visible states beside the two switches.
    expect(drawn(state).lines).toEqual([]);
  });

  it("writes only the changed module and does not wait for a self-announcement", async () => {
    const writes: Array<readonly [ModuleId, boolean]> = [];
    const page = drawn(IDLE, VALUES, async (id, on) => {
      writes.push([id, on]);
    });
    const onChange = page.switches[0]?.onChange;
    const tag = Object.prototype.toString.call(onChange);
    if (tag !== "[object Function]" && tag !== "[object AsyncFunction]") {
      throw new Error("the Agent Fleet switch has no handler");
    }

    // SAFETY: ui.switch delivers `{ checked }`; the recording stub erases handler argument types.
    await (onChange as unknown as (event: { checked: boolean }) => Promise<void>)({
      checked: true,
    });

    expect(writes).toEqual([["agentFleet", true]]);
  });
});
