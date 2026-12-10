import type { Plugin } from "@opencode/plugin/tui";
import { createSignal } from "solid-js";

import { BastionRpc } from "../../../rpc";
import type { Module } from "../../../shared/module";
import type { StoredValue } from "../../../shared/settings";
import { createResourceClient } from "../client";
import type { Selection } from "../model/details-lines";
import type { GroupId } from "../model/types";
import { openResourceDetails } from "./details";
import { resourceFooter } from "./status";

const log = (message: string, cause: unknown): void => {
  console.error(`[bastion] ${message}`, cause);
};

export type ResourceMonitorTuiContext = Pick<
  Plugin.Context,
  "client" | "keymap" | "renderer" | "ui"
>;

/**
 * Resource Monitor in the terminal: one footer line and a palette command that
 * opens the 60 s sparklines and the breakdown. Expanded groups and the selected
 * group live for the module's lifetime, which is the TUI's per-device memory.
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
    const [expanded, setExpanded] = createSignal<ReadonlySet<GroupId>>(new Set());
    const [selected, setSelected] = createSignal<Selection | undefined>(undefined);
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
                if (client.sample() === undefined) return;
                openResourceDetails(ctx, client, {
                  expanded,
                  setExpanded,
                  selected,
                  setSelected,
                });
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
