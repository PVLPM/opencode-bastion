import type { RpcClient } from "@opencode/client/promise";
import { createEffect, createRoot, onCleanup } from "solid-js";

import type { BastionRpc } from "../rpc";
import { parseSettings, type Settings, type StoredValue } from "./settings";

/** The settings contract as `ctx.client.rpc(BastionRpc)` returns it. */
export type SettingsRpc = RpcClient<typeof BastionRpc>;

/**
 * Reads the stored settings and follows their changes. Nothing is delivered
 * before the first successful read, so no module mounts while the server part
 * is unavailable. `rpc` is read inside the effect because the host hands out a
 * new client after its server restarts; a failure is logged once and retried
 * then, without a timer.
 */
export function watchSettings(
  rpc: () => SettingsRpc,
  onSettings: (settings: Settings) => void,
  log: (message: string, cause: unknown) => void,
): () => void {
  let unsubscribe: (() => void) | undefined;
  const stop = createRoot((dispose) => {
    createEffect(() => {
      const client = rpc();
      let current = true;
      onCleanup(() => {
        current = false;
      });
      void (async () => {
        try {
          const value = await client["settings.get"]({});
          if (!current) return;
          unsubscribe?.();
          unsubscribe = client.events.on("settings.changed", (event) => {
            // SAFETY: RPC event data crosses the wire as JSON; parseSettings validates its shape.
            onSettings(parseSettings(event.data as StoredValue | undefined));
          });
          // SAFETY: RPC output crosses the wire as JSON; parseSettings validates its shape.
          onSettings(parseSettings(value as StoredValue | undefined));
        } catch (cause) {
          if (current) log("settings.get failed", cause);
        }
      })();
    });
    return dispose;
  });
  return () => {
    stop();
    unsubscribe?.();
    unsubscribe = undefined;
  };
}
