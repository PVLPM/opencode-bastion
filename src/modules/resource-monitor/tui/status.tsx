/** @jsxImportSource @opentui/solid */
import { Show } from "solid-js";

import type { ResourceClient } from "../client";
import { footerParts } from "../model/format";

/** The footer claim; nothing renders until the first sample arrives. */
export function resourceFooter(client: ResourceClient) {
  return (
    <Show when={footerParts(client.sample())}>
      {(parts) => (
        // One row that never wraps a reading: one that does not fit moves to the hidden second row,
        // whole. The empty first box lets even the CPU reading move there.
        <box flexDirection="row" flexWrap="wrap" height={1} overflow="hidden">
          <box width={0} height={1} />
          <text wrapMode="none" flexShrink={0}>
            {parts()[0]}
          </text>
          <text wrapMode="none" flexShrink={0}>
            {parts()[1]}
          </text>
        </box>
      )}
    </Show>
  );
}
