import type { Module } from "../../../shared/module";
import type { Listeners } from "../collect/ports/types";
import type { Collector } from "../collect/types";
import { attribute, type AttributionContext } from "../model/attribution";
import type { ParsedConfig } from "../model/config";
import type { ResourceSample, SubscribeResult } from "../model/types";
import { readEnvironment, type Environment, type ServerIdentity } from "./environment";
import { createSampler } from "./sampler";

/** What the server entry provides; the collector factory stays lazy. */
export interface ResourceMonitorContext {
  readonly collector: () => Collector;
  readonly listeners: () => Listeners;
  readonly mcp: () => Promise<{ readonly data: readonly { readonly name: string }[] }>;
  readonly identity: ServerIdentity;
  readonly emit: (sample: ResourceSample) => void;
  readonly log: (message: string, cause: unknown) => void;
}

export interface MonitorOptions extends ResourceMonitorContext {
  readonly now?: () => number;
  readonly schedule?: (tick: () => void, everyMs: number) => () => void;
}

export interface ResourceMonitor {
  readonly subscribe: (client: string, config: ParsedConfig) => Promise<SubscribeResult>;
  readonly ack: (client: string) => void;
  readonly unsubscribe: (client: string) => void;
  readonly dispose: () => void;
}

function everySecond(tick: () => void, everyMs: number): () => void {
  const id = setInterval(tick, everyMs);
  return () => clearInterval(id);
}

export function createResourceMonitor(options: MonitorOptions): ResourceMonitor {
  let collector: Collector | undefined;
  let environment: Environment | undefined;
  const platform = (): Collector => (collector ??= options.collector());
  const bare: AttributionContext = {
    serverPid: options.identity.pid,
    clientPid: undefined,
    mcp: [],
    endpoints: [],
    listeners: new Map(),
  };
  const sampler = createSampler({
    collect: () => platform().snapshot(environment?.listenerPids ?? []),
    attribute: (snapshot) => attribute(snapshot, environment ?? bare),
    cores: () => platform().cores,
    emit: options.emit,
    now: options.now ?? Date.now,
    schedule: options.schedule ?? everySecond,
    log: options.log,
  });

  const answer = (): SubscribeResult => {
    const history = sampler.current();
    const last = history[history.length - 1];
    return last === undefined
      ? { history, servers: sampler.links() }
      : { history, servers: sampler.links(), sample: last };
  };

  return {
    async subscribe(client, config) {
      // A failed collector read rejects this subscribe once; only the environment read is optional.
      const baseline = platform().snapshot(environment?.listenerPids ?? []);
      try {
        environment = await readEnvironment(
          { mcp: options.mcp, config: async () => config },
          options.identity,
          baseline.processes,
          options.listeners,
        );
      } catch (cause) {
        options.log("environment read failed", cause);
      }
      sampler.subscribe(client, baseline);
      return answer();
    },
    ack: (client) => sampler.ack(client),
    unsubscribe: (client) => sampler.unsubscribe(client),
    dispose: () => sampler.setEnabled(false),
  };
}

let active: ResourceMonitor | undefined;

export const resourceMonitorServer: Module<ResourceMonitorContext> = {
  id: "resourceMonitor",
  setup(ctx) {
    const monitor = createResourceMonitor(ctx);
    active = monitor;
    return () => {
      active = undefined;
      monitor.dispose();
    };
  },
};

/** The mounted monitor, or undefined while the module is disabled. */
export function currentResourceMonitor(): ResourceMonitor | undefined {
  return active;
}
