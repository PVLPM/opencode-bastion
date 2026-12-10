import { Plugin } from "@opencode/plugin";

import { BastionRpc } from "./rpc";
import { createSettingsStore, parsePatch, type StoredValue } from "./shared/settings";

export default Plugin.define({
  id: "opencode-bastion",
  async setup(ctx) {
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
    });
    store = createSettingsStore(ctx.storage, (settings) =>
      registration.events.emit("settings.changed", settings),
    );
    // A client's first read can race registration on a cold start; announce the
    // stored values so that client still mounts.
    const settings = await store.get();
    await registration.events.emit("settings.changed", settings);
    return () => registration.dispose();
  },
});
