import { Plugin } from "@opencode/plugin/tui";
import { createSignal } from "solid-js";

import { agentFleetTui, type FleetTuiContext } from "./modules/agent-fleet/tui";
import { type ResourceMonitorTuiContext, resourceMonitorTui } from "./modules/resource-monitor/tui";
import { BastionRpc } from "./rpc";
import { createModuleHost } from "./shared/module";
import type { Settings } from "./shared/settings";
import { watchSettings } from "./shared/settings-client";
import { toggleCommands } from "./shared/toggle-commands";

// The module host's messages already carry the prefix.
function log(message: string, cause: unknown): void {
  console.error(message.startsWith("[bastion]") ? message : `[bastion] ${message}`, cause);
}

export default Plugin.define({
  id: "opencode-bastion",
  setup(ctx) {
    const [settings, setSettings] = createSignal<Settings | undefined>(undefined);
    const moduleContext: FleetTuiContext & ResourceMonitorTuiContext = {
      client: ctx.client,
      data: ctx.data,
      keymap: ctx.keymap,
      renderer: ctx.renderer,
      storage: ctx.storage,
      theme: ctx.theme,
      ui: ctx.ui,
      log,
    };
    const host = createModuleHost<FleetTuiContext & ResourceMonitorTuiContext>(
      [agentFleetTui, resourceMonitorTui],
      moduleContext,
      log,
    );
    const stopSettings = watchSettings(
      () => ctx.client.rpc(BastionRpc),
      (next) => {
        setSettings(next);
        host.apply(next);
      },
      log,
    );
    const set = (patch: Partial<Settings>): void => {
      void ctx.client
        .rpc(BastionRpc)
        ["settings.set"](patch)
        .catch((cause) => log("settings.set failed", cause));
    };
    // The host withdraws the layer when the plugin unloads.
    ctx.keymap.layer(() => {
      const current = settings();
      return {
        mode: "global",
        commands: current
          ? toggleCommands(current, set).map((command) => ({ ...command, palette: true }))
          : [],
      };
    });

    return () => {
      stopSettings();
      host.dispose();
    };
  },
});
