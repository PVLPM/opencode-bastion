import type { Module } from "../../../shared/module";
import type { Listeners } from "../collect/ports/types";
import type { Collector } from "../collect/types";
import { attribute, type AttributionContext } from "../model/attribution";
import type { ParsedConfig } from "../model/config";
import type { ResourceSample, SubscribeResult } from "../model/types";
import { readEnvironment, type Environment, type ServerIdentity } from "./environment";
import { createSampler } from "./sampler";

/** What the server entry provides; the collector factory stays lazy. */
interface ResourceMonitorContext {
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
    plugins: [],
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
    const sample = sampler.latest();
    return sample === undefined ? { history } : { history, sample };
  };

  return {
    async subscribe(client, config) {
      // A failed collector read rejects this subscribe once; only the environment read is optional.
      const baseline = platform().snapshot(environment?.listenerPids ?? []);
      // The host's MCP list can stay slow while servers connect; sampling must
      // not wait for it. Early ticks attribute against `bare` until it lands.
      sampler.subscribe(client, baseline);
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
      return answer();
    },
    ack: (client) => sampler.ack(client),
    unsubscribe: (client) => sampler.unsubscribe(client),
    dispose: () => sampler.dispose(),
  };
}

export interface ResourceMonitorServer {
  readonly module: Module<ResourceMonitorContext>;
  /** This setup's mounted monitor, or undefined while the module is disabled. */
  readonly current: () => ResourceMonitor | undefined;
}

/**
 * The host loads the server entry once per directory instance in one process,
 * so a shared monitor would serve every instance's RPC handlers with whichever
 * setup ran last and emit on that instance's events alone.
 */
export function createResourceMonitorServer(): ResourceMonitorServer {
  let active: ResourceMonitor | undefined;
  return {
    current: () => active,
    module: {
      id: "resourceMonitor",
      setup(ctx) {
        const monitor = createResourceMonitor(ctx);
        active = monitor;
        return () => {
          active = undefined;
          monitor.dispose();
        };
      },
    },
  };
}
