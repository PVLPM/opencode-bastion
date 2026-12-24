import { createEffect, createRoot, createSignal, onCleanup, type Accessor } from "solid-js";

import type { StoredValue } from "../../shared/settings";
import type { SettingsRpc } from "../../shared/settings-client";
import type { McpTarget } from "./model/attribution";
import { parseConfig, type ParsedConfig } from "./model/config";
import { appendSample, mergeHistory } from "./model/history";
import { LEASE_MS } from "./model/lease";
import { parseSample, parseSubscribeResult } from "./model/parse";
import { createSubscriber } from "./model/subscriber";
import type { ResourceSample } from "./model/types";

interface ResourceSource {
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
  /** The host's config documents, read again on each lease retry; only their attribution subset is sent. */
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
 * Only `dispose` unsubscribes: the same id renews the lease, and an unsubscribe
 * from a retry or a replaced client could land after the new subscribe.
 */
export function createResourceClient(options: ResourceClientOptions): ResourceClient {
  const [sample, setSample] = createSignal<ResourceSample | undefined>(undefined);
  const [history, setHistory] = createSignal<readonly ResourceSample[]>([]);
  const [connected, setConnected] = createSignal(false);
  const scheduleOnce = options.scheduleOnce ?? afterDelay;

  let rpc: SettingsRpc;
  let timer: (() => void) | undefined;

  const disarm = (): void => {
    timer?.();
    timer = undefined;
  };

  const arm = (): void => {
    disarm();
    timer = scheduleOnce(lapse, LEASE_MS);
  };

  const subscriber = createSubscriber<ParsedConfig>({
    read: async () => publicConfig(parseConfig(await options.config())),
    send: async (config) => {
      const input =
        config === undefined ? { client: options.client } : { client: options.client, config };
      // SAFETY: RPC output crosses the wire as JSON; parseSubscribeResult validates its shape.
      const answer = parseSubscribeResult(
        (await rpc["resources.subscribe"](input)) as StoredValue | undefined,
      );
      if (answer === undefined) return undefined;
      return (fresh) => {
        setHistory((before) => mergeHistory(answer.history, before, fresh));
        if (fresh === 0 && answer.sample !== undefined) setSample(answer.sample);
        // An answer without a sample says nothing about the age of the one on screen.
        if (answer.sample !== undefined || sample() === undefined) setConnected(true);
        // Arm now as well: a stream that never delivers a first sample must still recover.
        arm();
      };
    },
    log: options.log,
  });

  const lapse = (): void => {
    arm();
    setConnected(false);
    subscriber.retry();
  };

  const stop = createRoot((dispose) => {
    createEffect(() => {
      rpc = options.rpc();
      let current = true;
      let ackLogged = false;

      const off = rpc.events.on("resources.sample", (event) => {
        if (!current) return;
        // SAFETY: RPC event data crosses the wire as JSON; parseSample validates its shape.
        const next = parseSample(event.data as StoredValue | undefined);
        if (next === undefined) return;
        subscriber.heard();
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

      // Arm before asking: a rejected, hung or unparsable subscribe must still
      // reach `lapse`, not leave the header on dashes.
      arm();
      subscriber.open();

      onCleanup(() => {
        current = false;
        disarm();
        subscriber.close();
        off();
      });
    });
    return dispose;
  });

  return {
    sample,
    history,
    connected,
    dispose() {
      stop();
      void rpc["resources.unsubscribe"]({ client: options.client }).catch(() => undefined);
    },
  };
}
