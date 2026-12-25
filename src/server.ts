import { Plugin } from "@opencode/plugin";

import { priceTable } from "./modules/agent-fleet/data/prices";
import { createCollector } from "./modules/resource-monitor/collect";
import { listListeners } from "./modules/resource-monitor/collect/ports";
import {
  parseResourceClient,
  parseResourceSubscribe,
} from "./modules/resource-monitor/model/parse";
import { createResourceMonitorServer } from "./modules/resource-monitor/server";
import { BastionRpc } from "./rpc";
import { log } from "./shared/log";
import { createModuleHost } from "./shared/module";
import { createSettingsStore, parsePatch, type StoredValue } from "./shared/settings";

function clientOf(input: StoredValue | undefined): string {
  const client = parseResourceClient(input);
  if (client === undefined) throw new Error("resources.* expects a non-empty client id");
  return client;
}

export default Plugin.define({
  id: "opencode-bastion",
  async setup(ctx) {
    // Each setup owns its monitor: the host runs one setup per directory
    // instance, and the handlers below must reach this instance's own stream.
    const resource = createResourceMonitorServer();
    // Handlers cannot run before register resolves, so the store is always
    // assigned by the time one is called.
    let store: ReturnType<typeof createSettingsStore>;
    const registration = await ctx.rpc.register(BastionRpc, {
      "settings.get": () => store.get(),
      "settings.set": async (input) => {
        // SAFETY: RPC input crosses the wire as JSON; parsePatch validates its shape.
        const patch = parsePatch(input as StoredValue | undefined);
        if (patch === undefined) {
          throw new Error("settings.set expects an object of boolean module toggles");
        }
        return store.set(patch);
      },
      "resources.subscribe": async (input) => {
        // SAFETY: RPC input crosses the wire as JSON; parseResourceSubscribe validates its shape.
        const request = parseResourceSubscribe(input as StoredValue | undefined);
        if (request === undefined) throw new Error("resources.subscribe expects a client id");
        return resource.current()?.subscribe(request.client, request.config) ?? { history: [] };
      },
      "resources.ack": async (input) => {
        // SAFETY: RPC input crosses the wire as JSON; parseResourceClient validates its shape.
        resource.current()?.ack(clientOf(input as StoredValue | undefined));
        return {};
      },
      "resources.unsubscribe": async (input) => {
        // SAFETY: RPC input crosses the wire as JSON; parseResourceClient validates its shape.
        resource.current()?.unsubscribe(clientOf(input as StoredValue | undefined));
        return {};
      },
      "prices.table": async (input, context) => {
        try {
          // SAFETY: the host validates the input against BastionRpc's schema before a handler runs.
          return { table: await priceTable((input as { readonly providers: string[] }).providers) };
        } catch (cause) {
          log("agent fleet: models.dev price table unavailable", cause);
          return context.error(
            "prices.unavailable",
            "models.dev did not answer with a price table",
            {},
          );
        }
      },
    });
    const host = createModuleHost(
      [resource.module],
      {
        collector: createCollector,
        listeners: listListeners,
        mcp: () => ctx.mcp.list(),
        identity: { pid: process.pid, ppid: process.ppid, client: process.env.OPENCODE_CLIENT },
        // The event contract takes a plain JSON object; the copy gives it an index signature.
        emit: (sample) => {
          void registration.events
            .emit("resources.sample", { ...sample })
            .catch((cause) => log("resource monitor: sample emit failed", cause));
        },
        log: (message, cause) => log(`resource monitor: ${message}`, cause),
      },
      log,
    );
    store = createSettingsStore(ctx.storage, (settings) => {
      host.apply(settings);
      return registration.events.emit("settings.changed", settings);
    });
    // A client's first read can race registration on a cold start; announce the
    // stored values so that client still mounts.
    const settings = await store.get();
    host.apply(settings);
    await registration.events.emit("settings.changed", settings);
    return () => {
      host.dispose();
      return registration.dispose();
    };
  },
});
