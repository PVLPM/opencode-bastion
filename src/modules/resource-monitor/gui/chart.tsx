import { For } from "solid-js";

import { chartSegments, peakLabel } from "../model/format";

const WIDTH = 220;
const HEIGHT = 48;

/** The 60 s window as a line; runs of unknown samples leave gaps. */
export function Chart(props: { values: readonly (number | undefined)[] }) {
  return (
    <svg
      class="bn-rm__chart"
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      width={WIDTH}
      height={HEIGHT}
      role="img"
      aria-label={`CPU over the last 60 seconds, ${peakLabel(props.values)}`}
    >
      <For each={chartSegments(props.values, WIDTH, HEIGHT)}>
        {(segment) => (
          <path
            d={segment}
            fill="none"
            vector-effect="non-scaling-stroke"
            stroke-linejoin="round"
            stroke-linecap="round"
          />
        )}
      </For>
    </svg>
  );
}
