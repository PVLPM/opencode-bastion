import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

import { createStubHost, flush, type Settings, type StubHost, type StubOptions } from "./stub-host";
import { recordingUi, type UiSurface } from "./stub-ui";

// gui/lib/window.js is plain CommonJS, loaded by the host's Rune runtime, so the tests load it the
// same way in plain Node, with a stub context and a recording `ui` instead of the real host.
const require = createRequire(import.meta.url);

/** What every feature is handed: one `ui` module, one settings view, one redraw signal. */
interface ModuleDeps {
  readonly ui: UiSurface;
  readonly settings: Readonly<{ values: () => Settings; committed: () => boolean }>;
  readonly changed: Readonly<{ Version: () => number }>;
}

/** A feature module: the `register` it exposes, however many parameters its own deps take. */
interface Feature {
  readonly register: (ctx: StubHost["ctx"], deps: ModuleDeps) => void;
}

interface CommandModule {
  readonly register: (ctx: StubHost["ctx"]) => void;
}

type FeatureName = "settingsPage" | "command" | "menuItem" | "fleet" | "monitor";

interface WindowParts {
  readonly ui: UiSurface;
  readonly features: Readonly<{
    command: Feature;
    menuItem: Feature;
    fleet: Feature;
    monitor: Feature;
    settingsPage: Feature;
  }>;
}

interface WindowModule {
  readonly startWindow: (ctx: StubHost["ctx"], parts: WindowParts) => void;
}

// SAFETY: gui/lib/window.js is plain CommonJS, so a runtime require is the only loader; the
// declared shapes repeat what it calls and are checked against behavior by these tests.
const windowModule = require("../../gui/lib/window.js") as WindowModule;
// SAFETY: as above: gui/features/command.js is plain CommonJS with no host module of its own.
const commandModule = require("../../gui/features/command.js") as CommandModule;
const menuItemModule = require("../../gui/features/menu-item.js") as CommandModule;
const settingsPageModule = require("../../gui/features/settings-page.js") as Feature;

const BOTH_ON: Settings = { agentFleet: true, resourceMonitor: true };

/** What the two shells register: their own changes fill their bodies, so only the count is ours. */
const SHELLS = ["panel", "pill", "slot"];

interface StartOptions extends StubOptions {
  /** Makes Agent Fleet's `register` throw, as a typo or a lazy require in it would. */
  readonly fleetRegisterThrows?: boolean;
  /** Makes the settings page's `register` throw: it registers before the first read. */
  readonly pageRegisterThrows?: boolean;
}

interface Handed {
  readonly name: FeatureName;
  readonly deps: ModuleDeps;
}

interface Harness {
  readonly host: StubHost;
  /** The `ui` the window was started with: every feature must be handed this one. */
  readonly ui: UiSurface;
  readonly shells: () => ReadonlyArray<string>;
  /** What every feature was handed, in the order it was registered. */
  readonly handed: () => ReadonlyArray<Handed>;
  readonly deps: (name: FeatureName) => ModuleDeps | undefined;
}

/**
 * Starts the window with the real command, menu item and page, and a stand-in for the panel, the
 * pill and the header slot: those bodies are other changes' work, and their modules reach for the
 * host's nodes, which a plain Node test does not have.
 */
function start(options: StartOptions): Harness {
  const host = createStubHost(options);
  const recorded = recordingUi();
  const shells: string[] = [];
  const handed: Handed[] = [];

  /** Wraps a feature so the test can see the dependencies the window handed it. */
  function recording(name: FeatureName, feature: Feature): Feature {
    return {
      register: (ctx, deps) => {
        handed.push({ name, deps });
        feature.register(ctx, deps);
      },
    };
  }

  const fleet: Feature =
    options.fleetRegisterThrows === true
      ? {
          register: () => {
            throw new Error("the panel did not register");
          },
        }
      : {
          register: (_ctx, deps) => {
            shells.push("panel", "pill");
            handed.push({ name: "fleet", deps });
          },
        };

  windowModule.startWindow(host.ctx, {
    ui: recorded.ui,
    features: {
      command: recording("command", commandModule),
      menuItem: recording("menuItem", menuItemModule),
      fleet,
      monitor: {
        register: (ctx, deps) => {
          shells.push("slot");
          ctx.AddPopover({ id: "resource-monitor" });
          handed.push({ name: "monitor", deps });
        },
      },
      settingsPage:
        options.pageRegisterThrows === true
          ? {
              register: () => {
                throw new Error("the page did not register");
              },
            }
          : recording("settingsPage", settingsPageModule),
    },
  });

  return {
    host,
    ui: recorded.ui,
    shells: () => shells,
    handed: () => handed,
    deps: (name) => handed.find((entry) => entry.name === name)?.deps,
  };
}

describe("startWindow", () => {
  it("registers the module features only after the settings commit", async () => {
    const harness = start({ settings: BOTH_ON, holdReads: true });

    // The page is the one contribution that must mount before the server answers, because it is
    // what draws the read: a panel mounted from defaults would show a state the server lacks.
    expect(harness.host.kinds()).toEqual(["settingsPage"]);
    expect(harness.shells()).toEqual([]);

    harness.host.releaseReads();
    await flush();
    expect(harness.host.kinds()).toEqual(["settingsPage", "command", "menuItem", "popover"]);
    expect(harness.shells()).toEqual(SHELLS);
  });

  it("mounts the module features when an announcement answers a read that failed", async () => {
    const harness = start({ settings: BOTH_ON, failReads: true });
    await flush();
    expect(harness.shells()).toEqual([]);

    // The server part registered after the read failed: its announcement is the first answer.
    harness.host.announce({ agentFleet: false, resourceMonitor: true });
    expect(harness.host.kinds()).toEqual(["settingsPage", "command", "menuItem", "popover"]);
    expect(harness.shells()).toEqual(SHELLS);
  });

  it("registers nothing for a read that lands after the window was disposed", async () => {
    const harness = start({ settings: BOTH_ON, holdReads: true });

    harness.host.dispose();
    harness.host.releaseReads();
    await flush();
    expect(harness.host.kinds()).toEqual(["settingsPage"]);
    expect(harness.shells()).toEqual([]);
  });

  it("registers nothing for settings announced after the window was disposed", async () => {
    const harness = start({ settings: BOTH_ON, failReads: true });
    await flush();

    harness.host.dispose();
    harness.host.announce(BOTH_ON);
    expect(harness.host.kinds()).toEqual(["settingsPage"]);
    expect(harness.shells()).toEqual([]);
  });

  // A connection after the host has withdrawn the window is not a client this window reads for.
  it("sends no read when the server connects after the window was disposed", async () => {
    const harness = start({ settings: BOTH_ON });
    await flush();
    expect(harness.host.reads()).toBe(1);

    harness.host.dispose();
    harness.host.connected.fire(true);
    await flush();
    expect(harness.host.reads()).toBe(1);
  });

  // Every write announces, and so does another window's, so a second announcement after the mount
  // is the routine path: the mount guard is what keeps one panel, pill and slot.
  it("registers the features once when the settings are announced twice after the mount", async () => {
    const harness = start({ settings: BOTH_ON });
    await flush();
    expect(harness.host.kinds()).toEqual(["settingsPage", "command", "menuItem", "popover"]);
    expect(harness.shells()).toEqual(SHELLS);

    harness.host.announce(BOTH_ON);
    harness.host.announce({ agentFleet: false, resourceMonitor: true });

    expect(harness.host.kinds()).toEqual(["settingsPage", "command", "menuItem", "popover"]);
    expect(harness.shells()).toEqual(SHELLS);
  });

  it("keeps one settings read in flight when the server connects twice", async () => {
    const harness = start({ settings: BOTH_ON, holdReads: true });

    harness.host.connected.fire(true);
    harness.host.connected.fire(true);
    expect(harness.host.reads()).toBe(1);

    harness.host.releaseReads();
    await flush();
    // The two connections shared the read in flight; the newest connection then reads for itself,
    // so two reads ever run one after the other and never at once.
    expect(harness.host.reads()).toBe(2);
    expect(harness.host.kinds()).toEqual(["settingsPage", "command", "menuItem", "popover"]);
    expect(harness.shells()).toEqual(SHELLS);
  });

  // A connection that arrives mid-read joins that read, and a read already sent cannot answer for
  // it: if that read fails, the reconnect would never mount.
  it("reads again when a connection arrives while a failing read is in flight", async () => {
    const harness = start({ settings: BOTH_ON, holdReads: true });
    expect(harness.host.reads()).toBe(1);

    harness.host.connected.fire(true);
    expect(harness.host.reads()).toBe(1);

    // The read the connection joined fails. It answered for nothing that connection needs.
    harness.host.failRead(0);
    await flush();
    expect(harness.host.reads()).toBe(2);
    expect(harness.shells()).toEqual([]);

    harness.host.answerRead(0);
    await flush();
    expect(harness.shells()).toEqual(SHELLS);
  });

  it("reads again when the server connects, and mounts on that answer", async () => {
    const harness = start({
      settings: { agentFleet: false, resourceMonitor: true },
      failReads: true,
    });
    await flush();
    expect(harness.host.reads()).toBe(1);
    expect(harness.shells()).toEqual([]);

    harness.host.failReads(false);
    harness.host.connected.fire(true);
    await flush();
    expect(harness.host.reads()).toBe(2);
    expect(harness.shells()).toEqual(SHELLS);
  });

  // A disconnect is the edge that loses a client, so it is not a new one to read for.
  it("sends no read when the server disconnects", async () => {
    const harness = start({ settings: BOTH_ON });
    await flush();
    expect(harness.host.reads()).toBe(1);

    harness.host.connected.fire(false);
    await flush();
    expect(harness.host.reads()).toBe(1);
  });

  // The window is the one place that wires the settings view's log to the host's console, and the
  // rule is one line per run of failures, however many reads that run takes.
  it("writes one console line for a run of failed reads, with the answer that failed", async () => {
    const harness = start({ settings: BOTH_ON, failReads: true });
    await flush();
    expect(harness.host.logs()).toHaveLength(1);
    expect(harness.host.logs()[0]).toContain("could not read the module settings");
    // The line names no cause by itself: what failed is the answer the read was given, which is the
    // error `lib/rpc.js` raises for a refused call.
    expect(String(harness.host.causes()[0])).toContain("settings.get answered 404");

    harness.host.connected.fire(true);
    await flush();
    expect(harness.host.reads()).toBe(2);
    expect(harness.host.logs()).toHaveLength(1);
  });

  it("hands Agent Fleet and Resource Monitor the committed settings and the redraw signal", async () => {
    const harness = start({ settings: BOTH_ON });
    await flush();

    // Both module features read the toggles from the shared view and redraw on its signal, rather
    // than keeping a copy of either.
    expect(harness.deps("fleet")?.settings.committed()).toBe(true);
    expect(harness.deps("fleet")?.settings.values()).toEqual(BOTH_ON);
    expect(harness.deps("fleet")?.changed.Version()).toBeGreaterThan(0);
  });

  it("hands Resource Monitor the committed settings and the redraw signal", async () => {
    const harness = start({ settings: BOTH_ON });
    await flush();

    const deps = harness.deps("monitor");
    expect(deps?.settings.committed()).toBe(true);
    expect(deps?.settings.values()).toEqual(BOTH_ON);
    // The signal the settings view fires on every change, not a fresh one of its own.
    expect(deps?.changed.Version()).toBeGreaterThan(0);
  });

  // One shape for all five: a feature that reaches for `@opencode/ui` itself would be a second
  // host import, and the one thing `init.js` is supposed to be alone in doing.
  it("hands every feature the same ui module, settings view and redraw signal", async () => {
    const harness = start({ settings: BOTH_ON });
    await flush();

    const handed = harness.handed();
    expect(handed.map((entry) => entry.name)).toEqual([
      "settingsPage",
      "command",
      "menuItem",
      "fleet",
      "monitor",
    ]);
    const first = handed[0];
    expect(first?.deps.ui).toBe(harness.ui);
    for (const entry of handed) {
      expect(entry.deps.ui).toBe(first?.deps.ui);
      expect(entry.deps.settings).toBe(first?.deps.settings);
      expect(entry.deps.changed).toBe(first?.deps.changed);
    }
  });

  // A feature keeps these for its whole life: one feature writing to them would show in another,
  // so a write is a bug caught where it happens rather than a state two features disagree about.
  it("hands every feature a frozen dependencies object", async () => {
    const harness = start({ settings: BOTH_ON });
    await flush();

    expect(harness.handed()).toHaveLength(5);
    for (const entry of harness.handed()) expect(Object.isFrozen(entry.deps)).toBe(true);
  });

  // A feature whose `register` throws is a bug in gui/ (a typo, a lazy require). Each registration
  // is guarded on its own, so one failure costs its own contribution and no other.
  it("reports a feature whose register throws, and registers the ones after it", async () => {
    const harness = start({ settings: BOTH_ON, fleetRegisterThrows: true });
    await flush();

    // One line, in the host's console, which is where a plugin's errors are read.
    expect(harness.host.errors()).toHaveLength(1);
    expect(harness.host.errors()[0]).toContain("the panel did not register");
    // The command and the menu row registered before it and stay, and the readout after it still
    // got its turn: the one failure costs the panel and the pill, not the whole window.
    expect(harness.host.kinds()).toEqual(["settingsPage", "command", "menuItem", "popover"]);
    expect(harness.shells()).toEqual(["slot"]);
  });

  // The page registers outside the mount, before the first read: a throw there used to abort
  // startWindow, so the read never ran and nothing was subscribed.
  it("reads and mounts the modules when the settings page's register throws", async () => {
    const harness = start({ settings: BOTH_ON, pageRegisterThrows: true });
    await flush();

    expect(harness.host.errors()).toHaveLength(1);
    expect(harness.host.errors()[0]).toContain("the page did not register");
    expect(harness.host.reads()).toBe(1);
    expect(harness.host.kinds()).toEqual(["command", "menuItem", "popover"]);
    expect(harness.shells()).toEqual(SHELLS);
  });

  // An announcement arrives inside the host's dispatcher: a throw there is raised into the host
  // with no line anywhere, so the same guard covers it.
  it("reports a feature that throws when an announcement mounts it", async () => {
    const harness = start({ settings: BOTH_ON, failReads: true, fleetRegisterThrows: true });
    await flush();
    expect(harness.host.errors()).toEqual([]);
    expect(harness.shells()).toEqual([]);

    harness.host.announce(BOTH_ON);

    expect(harness.host.errors()).toHaveLength(1);
    expect(harness.host.errors()[0]).toContain("the panel did not register");
    expect(harness.shells()).toEqual(["slot"]);
  });

  it("declares the reference command and menu row without a plugin keybinding", async () => {
    const harness = start({ settings: BOTH_ON, narrow: false });
    await flush();

    const command = harness.host.command();
    expect(command).toMatchObject({
      id: "open-fleet",
      title: "Open Agent Fleet",
      description: "Show the orchestrator and its subagents in the side region",
      keywords: "agents subagents fleet status orchestrator",
      section: "navigation",
      group: "Navigation",
    });
    expect(command?.bind).toBeUndefined();
    expect(command?.enabled()).toBe(true);

    expect(harness.host.menuItem()).toMatchObject({
      id: "open-fleet",
      title: "Agent Fleet",
      icon: "sessions-stack",
      keybind: "opencode-bastion.open-fleet",
    });
    expect(harness.host.menuItem()?.when()).toBe(true);
  });

  it("offers neither the command nor the menu row in a narrow window", async () => {
    const harness = start({ settings: BOTH_ON, narrow: true });
    await flush();

    expect(harness.host.command()?.enabled()).toBe(false);
    expect(harness.host.menuItem()?.when()).toBe(false);
  });
});
