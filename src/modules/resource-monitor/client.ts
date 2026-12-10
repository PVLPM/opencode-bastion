import { createEffect, createRoot, createSignal, onCleanup, type Accessor } from "solid-js";

import type { StoredValue } from "../../shared/settings";
import type { SettingsRpc } from "../../shared/settings-client";
import { parseConfig } from "./model/config";
import { appendSample } from "./model/history";
import { parseSample, parseSubscribeResult } from "./model/parse";
import type { ResourceSample, ServerLink } from "./model/types";

/** Must equal the sampler's lease: the server drops a client that stops acking. */
export const LEASE_MS = 3_000;

interface ResourceSource {
  readonly sample: Accessor<ResourceSample | undefined>;
  readonly history: Accessor<readonly ResourceSample[]>;
  readonly links: Accessor<readonly ServerLink[]>;
  readonly connected: Accessor<boolean>;
}

export interface ResourceClient extends ResourceSource {
  dispose(): void;
}

export interface ResourceClientOptions {
  readonly client: string;
  readonly rpc: () => SettingsRpc;
  /** The host's config documents, read once per subscribe; only their attribution subset is sent. */
  readonly config: () => Promise<StoredValue | undefined>;
  readonly log: (message: string, cause: unknown) => void;
  readonly scheduleOnce?: (run: () => void, ms: number) => () => void;
}

function afterDelay(run: () => void, ms: number): () => void {
  const id = setTimeout(run, ms);
  return () => clearTimeout(id);
}

/**
 * Follows the resource stream. `rpc` is read inside the effect because the host
 * hands out a new client after its server restarts. Every sample is answered
 * with an ack, which renews the server-side lease; a watchdog re-subscribes when
 * the stream goes silent, since a dropped event path cannot be observed directly.
 */
export function createResourceClient(options: ResourceClientOptions): ResourceClient {
  const [sample, setSample] = createSignal<ResourceSample | undefined>(undefined);
  const [history, setHistory] = createSignal<readonly ResourceSample[]>([]);
  const [links, setLinks] = createSignal<readonly ServerLink[]>([]);
  const [connected, setConnected] = createSignal(false);
  const scheduleOnce = options.scheduleOnce ?? afterDelay;

  const stop = createRoot((dispose) => {
    createEffect(() => {
      const rpc = options.rpc();
      let current = true;
      let timer: (() => void) | undefined;
      let ackLogged = false;

      const arm = (): void => {
        timer?.();
        timer = scheduleOnce(restart, LEASE_MS);
      };

      const connect = async (): Promise<void> => {
        try {
          const config = await options.config();
          if (!current) return;
          // SAFETY: RPC output crosses the wire as JSON; parseSubscribeResult validates its shape.
          const answer = parseSubscribeResult(
            (await rpc["resources.subscribe"]({
              client: options.client,
              config: parseConfig(config),
            })) as StoredValue | undefined,
          );
          if (!current || answer === undefined) return;
          setHistory(answer.history);
          setLinks(answer.servers);
          if (answer.sample !== undefined) setSample(answer.sample);
          setConnected(true);
          // Arm now as well: a stream that never delivers a first sample must still recover.
          arm();
        } catch (cause) {
          if (current) options.log("resources.subscribe failed", cause);
        }
      };

      const restart = (): void => {
        timer?.();
        timer = undefined;
        setConnected(false);
        void rpc["resources.unsubscribe"]({ client: options.client }).catch(() => undefined);
        void connect();
      };

      const off = rpc.events.on("resources.sample", (event) => {
        if (!current) return;
        // SAFETY: RPC event data crosses the wire as JSON; parseSample validates its shape.
        const next = parseSample(event.data as StoredValue | undefined);
        if (next === undefined) return;
        setHistory((before) => appendSample(before, next));
        setSample(next);
        setConnected(true);
        void rpc["resources.ack"]({ client: options.client }).catch((cause) => {
          if (ackLogged) return;
          ackLogged = true;
          options.log("resources.ack failed", cause);
        });
        arm();
      });

      void connect();

      onCleanup(() => {
        current = false;
        timer?.();
        timer = undefined;
        off();
        void rpc["resources.unsubscribe"]({ client: options.client }).catch(() => undefined);
      });
    });
    return dispose;
  });

  return { sample, history, links, connected, dispose: stop };
}
