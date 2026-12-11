/** @jsxImportSource @opentui/solid */
import type { Plugin } from "@opencode/plugin/tui";
import { For, Show, type Accessor } from "solid-js";

import type { ResourceClient } from "../client";
import { breakdown, type BreakdownGroup } from "../model/breakdown";
import {
  DETAILS_HINTS,
  detailsWidth,
  detailsWindow,
  type Selection,
  stepSelection,
  stops,
} from "../model/details-lines";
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
  readonly selected: Accessor<Selection | undefined>;
  readonly setSelected: (next: Selection | undefined) => void;
}

interface ResourceDetailsProps extends ResourceDetailsState {
  readonly client: ResourceClient;
  readonly keymap: Plugin.Context["keymap"];
  /** The terminal's columns, which decide how wide the dialog may be. */
  readonly columns: number;
  readonly theme: Plugin.Context["theme"];
}

// OpenTUI paints a span's colours from `style`, but its span prop type leaves
// that object empty, so the shape is built here instead of inline.
const mutedStyle = (theme: Plugin.Context["theme"]) => ({ fg: theme.text.muted });

/** The pid inside a drawn row line, bounded so the columns after it keep their colour. */
const PID = / · pid \d+/u;

function pidParts(line: string): readonly [string, string, string] | undefined {
  const match = PID.exec(line);
  if (match === null) return undefined;
  return [line.slice(0, match.index), match[0], line.slice(match.index + match[0].length)];
}

/** A row line keeps its ` · pid N` in the theme's muted colour; other lines pass through. */
function DetailLine(props: { readonly line: string; readonly theme: Plugin.Context["theme"] }) {
  const parts = () => pidParts(props.line);
  return (
    <text>
      <Show when={parts()} fallback={props.line}>
        {(part) => (
          <>
            {part()[0]}
            <span style={mutedStyle(props.theme)}>{part()[1]}</span>
            {part()[2]}
          </>
        )}
      </Show>
    </text>
  );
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
  const list = (): readonly Selection[] => stops(groups(), props.expanded());
  const active = (): Selection | undefined => props.selected() ?? list()[0];

  const move = (step: number): void => {
    props.setSelected(stepSelection(list(), props.selected(), step));
  };
  const toggle = (): void => {
    const at = active();
    // Space on a row is not a command, so a reader stepping through rows stays put.
    if (at === undefined || at.row !== undefined) return;
    const group = groups().find((entry) => entry.id === at.group);
    if (group === undefined || group.empty) return;
    const next = new Set(props.expanded());
    if (next.has(at.group)) next.delete(at.group);
    else next.add(at.group);
    props.setExpanded(next);
    // A group opened from nothing becomes the selection, so the next step enters its rows.
    props.setSelected({ group: at.group });
  };
  const toggleAll = (): void => {
    const openable = groups().filter((group) => !group.empty);
    const anyCollapsed = openable.some((group) => !props.expanded().has(group.id));
    props.setExpanded(anyCollapsed ? new Set(openable.map((group) => group.id)) : new Set());
  };

  props.keymap.layer(() => ({
    mode: "modal",
    commands: [
      {
        bind: "up",
        title: "Select the previous row or group",
        group: "Resource Monitor",
        run: () => move(-1),
      },
      {
        bind: "down",
        title: "Select the next row or group",
        group: "Resource Monitor",
        run: () => move(1),
      },
      {
        bind: "space",
        title: "Expand or collapse the selected group",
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
            <For each={detailsWindow(groups(), props.expanded(), active(), undefined, width())}>
              {(line) => <DetailLine line={line} theme={props.theme} />}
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
  ctx: Pick<Plugin.Context, "keymap" | "renderer" | "theme" | "ui">,
  client: ResourceClient,
  state: ResourceDetailsState,
): void {
  ctx.ui.dialog.show(
    () => (
      <ResourceDetails
        client={client}
        keymap={ctx.keymap}
        columns={ctx.renderer.width}
        theme={ctx.theme}
        {...state}
      />
    ),
    () => state.setSelected(undefined),
  );
  // The dialog is the active one once shown, so this widens the dialog just opened.
  ctx.ui.dialog.set({ size: "xlarge" });
}
