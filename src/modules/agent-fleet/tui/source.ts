import type { SessionInfo } from "@opencode/client/promise";
import { createEffect, createMemo, createSignal, onCleanup, type Accessor } from "solid-js";

import type { FleetReadData, FleetSyncData } from "../data/fleet-view";
import { createFleetPart, type LineRefresh } from "../data/line-refresh";
import type { JobRef } from "../model/background";
import type { PriceTable } from "../model/pricing";
import type { FleetView, LanesView } from "../model/types";
import type { FirstUserMessages } from "./first-user";
import type { UsageHistory } from "./usage-history";

/** The TUI data slice: the shared read and sync shapes; the SDK types erase. */
export type TuiFleetData = FleetReadData &
  FleetSyncData & {
    /** Running jobs of a session and of those below it; a host without it has none to show. */
    readonly job?: { list(sessionID: string): readonly JobRef[] };
  };

export interface TuiFleetHost {
  /** The module-lifetime diff cache; reopening the panel reuses its answers. */
  readonly lineRefresh: LineRefresh;
  /** The session's first prompt, when the store's page may not hold it. */
  readonly firstUser: FirstUserMessages;
  /** The usage older than the store's page, which the prices need. */
  readonly usageHistory: UsageHistory;
  readonly fetchPrices: () => Promise<PriceTable>;
  readonly log: (message: string, cause: unknown) => void;
}

export interface TuiFleetSource {
  readonly fleet: Accessor<FleetView | undefined>;
  readonly lanes: Accessor<LanesView | undefined>;
  readonly now: Accessor<number>;
}

const TICK_MS = 1_000;

/**
 * The TUI store is the host's own session store, synced per routed root. The
 * clock runs only while a member is live, like the Desktop panel's; prices and
 * diffs are asked lazily, and a failure leaves the value unknown.
 */
export function createTuiFleetSource(
  data: TuiFleetData,
  routed: Accessor<string>,
  host: TuiFleetHost,
): TuiFleetSource {
  const [now, setNow] = createSignal(Date.now());
  const [revision, setRevision] = createSignal(0);
  const [ready, setReady] = createSignal(false);
  const lineRefresh = host.lineRefresh;
  let syncedRoot: string | undefined;
  let disposed = false;

  onCleanup(() => {
    disposed = true;
  });

  async function attempt(what: string, run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (cause) {
      host.log(`[bastion] TUI ${what} sync failed`, cause);
    }
  }

  /**
   * One session at a time: a page carries whole messages, and a large family has many sessions.
   * A session whose first prompt is already loaded has nothing older to read.
   */
  async function loadUsage(rootID: string, ids: readonly string[]): Promise<void> {
    for (const id of ids) {
      const first = await host.firstUser.resolve(id);
      if (disposed || syncedRoot !== rootID) return;
      const loaded = data.session.message.list(id);
      if (first !== undefined && loaded.some((message) => message.id === first)) continue;
      await host.usageHistory.load(id);
      if (disposed || syncedRoot !== rootID) return;
      setRevision((value) => value + 1);
    }
  }

  async function syncFamily(rootID: string): Promise<void> {
    await data.session.sync(rootID);
    if (disposed || syncedRoot !== rootID) return;
    // Cost and the family index need the session sync only; a message,
    // permission, form or location failure must not hide the whole family.
    setReady(true);
    setRevision((value) => value + 1);
    const ids = [...new Set([rootID, ...data.session.family(rootID)])];
    for (const id of ids) {
      const location = data.session.get(id)?.location;
      await attempt(`messages for ${id}`, () => data.session.message.sync(id));
      await attempt(`permissions for ${id}`, () => data.session.permission.sync(id));
      await attempt(`forms for ${id}`, () => data.session.form.sync(id, location));
      if (location === undefined) continue;
      await attempt(`location for ${id}`, async () => {
        await Promise.all([
          data.location.agent.sync(location),
          data.location.model.sync(location),
          data.location.provider.sync(location),
        ]);
      });
    }
    if (disposed || syncedRoot !== rootID) return;
    setRevision((value) => value + 1);
    void Promise.all(ids.map((id) => host.firstUser.resolve(id))).then(() => {
      if (!disposed && syncedRoot === rootID) setRevision((value) => value + 1);
    });
    void loadUsage(rootID, ids);
  }

  createEffect(() => {
    const rootID = data.session.root(routed());
    if (rootID === syncedRoot) return;
    const previous = syncedRoot;
    syncedRoot = rootID;
    // A fresh panel must not wipe the module's cache; only a route change drops it.
    if (previous !== undefined) lineRefresh.reset();
    setReady(false);
    setRevision((value) => value + 1);
    void syncFamily(rootID).catch((cause) => {
      if (disposed || syncedRoot !== rootID) return;
      // A failed root sync must not latch; the next store change retries it.
      syncedRoot = undefined;
      host.log("[bastion] TUI fleet sync failed", cause);
    });
  });

  const family = createMemo(() => {
    revision();
    const routedID = routed();
    const rootID = data.session.root(routedID);
    const root = data.session.get(rootID);
    if (root === undefined) return undefined;
    const ids = [...new Set([rootID, ...data.session.family(rootID)])];
    const infos: SessionInfo[] = [];
    for (const id of ids) {
      const info = data.session.get(id);
      if (info !== undefined) infos.push(info);
    }
    const children = infos.filter((info) => info.id !== root.id && info.parentID === root.id);
    const descendants = infos.filter((info) => info.id !== root.id && info.parentID !== root.id);
    return {
      data,
      routedID,
      root,
      children,
      descendants,
      jobs: data.job?.list(rootID),
      usage: (sessionID: string) =>
        host.usageHistory.merge(sessionID, data.session.message.list(sessionID)),
      scope: rootID,
      currentID: routedID,
      connected: true,
      complete: ready() && infos.length === ids.length,
      lines: (sessionID: string) => lineRefresh.lines().get(`${rootID}\n${sessionID}`),
      waitingForHistory: (sessionID: string) => host.firstUser.waiting(sessionID),
      firstUserMessage: (sessionID: string) => host.firstUser.get(sessionID),
    };
  });

  const live = createMemo(() => {
    const current = family();
    if (current === undefined) return false;
    for (const info of [current.root, ...current.children]) {
      if (data.session.status(info.id) === "running") return true;
      if ((data.session.permission.list(info.id)?.length ?? 0) > 0) return true;
      if ((data.session.form.list(info.id, info.location)?.length ?? 0) > 0) return true;
    }
    return false;
  });

  createEffect(() => {
    if (!live()) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    onCleanup(() => clearInterval(timer));
  });

  const { fleet, lanes } = createFleetPart(family, host.fetchPrices, lineRefresh);

  return { fleet, lanes, now };
}
