import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

// The Psychoscript plugin folder is plain CommonJS, loaded by the host's Rune runtime rather than
// by a bundler, so the tests load its modules the same way in plain Node.
const require = createRequire(import.meta.url);

type BastionJson =
  | null
  | boolean
  | number
  | string
  | readonly BastionJson[]
  | { readonly [key: string]: BastionJson };

type Settings = Readonly<{ agentFleet: boolean; resourceMonitor: boolean }>;
type Patch = { agentFleet?: boolean; resourceMonitor?: boolean };

interface Transport {
  readonly get: () => Promise<BastionJson | undefined>;
  readonly set: (patch: Patch) => Promise<BastionJson | undefined>;
}

interface SettingsModel {
  readonly values: () => Settings;
  readonly loading: () => boolean;
  // The settings page disables both switches until this is true: only a read makes a switch's
  // position the server's.
  readonly committed: () => boolean;
  readonly readFailed: () => boolean;
  readonly saveFailed: () => boolean;
  readonly load: () => Promise<void>;
  readonly set: (id: string, on: boolean) => Promise<void>;
  readonly apply: (settings: BastionJson | undefined) => void;
}

interface SettingsModule {
  readonly DEFAULT_SETTINGS: Settings;
  readonly createSettingsView: (
    transport: Transport,
    notify: () => void,
    log?: (message: string, cause: unknown) => void,
  ) => SettingsModel;
  readonly parseSettings: (value: BastionJson | undefined) => Settings;
}

// SAFETY: gui/lib/settings.js is plain CommonJS, so a runtime require is the only loader; the
// declared shape repeats its module.exports and is checked against behavior by these tests.
const settings = require("../../gui/lib/settings.js") as SettingsModule;

const BOTH_ON: Settings = { agentFleet: true, resourceMonitor: true };

const settingsCases: ReadonlyArray<readonly [BastionJson | undefined, Settings]> = [
  [undefined, BOTH_ON],
  [null, BOTH_ON],
  ["on", BOTH_ON],
  [{}, BOTH_ON],
  [{ agentFleet: false }, { agentFleet: false, resourceMonitor: true }],
  [
    { agentFleet: "no", resourceMonitor: false },
    { agentFleet: true, resourceMonitor: false },
  ],
  [
    { agentFleet: false, extra: 1 },
    { agentFleet: false, resourceMonitor: true },
  ],
];

describe("parseSettings", () => {
  it.each(settingsCases)("parses %j", (value, expected) => {
    expect(settings.parseSettings(value)).toEqual(expected);
  });
});

interface Recorder {
  readonly notified: () => number;
}

function recorder(): Recorder & { notify: () => void } {
  let count = 0;
  return {
    notified: () => count,
    notify: () => {
      count += 1;
    },
  };
}

interface LogLines {
  readonly lines: () => ReadonlyArray<string>;
}

function logRecorder(): LogLines & { log: (message: string, cause: unknown) => void } {
  const lines: string[] = [];
  return {
    lines: () => lines,
    log: (message) => {
      lines.push(message);
    },
  };
}

function answeringTransport(stored: Settings, broken = false) {
  const writes: Patch[] = [];
  return {
    writes,
    get: async (): Promise<BastionJson> => {
      if (broken) throw new Error("the server did not answer");
      return stored;
    },
    set: async (patch: Patch): Promise<BastionJson> => {
      writes.push(patch);
      if (broken) throw new Error("the server did not answer");
      return { ...stored, ...patch };
    },
  };
}

/** Reads answer; every write fails, which is what a server that stops between two calls looks like. */
function refusingWritesTransport(stored: Settings) {
  const writes: Patch[] = [];
  return {
    writes,
    get: async (): Promise<BastionJson> => stored,
    set: async (patch: Patch): Promise<BastionJson> => {
      writes.push(patch);
      throw new Error("the server did not answer");
    },
  };
}

/**
 * Reads and writes both answer with the settings the server holds: a write's answer carries the
 * value it kept, not the one it was asked for, as a server that declines a change sends it.
 */
function keepingTransport(stored: Settings) {
  const writes: Patch[] = [];
  return {
    writes,
    get: async (): Promise<BastionJson> => stored,
    set: async (patch: Patch): Promise<BastionJson> => {
      writes.push(patch);
      return stored;
    },
  };
}

/** The first read fails, the next one answers: the cold start the second read covers. */
function recoveringTransport(stored: Settings) {
  let attempts = 0;
  return {
    attempts: () => attempts,
    get: async (): Promise<BastionJson> => {
      attempts += 1;
      if (attempts === 1) throw new Error("the server did not answer");
      return stored;
    },
    set: async (patch: Patch): Promise<BastionJson> => ({ ...stored, ...patch }),
  };
}

/** Holds a write's answer open, so a change from another client can land while it is in flight. */
function pendingWriteTransport(stored: Settings, answer: Settings) {
  const writes: Patch[] = [];
  let settle: (value: BastionJson) => void = () => undefined;
  return {
    writes,
    release: () => settle(answer),
    get: async (): Promise<BastionJson> => stored,
    set: (patch: Patch): Promise<BastionJson> => {
      writes.push(patch);
      return new Promise<BastionJson>((resolve) => {
        settle = resolve;
      });
    },
  };
}

/** Holds a read's answer open, so a change from another client can land while it is in flight. */
function pendingReadTransport(answer: Settings) {
  let settle: (value: BastionJson) => void = () => undefined;
  return {
    release: () => settle(answer),
    get: (): Promise<BastionJson> =>
      new Promise<BastionJson>((resolve) => {
        settle = resolve;
      }),
    set: async (patch: Patch): Promise<BastionJson> => ({ ...answer, ...patch }),
  };
}

/** Answers the first read, then holds the next one, so a write can confirm while it is in flight. */
function pendingLaterReadTransport(stored: Settings) {
  let settle: (value: BastionJson) => void = () => undefined;
  let reads = 0;
  return {
    release: () => settle(stored),
    get: (): Promise<BastionJson> => {
      reads += 1;
      if (reads === 1) return Promise.resolve(stored);
      return new Promise<BastionJson>((resolve) => {
        settle = resolve;
      });
    },
    set: async (patch: Patch): Promise<BastionJson> => ({ ...stored, ...patch }),
  };
}

describe("createSettingsView", () => {
  it("starts on the defaults, loading, and not committed", () => {
    const log = recorder();
    const view = settings.createSettingsView(answeringTransport(BOTH_ON), log.notify);
    expect(view.values()).toEqual(settings.DEFAULT_SETTINGS);
    expect(view.loading()).toBe(true);
    expect(view.committed()).toBe(false);
    expect(view.readFailed()).toBe(false);
    expect(view.saveFailed()).toBe(false);
  });

  it("takes the server's settings once and commits the switches", async () => {
    const log = recorder();
    const transport = answeringTransport({ agentFleet: false, resourceMonitor: true });
    const view = settings.createSettingsView(transport, log.notify);
    await view.load();
    expect(view.values()).toEqual({ agentFleet: false, resourceMonitor: true });
    expect(view.loading()).toBe(false);
    expect(view.committed()).toBe(true);
    expect(log.notified()).toBeGreaterThan(0);
  });

  it("leaves the switches un-committed and disabled when the first read fails", async () => {
    const log = recorder();
    const lines = logRecorder();
    const view = settings.createSettingsView(
      answeringTransport(BOTH_ON, true),
      log.notify,
      lines.log,
    );
    await view.load();
    // Committed false is what the page turns into two disabled switches: nothing is shown as the
    // server's state, and no edit can carry a value nobody read.
    expect(view.committed()).toBe(false);
    expect(view.loading()).toBe(false);
    // A failed read is not a failed save.
    expect(view.readFailed()).toBe(true);
    expect(view.saveFailed()).toBe(false);
    expect(view.values()).toEqual(settings.DEFAULT_SETTINGS);
    expect(lines.lines()).toHaveLength(1);
  });

  it("retries a failed read on the next load, and logs the failure once", async () => {
    const log = recorder();
    const lines = logRecorder();
    const transport = recoveringTransport({ agentFleet: false, resourceMonitor: true });
    const view = settings.createSettingsView(transport, log.notify, lines.log);

    await view.load();
    expect(view.readFailed()).toBe(true);
    expect(view.committed()).toBe(false);

    await view.load();
    expect(transport.attempts()).toBe(2);
    expect(view.readFailed()).toBe(false);
    expect(view.committed()).toBe(true);
    expect(view.values()).toEqual({ agentFleet: false, resourceMonitor: true });
    // Once, not once per attempt.
    expect(lines.lines()).toHaveLength(1);
  });

  it("reports a read failure again after a read has answered in between", async () => {
    const log = recorder();
    const lines = logRecorder();
    let failing = true;
    const transport = {
      get: async (): Promise<BastionJson> => {
        if (failing) throw new Error("the server did not answer");
        return BOTH_ON;
      },
      set: async (patch: Patch): Promise<BastionJson> => ({ ...BOTH_ON, ...patch }),
    };
    const view = settings.createSettingsView(transport, log.notify, lines.log);

    await view.load();
    expect(lines.lines()).toHaveLength(1);

    failing = false;
    await view.load();
    expect(view.committed()).toBe(true);

    failing = true;
    await view.load();
    // One line per run of failures, not one per window: a later outage is news again.
    expect(lines.lines()).toHaveLength(2);
  });

  it("reports a read failure again after a change has committed in between", async () => {
    const log = recorder();
    const lines = logRecorder();
    // The server part never answers a read, while another window's write still reaches this one.
    const view = settings.createSettingsView(
      answeringTransport(BOTH_ON, true),
      log.notify,
      lines.log,
    );

    await view.load();
    expect(lines.lines()).toHaveLength(1);

    view.apply({ agentFleet: false, resourceMonitor: false });
    expect(view.committed()).toBe(true);

    await view.load();
    // A change is the server answering too, so this failure opens a new run rather than vanishing.
    expect(lines.lines()).toHaveLength(2);
  });

  it("declines a write before a read has committed the switches", async () => {
    const log = recorder();
    const transport = answeringTransport(BOTH_ON, true);
    const view = settings.createSettingsView(transport, log.notify);
    await view.load();
    await view.set("agentFleet", false);
    expect(transport.writes).toEqual([]);
    expect(view.values()).toEqual(BOTH_ON);
  });

  it("writes only the named module and takes the answer as the value", async () => {
    const log = recorder();
    const transport = answeringTransport({ agentFleet: true, resourceMonitor: false });
    const view = settings.createSettingsView(transport, log.notify);
    await view.load();
    await view.set("agentFleet", false);
    expect(transport.writes).toEqual([{ agentFleet: false }]);
    expect(view.values()).toEqual({ agentFleet: false, resourceMonitor: false });
    expect(view.saveFailed()).toBe(false);
  });

  it("takes the value the server kept, not the value the write asked for", async () => {
    const log = recorder();
    // Every other transport echoes the patch back, so only this one can tell "the answer wins"
    // from "the request wins".
    const transport = keepingTransport({ agentFleet: true, resourceMonitor: false });
    const view = settings.createSettingsView(transport, log.notify);
    await view.load();

    await view.set("agentFleet", false);
    expect(transport.writes).toEqual([{ agentFleet: false }]);
    expect(view.values()).toEqual({ agentFleet: true, resourceMonitor: false });
    // The write landed and the server declined it: that is not a failed save.
    expect(view.saveFailed()).toBe(false);
  });

  it("ignores an unknown module and a value that is not a boolean", async () => {
    const log = recorder();
    const transport = answeringTransport(BOTH_ON);
    const view = settings.createSettingsView(transport, log.notify);
    await view.load();
    await view.set("resourceMonitors", false);
    await view.set("agentFleet", "off" as unknown as boolean);
    expect(transport.writes).toEqual([]);
    expect(view.values()).toEqual(BOTH_ON);
  });

  it("runs two quick toggles one at a time, so neither overwrites the other", async () => {
    const log = recorder();
    const patches: Patch[] = [];
    const releases: Array<() => void> = [];
    // The server merges each patch onto what it stored, and answers with the full settings.
    let stored: Settings = BOTH_ON;
    const view = settings.createSettingsView(
      {
        get: async () => stored,
        set: (patch) =>
          new Promise((resolve) => {
            patches.push(patch);
            releases.push(() => {
              stored = { ...stored, ...patch };
              resolve(stored);
            });
          }),
      },
      log.notify,
    );
    await view.load();

    const first = view.set("agentFleet", false);
    const second = view.set("resourceMonitor", false);
    await Promise.resolve();
    // The second write waits for the first: only one patch has reached the server.
    expect(patches).toEqual([{ agentFleet: false }]);

    releases.shift()?.();
    await first;
    await Promise.resolve();
    expect(patches).toEqual([{ agentFleet: false }, { resourceMonitor: false }]);

    releases.shift()?.();
    await second;
    expect(view.values()).toEqual({ agentFleet: false, resourceMonitor: false });
  });

  it("puts the switch back and says the save failed when the write fails, without throwing", async () => {
    const log = recorder();
    const transport = refusingWritesTransport({ agentFleet: true, resourceMonitor: false });
    const view = settings.createSettingsView(transport, log.notify);
    await view.load();

    await expect(view.set("agentFleet", false)).resolves.toBeUndefined();
    expect(transport.writes).toEqual([{ agentFleet: false }]);
    expect(view.values()).toEqual({ agentFleet: true, resourceMonitor: false });
    // The read still stands, so the switches stay usable; the page says this save did not land.
    expect(view.committed()).toBe(true);
    expect(view.readFailed()).toBe(false);
    expect(view.saveFailed()).toBe(true);

    // A later write still runs: a failure does not wedge the queue.
    const later = answeringTransport(BOTH_ON);
    const second = settings.createSettingsView(later, log.notify);
    await second.load();
    await second.set("resourceMonitor", false);
    expect(later.writes).toEqual([{ resourceMonitor: false }]);
  });

  it("does not mask a change another client made while a write was in flight", async () => {
    const log = recorder();
    const transport = pendingWriteTransport(BOTH_ON, { agentFleet: false, resourceMonitor: true });
    const view = settings.createSettingsView(transport, log.notify);
    await view.load();

    const write = view.set("agentFleet", false);
    await Promise.resolve();
    expect(transport.writes).toEqual([{ agentFleet: false }]);

    // Another client turns Resource Monitor off while this write waits for its answer, and the
    // answer was computed before that: only Agent Fleet may come from it.
    view.apply({ agentFleet: false, resourceMonitor: false });
    transport.release();
    await write;

    expect(view.values()).toEqual({ agentFleet: false, resourceMonitor: false });
  });

  it("does not mask a change another client made while a read was in flight", async () => {
    const log = recorder();
    // The read's answer was computed before the other client's change, so it is the stale one.
    const transport = pendingReadTransport(BOTH_ON);
    const view = settings.createSettingsView(transport, log.notify);

    const read = view.load();
    view.apply({ agentFleet: false, resourceMonitor: false });
    transport.release();
    await read;

    expect(view.values()).toEqual({ agentFleet: false, resourceMonitor: false });
    expect(view.committed()).toBe(true);
  });

  // The write's answer is newer than the snapshot a read in flight took before it, so the read must
  // not put the switch back where it was before the write confirmed.
  it("keeps the value a write confirmed when a read in flight answers afterwards", async () => {
    const log = recorder();
    const transport = pendingLaterReadTransport(BOTH_ON);
    const view = settings.createSettingsView(transport, log.notify);
    // The first read answers, so the switches are committed and a write may run.
    await view.load();

    const read = view.load();
    const write = view.set("agentFleet", false);
    await write;
    expect(view.values()).toEqual({ agentFleet: false, resourceMonitor: true });

    // The held read answers with the settings as they were before the write landed.
    transport.release();
    await read;

    expect(view.values()).toEqual({ agentFleet: false, resourceMonitor: true });
    expect(view.committed()).toBe(true);
  });

  it("takes a change another client made", () => {
    const log = recorder();
    const view = settings.createSettingsView(answeringTransport(BOTH_ON), log.notify);
    view.apply({ agentFleet: false, resourceMonitor: true });
    expect(view.values()).toEqual({ agentFleet: false, resourceMonitor: true });
    // A change is the server speaking, so it commits the switches as a read does.
    expect(view.committed()).toBe(true);
    expect(view.readFailed()).toBe(false);
  });

  it("keeps what it has when a change carries no data", async () => {
    const log = recorder();
    const view = settings.createSettingsView(
      answeringTransport({ agentFleet: false, resourceMonitor: true }),
      log.notify,
    );
    await view.load();
    view.apply(undefined);
    view.apply(null);
    expect(view.values()).toEqual({ agentFleet: false, resourceMonitor: true });

    // No data is not an answer either: a window that saw only this still has nothing to show.
    const fresh = settings.createSettingsView(answeringTransport(BOTH_ON, true), log.notify);
    fresh.apply(undefined);
    expect(fresh.committed()).toBe(false);
    expect(fresh.values()).toEqual(settings.DEFAULT_SETTINGS);
  });
});
