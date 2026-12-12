import type {
  IconName,
  Ui,
  UiIconProps,
  UiLoaderProps,
  UiTooltipProps,
} from "@opencode/plugin/gui";
import { Show, createSignal, onCleanup, onMount } from "solid-js";
import { Portal } from "solid-js/web";

function iconPath(name: IconName): string {
  switch (name) {
    case "shield":
      return "M8 1.8 13 3.5v4c0 3.2-2.1 5.9-5 6.9-2.9-1-5-3.7-5-6.9v-4L8 1.8Z";
    case "chevron-down":
      return "M4 6.5 8 10.5 12 6.5";
    case "chevron-right":
      return "M6.5 4 10.5 8 6.5 12";
    case "expand":
      return "M8 2.4v3.8M8 2.4 6 4.4M8 2.4l2 2M8 13.6V9.8M8 13.6l-2-2M8 13.6l2-2";
    case "collapse":
      return "M8 2.4v3.8M6 4.4 8 6.2l2-1.8M8 13.6V9.8M6 11.8l2-1.8 2 1.8";
    case "circle-exclamation":
      return "M8 2.2a5.8 5.8 0 1 0 0 11.6A5.8 5.8 0 0 0 8 2.2ZM8 5.6v3.3M8 11.1v.1";
    case "circle-x":
      return "M8 2.2a5.8 5.8 0 1 0 0 11.6A5.8 5.8 0 0 0 8 2.2ZM6.1 6.1l3.8 3.8M9.9 6.1l-3.8 3.8";
    case "check-small":
      return "M3.4 8.4 6.3 11.3 12.6 4.9";
    case "dash":
      return "M4 8h8";
    case "minus":
      return "M4 8h8";
    case "plus":
      return "M8 4v8M4 8h8";
    case "sessions-stack":
      return "M3 5.2h10M3 8h10M3 10.8h6";
    default:
      return "M8 3a5 5 0 1 0 0 10A5 5 0 0 0 8 3Z";
  }
}

function iconSize(size: UiIconProps["size"]): number {
  switch (size) {
    case "small":
      return 14;
    case "large":
      return 20;
    default:
      return 16;
  }
}

/**
 * The host's tooltip is a portal in the top layer, so a scroll container cannot
 * clip it. This stand-in portals a fixed bubble, opens above the trigger and
 * flips below near the top of the viewport, clamps to the sides, and wraps at
 * the same 320 px bound as the real compact tooltip.
 */
function PreviewTooltip(props: UiTooltipProps) {
  const [open, setOpen] = createSignal(false);
  const [spot, setSpot] = createSignal({ left: 0, top: 0, below: 0, up: false, width: 320 });
  let trigger: HTMLSpanElement | undefined;

  const hide = (): void => setOpen(false);
  const show = (): void => {
    if (trigger === undefined) return;
    const rect = trigger.getBoundingClientRect();
    const width = Math.min(320, window.innerWidth - 24);
    setSpot({
      left: Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)),
      top: rect.top - 6,
      below: rect.bottom + 6,
      up: rect.top > 108,
      width,
    });
    setOpen(true);
  };
  onMount(() => {
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    onCleanup(() => {
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
    });
  });

  return (
    <>
      <span
        ref={trigger}
        class="pv-tip"
        onPointerEnter={show}
        onPointerLeave={hide}
        onFocusIn={show}
        onFocusOut={hide}
      >
        {props.children}
      </span>
      <Show when={open()}>
        <Portal>
          <span
            class="pv-tip-bubble"
            role="tooltip"
            style={{
              left: `${spot().left}px`,
              "max-width": `${spot().width}px`,
              top: `${spot().up ? spot().top : spot().below}px`,
              transform: spot().up ? "translateY(-100%)" : "none",
            }}
          >
            {props.value}
          </span>
        </Portal>
      </Show>
    </>
  );
}

export const ui: Pick<Ui, "Icon" | "Tooltip" | "Loader"> = {
  Icon: (props: UiIconProps) => (
    <svg
      class={props.class}
      viewBox="0 0 16 16"
      width={iconSize(props.size)}
      height={iconSize(props.size)}
      fill="none"
      stroke="currentColor"
      stroke-width="1.4"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d={iconPath(props.name)} />
    </svg>
  ),
  Tooltip: (props: UiTooltipProps) => <PreviewTooltip {...props} />,
  Loader: (props: UiLoaderProps) => <span class={props.class} data-preview-loader="true" />,
};
