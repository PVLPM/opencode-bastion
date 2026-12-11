import { Slot, Style } from "@opencode/plugin/gui";

import type { Module } from "../../../shared/module";
import type { ResourceMonitorGuiContext } from "./slot";
import { ResourceSlot } from "./slot";
import styles from "./styles.css?inline";

export const resourceMonitorGui: Module<ResourceMonitorGuiContext> = {
  id: "resourceMonitor",
  setup(ctx) {
    const style = ctx.add(Style, styles);
    try {
      const slot = ctx.add(Slot, {
        at: "session.header",
        render: (input) => <ResourceSlot ctx={ctx} compact={input.compact} />,
      });
      return () => {
        slot();
        style();
      };
    } catch (cause) {
      // A failed registration must not leave the stylesheet behind.
      style();
      throw cause;
    }
  },
};
