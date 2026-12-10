import type { FileDiffInfo, SessionInfo } from "@opencode/client/promise";
import { createEffect, createMemo, createSignal, onCleanup, type Accessor } from "solid-js";

import { type FleetReadData, type FleetSyncData, type SessionDiffRange } from "../data/fleet-view";
import { createFleetPart, createLineRefresh } from "../data/line-refresh";
import type { PriceTable } from "../model/pricing";
import type { FleetView, LanesView } from "../model/types";
import type { FirstUserMessages } from "./first-user";

/** The TUI data slice: the shared read and sync shapes; the SDK types erase. */
export type TuiFleetData = FleetReadData & FleetSyncData;

export interface TuiFleetHost {
  /** `ctx.client.session.diff`, in the TUI's sandboxed client. */
  readonly diff: (input: SessionDiffRange) => Promise<readonly FileDiffInfo[]>;
  /** The session's first prompt, when the store's page may not hold it. */
  readonly firstUser: FirstUserMessages;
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
  const lineRefresh = createLineRefresh((input) => host.diff(input));
  let syncedRoot: string | undefined;
  let disposed = false;

  onCleanup(() => {
    disposed = true;
  });

  async function syncFamily(rootID: string): Promise<void> {
    await data.session.sync(rootID);
    const ids = [...new Set([rootID, ...data.session.family(rootID)])];
    for (const id of ids) {
      const location = data.session.get(id)?.location;
      await data.session.message.sync(id);
      await data.session.permission.sync(id);
      await data.session.form.sync(id, location);
      if (location === undefined) continue;
      await Promise.all([
        data.location.agent.sync(location),
        data.location.model.sync(location),
        data.location.provider.sync(location),
      ]);
    }
    void Promise.all(ids.map((id) => host.firstUser.resolve(id))).then(() => {
      if (!disposed && syncedRoot === rootID) setRevision((value) => value + 1);
    });
  }

  createEffect(() => {
    const rootID = data.session.root(routed());
    if (rootID === syncedRoot) return;
    syncedRoot = rootID;
    lineRefresh.reset();
    setReady(false);
    setRevision((value) => value + 1);
    void syncFamily(rootID).then(
      () => {
        if (disposed || syncedRoot !== rootID) return;
        setReady(true);
        setRevision((value) => value + 1);
      },
      (cause) => {
        if (!disposed && syncedRoot === rootID) host.log("[bastion] TUI fleet sync failed", cause);
      },
    );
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
