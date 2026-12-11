import type { RpcClient } from "@opencode/client/promise";
import { createEffect, createRoot, onCleanup } from "solid-js";

import type { BastionRpc } from "../rpc";
import { parseSettings, type Settings, type StoredValue } from "./settings";

/** The settings contract as `ctx.client.rpc(BastionRpc)` returns it. */
export type SettingsRpc = RpcClient<typeof BastionRpc>;

/**
 * Follows the stored settings. It subscribes to changes before reading the
 * stored value: on a cold start the read can fail before the server part has
 * registered, and the announcement that follows registration is the first
 * answer. A failed read is logged once and not retried by a timer; `rpc` is
 * read inside the effect because the host hands out a new client after its
 * server restarts. A get answer that arrives after a change in the same run is
 * dropped, so it cannot overwrite it.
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
      let answered = false;
      onCleanup(() => {
        current = false;
      });
      unsubscribe?.();
      unsubscribe = client.events.on("settings.changed", (event) => {
        if (!current) return;
        answered = true;
        // SAFETY: RPC event data crosses the wire as JSON; parseSettings validates its shape.
        onSettings(parseSettings(event.data as StoredValue | undefined));
      });
      void (async () => {
        try {
          const value = await client["settings.get"]({});
          if (!current || answered) return;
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
