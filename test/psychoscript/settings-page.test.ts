import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

import { nodesOfKind, type Node, type Props, type PropValue, recordingUi } from "./stub-ui";

// gui/features/settings-page.js is plain CommonJS, loaded by the host's Rune runtime, so the tests
// load it the same way in plain Node, with a recording `ui` instead of the host's nodes.
const require = createRequire(import.meta.url);

type Settings = Readonly<{ agentFleet: boolean; resourceMonitor: boolean }>;

interface PageSettings {
  readonly values: () => Settings;
  readonly loading: () => boolean;
  readonly committed: () => boolean;
  readonly readFailed: () => boolean;
  readonly saveFailed: () => boolean;
  readonly set: (id: string, on: boolean) => Promise<void>;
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

/** Neither the defaults nor the state a failed read leaves: the page draws what it is given. */
const VALUES: Settings = { agentFleet: false, resourceMonitor: true };

/** What the model holds before any read answers: the defaults, both modules on. */
const BOTH_ON: Settings = { agentFleet: true, resourceMonitor: true };

const ROW_IDS = ["settings-agent-fleet", "settings-resource-monitor"];
const LABELS = ["Agent Fleet", "Resource Monitor"];

interface State {
  readonly committed: boolean;
  readonly loading: boolean;
  readonly readFailed: boolean;
  readonly saveFailed: boolean;
}

interface PageCase {
  readonly name: string;
  readonly state: State;
  /** What the switches' `disabled` has to be: only a committed read lets them move. */
  readonly disabled: boolean;
  /** What each switch's `checked` has to be: off until a read has committed a position. */
  readonly checked: ReadonlyArray<boolean>;
  /** The color token of each line under the card, in the order the states escalate. */
  readonly colors: ReadonlyArray<PropValue>;
  readonly roles: ReadonlyArray<PropValue>;
}

const pageCases: ReadonlyArray<PageCase> = [
  {
    name: "draws the switches shut while the first read is in flight",
    state: { committed: false, loading: true, readFailed: false, saveFailed: false },
    disabled: true,
    checked: [false, false],
    colors: ["text-weak"],
    roles: [undefined],
  },
  {
    name: "draws the server's values once the read commits them",
    state: { committed: true, loading: false, readFailed: false, saveFailed: false },
    disabled: false,
    checked: [VALUES.agentFleet, VALUES.resourceMonitor],
    colors: [],
    roles: [],
  },
  {
    name: "warns that the server part did not answer, and keeps the switches shut",
    state: { committed: false, loading: false, readFailed: true, saveFailed: false },
    disabled: true,
    checked: [false, false],
    colors: ["status-warning"],
    roles: ["alert"],
  },
  {
    name: "alerts a write that did not land, and leaves the switches usable",
    state: { committed: true, loading: false, readFailed: false, saveFailed: true },
    disabled: false,
    checked: [VALUES.agentFleet, VALUES.resourceMonitor],
    colors: ["status-danger"],
    roles: ["alert"],
  },
];

interface Drawn {
  readonly rows: ReadonlyArray<Props>;
  readonly switches: ReadonlyArray<Props>;
  readonly lines: ReadonlyArray<Props>;
}

/** Renders the page the plugin registers for one settings state, through the real render. */
function drawn(state: State, values: Settings = VALUES): Drawn {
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
        set: () => Promise.resolve(),
      },
      changed: { Version: () => 0 },
    },
  );

  const spec = specs[0];
  if (spec === undefined) throw new Error("Bastion registered no settings page");
  // The host's Memo builds the subtree when its version changed; with one version it always does.
  spec.render({ Memo: (_key, _version, build) => build() });

  const tree = recorded.tree();
  return {
    rows: nodesOfKind(tree, "settingsRow").map((node) => node.props),
    switches: nodesOfKind(tree, "switch").map((node) => node.props),
    lines: nodesOfKind(tree, "text").map((node) => node.props),
  };
}

describe("the Bastion settings page", () => {
  for (const pageCase of pageCases) {
    it(pageCase.name, () => {
      const page = drawn(pageCase.state);

      expect(page.rows.map((row) => row.id)).toEqual(ROW_IDS);
      expect(page.switches.map((node) => node.label)).toEqual(LABELS);
      // The "-switch" control is the row's, so the two move together and stay addressable by row.
      expect(page.switches.map((node) => node.key)).toEqual([
        "settings-agent-fleet-switch",
        "settings-resource-monitor-switch",
      ]);
      expect(page.switches.map((node) => node.disabled)).toEqual([
        pageCase.disabled,
        pageCase.disabled,
      ]);
      expect(page.switches.map((node) => node.checked)).toEqual(pageCase.checked);
      expect(page.lines.map((line) => line.color)).toEqual(pageCase.colors);
      expect(page.lines.map((line) => line.role)).toEqual(pageCase.roles);
    });
  }

  // The model holds DEFAULT_SETTINGS until a read answers, and both modules default to on: drawn
  // as the switches' position, that is a state the server never gave (gui/lib/settings.js:6-8).
  it("does not draw the defaults as the switches' position before the answer", () => {
    const page = drawn(
      { committed: false, loading: true, readFailed: false, saveFailed: false },
      BOTH_ON,
    );
    expect(page.switches.map((node) => node.checked)).toEqual([false, false]);
    expect(page.switches.map((node) => node.disabled)).toEqual([true, true]);
  });

  it("shows the values the model holds once they are committed, one switch per module", () => {
    const page = drawn({ committed: true, loading: false, readFailed: false, saveFailed: false });
    expect(page.switches.map((node) => node.checked)).toEqual([
      VALUES.agentFleet,
      VALUES.resourceMonitor,
    ]);
  });
});
