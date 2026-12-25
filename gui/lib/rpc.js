// The only place that knows the server contract. The main `opencode-bastion` package defines it in
// `src/rpc.ts`: RPC id `opencode-bastion`, these methods and these event types.
//
// Dependency-free: the `Server` service is passed in, so this module runs in plain Node with a
// stubbed host.

const RPC_ID = "opencode-bastion";

/** Every event this RPC publishes starts with this prefix. */
const EVENT_PREFIX = `rpc.${RPC_ID}.`;

const EVENTS = Object.freeze({
  settingsChanged: `${EVENT_PREFIX}settings.changed`,
  resourcesSample: `${EVENT_PREFIX}resources.sample`,
});

/**
 * @typedef {import("./settings.js").BastionJson} BastionJson
 * @typedef {import("./settings.js").BastionPatch} BastionPatch
 */

/**
 * The slice of the host's `Server` service this module calls.
 *
 * @typedef {Readonly<{
 *   RpcAsync: (
 *     rpcId: string,
 *     method: string,
 *     input?: BastionJson,
 *   ) => Promise<Readonly<{
 *     ok: boolean,
 *     status: number,
 *     json?: Readonly<{ output?: BastionJson }>,
 *     text?: string,
 *   }>>,
 *   OnEvent: (prefix: string) => Readonly<{
 *     Connect: (
 *       callback: (event: Readonly<{ type: string, data?: BastionJson }>) => void,
 *     ) => Connection,
 *   }>,
 * }>} BastionServer
 */

/**
 * An answer, out of the `{ output }` envelope the server wraps every RPC answer in and Desktop
 * passes on as it is. `settings.get` and `settings.set` answer with the settings
 * object; `resources.*` answer with the Resource Monitor's payloads; the event payloads carry the
 * same shapes. The main package's schemas are what validate them.
 *
 * @typedef {(method: string, input?: BastionJson) => Promise<BastionJson | undefined>} BastionCall
 */

/**
 * @param {BastionServer} server
 */
function createRpc(server) {
  /** @type {BastionCall} */
  const call = async (method, input) => {
    const answer = await server.RpcAsync(RPC_ID, method, input);
    if (!answer.ok) throw new Error(`${RPC_ID} ${method} answered ${answer.status}`);
    return answer.json?.output;
  };

  return Object.freeze({
    /** The settings the server stores: the full object, both modules. */
    getSettings: () => call("settings.get", {}),
    /** Writes the named toggles and answers with the full settings object. */
    setSettings: (/** @type {BastionPatch} */ patch) => call("settings.set", patch),
    /** Subscribes a client for Resource Monitor samples; the answer carries the history. */
    subscribeResources: (
      /** @type {string} */ client,
      /** @type {BastionJson | undefined} */ config,
    ) => {
      /** @type {{ client: string, config?: BastionJson }} */
      const input = { client };
      if (config !== undefined) input.config = config;
      return call("resources.subscribe", input);
    },
    ackResources: (/** @type {string} */ client) => call("resources.ack", { client }),
    unsubscribeResources: (/** @type {string} */ client) =>
      call("resources.unsubscribe", { client }),
    /**
     * The models.dev price table, pruned to `providers`. Answers `{ table }`, or the declared
     * `prices.unavailable` error when models.dev could not be read.
     */
    getPrices: (/** @type {readonly string[]} */ providers) => call("prices.table", { providers }),
    /** Fires with the full settings object whenever any client changes them. */
    onSettingsChanged: (/** @type {(settings: BastionJson | undefined) => void} */ handler) =>
      server.OnEvent(EVENTS.settingsChanged).Connect((event) => handler(event.data)),
    /** Fires with one Resource Monitor sample per sampling interval. */
    onResourcesSample: (/** @type {(sample: BastionJson | undefined) => void} */ handler) =>
      server.OnEvent(EVENTS.resourcesSample).Connect((event) => handler(event.data)),
  });
}

module.exports = { createRpc };
