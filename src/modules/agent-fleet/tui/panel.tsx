/** @jsxImportSource @opentui/solid */
import { For, Show, createMemo } from "solid-js";

import type { TuiFleetCaches } from "./caches";
import { createTuiFleetSource, type TuiFleetData } from "./source";
import { tuiFleetView, type TuiAgentRow } from "./view";

export interface FleetPanelProps {
  readonly data: TuiFleetData;
  readonly caches: TuiFleetCaches;
  readonly sessionID: string;
  readonly width: number;
  readonly log: (message: string, cause: unknown) => void;
}

function AgentBlock(props: { readonly row: TuiAgentRow }) {
  return (
    <box flexDirection="column">
      <text>{props.row.head}</text>
      <Show when={props.row.detail}>{(detail) => <text>{detail()}</text>}</Show>
    </box>
  );
}

/** The Agent Fleet session panel: header, orchestrator, active, finished, lanes. */
export function FleetPanel(props: FleetPanelProps) {
  const source = createTuiFleetSource(props.data, () => props.sessionID, {
    lineRefresh: props.caches.lineRefresh,
    firstUser: props.caches.firstUser,
    fetchPrices: props.caches.fetchPrices,
    log: props.log,
  });
  // `width` includes the host panel's chrome and this box's one-column padding.
  const textWidth = () => Math.max(1, props.width - 6);
  const view = createMemo(() =>
    tuiFleetView(source.fleet(), source.lanes(), source.now(), textWidth()),
  );
  return (
    <box flexDirection="column" padding={1}>
      <text>{view().header}</text>
      <Show when={view().root}>{(row) => <AgentBlock row={row()} />}</Show>
      <For each={view().active}>{(row) => <AgentBlock row={row} />}</For>
      <Show when={view().finished.length > 0}>
        <text>Finished ({view().finished.length})</text>
      </Show>
      <For each={view().finished}>{(row) => <AgentBlock row={row} />}</For>
      <Show when={view().lanes.length > 0}>
        <text>Lanes</text>
      </Show>
      <For each={view().lanes}>{(line) => <text>{line}</text>}</For>
    </box>
  );
}
