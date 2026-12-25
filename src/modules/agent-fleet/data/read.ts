import type {
  AgentInfo,
  LocationRef,
  ModelInfo,
  ModelRef,
  PermissionRequest,
  ProviderInfo,
  SessionInfo,
  SessionMessageInfo,
  TokenUsageInfo,
} from "@opencode/client/promise";

import { backgroundWork, type JobRef } from "../model/background";
import { buildFleet, sessionTitle, type SessionSnapshot } from "../model/fleet";
import { deriveLanes, type LaneSession } from "../model/lanes";
import {
  compactionModel,
  resolveTariff,
  usageCost,
  usageRecords,
  type ModelTariff,
  type PriceTable,
  type UsageRecord,
} from "../model/pricing";
import { isTicking, latestAssistant } from "../model/status";
import type { FleetView, LanesView, LineStats } from "../model/types";
import { tokenTotal } from "../model/usage";

/**
 * The read slice both parts' stores satisfy; syncing and presentation state
 * stay with each part. Structural, so the GUI and TUI stores both fit uncast.
 */
export interface FleetReadData {
  readonly session: {
    get(sessionID: string): SessionInfo | undefined;
    root(sessionID: string): string;
    family(sessionID: string): string[];
    cost(sessionID: string): number;
    status(sessionID: string): "idle" | "running";
    readonly message: {
      list(sessionID: string): readonly SessionMessageInfo[];
    };
    readonly permission: {
      list(sessionID: string): PermissionRequest[] | undefined;
    };
    readonly form: {
      list(sessionID: string, location?: LocationRef): readonly unknown[] | undefined;
    };
  };
  readonly location: {
    readonly agent: {
      list(location?: LocationRef): AgentInfo[] | undefined;
    };
    readonly model: {
      list(location?: LocationRef): ModelInfo[] | undefined;
    };
    readonly provider: {
      list(location?: LocationRef): ProviderInfo[] | undefined;
    };
  };
}

/** The messages a session is priced by, for a store that holds only the newest of them. */
export type UsageMessages = (sessionID: string) => readonly SessionMessageInfo[];

/** A session's changed lines by the map key the part chose. */
export type LineMap = ReadonlyMap<string, LineStats | undefined>;

/** Immutable map write: an unchanged value keeps the previous map identity. */
export function withLine(current: LineMap, key: string, value: LineStats | undefined): LineMap {
  if (current.get(key) === value) return current;
  const next = new Map(current);
  next.set(key, value);
  return next;
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/**
 * One build's route lookups: a location's model catalog is read once, and each route is
 * matched once, so a transcript of thousands of usage records costs one catalog read per
 * location instead of one per record. A build is synchronous, so the catalog cannot move
 * under it; the next build reads the next version. The maps are nested by id rather than
 * keyed by a joined string: this runs once per usage record.
 *
 * ModelRef.id is the host route key (ModelInfo.id), not ModelInfo.modelID. Exported because
 * the provider ids a window has to ask for are read off this same record.
 */
export function modelRoutes(
  data: FleetReadData,
): (location: LocationRef, ref: ModelRef) => ModelInfo | undefined {
  /** Each location's routes by provider, then by model id, filled on first ask. */
  const byLocation = new Map<string, Map<string, Map<string, ModelInfo | undefined>>>();
  return (location, ref) => {
    let byProvider = byLocation.get(location.directory);
    if (byProvider === undefined) {
      byProvider = new Map();
      byLocation.set(location.directory, byProvider);
    }
    let routes = byProvider.get(ref.providerID);
    if (routes === undefined) {
      routes = new Map();
      byProvider.set(ref.providerID, routes);
    }
    if (routes.has(ref.id)) return routes.get(ref.id);
    const model = data.location.model
      .list(location)
      ?.find((entry) => entry.providerID === ref.providerID && entry.id === ref.id);
    routes.set(ref.id, model);
    return model;
  };
}

function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value === "" ? undefined : value;
}

/**
 * The display name of one agent, from its location's catalog. A session with no chosen agent is
 * named by the agent the latest assistant turn reports, then the catalog's default (its first
 * entry, when that entry is a visible primary), and only then by the neutral word.
 */
function agentNameFor(
  agents: readonly AgentInfo[] | undefined,
  agentID: string | undefined,
  messages: readonly SessionMessageInfo[],
): string {
  const chosen = nonEmpty(agentID) ?? nonEmpty(latestAssistant(messages)?.agent);
  if (chosen !== undefined) {
    const agent = agents?.find((entry) => entry.id === chosen);
    return capitalize(agent?.name ?? chosen);
  }
  const first = agents?.[0];
  if (first !== undefined && first.mode !== "subagent" && !first.hidden) {
    return capitalize(nonEmpty(first.name) ?? first.id);
  }
  return "Agent";
}

/** The display name of one provider, from its location's catalog. */
function providerNameFor(
  providers: readonly ProviderInfo[] | undefined,
  providerID: string,
): string {
  return providers?.find((provider) => provider.id === providerID)?.name ?? providerID;
}

/** One catalog read per location, remembered for the rest of a build. */
function oncePerLocation<T>(
  read: (location: LocationRef) => readonly T[] | undefined,
): (location: LocationRef) => readonly T[] | undefined {
  const held = new Map<string, readonly T[] | undefined>();
  return (location) => {
    const key = location.directory;
    if (!held.has(key)) held.set(key, read(location));
    return held.get(key);
  };
}

/**
 * One route's cost, from this build's caches: the route lookup is the build's, the tariff is
 * remembered per route for the build, and both are pure reads of the table and the catalog.
 */
function priceUsage(
  route: (location: LocationRef, ref: ModelRef) => ModelInfo | undefined,
  tariffs: Map<string, Map<string, Map<string, ModelTariff | undefined>>>,
  table: PriceTable | undefined,
  info: SessionInfo,
  ref: ModelRef | undefined,
  tokens: TokenUsageInfo,
  aggregated: boolean,
): number | undefined {
  if (ref === undefined) return undefined;
  let byProvider = tariffs.get(info.location.directory);
  if (byProvider === undefined) {
    byProvider = new Map();
    tariffs.set(info.location.directory, byProvider);
  }
  let byModel = byProvider.get(ref.providerID);
  if (byModel === undefined) {
    byModel = new Map();
    byProvider.set(ref.providerID, byModel);
  }
  let tariff = byModel.get(ref.id);
  if (!byModel.has(ref.id)) {
    tariff = resolveTariff({ table, ref, native: route(info.location, ref) });
    byModel.set(ref.id, tariff);
  }
  return tariff === undefined ? undefined : usageCost(tariff, tokens, aggregated);
}

/**
 * Whether one session carries usage the host did not price, remembered while its records, its
 * cost and its token counts are the same. A mixed session reports a base cost but still
 * contains unpriced records.
 */
function needsEstimateOf(info: SessionInfo, records: readonly UsageRecord[]): boolean {
  const tokens = tokenTotal(info.tokens);
  if (info.cost === 0 && Number.isFinite(tokens) && tokens > 0) return true;
  const held = estimates.get(records);
  if (held !== undefined && held.cost === info.cost && held.tokens === info.tokens) {
    return held.needed;
  }
  const needed = records.some((record) => {
    const total = tokenTotal(record.tokens);
    return (record.cost ?? 0) === 0 && Number.isFinite(total) && total > 0;
  });
  estimates.set(records, { cost: info.cost, tokens: info.tokens, needed });
  return needed;
}

/** Each session's estimate need, keyed by the records it was read from. */
const estimates = new WeakMap<
  readonly UsageRecord[],
  { readonly cost: number; readonly tokens: TokenUsageInfo; readonly needed: boolean }
>();

/**
 * Whether any loaded member carries usage the host did not price. A mixed
 * session reports a base cost but still contains unpriced records.
 */
export function needsEstimate(
  data: FleetReadData,
  infos: readonly SessionInfo[],
  usage: UsageMessages = (sessionID) => data.session.message.list(sessionID),
): boolean {
  return infos.some((info) => needsEstimateOf(info, usageRecords(usage(info.id))));
}

export interface FleetReadInput {
  readonly data: FleetReadData;
  readonly root: SessionInfo;
  readonly children: readonly SessionInfo[];
  readonly descendants: readonly SessionInfo[];
  readonly currentID: string;
  /** False once the host connection drops; live statuses become unknown. */
  readonly connected: boolean;
  /** False until the family index and every member's info have loaded. */
  readonly complete: boolean;
  readonly lines: (sessionID: string) => LineStats | undefined;
  readonly prices: PriceTable | undefined;
  /** Absent when the store holds the whole transcript. */
  readonly usage?: UsageMessages | undefined;
  /** The host's running jobs for this family; undefined when unknown. */
  readonly jobs?: readonly JobRef[] | undefined;
}

/** The fleet view both parts render, built from their own store. */
export function buildFleetRead(input: FleetReadInput): FleetView {
  const { data } = input;
  const parents = new Map<string, string | undefined>();
  for (const info of [...input.children, ...input.descendants]) parents.set(info.id, info.parentID);
  const work = backgroundWork(input.jobs, input.root.id, (id) => parents.get(id));
  const snapshot = (info: SessionInfo): SessionSnapshot => ({
    background: work.get(info.id),
    info,
    running: data.session.status(info.id) === "running",
    messages: data.session.message.list(info.id),
    usage: input.usage?.(info.id),
    permissions: data.session.permission.list(info.id)?.length ?? 0,
    forms: data.session.form.list(info.id, info.location)?.length ?? 0,
    lines: input.lines(info.id),
  });
  // A descendant feeds cost and usage only; it is never a live card, but its
  // loaded messages are what carry its unpriced usage records.
  const costSnapshot = (info: SessionInfo): SessionSnapshot => ({
    info,
    running: false,
    messages: data.session.message.list(info.id),
    usage: input.usage?.(info.id),
    permissions: 0,
    forms: 0,
    lines: undefined,
  });
  const route = modelRoutes(data);
  /** This build's resolved tariffs, by location, provider and model. */
  const tariffs = new Map<string, Map<string, Map<string, ModelTariff | undefined>>>();
  /** The agent and provider catalogs, one read per location for this build. */
  const agentsAt = oncePerLocation((location: LocationRef) => data.location.agent.list(location));
  const providersAt = oncePerLocation((location: LocationRef) =>
    data.location.provider.list(location),
  );
  const agentName = (info: SessionInfo, messages: readonly SessionMessageInfo[]): string =>
    agentNameFor(agentsAt(info.location), info.agent, messages);
  const providerName = (location: LocationRef, providerID: string): string =>
    providerNameFor(providersAt(location), providerID);
  return buildFleet({
    root: snapshot(input.root),
    children: input.children.map(snapshot),
    descendants: input.descendants.map(costSnapshot),
    currentID: input.currentID,
    agentName,
    modelLabel: (location, ref) =>
      ref === undefined
        ? undefined
        : {
            providerID: ref.providerID,
            modelID: ref.id,
            providerName: providerName(location, ref.providerID),
            name: route(location, ref)?.name ?? ref.id,
          },
    contextLimit: (location, ref) =>
      ref === undefined ? undefined : route(location, ref)?.limit.context,
    compactionModel: (location) => compactionModel(agentsAt(location)),
    price: (info, ref, tokens, aggregated) =>
      priceUsage(route, tariffs, input.prices, info, ref, tokens, aggregated),
    priceKey: input.prices,
    familyCost: data.session.cost(input.root.id),
    familyComplete: input.complete,
    connected: input.connected,
  });
}

interface LanesReadInput {
  readonly data: FleetReadData;
  readonly root: SessionInfo;
  readonly children: readonly SessionInfo[];
}

/** The lanes view for the same family, following the fleet's statuses. */
export function buildLanesRead(input: LanesReadInput, fleet: FleetView): LanesView {
  const views = new Map<string, FleetView["root"]>();
  for (const agent of [fleet.root, ...fleet.active, ...fleet.inactive]) {
    views.set(agent.sessionID, agent);
  }
  const laneSession = (info: SessionInfo): LaneSession => {
    // The lane follows the card statuses, which a disconnect demotes to
    // Unknown; the raw store status cannot outrank that.
    const view = views.get(info.id);
    return {
      info,
      running: view !== undefined && isTicking(view),
      waiting: view?.status === "waiting",
      messages: input.data.session.message.list(info.id),
    };
  };
  /** The agent catalog, one read per location for this build. */
  const agentsAt = oncePerLocation((location: LocationRef) =>
    input.data.location.agent.list(location),
  );
  return deriveLanes({
    root: laneSession(input.root),
    children: input.children.map(laneSession),
    agentName: (info, messages) => agentNameFor(agentsAt(info.location), info.agent, messages),
    title: (info) => sessionTitle(info.title),
  });
}
