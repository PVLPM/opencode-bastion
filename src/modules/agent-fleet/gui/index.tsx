import type { JsonValue } from "@opencode/client/promise";
import {
  Command,
  ComposerPill,
  MenuItem,
  Panel,
  Style,
  type Context,
  type SessionRef,
  usePanel,
} from "@opencode/plugin/gui";
import { createEffect, createRoot, createSignal, onCleanup } from "solid-js";

import type { Cleanup, Module } from "../../../shared/module";
import { createFleetSource } from "../data/fleet-source";
import { parsePriceTable, type PriceTable } from "../model/pricing";
import { FleetPanel } from "./fleet-panel";
import { pillView } from "./pill";
import radar from "./radar.css?inline";
import styles from "./styles.css?inline";

const PANEL_ID = "fleet";
const FLEET_TAB = { id: PANEL_ID, title: "Agent Fleet" } as const;

async function fetchPrices(): Promise<PriceTable> {
  const response = await fetch("https://models.dev/api.json");
  if (!response.ok) throw new Error(`models.dev ${response.status}`);
  // The body is external JSON: decode its shape before use.
  const payload: JsonValue = await response.json();
  const table = parsePriceTable(payload);
  if (table === undefined) throw new Error("models.dev returned an unexpected body");
  return table;
}

function revealFleet(ctx: FleetGuiContext, session: SessionRef | undefined): void {
  if (session === undefined) return;
  const key = `${ctx.id}:${PANEL_ID}`;
  if (ctx.layout.state(key, session) !== "visible") ctx.layout.open(key, session);
}

/**
 * Withdraws every registration, then disposes the root. A throwing
 * registration does not skip the rest; the caller gets the rejection.
 */
function withdrawAll(cleanups: readonly Cleanup[], dispose: () => void): Promise<void> {
  const pending: Promise<void>[] = [];
  try {
    for (const cleanup of cleanups) {
      try {
        const result = cleanup();
        if (result !== undefined) pending.push(result);
      } catch (cause) {
        pending.push(Promise.reject(cause));
      }
    }
  } finally {
    dispose();
  }
  return Promise.all(pending).then(() => undefined);
}

export type FleetGuiContext = Pick<Context, "add" | "id" | "layout" | "sessions" | "tabs" | "ui">;

export const agentFleetGui: Module<FleetGuiContext> = {
  id: "agentFleet",
  setup(ctx) {
    return createRoot((dispose) => {
      const cleanups: Cleanup[] = [];
      try {
        const [panelVisible, setPanelVisible] = createSignal(false);
        const source = createFleetSource({
          current: () => ctx.sessions.current(),
          openTab: (server, id) => ctx.tabs.open({ server, id }, { focus: true }),
          fetchPrices,
          visible: panelVisible,
        });
        const openFleet = () => revealFleet(ctx, ctx.sessions.current());

        cleanups.push(ctx.add(Style, `${radar}\n${styles}`));

        cleanups.push(
          ctx.add(ComposerPill, {
            id: "agent-status",
            show: (input) => {
              if (ctx.sessions.current()?.key !== input.session.key) return undefined;
              const view = pillView(source.fleet());
              if (view === undefined) return undefined;
              return { ...view, title: "Agent Status", run: () => revealFleet(ctx, input.session) };
            },
          }),
        );

        cleanups.push(
          ctx.add(Panel, {
            id: PANEL_ID,
            region: "side",
            list: (input) => (input.open.includes(PANEL_ID) ? [FLEET_TAB] : []),
            render: () => {
              const panel = usePanel();
              createEffect(() => setPanelVisible(panel.visible()));
              onCleanup(() => setPanelVisible(false));
              return (
                <FleetPanel
                  fleet={source.fleet()}
                  lanes={source.lanes()}
                  beams={source.beams()}
                  now={source.now()}
                  onOpen={source.open}
                  canOpen={source.canOpen}
                  ui={ctx.ui}
                />
              );
            },
          }),
        );

        cleanups.push(
          ctx.add(Command, {
            id: "open-fleet",
            title: "Open Agent Fleet",
            description: "Show the orchestrator and its subagents in the side region",
            keywords: "agents subagents fleet status orchestrator",
            section: "navigation",
            group: "Navigation",
            run: openFleet,
          }),
        );

        cleanups.push(
          ctx.add(MenuItem, {
            menu: "session.panel",
            id: "open-fleet",
            title: "Agent Fleet",
            icon: "sessions-stack",
            run: openFleet,
          }),
        );

        return () => withdrawAll(cleanups, dispose);
      } catch (cause) {
        // The setup error is the one the host reports; a rollback failure must not replace it.
        void withdrawAll(cleanups, dispose).catch(() => undefined);
        throw cause;
      }
    });
  },
};
