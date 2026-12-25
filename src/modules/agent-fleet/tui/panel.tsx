/** @jsxImportSource @opentui/solid */
import { For, Index, Show, createMemo, createSignal, onCleanup, type JSX } from "solid-js";
import type { Plugin } from "@opencode/plugin/tui";

import { COST_EXPLANATION } from "../model/cost-copy";
import type { TuiFleetCaches } from "./caches";
import { createTuiFleetSource, type TuiFleetData } from "./source";
import {
  SIDE_GAP,
  tuiFleetView,
  type TuiAgentRow,
  type TuiLine,
  type TuiRow,
  type TuiTone,
} from "./view";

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

function Segments(props: {
  readonly segments: TuiLine["segments"];
  readonly theme: Plugin.Context["theme"];
}) {
  return (
    <For each={props.segments}>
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
      <Segments segments={props.line.segments} theme={props.theme} />
    </text>
  );
}

/** The `~` cost itself. One that goes away under the pointer also reports it leaving. */
function EstimatedCost(props: {
  readonly segments: TuiLine["segments"];
  readonly theme: Plugin.Context["theme"];
  readonly onHover: (hovered: boolean) => void;
}) {
  onCleanup(() => props.onHover(false));
  return (
    <text onMouseOver={() => props.onHover(true)} onMouseOut={() => props.onHover(false)}>
      <Segments segments={props.segments} theme={props.theme} />
    </text>
  );
}

/** One line whose `~` cost, if it has one, reports the pointer entering and leaving it. */
function CostLine(props: {
  readonly line: TuiLine;
  readonly theme: Plugin.Context["theme"];
  readonly onHover: (hovered: boolean) => void;
}) {
  const at = createMemo(() => props.line.segments.findIndex((segment) => segment.estimated));
  return (
    <Show when={at() >= 0} fallback={<Line line={props.line} theme={props.theme} />}>
      <box flexDirection="row">
        <text>
          <Segments segments={props.line.segments.slice(0, at())} theme={props.theme} />
        </text>
        <EstimatedCost
          segments={props.line.segments.slice(at(), at() + 1)}
          theme={props.theme}
          onHover={props.onHover}
        />
        <text>
          <Segments segments={props.line.segments.slice(at() + 1)} theme={props.theme} />
        </text>
      </box>
    </Show>
  );
}

/**
 * Lines whose `~` cost explains itself while the pointer is on it. The tip floats under the last
 * line, so it moves nothing; the block rises above the later ones while the tip is open.
 */
function CostBlock(props: {
  readonly height: number;
  readonly theme: Plugin.Context["theme"];
  readonly children: (onHover: (hovered: boolean) => void) => JSX.Element;
}) {
  const [hovered, setHovered] = createSignal(false);
  return (
    <box flexDirection="column" flexShrink={0} zIndex={hovered() ? 1 : 0}>
      {props.children(setHovered)}
      <Show when={hovered()}>
        <box
          position="absolute"
          top={props.height}
          left={0}
          right={0}
          paddingLeft={1}
          paddingRight={1}
          backgroundColor={props.theme.background.surface.overlay}
        >
          <text fg={props.theme.text.base}>{COST_EXPLANATION}</text>
        </box>
      </Show>
    </box>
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
  const rows = () =>
    [props.row.head, props.row.work, props.row.meta].filter(
      (row): row is TuiRow => row !== undefined,
    );
  return (
    <CostBlock height={rows().length} theme={props.theme}>
      {(onHover) => (
        <Index each={rows()}>
          {(row) => (
            <box flexDirection="row" height={1} gap={row().right.text === "" ? 0 : SIDE_GAP}>
              <box flexGrow={1} flexBasis={0} minWidth={0} height={1} overflow="hidden">
                <Line line={row().left} theme={props.theme} />
              </box>
              <box flexShrink={0}>
                <CostLine line={row().right} theme={props.theme} onHover={onHover} />
              </box>
            </box>
          )}
        </Index>
      )}
    </CostBlock>
  );
}

/**
 * Agents with a blank row between them. Keyed by position, so the one-second clock updates the
 * lines in place and an open tip stays open.
 */
function AgentList(props: {
  readonly rows: readonly TuiAgentRow[];
  readonly theme: Plugin.Context["theme"];
}) {
  return (
    <Index each={props.rows}>
      {(row, index) => (
        <>
          <Show when={index > 0}>
            <box height={1} />
          </Show>
          <AgentBlock row={row()} theme={props.theme} />
        </>
      )}
    </Index>
  );
}

/** The Agent Fleet session panel: header, orchestrator, active, finished, lanes. */
export function FleetPanel(props: FleetPanelProps) {
  const source = createTuiFleetSource(props.data, () => props.sessionID, {
    lineRefresh: props.caches.lineRefresh,
    firstUser: props.caches.firstUser,
    usageHistory: props.caches.usageHistory,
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
      <CostBlock height={1} theme={props.theme}>
        {(onHover) => <CostLine line={view().header} theme={props.theme} onHover={onHover} />}
      </CostBlock>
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
        <AgentList rows={view().active} theme={props.theme} />
      </Show>
      <Section header={view().finishedHeader} theme={props.theme}>
        <AgentList rows={view().finished} theme={props.theme} />
      </Section>
      <Section header={view().lanesHeader} theme={props.theme}>
        <For each={view().lanes}>{(line) => <Line line={line} theme={props.theme} />}</For>
      </Section>
    </box>
  );
}
