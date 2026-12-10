import { For, Show, createSignal } from "solid-js";

import type { ResourceSource } from "../client";
import {
  formatCpu,
  formatMemory,
  formatSystem,
  linkLine,
  peakLabel,
  totalCpu,
  totalMemory,
  windowSeries,
} from "../model/format";
import { GROUP_LABEL } from "../model/types";
import { Chart } from "./chart";

interface ResourceHeaderProps {
  readonly source: ResourceSource;
  /** The title needs the room: keep the CPU only and move the rest into the popover. */
  readonly compact: boolean;
}

/**
 * The session header's compact CPU/RAM line. It renders nothing until the first
 * sample arrives, and a stale stream shows dashes rather than frozen numbers.
 * Hover or focus opens the 60 s chart and the group breakdown.
 */
export function ResourceHeader(props: ResourceHeaderProps) {
  const [hover, setHover] = createSignal(false);
  const [focused, setFocused] = createSignal(false);
  const open = (): boolean => hover() || focused();
  const close = (): void => {
    setHover(false);
    setFocused(false);
  };

  const fresh = (): boolean => props.source.sample() !== undefined && props.source.connected();
  const cpu = (): string => {
    const sample = props.source.sample();
    return sample === undefined || !fresh() ? "—" : formatCpu(totalCpu(sample));
  };
  const memory = (): string => {
    const sample = props.source.sample();
    return sample === undefined || !fresh() ? "—" : formatMemory(totalMemory(sample));
  };
  const series = (): readonly (number | undefined)[] => windowSeries(props.source.history());
  const label = (): string => {
    const head = `Resource Monitor: CPU ${cpu()}`;
    return props.compact ? head : `${head}, RAM ${memory()}`;
  };

  return (
    <Show when={props.source.sample()}>
      {(sample) => (
        <div class="bn-rm">
          <button
            type="button"
            class="bn-rm__button"
            aria-expanded={open()}
            aria-label={label()}
            onPointerEnter={() => setHover(true)}
            onPointerLeave={() => setHover(false)}
            onFocusIn={() => setFocused(true)}
            onFocusOut={() => setFocused(false)}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              close();
              event.currentTarget.blur();
            }}
          >
            <span class="bn-rm__cpu">{cpu()}</span>
            <Show when={!props.compact}>
              <span class="bn-rm__memory">{memory()}</span>
            </Show>
          </button>

          <Show when={open()}>
            <div class="bn-rm__popover" role="dialog" aria-label="Resource Monitor">
              <p class="bn-rm__peak">{peakLabel(series())}</p>
              <Chart values={series()} />
              <ul class="bn-rm__groups">
                <For each={sample().groups}>
                  {(group) => (
                    <li class="bn-rm__group">
                      <span class="bn-rm__group-label">
                        {GROUP_LABEL[group.id]}
                        <Show when={group.id === "shared"}>
                          <span class="bn-rm__tag" title="Also used by other apps">
                            shared
                          </span>
                        </Show>
                      </span>
                      <span class="bn-rm__group-cpu">{formatCpu(group.cpuPct)}</span>
                      <span class="bn-rm__group-memory">{formatMemory(group.memory)}</span>
                    </li>
                  )}
                </For>
              </ul>
              <p class="bn-rm__system">{formatSystem(sample())}</p>
              <Show when={props.source.links().length > 0}>
                <ul class="bn-rm__links">
                  <For each={props.source.links()}>{(link) => <li>{linkLine(link)}</li>}</For>
                </ul>
              </Show>
            </div>
          </Show>
        </div>
      )}
    </Show>
  );
}
