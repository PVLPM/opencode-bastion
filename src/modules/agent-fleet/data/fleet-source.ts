import type { FileDiffInfo, LocationRef, SessionInfo } from "@opencode/client/promise";
import { createEffect, createMemo, createSignal, onCleanup, type Accessor } from "solid-js";

import { detectBeams, subagentCalls, type SubagentCall } from "../model/delegations";
import type { PriceTable } from "../model/pricing";
import type { Beam, FleetView, LanesView, LineStats } from "../model/types";
import { type FleetReadData, type FleetSyncData, type SessionDiffRange } from "./fleet-view";
import { createFleetPart, createLineRefresh } from "./line-refresh";

export interface FleetData extends FleetReadData {
  readonly session: FleetReadData["session"] &
    FleetSyncData["session"] & {
      missing(sessionID: string): boolean;
      sync(sessionID: string, options?: { readonly children?: boolean }): Promise<void>;
      readonly message: FleetSyncData["session"]["message"] & {
        more(sessionID: string): boolean;
        loading(sessionID: string): boolean;
        loadMore(
          sessionID: string,
          options?: {
            readonly all?: boolean;
            readonly signal?: AbortSignal;
            readonly beforePublish?: () => void;
          },
        ): Promise<void>;
      };
    };
  readonly location: FleetReadData["location"] & FleetSyncData["location"];
}

interface FleetServer {
  readonly id: string;
  readonly connected: boolean;
  readonly data: FleetData;
  readonly client: {
    readonly session: {
      diff(input: SessionDiffRange): Promise<FileDiffInfo[]>;
    };
  };
}

export interface FleetSession {
  readonly id: string;
  readonly server: FleetServer;
}

export interface FleetHost {
  current(): FleetSession | undefined;
  openTab(server: string, id: string): void;
  fetchPrices(): Promise<PriceTable>;
  /** The panel is on screen; the clock only runs while someone can see it. */
  visible(): boolean;
}

export interface FleetSource {
  readonly fleet: Accessor<FleetView | undefined>;
  readonly lanes: Accessor<LanesView | undefined>;
  readonly beams: Accessor<readonly Beam[]>;
  readonly now: Accessor<number>;
  canOpen(sessionID: string): boolean;
  open(sessionID: string): void;
}

interface Anchor {
  readonly session: FleetSession;
  readonly data: FleetData;
  readonly serverID: string;
  readonly routedID: string;
  readonly rootID: string;
  readonly connected: boolean;
}

interface Family extends Anchor {
  readonly root: SessionInfo;
  readonly children: SessionInfo[];
  readonly descendants: SessionInfo[];
  readonly scope: string;
  readonly currentID: string;
  readonly complete: boolean;
  readonly lines: (sessionID: string) => LineStats | undefined;
  readonly waitingForHistory: (sessionID: string) => boolean;
}

interface Backfill {
  readonly sessionID: string;
  readonly scope: string;
  readonly anchors: ReadonlySet<string>;
  readonly controller: AbortController;
}

interface Hydration {
  readonly scope: string;
  readonly calls: ReadonlyMap<string, SubagentCall>;
}

function scopeKey(anchor: Anchor): string {
  return `${anchor.serverID}\n${anchor.connected ? "on" : "off"}\n${anchor.rootID}`;
}

function messageSyncKey(scope: string, sessionID: string): string {
  return `${scope}\nmessages\n${sessionID}`;
}

/** Family readiness survives a connection change; only the root/server move it. */
function familyKey(anchor: Anchor): string {
  return `${anchor.serverID}\n${anchor.rootID}`;
}

/** The SDK's location identity: directory plus workspace when present. */
function locationKey(location: LocationRef): string {
  return location.workspaceID === undefined
    ? location.directory
    : `${location.workspaceID}\n${location.directory}`;
}

function sessionInfo(data: FleetData, sessionID: string): SessionInfo | undefined {
  return data.session.get(sessionID);
}

/**
 * The store's family index is the single list both the fleet and the cost
 * estimate use, so a base total and an estimate cannot cover different members.
 */
function familyInfos(data: FleetData, rootID: string) {
  const ids = [...new Set([rootID, ...data.session.family(rootID)])];
  const infos: SessionInfo[] = [];
  for (const id of ids) {
    if (data.session.missing(id)) continue;
    const info = data.session.get(id);
    if (info !== undefined) infos.push(info);
  }
  return { ids, infos };
}

export function createFleetSource(host: FleetHost): FleetSource {
  const routed = createMemo(() => host.current());
  const [now, setNow] = createSignal(Date.now());
  const [beams, setBeams] = createSignal<readonly Beam[]>([]);
  const lineRefresh = createLineRefresh((input) => {
    const current = anchor();
    if (current === undefined) return Promise.reject(new Error("No session to diff"));
    return current.session.server.client.session.diff(input);
  });
  const [hydration, setHydration] = createSignal<Hydration | undefined>(undefined);
  const [familyReady, setFamilyReady] = createSignal<string | undefined>(undefined);
  const [historyRevision, setHistoryRevision] = createSignal(0);

  const synced = new Set<string>();
  const requestTokens = new Map<string, object>();
  const messageSynced = new Set<string>();
  const historyFailures = new Set<string>();
  let syncScope: string | undefined;
  let activation = 0;
  let beamScope: string | undefined;
  let beamPrevious: ReadonlyMap<string, SubagentCall> | undefined;
  let backfill: Backfill | undefined;
  let backfillRoot = false;

  const beamTimers = new Set<ReturnType<typeof setTimeout>>();

  function clearBeams(): void {
    for (const timer of beamTimers) clearTimeout(timer);
    beamTimers.clear();
    setBeams([]);
  }

  function addBeams(created: readonly Beam[]): void {
    setBeams((existing) => [...existing, ...created]);
    for (const beam of created) {
      const timer = setTimeout(() => {
        beamTimers.delete(timer);
        setBeams((existing) => existing.filter((entry) => entry.id !== beam.id));
      }, 900);
      beamTimers.add(timer);
    }
  }

  function bumpHistory(): void {
    setHistoryRevision((value) => value + 1);
  }

  /** Abort the one load in flight, so a stale publication never lands. */
  function abortBackfill(sessionID?: string): void {
    if (backfill === undefined) return;
    if (sessionID !== undefined && backfill.sessionID !== sessionID) return;
    const { controller } = backfill;
    backfill = undefined;
    controller.abort();
  }

  onCleanup(() => {
    abortBackfill();
    clearBeams();
  });

  function resetScope(): void {
    activation += 1;
    abortBackfill();
    synced.clear();
    requestTokens.clear();
    messageSynced.clear();
    historyFailures.clear();
    backfillRoot = false;
    setHydration(undefined);
    beamScope = undefined;
    beamPrevious = undefined;
    clearBeams();
    lineRefresh.reset();
  }

  function invalidateSync(key: string): void {
    synced.delete(key);
    requestTokens.delete(key);
  }

  function syncOnce(key: string, run: () => Promise<void>, done?: () => void): void {
    if (synced.has(key)) return;
    synced.add(key);
    const token = {};
    requestTokens.set(key, token);
    const startedAt = activation;
    run().then(
      () => {
        if (activation !== startedAt || requestTokens.get(key) !== token) return;
        requestTokens.delete(key);
        done?.();
      },
      () => {
        if (activation !== startedAt || requestTokens.get(key) !== token) return;
        requestTokens.delete(key);
        synced.delete(key);
      },
    );
  }

  const anchor = createMemo<Anchor | undefined>(() => {
    const session = routed();
    if (session === undefined) return undefined;
    return {
      session,
      data: session.server.data,
      serverID: session.server.id,
      routedID: session.id,
      rootID: session.server.data.session.root(session.id),
      connected: session.server.connected,
    };
  });

  const family = createMemo<Family | undefined>(() => {
    const current = anchor();
    if (current === undefined) return undefined;
    const root = sessionInfo(current.data, current.rootID);
    if (root === undefined) return undefined;
    const { ids, infos } = familyInfos(current.data, current.rootID);
    const children = infos.filter((info) => info.id !== root.id && info.parentID === root.id);
    const descendants = infos.filter((info) => info.id !== root.id && info.parentID !== root.id);
    const scope = scopeKey(current);
    return {
      ...current,
      root,
      children,
      descendants,
      scope,
      currentID: current.routedID,
      // A cost total is only claimed once the family sync resolved and every
      // indexed member has info; otherwise the estimate could cover less. The
      // index is the host's known family for this root, not a full tree crawl.
      complete: familyReady() === familyKey(current) && infos.length === ids.length,
      lines: (sessionID: string) => lineRefresh.lines().get(`${scope}\n${sessionID}`),
      waitingForHistory: (sessionID) => current.data.session.message.more(sessionID),
    };
  });

  let trackedFamily: string | undefined;
  createEffect(() => {
    const current = anchor();
    const key = current === undefined ? undefined : familyKey(current);
    if (key === trackedFamily) return;
    trackedFamily = key;
    setFamilyReady(undefined);
  });

  let trackedRouted: { readonly scope: string; readonly id: string } | undefined;

  createEffect(() => {
    const current = anchor();
    const scope = current === undefined ? undefined : scopeKey(current);
    if (scope !== syncScope) {
      syncScope = scope;
      resetScope();
    }
    if (current === undefined || scope === undefined) {
      trackedRouted = undefined;
    } else {
      // Invalidate before scheduling so a replayed route is not swallowed by
      // the previous request's latch. A scope change already reset the state.
      const previous = trackedRouted;
      trackedRouted = { scope, id: current.routedID };
      if (previous !== undefined && previous.scope === scope && previous.id !== current.routedID) {
        abortBackfill(current.routedID);
        historyFailures.delete(current.routedID);
        invalidateSync(messageSyncKey(scope, current.routedID));
        messageSynced.delete(messageSyncKey(scope, current.routedID));
        bumpHistory();
      }
    }
    if (current === undefined || scope === undefined || !current.connected) return;
    const data = current.data;
    if (data.session.missing(current.rootID)) return;

    syncOnce(`${scope}\nrouted\n${current.routedID}`, () => data.session.sync(current.routedID));
    syncOnce(
      `${scope}\nroot`,
      () => data.session.sync(current.rootID, { children: true }),
      () => {
        if (syncScope !== scope) return;
        setFamilyReady(familyKey(current));
      },
    );

    const root = sessionInfo(data, current.rootID);
    if (root === undefined) return;

    const { infos } = familyInfos(data, current.rootID);
    const direct = new Set([
      root.id,
      ...infos.filter((info) => info.parentID === root.id).map((info) => info.id),
    ]);
    const locations = new Map<string, LocationRef>();
    for (const info of infos) locations.set(locationKey(info.location), info.location);
    for (const [key, location] of locations) {
      syncOnce(`${scope}\nagents\n${key}`, () => data.location.agent.sync(location));
      syncOnce(`${scope}\nmodels\n${key}`, () => data.location.model.sync(location));
      syncOnce(`${scope}\nproviders\n${key}`, () => data.location.provider.sync(location));
    }

    for (const info of infos) {
      syncOnce(
        messageSyncKey(scope, info.id),
        () => data.session.message.sync(info.id),
        () => {
          if (syncScope !== scope) return;
          messageSynced.add(messageSyncKey(scope, info.id));
          historyFailures.delete(info.id);
          bumpHistory();
          if (info.id === root.id) {
            setHydration({
              scope,
              calls: subagentCalls(data.session.message.list(info.id)),
            });
          }
        },
      );
      // Permissions and forms only drive the live root and direct-child cards.
      if (!direct.has(info.id)) continue;
      syncOnce(`${scope}\npermissions\n${info.id}`, () => data.session.permission.sync(info.id));
      syncOnce(`${scope}\nforms\n${info.id}`, () => data.session.form.sync(info.id, info.location));
    }
  });

  createEffect(() => {
    const current = anchor();
    if (current === undefined) return;
    const scope = scopeKey(current);
    const hydrated = hydration();
    // A settle with no new rows still has to consume a pending rebaseline.
    historyRevision();
    if (hydrated === undefined || hydrated.scope !== scope) return;
    const next = subagentCalls(current.data.session.message.list(current.rootID));
    if (beamScope !== scope || beamPrevious === undefined) {
      beamScope = scope;
      beamPrevious = hydrated.calls;
    }
    if (backfillRoot) {
      backfillRoot = false;
      beamPrevious = next;
      const calls = new Map(hydrated.calls);
      for (const [toolID, call] of next) {
        if (!calls.has(toolID)) calls.set(toolID, call);
      }
      setHydration({ scope, calls });
      return;
    }
    const created = detectBeams(hydrated.calls, beamPrevious, next);
    beamPrevious = next;
    if (created.length > 0) addBeams(created);
  });

  createEffect(() => {
    const current = family();
    const active = backfill;
    if (current === undefined) {
      // A deleted root has no family left to queue, but its load still has to stop.
      if (active !== undefined) {
        abortBackfill();
        bumpHistory();
      }
      return;
    }
    if (!current.connected) return;
    const scope = scopeKey(current);
    // Every settled page asks for the next member; one load runs at a time.
    historyRevision();
    const members = [current.root, ...current.children, ...current.descendants];
    if (active !== undefined) {
      // A deleted member must free the single-flight slot for the rest.
      if (members.some((info) => info.id === active.sessionID)) return;
      abortBackfill();
      bumpHistory();
      return;
    }
    const data = current.data;
    for (const info of members) {
      if (!messageSynced.has(messageSyncKey(scope, info.id))) continue;
      if (historyFailures.has(info.id)) continue;
      if (data.session.message.loading(info.id)) continue;
      if (!data.session.message.more(info.id)) continue;
      const anchors = new Set(data.session.message.list(info.id).map((message) => message.id));
      const controller = new AbortController();
      const load: Backfill = { sessionID: info.id, scope, anchors, controller };
      const startedAt = activation;
      backfill = load;
      const options =
        info.id === current.rootID
          ? {
              all: true,
              signal: controller.signal,
              beforePublish: () => {
                backfillRoot = true;
              },
            }
          : { all: true, signal: controller.signal };
      data.session.message.loadMore(info.id, options).then(
        () => {
          if (backfill !== load) return;
          backfill = undefined;
          if (activation !== startedAt || syncScope !== scope) return;
          // A concurrent host sync can replace the window; losing an anchor
          // means this session's history is no longer trustworthy.
          const present = new Set(data.session.message.list(info.id).map((message) => message.id));
          for (const anchor of load.anchors) {
            if (present.has(anchor)) continue;
            historyFailures.add(info.id);
            break;
          }
          bumpHistory();
        },
        () => {
          if (backfill !== load) return;
          backfill = undefined;
          if (activation !== startedAt || syncScope !== scope) return;
          historyFailures.add(info.id);
          bumpHistory();
        },
      );
      return;
    }
  });

  const { fleet, lanes } = createFleetPart(family, host.fetchPrices, lineRefresh);

  const hasActiveMember = createMemo(() => {
    const view = fleet();
    return (
      view !== undefined &&
      (view.active.length > 0 || view.root.status === "running" || view.root.status === "waiting")
    );
  });

  createEffect(() => {
    if (!host.visible() || !hasActiveMember()) return;
    setNow(Date.now());
    const interval = setInterval(() => setNow(Date.now()), 1_000);
    onCleanup(() => clearInterval(interval));
  });

  function canOpenIn(currentFamily: Family, sessionID: string): boolean {
    const member =
      sessionID === currentFamily.rootID ||
      currentFamily.children.some((info) => info.id === sessionID);
    return member && !currentFamily.data.session.missing(sessionID);
  }

  function canOpen(sessionID: string): boolean {
    const currentFamily = family();
    return currentFamily !== undefined && canOpenIn(currentFamily, sessionID);
  }

  function open(sessionID: string): void {
    const currentFamily = family();
    if (currentFamily === undefined || !canOpenIn(currentFamily, sessionID)) return;
    host.openTab(currentFamily.serverID, sessionID);
  }

  return { fleet, lanes, beams, now, canOpen, open };
}
