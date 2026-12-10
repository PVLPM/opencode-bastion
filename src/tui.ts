import { Plugin } from "@opencode/plugin/tui";
import { createRoot, createSignal } from "solid-js";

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
    const host = createModuleHost([], ctx, log);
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
    // A keymap layer has no disposer of its own; disposing the root that owns it removes the layer.
    const stopCommands = createRoot((dispose) => {
      ctx.keymap.layer(() => {
        const current = settings();
        return {
          commands: current
            ? toggleCommands(current, set).map((command) => ({ ...command, palette: true }))
            : [],
        };
      });
      return dispose;
    });

    return () => {
      stopCommands();
      stopSettings();
      host.dispose();
    };
  },
});
