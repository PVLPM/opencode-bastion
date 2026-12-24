/**
 * When to subscribe and which answer to believe, shared by the Desktop and TUI
 * clients. It owns no timer and no host call: the client arms the lease and
 * calls `retry` when it lapses.
 */

/** A lease apart, so an answer up to nine seconds late is awaited before calls stop stacking. */
const MAX_UNANSWERED = 3;
/** Past that, one lease in this many still calls: some calls never settle. */
const PROBE_EVERY = 5;

export interface SubscriberOptions<Config> {
  /** Reads the attribution config. It labels processes only, so no subscribe depends on it. */
  readonly read?: (() => Promise<Config | undefined>) | undefined;
  /**
   * Sends one subscribe. It resolves with the step that adopts the answer, which
   * is told how many samples the stream delivered while the answer travelled.
   */
  readonly send: (config: Config | undefined) => Promise<((fresh: number) => void) | undefined>;
  readonly log: (message: string, cause: unknown) => void;
}

export interface Subscriber {
  /** Starts over on a new connection; `after` is an unsubscribe that must reach the server first. */
  readonly open: (after?: Promise<void>) => void;
  /** The lease lapsed. */
  readonly retry: () => void;
  /** A sample arrived, so whatever is still unanswered no longer counts. */
  readonly heard: () => void;
  readonly close: () => void;
}

export function createSubscriber<Config>(options: SubscriberOptions<Config>): Subscriber {
  /** The last config parsed, kept across connections. */
  let known: Config | undefined;
  let carried: string | undefined;
  /** Answers and reads from before the latest `open` or `close` are ignored. */
  let epoch = 0;
  let sent = 0;
  let opened = 0;
  let answered = 0;
  let samples = 0;
  let unanswered: readonly number[] = [];
  let skipped = 0;
  let reading = false;

  const reset = (): void => {
    epoch += 1;
    unanswered = [];
    skipped = 0;
    reading = false;
  };

  const send = async (): Promise<void> => {
    const from = epoch;
    const before = samples;
    sent += 1;
    const attempt = sent;
    unanswered = [...unanswered, attempt];
    skipped = 0;
    carried = JSON.stringify(known);
    try {
      const adopt = await options.send(known);
      // A late answer still counts unless a newer attempt has already answered.
      if (from !== epoch || adopt === undefined || attempt <= answered) return;
      answered = attempt;
      unanswered = unanswered.filter((other) => other > attempt);
      adopt(samples - before);
    } catch (cause) {
      if (from === epoch) options.log("resources.subscribe failed", cause);
    } finally {
      unanswered = unanswered.filter((other) => other !== attempt);
    }
  };

  /** One read at a time. It subscribes if none has since `open`, or if the config changed. */
  const read = async (): Promise<void> => {
    if (options.read === undefined || reading) return;
    const from = epoch;
    reading = true;
    try {
      const next = await options.read();
      if (from === epoch) known = next;
    } catch (cause) {
      if (from === epoch) options.log("resources.config failed", cause);
    }
    if (from !== epoch) return;
    reading = false;
    if (sent === opened || JSON.stringify(known) !== carried) void send();
  };

  const start = (): void => {
    opened = sent;
    if (options.read === undefined) void send();
    else void read();
  };

  return {
    open(after) {
      reset();
      if (after === undefined) {
        start();
        return;
      }
      const from = epoch;
      void after.then(() => {
        if (from === epoch) start();
      });
    },
    retry() {
      if (unanswered.length >= MAX_UNANSWERED) {
        skipped += 1;
        if (skipped < PROBE_EVERY) return;
      }
      void send();
      void read();
    },
    heard() {
      samples += 1;
      unanswered = [];
      skipped = 0;
    },
    close: reset,
  };
}
