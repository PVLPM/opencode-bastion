import type { Ui } from "@opencode/plugin/gui";
import { Index, Show, createSignal, createUniqueId } from "solid-js";

import type { ResourceSource } from "../client";
import { breakdown, type BreakdownGroup, type BreakdownRow } from "../model/breakdown";
import {
  formatCpu,
  formatMemory,
  formatSystem,
  memoryPeakLabel,
  memorySeries,
  peakLabel,
  splitPid,
  totalCpu,
  totalMemory,
  windowSeries,
} from "../model/format";
import type { GroupId } from "../model/types";
import { Chart } from "./chart";
import { everyGroupExpanded, readExpanded, writeExpanded } from "./group-store";
import { MetricIcon } from "./metric-icon";

interface ResourceHeaderProps {
  readonly source: ResourceSource;
  /** The title needs the room: keep the CPU only and move the rest into the popover. */
  readonly compact: boolean;
  readonly ui: Pick<Ui, "Icon" | "Tooltip">;
}

/** A capped rail keeps a deep wrapper chain from eating the label column. */
const MAX_DEPTH = 6;

/** The pid half of a process label is secondary; the role or exe name leads. */
function PidLabel(props: { readonly text: string }) {
  const parts = () => splitPid(props.text);
  return (
    <Show when={parts()[1]} fallback={props.text}>
      {(pid) => (
        <>
          {parts()[0]}
          <span class="bn-rm__pid">{pid()}</span>
        </>
      )}
    </Show>
  );
}

/** The label and its detail line start after the rail: 14px plus 7px per level. */
function railOffset(depth: number): string {
  return `${14 + Math.min(depth, MAX_DEPTH) * 7}px`;
}

/** The row's rail: one capped 7px column per level, with a branch at the last. */
function TreeRail(props: { readonly row: BreakdownRow }) {
  const columns = (): readonly string[] => {
    const levels = Math.min(props.row.depth, MAX_DEPTH);
    const out: string[] = [];
    for (let level = 0; level < levels; level += 1) {
      if (level === levels - 1) {
        const branch = props.row.last ? "bn-rm__rail-branch--last" : "bn-rm__rail-branch";
        out.push(`bn-rm__rail-col ${branch}`);
        continue;
      }
      // Column 0 belongs to the depth-1 ancestor; the root has no drawn column.
      out.push(
        props.row.guides[level + 1] === true
          ? "bn-rm__rail-col bn-rm__rail-line"
          : "bn-rm__rail-col",
      );
    }
    return out;
  };
  return (
    <span class="bn-rm__rail" aria-hidden="true">
      <Index each={columns()}>{(name) => <span class={name()} />}</Index>
    </span>
  );
}

/**
 * The session header's compact CPU/RAM line. It renders nothing until the first
 * sample arrives, and a stale stream shows dashes rather than frozen numbers.
 * Hover or focus opens the two 60 s charts and the group breakdown; each group
 * keeps its own disclosure, and one icon button expands or collapses them all.
 */
export function ResourceHeader(props: ResourceHeaderProps) {
  const Icon = props.ui.Icon;
  const Tooltip = props.ui.Tooltip;
  const [hover, setHover] = createSignal(false);
  const [focused, setFocused] = createSignal(false);
  const [expanded, setExpanded] = createSignal<ReadonlySet<GroupId>>(
    readExpanded(window.localStorage),
  );
  const popoverId = createUniqueId();
  const open = (): boolean => hover() || focused();

  const fresh = (): boolean => props.source.sample() !== undefined && props.source.connected();
  const cpu = (): string => {
    const sample = props.source.sample();
    return sample === undefined || !fresh() ? "—" : formatCpu(totalCpu(sample));
  };
  const memory = (): string => {
    const sample = props.source.sample();
    return sample === undefined || !fresh() ? "—" : formatMemory(totalMemory(sample));
  };
  const label = (): string => {
    const head = `Resource Monitor: CPU ${cpu()}`;
    return props.compact ? head : `${head}, RAM ${memory()}`;
  };

  const groups = (): readonly BreakdownGroup[] => {
    const sample = props.source.sample();
    return sample === undefined ? [] : breakdown(sample);
  };
  const cpuSeries = (): readonly (number | undefined)[] => windowSeries(props.source.history());
  const ramSeries = (): readonly number[] => memorySeries(props.source.history());
  const allExpanded = (): boolean => everyGroupExpanded(groups(), expanded());

  const persist = (ids: ReadonlySet<GroupId>): void => {
    setExpanded(ids);
    writeExpanded(window.localStorage, ids);
  };
  const toggleGroup = (id: GroupId): void => {
    const next = new Set(expanded());
    if (next.has(id)) next.delete(id);
    else next.add(id);
    persist(next);
  };
  const toggleAll = (): void => {
    if (allExpanded()) {
      persist(new Set());
      return;
    }
    const all = new Set<GroupId>();
    for (const group of groups()) if (!group.empty) all.add(group.id);
    persist(all);
  };

  const close = (): void => {
    setHover(false);
    setFocused(false);
  };

  return (
    <Show when={props.source.sample()}>
      {(sample) => (
        <div
          class="bn-rm"
          onPointerEnter={() => setHover(true)}
          onPointerLeave={() => setHover(false)}
          onFocusIn={() => setFocused(true)}
          onFocusOut={(event) => {
            const next = event.relatedTarget;
            if (next instanceof Node && event.currentTarget.contains(next)) return;
            setFocused(false);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            close();
            if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
          }}
        >
          <button
            type="button"
            class="bn-rm__button"
            aria-expanded={open()}
            aria-controls={popoverId}
            aria-label={label()}
            onClick={() => setFocused(true)}
          >
            <span class="bn-rm__metric">
              <MetricIcon kind="cpu" class="bn-rm__icon" />
              <span class="bn-rm__cpu">{cpu()}</span>
            </span>
            <Show when={!props.compact}>
              <span class="bn-rm__metric">
                <MetricIcon kind="ram" class="bn-rm__icon" />
                <span class="bn-rm__memory">{memory()}</span>
              </span>
            </Show>
          </button>

          <Show when={open()}>
            <div id={popoverId} class="bn-rm__popover" role="dialog" aria-label="Resource Monitor">
              <div class="bn-rm__charts">
                <Chart
                  title="CPU"
                  values={cpuSeries()}
                  peak={peakLabel(cpuSeries())}
                  aria={`CPU over the last 60 seconds, ${peakLabel(cpuSeries())}`}
                />
                <Chart
                  title="RAM"
                  values={ramSeries()}
                  peak={memoryPeakLabel(ramSeries())}
                  aria={`RAM over the last 60 seconds, ${memoryPeakLabel(ramSeries())}`}
                />
                <div class="bn-rm__axis" aria-hidden="true">
                  <span>60s</span>
                  <span>now</span>
                </div>
              </div>

              <div class="bn-rm__head">
                <span class="bn-rm__head-label">Groups</span>
                <Tooltip value={allExpanded() ? "Collapse all groups" : "Expand all groups"}>
                  <button
                    type="button"
                    class="bn-rm__icon-button"
                    aria-label={allExpanded() ? "Collapse all groups" : "Expand all groups"}
                    onClick={toggleAll}
                  >
                    <Icon name={allExpanded() ? "collapse" : "expand"} size="small" />
                  </button>
                </Tooltip>
              </div>

              <ul class="bn-rm__groups">
                {/* Index keeps rows mounted while samples update; a remount would reset the host tooltip. */}
                <Index each={groups()}>
                  {(group) => {
                    const isOpen = (): boolean => expanded().has(group().id);
                    return (
                      <li class="bn-rm__group-item">
                        <button
                          type="button"
                          class="bn-rm__group"
                          aria-expanded={isOpen()}
                          disabled={group().empty}
                          onClick={() => toggleGroup(group().id)}
                        >
                          <span class="bn-rm__chevron" aria-hidden="true">
                            <Show when={!group().empty}>
                              <Icon
                                name={isOpen() ? "chevron-down" : "chevron-right"}
                                size="small"
                              />
                            </Show>
                          </span>
                          <span class="bn-rm__group-label">{group().label}</span>
                          <span class="bn-rm__num">{group().cpu}</span>
                          <span class="bn-rm__num bn-rm__num--dim">{group().memory}</span>
                        </button>
                        <Show when={isOpen() && !group().empty}>
                          <ul class="bn-rm__rows">
                            <Index each={group().rows}>
                              {(row) => (
                                <li class="bn-rm__row">
                                  <span
                                    class="bn-rm__row-label"
                                    style={{ "padding-left": railOffset(row().depth) }}
                                    title={`${row().label} · depth ${row().depth}`}
                                  >
                                    <TreeRail row={row()} />
                                    <PidLabel text={row().label} />
                                  </span>
                                  <Show
                                    when={!row().remote}
                                    fallback={<span class="bn-rm__remote">remote</span>}
                                  >
                                    <span class="bn-rm__num">{row().cpu}</span>
                                    <span class="bn-rm__num bn-rm__num--dim">{row().memory}</span>
                                  </Show>
                                  <Show when={row().detail}>
                                    {(detail) => (
                                      <div
                                        class="bn-rm__row-detail-slot"
                                        style={{ "padding-left": railOffset(row().depth) }}
                                      >
                                        <Tooltip value={<span class="bn-rm__tip">{detail()}</span>}>
                                          <span class="bn-rm__row-detail">{detail()}</span>
                                        </Tooltip>
                                      </div>
                                    )}
                                  </Show>
                                </li>
                              )}
                            </Index>
                          </ul>
                        </Show>
                      </li>
                    );
                  }}
                </Index>
              </ul>

              <p class="bn-rm__system">{formatSystem(sample())}</p>
            </div>
          </Show>
        </div>
      )}
    </Show>
  );
}
