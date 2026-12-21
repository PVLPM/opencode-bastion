import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

import { nodesOfKind, recordingUi, type Node, type Props } from "./stub-ui";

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
// loader; the declared shape repeats what it reads and is checked against behavior by this test.
const pageModule = require("../../gui/features/settings-page.js") as PageModule;

const VALUES: Settings = { agentFleet: false, resourceMonitor: true };

/** The switches one committed render draws, with `set` recorded. */
function switchesOf(set: (id: ModuleId, on: boolean) => Promise<void>): ReadonlyArray<Props> {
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
        values: () => VALUES,
        loading: () => false,
        committed: () => true,
        readFailed: () => false,
        saveFailed: () => false,
        set,
      },
      changed: { Version: () => 0 },
    },
  );

  const spec = specs[0];
  if (spec === undefined) throw new Error("Bastion registered no settings page");
  spec.render({ Memo: (_key, _version, build) => build() });
  return nodesOfKind(recorded.tree(), "switch").map((node) => node.props);
}

describe("the Bastion settings page", () => {
  it("writes only the changed module and does not wait for a self-announcement", async () => {
    const writes: Array<readonly [ModuleId, boolean]> = [];
    const switches = switchesOf(async (id, on) => {
      writes.push([id, on]);
    });
    const onChange = switches[0]?.onChange;
    const tag = Object.prototype.toString.call(onChange);
    if (tag !== "[object Function]" && tag !== "[object AsyncFunction]") {
      throw new Error("the Agent Fleet switch has no handler");
    }

    // SAFETY: ui.switch delivers `{ checked }`; the recording stub erases handler argument types.
    await (onChange as unknown as (event: { checked: boolean }) => Promise<void>)({
      checked: true,
    });

    // The write is the switched module's alone, and it settles without an announcement.
    expect(writes).toEqual([["agentFleet", true]]);
  });
});
