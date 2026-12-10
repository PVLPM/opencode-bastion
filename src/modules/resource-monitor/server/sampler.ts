import type { Attribution } from "../model/attribution";
import { deriveSample } from "../model/derive";
import { appendSample } from "../model/history";
import type { RawSnapshot, ResourceSample, ServerLink } from "../model/types";

/** D6: one sample per second. */
export const SAMPLE_INTERVAL_MS = 1_000;

/**
 * Three ticks: two missed acks are tolerated before sampling stops. Derived from
 * D6; there is no independent cadence. A client that vanished without
 * unsubscribing costs at most this lease plus the tick that notices, and the
 * timer, window and links are then dropped.
 */
export const LEASE_MS = 3 * SAMPLE_INTERVAL_MS;

export interface SamplerOptions {
  readonly collect: () => RawSnapshot;
  readonly attribute: (snapshot: RawSnapshot) => Attribution;
  readonly cores: () => number;
  readonly emit: (sample: ResourceSample) => void;
  readonly now: () => number;
  readonly schedule: (tick: () => void, everyMs: number) => () => void;
  readonly log: (message: string, cause: unknown) => void;
}

export interface Sampler {
  /** Records the client and starts sampling on the first one while enabled. */
  readonly subscribe: (client: string, baseline?: RawSnapshot) => void;
  readonly ack: (client: string) => void;
  readonly unsubscribe: (client: string) => void;
  readonly setEnabled: (enabled: boolean) => void;
  readonly clients: () => number;
  readonly current: () => readonly ResourceSample[];
  readonly links: () => readonly ServerLink[];
}

export function createSampler(options: SamplerOptions): Sampler {
  const clients = new Map<string, number>();
  let history: readonly ResourceSample[] = [];
  let links: readonly ServerLink[] = [];
  let previous: RawSnapshot | undefined;
  let previousAt = 0;
  let stopTimer: (() => void) | undefined;
  let enabled = true;

  const stop = (): void => {
    stopTimer?.();
    stopTimer = undefined;
    previous = undefined;
    previousAt = 0;
    history = [];
    links = [];
  };

  const tick = (): void => {
    try {
      const at = options.now();
      for (const [client, seen] of clients) {
        if (at - seen > LEASE_MS) clients.delete(client);
      }
      if (clients.size === 0) {
        stop();
        return;
      }
      const snapshot = options.collect();
      const attribution = options.attribute(snapshot);
      const elapsed = previous === undefined ? SAMPLE_INTERVAL_MS : at - previousAt;
      const sample = deriveSample(previous, snapshot, elapsed, options.cores(), attribution.groups);
      previous = snapshot;
      previousAt = at;
      history = appendSample(history, sample);
      links = attribution.links;
      options.emit(sample);
    } catch (cause) {
      // A failed OS read must stop this module only, never the host's event loop.
      options.log("sampling stopped", cause);
      clients.clear();
      stop();
    }
  };

  return {
    subscribe(client, baseline) {
      clients.set(client, options.now());
      if (!enabled || stopTimer !== undefined) return;
      previous = baseline ?? options.collect();
      previousAt = options.now();
      stopTimer = options.schedule(tick, SAMPLE_INTERVAL_MS);
    },
    ack(client) {
      if (clients.has(client)) clients.set(client, options.now());
    },
    unsubscribe(client) {
      clients.delete(client);
      if (clients.size === 0) stop();
    },
    setEnabled(next) {
      enabled = next;
      if (next) return;
      clients.clear();
      stop();
    },
    clients: () => clients.size,
    current: () => history,
    links: () => links,
  };
}
