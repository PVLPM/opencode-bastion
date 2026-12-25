/** @jsxImportSource @opentui/solid */
import { For, Show, createMemo, type JSX } from "solid-js";
import type { Plugin } from "@opencode/plugin/tui";

import type { TuiFleetCaches } from "./caches";
import { createTuiFleetSource, type TuiFleetData } from "./source";
import { tuiFleetView, type TuiAgentRow, type TuiLine, type TuiTone } from "./view";

export interface FleetPanelProps {
  readonly data: TuiFleetData;
  readonly caches: TuiFleetCaches;
  readonly sessionID: string;
  readonly width: number;
  readonly theme: Plugin.Context["theme"];
  readonly log: (message: string, cause: unknown) => void;
}

/** The host terminal theme painted with the panel's semantic tones. */
function toneColor(theme: Plugin.Context["theme"], tone: TuiTone) {
  switch (tone) {
    case "running":
      return theme.hue.accent[500];
    case "waiting":
      return theme.text.feedback.warning.base;
    case "failed":
      return theme.text.feedback.error.base;
    case "done":
    case "muted":
      return theme.text.muted;
    case "unknown":
    case "faint":
      return theme.text.faint;
    case "text":
      return theme.text.base;
  }
}

/** A host theme colour, as the theme resolves it for the active mode. */
type TuiColor = Plugin.Context["theme"]["text"]["base"];

// OpenTUI paints a span's colours and attributes from `style`, but its span prop
// type leaves that object empty, so the shape is built here instead of inline.
const spanStyle = (fg: TuiColor, bold: boolean) => ({ fg, bold });

function Segments(props: { readonly line: TuiLine; readonly theme: Plugin.Context["theme"] }) {
  return (
    <For each={props.line.segments}>
      {(segment) => (
        <span style={spanStyle(toneColor(props.theme, segment.tone), segment.bold)}>
          {segment.text}
        </span>
      )}
    </For>
  );
}

function Line(props: { readonly line: TuiLine; readonly theme: Plugin.Context["theme"] }) {
  return (
    <text>
      <Segments line={props.line} theme={props.theme} />
    </text>
  );
}

/** A titled group: one blank row, the section heading, then its rows. */
function Section(props: {
  readonly header: TuiLine | undefined;
  readonly theme: Plugin.Context["theme"];
  readonly children: JSX.Element;
}) {
  return (
    <Show when={props.header}>
      {(header) => (
        <>
          <box height={1} />
          <Line line={header()} theme={props.theme} />
          {props.children}
        </>
      )}
    </Show>
  );
}

function AgentBlock(props: { readonly row: TuiAgentRow; readonly theme: Plugin.Context["theme"] }) {
  return (
    <box flexDirection="column">
      <Line line={props.row.head} theme={props.theme} />
      <Show when={props.row.detail}>
        {(detail) => <Line line={detail()} theme={props.theme} />}
      </Show>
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
      <Line line={view().header} theme={props.theme} />
      <Show when={view().costNote}>{(note) => <Line line={note()} theme={props.theme} />}</Show>
      <Show when={view().root}>
        {(row) => (
          <>
            <box height={1} />
            <AgentBlock row={row()} theme={props.theme} />
          </>
        )}
      </Show>
      <Show when={view().active.length > 0}>
        <box height={1} />
        <For each={view().active}>{(row) => <AgentBlock row={row} theme={props.theme} />}</For>
      </Show>
      <Section header={view().finishedHeader} theme={props.theme}>
        <For each={view().finished}>{(row) => <AgentBlock row={row} theme={props.theme} />}</For>
      </Section>
      <Section header={view().lanesHeader} theme={props.theme}>
        <For each={view().lanes}>{(line) => <Line line={line} theme={props.theme} />}</For>
      </Section>
    </box>
  );
}
