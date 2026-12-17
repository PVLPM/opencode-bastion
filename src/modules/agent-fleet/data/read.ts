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

import { buildFleet, sessionTitle, type SessionSnapshot } from "../model/fleet";
import { deriveLanes, type LaneSession } from "../model/lanes";
import { resolveTariff, usageCost, usageRecords, type PriceTable } from "../model/pricing";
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
 * ModelRef.id is the host route key (ModelInfo.id), not ModelInfo.modelID. Exported because the
 * provider ids a window has to ask for are read off this same record.
 */
export function modelFor(
  data: FleetReadData,
  location: LocationRef,
  ref: ModelRef,
): ModelInfo | undefined {
  return data.location.model
    .list(location)
    ?.find((model) => model.providerID === ref.providerID && model.id === ref.id);
}

function providerNameFor(data: FleetReadData, location: LocationRef, providerID: string): string {
  return (
    data.location.provider.list(location)?.find((provider) => provider.id === providerID)?.name ??
    providerID
  );
}

function agentNameFor(data: FleetReadData, info: SessionInfo): string {
  const agent = data.location.agent.list(info.location)?.find((entry) => entry.id === info.agent);
  return capitalize(agent?.name ?? info.agent ?? "unknown");
}

function priceUsage(
  data: FleetReadData,
  table: PriceTable | undefined,
  info: SessionInfo,
  ref: ModelRef | undefined,
  tokens: TokenUsageInfo,
  aggregated: boolean,
): number | undefined {
  if (ref === undefined) return undefined;
  const tariff = resolveTariff({ table, ref, native: modelFor(data, info.location, ref) });
  return tariff === undefined ? undefined : usageCost(tariff, tokens, aggregated);
}

/**
 * Whether any loaded member carries usage the host did not price. A mixed
 * session reports a base cost but still contains unpriced records.
 */
export function needsEstimate(data: FleetReadData, infos: readonly SessionInfo[]): boolean {
  return infos.some((info) => {
    const tokens = tokenTotal(info.tokens);
    if (info.cost === 0 && Number.isFinite(tokens) && tokens > 0) return true;
    return usageRecords(data.session.message.list(info.id)).some((record) => {
      const total = tokenTotal(record.tokens);
      return (record.cost ?? 0) === 0 && Number.isFinite(total) && total > 0;
    });
  });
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
}

/** The fleet view both parts render, built from their own store. */
export function buildFleetRead(input: FleetReadInput): FleetView {
  const { data } = input;
  const snapshot = (info: SessionInfo): SessionSnapshot => ({
    info,
    running: data.session.status(info.id) === "running",
    messages: data.session.message.list(info.id),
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
    permissions: 0,
    forms: 0,
    lines: undefined,
  });
  return buildFleet({
    root: snapshot(input.root),
    children: input.children.map(snapshot),
    descendants: input.descendants.map(costSnapshot),
    currentID: input.currentID,
    agentName: (info) => agentNameFor(data, info),
    modelLabel: (location, ref) =>
      ref === undefined
        ? undefined
        : {
            providerID: ref.providerID,
            modelID: ref.id,
            providerName: providerNameFor(data, location, ref.providerID),
            name: modelFor(data, location, ref)?.name ?? ref.id,
          },
    contextLimit: (location, ref) =>
      ref === undefined ? undefined : modelFor(data, location, ref)?.limit.context,
    price: (info, ref, tokens, aggregated) =>
      priceUsage(data, input.prices, info, ref, tokens, aggregated),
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
  const statuses = new Map<string, FleetView["root"]["status"]>();
  for (const agent of [fleet.root, ...fleet.active, ...fleet.inactive]) {
    statuses.set(agent.sessionID, agent.status);
  }
  const laneSession = (info: SessionInfo): LaneSession => {
    // The lane follows the card statuses, which a disconnect demotes to
    // Unknown; the raw store status cannot outrank that.
    const status = statuses.get(info.id);
    return {
      info,
      running: status === "running" || status === "waiting",
      waiting: status === "waiting",
      messages: input.data.session.message.list(info.id),
    };
  };
  return deriveLanes({
    root: laneSession(input.root),
    children: input.children.map(laneSession),
    agentName: (info) => agentNameFor(input.data, info),
    title: (info) => sessionTitle(info.title),
  });
}
