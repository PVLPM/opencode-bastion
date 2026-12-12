/** @jsxImportSource @opentui/solid */
import { Show, createRoot, createSignal } from "solid-js";
import type { Plugin } from "@opencode/plugin/tui";

import { withdrawAll, type Cleanup, type Module } from "../../../shared/module";
import { fetchPrices } from "../data/prices";
import { createTuiFleetCaches } from "./caches";
import { FleetPanel } from "./panel";

/** The session.panel name this module owns. */
const FLEET_PANEL = "fleet";

export type FleetTuiContext = Pick<
  Plugin.Context,
  "client" | "data" | "keymap" | "theme" | "ui"
> & {
  readonly log: (message: string, cause: unknown) => void;
};

/**
 * Agent Fleet in the terminal UI: one session panel with the same sections as
 * the Desktop panel, and a palette command to open it. Both are created in
 * setup's owner because the host's keymap context is only reachable there.
 */
export const agentFleetTui: Module<FleetTuiContext> = {
  id: "agentFleet",
  setup(ctx) {
    // keymap.layer has no disposer of its own, so the layer stays registered and
    // drops its commands while the module is unmounted.
    const [mounted, setMounted] = createSignal(true);
    const cleanups: Cleanup[] = [];
    // Diffs, the first-prompt lookup and the price catalog outlive a panel open;
    // the module's owner disposes them when Agent Fleet is withdrawn.
    let disposeCaches: (() => void) | undefined;
    const dispose = () => {
      setMounted(false);
      disposeCaches?.();
    };
    try {
      const caches = createRoot((rootDispose) => {
        disposeCaches = rootDispose;
        return createTuiFleetCaches(ctx.client, fetchPrices, ctx.log);
      });
      cleanups.push(
        ctx.ui.slot({
          append: "session.panel",
          render: (input) => (
            <Show when={input.name === FLEET_PANEL}>
              <FleetPanel
                data={ctx.data}
                caches={caches}
                sessionID={input.sessionID}
                width={input.width}
                theme={ctx.theme}
                log={ctx.log}
              />
            </Show>
          ),
        }),
      );
      cleanups.push(() => ctx.ui.panel.close());
      ctx.keymap.layer(() => ({
        mode: "global",
        commands: mounted()
          ? [
              {
                id: "bastion.agent-fleet.open",
                title: "Bastion: open Agent Fleet",
                group: "Bastion",
                palette: true,
                run: () => {
                  ctx.ui.panel.open(FLEET_PANEL);
                },
              },
            ]
          : [],
      }));
      return () => withdrawAll(cleanups, dispose);
    } catch (cause) {
      // The setup error is the one the host reports; a rollback failure must not replace it.
      void withdrawAll(cleanups, dispose).catch(() => undefined);
      throw cause;
    }
  },
};
