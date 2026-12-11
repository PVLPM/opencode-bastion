/**
 * The host's icon set has no CPU or memory mark, so these two follow its
 * drawing style: a 16px box, 1.5px currentColor strokes, round joins, no fill.
 */
export function MetricIcon(props: { kind: "cpu" | "ram"; class?: string }) {
  return (
    <svg
      class={props.class}
      viewBox="0 0 16 16"
      width="12"
      height="12"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      {props.kind === "cpu" ? (
        <g>
          <rect x="3.5" y="3.5" width="9" height="9" rx="1.5" />
          <rect x="6.5" y="6.5" width="3" height="3" rx="0.5" />
          <path d="M6 3.5V1.5M10 3.5V1.5M6 14.5v-2M10 14.5v-2M3.5 6h-2M3.5 10h-2M14.5 6h-2M14.5 10h-2" />
        </g>
      ) : (
        <g>
          <rect x="1.5" y="4.5" width="13" height="7" rx="1.5" />
          <path d="M4 11.5v2M6.5 11.5v2M9.5 11.5v2M12 11.5v2" />
        </g>
      )}
    </svg>
  );
}
