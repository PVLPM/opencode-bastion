import type { Plugin } from "@opencode/plugin/tui";
import { createSignal } from "solid-js";

import { BastionRpc } from "../../../rpc";
import type { Module } from "../../../shared/module";
import type { StoredValue } from "../../../shared/settings";
import { createResourceClient } from "../client";
import { formatDetails, peakLabel, sparkline, windowSeries } from "../model/format";
import { resourceFooter } from "./status";

const log = (message: string, cause: unknown): void => {
  console.error(`[bastion] ${message}`, cause);
};

export type ResourceMonitorTuiContext = Pick<Plugin.Context, "client" | "keymap" | "ui">;

/**
 * Resource Monitor in the terminal: one footer line and a palette command that
 * opens the 60 s sparkline and the same groups. Both are created in setup's
 * owner, where the host's slot and keymap contexts are reachable.
 */
export const resourceMonitorTui: Module<ResourceMonitorTuiContext> = {
  id: "resourceMonitor",
  setup(ctx) {
    const client = createResourceClient({
      client: crypto.randomUUID(),
      rpc: () => ctx.client.rpc(BastionRpc),
      // SAFETY: the host's config documents are plain JSON; parseConfig re-validates every field it reads.
      config: async () => (await ctx.client.config.get()) as StoredValue,
      log,
    });
    const releaseSlot = ctx.ui.slot({
      append: "prompt.footer.status",
      render: () => resourceFooter(client),
    });
    // keymap.layer has no disposer of its own, so the layer stays registered and
    // drops its command while the module is unmounted.
    const [mounted, setMounted] = createSignal(true);
    ctx.keymap.layer(() => ({
      mode: "global",
      commands: mounted()
        ? [
            {
              id: "bastion.resource-monitor.details",
              title: "Bastion: Resource Monitor details",
              group: "Bastion",
              palette: true,
              run: () => {
                const sample = client.sample();
                if (sample === undefined) return;
                const series = windowSeries(client.history());
                const message = [
                  peakLabel(series),
                  sparkline(series),
                  "",
                  formatDetails(sample, client.links()),
                ].join("\n");
                void ctx.ui.dialog.alert({ title: "Resource Monitor", message });
                // The alert is the active dialog once opened; the larger size keeps the
                // 60 s sparkline on one line instead of wrapping at the default width.
                ctx.ui.dialog.set({ size: "xlarge" });
              },
            },
          ]
        : [],
    }));
    return () => {
      setMounted(false);
      releaseSlot();
      client.dispose();
    };
  },
};
