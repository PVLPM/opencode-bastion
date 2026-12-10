import { For } from "solid-js";

import { chartSegments } from "../model/format";

const WIDTH = 200;
const HEIGHT = 34;
/** Three interior vertical rules over the shared 60 s axis. */
const GRID_COLUMNS = [0.25, 0.5, 0.75];

/**
 * One series over the shared 60 s axis: a light grid, the line, and the two
 * scale labels on the left. The y-axis is the window's own peak, and the
 * aria-label states it, so the drawn scale is never implied.
 */
export function Chart(props: {
  readonly title: string;
  readonly values: readonly (number | undefined)[];
  readonly aria: string;
  readonly peak: string;
}) {
  return (
    <div class="bn-rm__series">
      <span class="bn-rm__series-label">{props.title}</span>
      <span class="bn-rm__scale" aria-hidden="true">
        <span>{props.peak}</span>
        <span>0</span>
      </span>
      <svg
        class="bn-rm__chart"
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={props.aria}
      >
        <g class="bn-rm__grid" aria-hidden="true">
          <path d={`M 0 0.5 H ${WIDTH}`} />
          <path d={`M 0 ${HEIGHT - 0.5} H ${WIDTH}`} />
          <For each={GRID_COLUMNS}>
            {(share) => <path d={`M ${share * WIDTH} 0 V ${HEIGHT}`} />}
          </For>
        </g>
        <For each={chartSegments(props.values, WIDTH, HEIGHT)}>
          {(segment) => (
            <path
              class="bn-rm__line"
              d={segment}
              fill="none"
              vector-effect="non-scaling-stroke"
              stroke-linejoin="round"
              stroke-linecap="round"
            />
          )}
        </For>
      </svg>
    </div>
  );
}
