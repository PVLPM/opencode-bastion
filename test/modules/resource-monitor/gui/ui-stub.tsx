import type { Ui, UiIconProps, UiTooltipProps } from "@opencode/plugin/gui";

/** The two host components the header may use, reduced to inert test doubles. */
export const uiStub: Pick<Ui, "Icon" | "Tooltip"> = {
  Icon: (props: UiIconProps) => <svg data-icon={props.name} class={props.class} />,
  // The tooltip's text is an attribute here, so a test can read what it would show.
  Tooltip: (props: UiTooltipProps) => (
    <span data-tooltip={String(props.value)}>{props.children}</span>
  ),
};
