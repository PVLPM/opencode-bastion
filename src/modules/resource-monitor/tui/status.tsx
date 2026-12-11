/** @jsxImportSource @opentui/solid */
import { Show } from "solid-js";

import type { ResourceClient } from "../client";
import { footerLine } from "../model/format";

/** The footer claim; nothing renders until the first sample arrives. */
export function resourceFooter(client: ResourceClient) {
  return <Show when={footerLine(client.sample())}>{(line) => <text>{line()}</text>}</Show>;
}
