import { createEffect, createRoot, createSignal, onCleanup, type Accessor } from "solid-js";

import type { StoredValue } from "../../shared/settings";
import type { SettingsRpc } from "../../shared/settings-client";
import type { McpTarget } from "./model/attribution";
import { parseConfig, type ParsedConfig } from "./model/config";
import { appendSample } from "./model/history";
import { LEASE_MS } from "./model/lease";
import { parseSample, parseSubscribeResult } from "./model/parse";
import type { ResourceSample } from "./model/types";

export interface ResourceSource {
  readonly sample: Accessor<ResourceSample | undefined>;
  readonly history: Accessor<readonly ResourceSample[]>;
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

/** A configured URL can carry credentials in its path or query; only its origin crosses the RPC. */
function originOf(target: McpTarget): McpTarget {
  if (target.url === undefined) return target;
  const url = URL.canParse(target.url)
    ? new URL(target.url).origin
    : (target.url.split(/[?#]/u)[0] ?? target.url);
  return { ...target, url };
}

function publicConfig(config: ParsedConfig): ParsedConfig {
  return { mcp: config.mcp.map(originOf), endpoints: config.endpoints, plugins: config.plugins };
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
        // Arm before awaiting: a rejected, hung or unparsable subscribe must
        // still reach `restart` after the lease, not leave the header on dashes.
        arm();
        try {
          const config = await options.config();
          if (!current) return;
          // SAFETY: RPC output crosses the wire as JSON; parseSubscribeResult validates its shape.
          const answer = parseSubscribeResult(
            (await rpc["resources.subscribe"]({
              client: options.client,
              config: publicConfig(parseConfig(config)),
            })) as StoredValue | undefined,
          );
          if (!current || answer === undefined) return;
          setHistory(answer.history);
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

  return { sample, history, connected, dispose: stop };
}
