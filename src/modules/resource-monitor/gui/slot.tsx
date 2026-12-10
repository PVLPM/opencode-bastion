import type { Context } from "@opencode/plugin/gui";
import { onCleanup } from "solid-js";

import { BastionRpc } from "../../../rpc";
import type { StoredValue } from "../../../shared/settings";
import { createResourceClient } from "../client";
import { ResourceHeader } from "./header";

const log = (message: string, cause: unknown): void => {
  console.error(`[bastion] ${message}`, cause);
};

export type ResourceMonitorGuiContext = Pick<Context, "add" | "client" | "ui">;

/**
 * One mounted header slot owns one subscription: the client lives exactly as
 * long as the slot, so an unmounted Desktop stops sampling (D12/D21).
 */
export function ResourceSlot(props: { ctx: ResourceMonitorGuiContext; compact: boolean }) {
  const client = createResourceClient({
    client: crypto.randomUUID(),
    rpc: () => props.ctx.client.rpc(BastionRpc),
    // SAFETY: the host's config documents are plain JSON; parseConfig re-validates every field it reads.
    config: async () => (await props.ctx.client.config.get()) as StoredValue,
    log,
  });
  onCleanup(client.dispose);
  return <ResourceHeader source={client} compact={props.compact} ui={props.ctx.ui} />;
}
