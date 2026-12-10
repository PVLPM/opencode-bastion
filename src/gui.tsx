import { Plugin, SettingsPage } from "@opencode/plugin/gui";
import { createSignal } from "solid-js";

import { agentFleetGui } from "./modules/agent-fleet/gui";
import { resourceMonitorGui } from "./modules/resource-monitor/gui";
import { BastionRpc } from "./rpc";
import { createModuleHost, type ModuleId } from "./shared/module";
import type { Settings } from "./shared/settings";
import { watchSettings } from "./shared/settings-client";

// The module host's messages already carry the prefix.
function log(message: string, cause: unknown): void {
  console.error(message.startsWith("[bastion]") ? message : `[bastion] ${message}`, cause);
}

export default Plugin.define({
  setup(ctx) {
    const [settings, setSettings] = createSignal<Settings | undefined>(undefined);
    // Both module contexts are Picks of the host context; the entry's context has all of it.
    const host = createModuleHost<typeof ctx>([agentFleetGui, resourceMonitorGui], ctx, log);
    const stopSettings = watchSettings(
      () => ctx.client.rpc(BastionRpc),
      (next) => {
        setSettings(next);
        host.apply(next);
      },
      log,
    );
    const toggle = (id: ModuleId, enabled: boolean): void => {
      void ctx.client
        .rpc(BastionRpc)
        ["settings.set"]({ [id]: enabled })
        .catch((cause) => log(`${id} settings.set failed`, cause));
    };

    ctx.add(SettingsPage, {
      id: "bastion",
      title: "Bastion",
      render: () => (
        <ctx.ui.SettingsLayout title="Bastion">
          <ctx.ui.SettingsSection>
            <ctx.ui.SettingsRow id="bastion-agent-fleet" title="Agent Fleet">
              <ctx.ui.Switch
                label="Agent Fleet"
                hideLabel
                checked={settings()?.agentFleet ?? false}
                disabled={settings() === undefined}
                onChange={(checked) => toggle("agentFleet", checked)}
              />
            </ctx.ui.SettingsRow>
            <ctx.ui.SettingsRow id="bastion-resource-monitor" title="Resource Monitor">
              <ctx.ui.Switch
                label="Resource Monitor"
                hideLabel
                checked={settings()?.resourceMonitor ?? false}
                disabled={settings() === undefined}
                onChange={(checked) => toggle("resourceMonitor", checked)}
              />
            </ctx.ui.SettingsRow>
          </ctx.ui.SettingsSection>
        </ctx.ui.SettingsLayout>
      ),
    });

    return () => {
      stopSettings();
      host.dispose();
    };
  },
});
