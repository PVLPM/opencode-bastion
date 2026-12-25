import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

// gui/features/fleet.js is plain CommonJS, loaded by the host's Rune runtime, so this loads it the
// same way in plain Node. What it proves is the hand-over from `lib/window.js`: every feature takes
// the host's nodes and the one settings view from the wiring, so a caller that has passed only some
// of them gets the contributions registered and drawing nothing — not a module reached for behind
// the wiring's back, and not a version read off a signal nobody passed.
const require = createRequire(import.meta.url);

type BastionJson =
  | null
  | boolean
  | number
  | string
  | readonly BastionJson[]
  | { readonly [key: string]: BastionJson };

type Settings = Readonly<{ agentFleet: boolean; resourceMonitor: boolean }>;

/** One node a render built. A partial hand-over builds none, which is all this file reads. */
interface Drawn {
  readonly kind: string;
}

/** What `lib/window.js` hands a feature: the drawing half of it, for a frame that must not draw. */
interface UiStandIn {
  readonly row: () => Drawn;
  readonly box: () => Drawn;
  readonly text: () => Drawn;
}

interface Changed {
  readonly Version: () => number;
}

interface SettingsView {
  readonly values: () => Settings;
  readonly committed: () => boolean;
  readonly apply: (settings: BastionJson | undefined) => void;
}

interface Connection {
  readonly Connected: boolean;
  readonly Disconnect: () => void;
}

interface View {
  readonly dark: boolean;
  readonly reducedMotion: boolean;
  readonly Memo: (key: string, version: string, build: () => Drawn | null) => Drawn | null;
}

interface PanelProps {
  readonly sessionId: string;
  readonly directory: string;
  readonly active: boolean;
  readonly placement: string;
  readonly width: number;
  readonly height: number;
}

interface PanelSpec {
  readonly render: (view: View, props: PanelProps) => Drawn | null;
}

interface PillView {
  readonly label: string;
}

interface PillSpec {
  readonly show: () => PillView | undefined;
}

interface StubContext {
  readonly CreateSignal: () => Changed & { readonly Fire: () => void };
  readonly GetService: (name: string) => object;
  readonly Disposing: { readonly Connect: (callback: () => void) => Connection };
  readonly AddPanel: (spec: PanelSpec) => { readonly Withdraw: () => void };
  readonly AddComposerPill: (spec: PillSpec) => { readonly Withdraw: () => void };
}

interface FleetDeps {
  readonly ui?: UiStandIn;
  readonly settings?: SettingsView;
  readonly changed?: Changed;
}

interface FleetModule {
  readonly register: (ctx: StubContext, deps: FleetDeps) => void;
}

// SAFETY: gui/features/fleet.js is plain CommonJS, so a runtime loader is the only way in; the
// declared shape repeats the two contributions and the hand-over this file exercises.
const fleet = require("../../../gui/features/fleet.js") as FleetModule;
// SAFETY: as above: gui/lib/settings.js is plain CommonJS with no host module of its own.
const settingsModule = require("../../../gui/lib/settings.js") as {
  readonly createSettingsView: (
    transport: Readonly<{
      get: () => Promise<BastionJson | undefined>;
      set: () => Promise<BastionJson | undefined>;
    }>,
    notify: () => void,
  ) => SettingsView;
};

const BOTH_ON: Settings = { agentFleet: true, resourceMonitor: true };

/** Every node call fails: a partial hand-over that draws is the defect this file is about. */
function undrawable(): UiStandIn {
  function refuse(): Drawn {
    throw new Error("a feature with a partial hand-over drew with the host's nodes");
  }
  return { row: refuse, box: refuse, text: refuse };
}

const PANEL_PROPS: PanelProps = {
  sessionId: "ses_root",
  directory: "/work",
  active: true,
  placement: "side",
  width: 560,
  height: 640,
};

/** A view whose memo always builds, so a render is the whole draw and not a skipped frame. */
const VIEW: View = {
  dark: true,
  reducedMotion: false,
  Memo: (_key, _version, build) => build(),
};

interface Registered {
  readonly panel: PanelSpec;
  readonly pill: PillSpec;
}

function register(deps: FleetDeps): Registered {
  const panels: PanelSpec[] = [];
  const pills: PillSpec[] = [];
  const ctx: StubContext = {
    CreateSignal: () => ({
      Fire: () => undefined,
      Version: () => 0,
      // The contract's signal is connectable even when nothing listens.
      Connect: () => ({ Connected: true, Disconnect: () => undefined }),
    }),
    GetService: (name: string) => {
      const connection = { Connected: true, Disconnect: () => undefined };
      const signal = { Connect: () => connection };
      if (name === "Server") {
        return {
          Connected: signal,
          OnEvent: () => signal,
          RpcAsync: async () => ({ ok: false, status: 404 }),
          RequestAsync: async () => ({ ok: false, status: 404, json: undefined }),
          Resource: () => ({ status: "loading", json: undefined }),
          Invalidate: () => undefined,
        };
      }
      if (name === "System") return { Now: () => 0, RandomId: () => "token-1" };
      if (name === "Layout")
        return { Narrow: () => false, OpenPanel: () => undefined, Focus: () => undefined };
      if (name === "Tabs") return { Open: () => undefined, List: () => [], Changed: signal };
      if (name === "Sessions")
        return {
          Routed: () => null,
          List: () => [],
          Get: () => null,
          Changed: signal,
          RoutedChanged: signal,
        };
      if (name === "Models") return { Changed: signal };
      if (name === "Store") {
        const value = <Value>(_name: string, initial: Value) => ({
          Get: () => initial,
          Set: () => undefined,
          Version: () => 0,
          Changed: signal,
        });
        return { Memory: value, Value: value };
      }
      if (name === "App")
        return {
          VisibilityChanged: signal,
          HostWindowClosed: signal,
          HostWindowCount: () => 1,
          ReducedMotion: () => false,
          ReducedMotionChanged: signal,
          Announce: () => undefined,
        };
      if (name === "Theme")
        return {
          Current: () => ({ id: "stub", name: "Stub", scheme: "dark" }),
          Resolve: (color: string) => (color === "icon-base" ? "#dbdbdbff" : "#808080ff"),
          Changed: signal,
        };
      return { Warn: () => undefined };
    },
    Disposing: { Connect: () => ({ Connected: true, Disconnect: () => undefined }) },
    AddPanel: (spec) => {
      panels.push(spec);
      return { Withdraw: () => undefined };
    },
    AddComposerPill: (spec) => {
      pills.push(spec);
      return { Withdraw: () => undefined };
    },
  };

  fleet.register(ctx, deps);
  const panel = panels[0];
  const pill = pills[0];
  if (panel === undefined || pill === undefined) {
    throw new Error("the two contributions were not registered");
  }
  return { panel, pill };
}

describe("Agent Fleet with a partial hand-over", () => {
  const settings = settingsModule.createSettingsView(
    { get: async () => BOTH_ON, set: async () => BOTH_ON },
    () => undefined,
  );
  settings.apply(BOTH_ON);

  // The two shapes a partial hand-over takes: the shared view without the host's nodes — the
  // hand-over the wiring made before it passed `ui` along — and the nodes without the view.
  const partials: ReadonlyArray<readonly [string, FleetDeps]> = [
    ["the shared view, no nodes", { settings, changed: { Version: () => 0 } }],
    ["the nodes, no shared view", { ui: undrawable() }],
  ];

  it.each(partials)("registers both contributions in place with %s", (_name, deps) => {
    // Neither a require of a host module nor a version read off a missing signal: both would throw
    // here rather than register.
    const registered = register(deps);

    expect(registered.panel.render(VIEW, PANEL_PROPS)).toBeNull();
    expect(registered.pill.show()).toBeUndefined();
  });
});
