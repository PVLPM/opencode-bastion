// Resource Monitor's subscription, in plain CommonJS so it runs under Node in the tests as it does
// in the window. The protocol is the frozen GUI's `src/modules/resource-monitor/client.ts`, ported
// whole: subscribe with the client id, seed from the returned history, ack every sample (that ack is
// what renews the server-side lease), resubscribe when the stream goes silent or the host hands out
// a new connection, and unsubscribe on stop. A dropped event path cannot be observed directly, which
// is why silence is treated as a reason to start over rather than as "nothing is happening".
//
// The injected provider keeps the host's config read out of this module; the bundled parser keeps
// only the attribution subset, and URL origins alone cross the RPC. When to subscribe, sample
// parsing and the rolling history are the bundle's too, shared with the TUI client.
//
// No host API is touched here. The `Server` service arrives as `transport`, the one-shot wake as
// `schedule` (the plugin's `task.delay`, injected in tests), and every change is reported through
// `onChange` so the feature can fire its redraw signal.

const { monitor } = require("../model.bundle.js");
const { appendSample, createSubscriber, HISTORY_LIMIT, mergeHistory } = monitor;
const { parseConfig, parseSample, parseSubscribeResult } = monitor;

/** D6: one sample per second. */
const SAMPLE_INTERVAL_MS = 1_000;

/** Three ticks of silence before subscribing again. Derived from D6; no independent cadence. */
const LEASE_MS = 3 * SAMPLE_INTERVAL_MS;

/**
 * The slice of `lib/rpc.js` this module calls. Every method returns a promise; `onSample` returns
 * the host's connection so the subscription can be dropped.
 *
 * @typedef {import("../settings.js").BastionJson} BastionJson
 * @typedef {NonNullable<ReturnType<typeof parseSample>>} ResourceSample
 * @typedef {import("../model.bundle.js").monitor.McpTarget} McpTarget
 * @typedef {import("../model.bundle.js").monitor.ParsedConfig} ParsedConfig
 *
 * @typedef {Readonly<{
 *   subscribe: (client: string, config?: BastionJson) => Promise<BastionJson | undefined>,
 *   ack: (client: string) => Promise<BastionJson | undefined>,
 *   unsubscribe: (client: string) => Promise<BastionJson | undefined>,
 *   onSample: (handler: (sample: BastionJson | undefined) => void) => Readonly<{ Disconnect: () => void }>,
 * }>} MonitorTransport
 */

/**
 * @typedef {Readonly<{
 *   client: string,
 *   transport: MonitorTransport,
 *   config?: (() => Promise<BastionJson | undefined>) | undefined,
 *   schedule?: (run: () => void, ms: number) => () => void,
 *   log: (message: string, cause: unknown) => void,
 *   onChange: () => void,
 * }>} MonitorClientOptions
 */

/**
 * What the header may draw. `connected` is the freshness of the stream: a sample that arrived but
 * whose lease then lapsed is stale, and the header says so rather than freezing an old number.
 *
 * @typedef {Readonly<{
 *   start: () => void,
 *   stop: () => void,
 *   reconnect: () => void,
 *   running: () => boolean,
 *   sample: () => ResourceSample | undefined,
 *   history: () => readonly ResourceSample[],
 *   connected: () => boolean,
 * }>} MonitorClient
 */

/**
 * The window half's own scheduler: one pending wake, cancelled by the returned function. `task` is a
 * documented global there and takes seconds; a test that runs this module without one injects
 * `schedule` instead.
 *
 * @param {() => void} run
 * @param {number} ms
 * @returns {() => void}
 */
function afterDelay(run, ms) {
  const handle = task.delay(ms / 1_000, run);
  return () => task.cancel(handle);
}

/**
 * The slot runs only while the module is on, the server has answered with its settings, and the
 * session's timeline is on screen. Anything else is a reason to stop sampling, not to guess.
 *
 * @param {Readonly<{ committed: boolean, enabled: boolean, active: boolean | undefined }>} state
 * @returns {boolean}
 */
function wanted(state) {
  return state.committed && state.enabled && state.active !== false;
}

const ORIGIN =
  /^([a-z][a-z0-9+.-]*:\/\/)(?:[^@/?#]*@)?(\[[^\]]+\]|[^/:?#]+)(?::(\d{1,5}))?(?=[/?#]|$)/iu;

/**
 * A configured URL can carry credentials in its path or query; only its origin crosses the RPC.
 * The hand-written view has no `URL` global in its contract types, so this reads the origin's
 * scheme, host and port directly and drops userinfo, path, query and fragment. A URL with no
 * matchable origin - `file:` has none, and a malformed one has nothing safe to send - crosses as
 * the string `null`, exactly what `new URL(url).origin` answers for a non-special scheme.
 *
 * @param {McpTarget} target
 * @returns {McpTarget}
 */
function originOf(target) {
  if (target.url === undefined) return target;
  const match = ORIGIN.exec(target.url);
  const scheme = match?.[1];
  const host = match?.[2];
  if (scheme === undefined || host === undefined) return { ...target, url: "null" };
  const port = match?.[3];
  const normalized = scheme.toLowerCase();
  const defaultPort =
    (normalized === "https://" && port === "443") || (normalized === "http://" && port === "80");
  const origin = `${normalized}${host.toLowerCase()}${port === undefined || defaultPort ? "" : `:${port}`}`;
  return { ...target, url: origin };
}

/**
 * The attribution subset as plain JSON. The bundle's interfaces carry no index signature, so a
 * JSON value is built field by field rather than asserted; `parseAttributionConfig` reads exactly
 * these fields back on the server.
 *
 * @param {ParsedConfig} config
 * @returns {BastionJson}
 */
function publicConfig(config) {
  return {
    mcp: config.mcp.map((target) => {
      const origin = originOf(target);
      /** @type {{ [key: string]: BastionJson }} */
      const row = { name: origin.name };
      if (origin.url !== undefined) row.url = origin.url;
      if (origin.command !== undefined) row.command = origin.command.map((part) => part);
      return row;
    }),
    endpoints: config.endpoints.map((endpoint) => ({
      name: endpoint.name,
      port: endpoint.port,
    })),
    plugins: [...config.plugins],
  };
}

/**
 * @param {MonitorClientOptions} options
 * @returns {MonitorClient}
 */
function createMonitorClient(options) {
  const schedule = options.schedule ?? afterDelay;

  /** @type {ResourceSample | undefined} */
  let sample;
  /** @type {readonly ResourceSample[]} */
  let history = [];
  let connected = false;
  let running = false;
  /** One wake at a time: arming cancels the previous one. */
  /** @type {(() => void) | undefined} */
  let timer;
  /** The unsubscribe still travelling, which a quick restart must not overtake. */
  /** @type {Promise<void> | undefined} */
  let leaving;
  /** @type {Readonly<{ Disconnect: () => void }> | undefined} */
  let connection;
  /** A failed ack is worth one console line, not one per sample. */
  let ackLogged = false;
  /** A config answer that parses to nothing is worth one console line, not one per subscribe. */
  let configLogged = false;

  function disarm() {
    if (timer === undefined) return;
    timer();
    timer = undefined;
  }

  function arm() {
    disarm();
    timer = schedule(lapse, LEASE_MS);
  }

  /** @returns {Promise<BastionJson | undefined>} */
  async function readConfig() {
    const documents = await options.config?.();
    if (documents === undefined) return undefined;
    const parsed = parseConfig(documents);
    // The host's config answer is documents plus directory entries; a document has the MCP
    // servers and plugin list. A non-empty answer that names none of them means the shape moved:
    // say so once, without any of its content, rather than silently attributing nothing.
    if (
      Array.isArray(documents) &&
      documents.length > 0 &&
      parsed.mcp.length === 0 &&
      parsed.endpoints.length === 0 &&
      parsed.plugins.length === 0 &&
      !configLogged
    ) {
      configLogged = true;
      options.log("resources.config parsed no attribution", undefined);
    }
    return publicConfig(parsed);
  }

  const subscriber = createSubscriber({
    read: options.config === undefined ? undefined : readConfig,
    send: async (config) => {
      const answer = parseSubscribeResult(
        await options.transport.subscribe(options.client, config),
      );
      if (answer === undefined) return undefined;
      return (fresh) => {
        history = mergeHistory(answer.history, history, fresh);
        if (fresh === 0 && answer.sample !== undefined) sample = answer.sample;
        // An answer without a sample says nothing about the age of the one on screen.
        if (answer.sample !== undefined || sample === undefined) connected = true;
        options.onChange();
        // Arm now as well: a stream that never delivers a first sample must still recover.
        arm();
      };
    },
    log: options.log,
  });

  /**
   * Arms before asking, so a rejected, hung or unparsable subscribe still reaches `lapse`.
   *
   * @param {Promise<void>} [after]
   */
  function connect(after) {
    arm();
    subscriber.open(after);
  }

  // No unsubscribe here: the same id renews the lease, and one sent now could land after the
  // subscribe and drop it.
  function lapse() {
    arm();
    connected = false;
    options.onChange();
    subscriber.retry();
  }

  /**
   * @param {BastionJson | undefined} value
   */
  function onSample(value) {
    if (!running) return;
    const next = parseSample(value);
    if (next === undefined) return;
    subscriber.heard();
    history = appendSample(history, next);
    sample = next;
    connected = true;
    options.onChange();
    void options.transport.ack(options.client).catch((cause) => {
      if (ackLogged) return;
      ackLogged = true;
      options.log("resources.ack failed", cause);
    });
    arm();
  }

  return Object.freeze({
    start() {
      if (running) return;
      running = true;
      ackLogged = false;
      connection = options.transport.onSample(onSample);
      connect(leaving);
    },
    stop() {
      if (!running) return;
      running = false;
      disarm();
      subscriber.close();
      if (connection !== undefined) {
        connection.Disconnect();
        connection = undefined;
      }
      const left = options.transport.unsubscribe(options.client).then(
        () => undefined,
        () => undefined,
      );
      leaving = left;
      void left.then(() => {
        if (leaving === left) leaving = undefined;
      });
      // Nothing measured is left behind: a stopped client has no reading to show, so the header
      // draws nothing rather than the last number before the module went off.
      sample = undefined;
      history = [];
      connected = false;
      options.onChange();
    },
    // A new connection may be a new server, and the frozen client re-ran its effect on the new
    // client. The figures on screen are stale until it answers; starting over now rather than after
    // three seconds of silence is what stops the header showing them. It may also be the same
    // server after a blip, so no unsubscribe is sent: it could land after the subscribe.
    reconnect() {
      if (!running) return;
      disarm();
      connected = false;
      options.onChange();
      if (connection !== undefined) connection.Disconnect();
      connection = options.transport.onSample(onSample);
      connect();
    },
    running: () => running,
    sample: () => sample,
    history: () => history,
    connected: () => connected,
  });
}

module.exports = { createMonitorClient, HISTORY_LIMIT, LEASE_MS, wanted };
