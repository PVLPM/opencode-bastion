/** @jsxImportSource @opentui/solid */
import type { Plugin } from "@opencode/plugin/tui";
import { For, Show, type Accessor } from "solid-js";

import type { ResourceClient } from "../client";
import { breakdown, type BreakdownGroup } from "../model/breakdown";
import { DETAILS_HINTS, detailsWidth, detailsWindow } from "../model/details-lines";
import {
  formatCpu,
  formatMemory,
  formatSystem,
  memoryPeakLabel,
  memorySeries,
  peakLabel,
  sparkline,
  totalCpu,
  totalMemory,
  windowSeries,
} from "../model/format";
import type { GroupId } from "../model/types";

export interface ResourceDetailsState {
  readonly expanded: Accessor<ReadonlySet<GroupId>>;
  readonly setExpanded: (next: ReadonlySet<GroupId>) => void;
  readonly selected: Accessor<GroupId | undefined>;
  readonly setSelected: (id: GroupId | undefined) => void;
}

interface ResourceDetailsProps extends ResourceDetailsState {
  readonly client: ResourceClient;
  readonly keymap: Plugin.Context["keymap"];
  /** The terminal's columns, which decide how wide the dialog may be. */
  readonly columns: number;
}

/**
 * The TUI's 60 s window, the group breakdown and its keys. The modal layer is
 * created inside the dialog's owner, so its bindings live exactly as long as
 * the dialog; the host already closes it on Escape.
 */
function ResourceDetails(props: ResourceDetailsProps) {
  const groups = (): readonly BreakdownGroup[] => {
    const sample = props.client.sample();
    return sample === undefined ? [] : breakdown(sample);
  };
  const width = (): number => detailsWidth(props.columns);
  const selectable = (): readonly BreakdownGroup[] => groups().filter((group) => !group.empty);
  const activeId = (): GroupId | undefined => props.selected() ?? selectable()[0]?.id;

  const move = (step: number): void => {
    const list = selectable();
    if (list.length === 0) return;
    const current = activeId();
    const index = list.findIndex((group) => group.id === current);
    const next = list[Math.min(list.length - 1, Math.max(0, (index < 0 ? 0 : index) + step))];
    if (next !== undefined) props.setSelected(next.id);
  };
  const toggle = (): void => {
    const id = activeId();
    if (id === undefined) return;
    const group = groups().find((entry) => entry.id === id);
    if (group === undefined || group.empty) return;
    const next = new Set(props.expanded());
    if (next.has(id)) next.delete(id);
    else next.add(id);
    props.setExpanded(next);
  };
  const toggleAll = (): void => {
    const list = selectable();
    const anyCollapsed = list.some((group) => !props.expanded().has(group.id));
    props.setExpanded(anyCollapsed ? new Set(list.map((group) => group.id)) : new Set());
  };

  props.keymap.layer(() => ({
    mode: "modal",
    commands: [
      {
        bind: "up",
        title: "Select the previous group",
        group: "Resource Monitor",
        run: () => move(-1),
      },
      {
        bind: "down",
        title: "Select the next group",
        group: "Resource Monitor",
        run: () => move(1),
      },
      {
        bind: "space",
        title: "Expand or collapse the group",
        group: "Resource Monitor",
        run: toggle,
      },
      {
        bind: "a",
        title: "Expand or collapse all groups",
        group: "Resource Monitor",
        run: toggleAll,
      },
    ],
  }));

  return (
    <box flexDirection="column" width={width() + 2} padding={0}>
      <text>Resource Monitor</text>
      <Show when={props.client.sample()}>
        {(sample) => (
          <box flexDirection="column">
            <text>{`CPU ${formatCpu(totalCpu(sample()))} · RAM ${formatMemory(totalMemory(sample()))}`}</text>
            <text>{formatSystem(sample())}</text>
            <text> </text>
            <text>{`CPU  ${peakLabel(windowSeries(props.client.history()))}`}</text>
            <text>{sparkline(windowSeries(props.client.history()))}</text>
            <text>{`RAM  ${memoryPeakLabel(memorySeries(props.client.history()))}`}</text>
            <text>{sparkline(memorySeries(props.client.history()))}</text>
            <text> </text>
            <For each={detailsWindow(groups(), props.expanded(), activeId(), undefined, width())}>
              {(line) => <text>{line}</text>}
            </For>
            <text> </text>
            <text>{DETAILS_HINTS}</text>
          </box>
        )}
      </Show>
    </box>
  );
}

/** Opens the details dialog; the xlarge size keeps the 60 s sparkline on one line. */
export function openResourceDetails(
  ctx: Pick<Plugin.Context, "keymap" | "renderer" | "ui">,
  client: ResourceClient,
  state: ResourceDetailsState,
): void {
  ctx.ui.dialog.show(
    () => (
      <ResourceDetails
        client={client}
        keymap={ctx.keymap}
        columns={ctx.renderer.width}
        {...state}
      />
    ),
    () => state.setSelected(undefined),
  );
  // The dialog is the active one once shown, so this widens the dialog just opened.
  ctx.ui.dialog.set({ size: "xlarge" });
}
