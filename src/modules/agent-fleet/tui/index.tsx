/** @jsxImportSource @opentui/solid */
import { Show, createSignal } from "solid-js";
import type { Plugin } from "@opencode/plugin/tui";

import type { Module } from "../../../shared/module";
import { createFirstUserMessages } from "./first-user";
import { FleetPanel } from "./panel";

/** The session.panel name this module owns. */
const FLEET_PANEL = "fleet";

export type FleetTuiContext = Pick<Plugin.Context, "client" | "data" | "keymap" | "ui"> & {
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
    // One lookup per session for the whole module lifetime; closing the panel
    // must not make the next open ask the host again.
    const firstUser = createFirstUserMessages((input) => ctx.client.message.list(input), ctx.log);
    const releaseSlot = ctx.ui.slot({
      append: "session.panel",
      render: (input) => (
        <Show when={input.name === FLEET_PANEL}>
          <FleetPanel
            data={ctx.data}
            diff={(range) => ctx.client.session.diff(range)}
            firstUser={firstUser}
            sessionID={input.sessionID}
            width={input.width}
            log={ctx.log}
          />
        </Show>
      ),
    });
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
    return () => {
      setMounted(false);
      releaseSlot();
      ctx.ui.panel.close();
    };
  },
};
