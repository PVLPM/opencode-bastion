import type { Ui, UiIconProps, UiTooltipProps } from "@opencode/plugin/gui";

/** The two host components the header may use, reduced to inert test doubles. */
export const uiStub: Pick<Ui, "Icon" | "Tooltip"> = {
  Icon: (props: UiIconProps) => <svg data-icon={props.name} class={props.class} />,
  // The value renders beside the trigger, so a test can read its element and text.
  Tooltip: (props: UiTooltipProps) => (
    <span>
      {props.children}
      <span data-tooltip-value>{props.value}</span>
    </span>
  ),
};
