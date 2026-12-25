import type {
  ModelRef,
  SessionInfo,
  SessionMessageInfo,
  TokenUsageInfo,
} from "@opencode/client/promise";

import { deriveActivity, firstLine } from "./activity";
import { delegations } from "./delegations";
import { memoPastOverlay } from "./memo";
import { priceSession, usageRecords, type SessionPrice, type UsageRecord } from "./pricing";
import { promptText } from "./prompt";
import { deriveStatus, latestAssistant, liveStatus } from "./status";
import type { AgentView, FleetView, LineStats, ModelLabel, Money, TokenStats } from "./types";
import { contextUsage, sessionInterval, tokenTotal } from "./usage";

export interface SessionSnapshot {
  info: SessionInfo;
  running: boolean;
  messages: readonly SessionMessageInfo[];
  /** The whole transcript's usage, when `messages` is only its newest page. */
  usage?: readonly SessionMessageInfo[] | undefined;
  permissions: number;
  forms: number;
  lines: LineStats | undefined;
  /** The activity words of the running background jobs that count for this session. */
  background?: string | undefined;
}

export interface FleetInput {
  root: SessionSnapshot;
  children: SessionSnapshot[];
  /** Every descendant at any depth; feeds the family total, never a live card. */
  descendants: SessionSnapshot[];
  currentID: string;
  agentName(info: SessionInfo, messages: readonly SessionMessageInfo[]): string;
  modelLabel(location: SessionInfo["location"], ref?: ModelRef): ModelLabel | undefined;
  contextLimit(location: SessionInfo["location"], ref?: ModelRef): number | undefined;
  /** The model this location's compaction agent is configured with, when it names one. */
  compactionModel?(location: SessionInfo["location"]): ModelRef | undefined;
  /** Estimated dollars for one usage record, or undefined when its route is unpriceable. */
  price(
    info: SessionInfo,
    ref: ModelRef | undefined,
    tokens: TokenUsageInfo,
    aggregated: boolean,
  ): number | undefined;
  /**
   * Identity of what `price` answers from, the price table itself: a member's price is
   * remembered while this, its records, its reported cost and its token counts hold. Absent
   * means the price inputs are not identified, and nothing is remembered.
   */
  readonly priceKey?: object | undefined;
  /** Exact reported cost for the whole family, as the store already sums it. */
  familyCost: number;
  /** False until the family index and every member's info have loaded. */
  familyComplete: boolean;
  /** False once the host connection drops; live statuses become unknown. */
  connected: boolean;
}

/**
 * Each member's last price, by the records it was made from, kept only while the reported cost,
 * the token counts and the price inputs are the same. A frozen transcript answers the same
 * records array for as long as it holds, so a rebuild reuses the price; the TUI's mutable lists
 * answer a new array every time, so they never hit it.
 */
const memberPrices = new WeakMap<
  readonly UsageRecord[],
  {
    readonly base: number;
    readonly tokens: TokenUsageInfo;
    readonly key: object | undefined;
    readonly fallback: string;
    readonly price: SessionPrice;
  }
>();

/** A decided cost and the estimated share the store's cumulative cost omits. */
function memberCost(input: FleetInput, snapshot: SessionSnapshot): SessionPrice {
  const records = usageRecords(snapshot.usage ?? snapshot.messages);
  const base = snapshot.info.cost;
  const tokens = snapshot.info.tokens;
  const key = input.priceKey;
  const compaction = input.compactionModel?.(snapshot.info.location);
  const session = snapshot.info.model;
  // The catalog and the session can name another model while records and table stay.
  const fallback = [compaction?.providerID, compaction?.id, session?.providerID, session?.id].join(
    "\n",
  );
  const held = memberPrices.get(records);
  if (
    key !== undefined &&
    held !== undefined &&
    held.base === base &&
    held.tokens === tokens &&
    held.key === key &&
    held.fallback === fallback
  ) {
    return held.price;
  }
  const price = priceSession({
    base,
    tokens,
    records,
    compactionModel: compaction,
    sessionModel: session,
    price: (ref, usage, aggregated) => input.price(snapshot.info, ref, usage, aggregated),
  });
  if (key !== undefined) memberPrices.set(records, { base, tokens, key, fallback, price });
  return price;
}

/**
 * The smallest meaningful dollar difference. Record costs and the native base
 * are decimal dollars summed as floats, so equality needs a tolerance.
 */
const COST_EPSILON = 1e-9;

/**
 * The reported family sum already covers every member's reported cost, so only
 * the estimated share is added; that share is the whole estimate for a member
 * with no reported cost. Any member that cannot be priced leaves the family
 * total unknown instead of silently undercounting it. A zero-native-cost member
 * whose records report a recorded cost the native base omits is contradictory,
 * so it leaves the total unknown too. The member set is the host's known family
 * for this root, not a recursive crawl of every nested session.
 */
function familyTotal(
  input: FleetInput,
  members: ReadonlyMap<string, SessionSnapshot>,
  costs: ReadonlyMap<string, SessionPrice>,
): Money | undefined {
  if (!input.familyComplete || !Number.isFinite(input.familyCost)) return undefined;
  let usd = input.familyCost;
  let estimated = false;
  for (const snapshot of members.values()) {
    const info = snapshot.info;
    if (!Number.isFinite(info.cost) || info.cost < 0) return undefined;
    const priced = costs.get(info.id);
    if (priced === undefined || priced.money === undefined || priced.extra === undefined) {
      return undefined;
    }
    // A zero native base must not omit a recorded share its own messages carry.
    if (info.cost === 0 && priced.money.usd - priced.extra > COST_EPSILON) return undefined;
    usd += priced.extra;
    if (priced.money.estimated) estimated = true;
  }
  return { usd, estimated };
}

/** A counter that is absent or nonsensical leaves the whole stat unknown. */
export function sessionTokens(tokens: TokenUsageInfo): TokenStats | undefined {
  const { input, output, reasoning } = tokens;
  const { read, write } = tokens.cache;
  const components = [input, output, reasoning, read, write];
  if (components.some((value) => !Number.isFinite(value) || value < 0)) return undefined;
  const total = tokenTotal(tokens);
  if (!Number.isFinite(total) || total < 0) return undefined;
  return { input, output, reasoning, cacheRead: read, cacheWrite: write, total };
}

/** The family total is only claimed when every distinct member has valid usage. */
export function familyTokens(members: ReadonlyMap<string, SessionSnapshot>): number | undefined {
  let total = 0;
  for (const snapshot of members.values()) {
    const tokens = sessionTokens(snapshot.info.tokens);
    if (tokens === undefined) return undefined;
    total += tokens.total;
  }
  return Number.isFinite(total) ? total : undefined;
}

/** The desktop stores child titles as `<description> (@<agent> subagent)`. */
const SUBAGENT_SUFFIX = /\s+\(@[^)]+ subagent\)$/u;

export function sessionTitle(title: string | undefined): string | undefined {
  return title?.replace(SUBAGENT_SUFFIX, "");
}

interface UserPrompt {
  readonly task: string | undefined;
  readonly taskText: string | undefined;
}

/** The orchestrator's task is the latest prompt, never the session title. */
const latestUserPrompt = memoPastOverlay(
  (messages: readonly SessionMessageInfo[]): UserPrompt | undefined => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message?.type !== "user") continue;
      const taskText = promptText(message);
      return { task: firstLine(taskText), taskText };
    }
    return undefined;
  },
);

function descriptionText(description: string | undefined): string | undefined {
  const trimmed = description?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

/** The model actually serving the newest assistant turn, with its effort variant. */
function latestAssistantModel(messages: readonly SessionMessageInfo[]): ModelRef | undefined {
  return latestAssistant(messages)?.model;
}

/** The last assistant activity we observed before disconnect; never inferred from silence. */
function lastObservedAssistantAt(
  messages: readonly SessionMessageInfo[],
  startedAt: number | undefined,
): number | undefined {
  const assistant = latestAssistant(messages);
  for (const time of [assistant?.time.completed, assistant?.time.created]) {
    if (time === undefined || !Number.isFinite(time)) continue;
    if (startedAt !== undefined && time < startedAt) continue;
    return time;
  }
  return undefined;
}

function agentView(
  input: FleetInput,
  snapshot: SessionSnapshot,
  task: string | undefined,
  taskText: string | undefined,
  costs: ReadonlyMap<string, SessionPrice>,
): AgentView {
  // The Desktop calls a session busy while anything below it runs; one with background work whose
  // own transcript ends at an idle marker is not executing itself.
  const executing =
    snapshot.running &&
    (snapshot.background === undefined ||
      snapshot.messages[snapshot.messages.length - 1]?.type !== "idle");
  const derived = deriveStatus({
    running: executing,
    permissions: snapshot.permissions,
    forms: snapshot.forms,
    info: snapshot.info,
    messages: snapshot.messages,
  });
  // A disconnected host cannot confirm a live status; keep the historical
  // tokens, cost and task, but do not present stale activity as current.
  const work = executing || derived.status === "waiting" ? undefined : snapshot.background;
  const own = work === undefined ? derived.status : "running";
  const status = liveStatus(own, input.connected);
  const disconnected = status !== own;
  const interval = sessionInterval(snapshot.info, executing && !disconnected);
  const assistantModel = latestAssistantModel(snapshot.messages);
  const model = assistantModel ?? snapshot.info.model;
  return {
    sessionID: snapshot.info.id,
    agent: input.agentName(snapshot.info, snapshot.messages),
    title: sessionTitle(snapshot.info.title),
    model: input.modelLabel(snapshot.info.location, model),
    effort: assistantModel?.variant,
    status,
    background: work !== undefined && !disconnected,
    statusDetail: disconnected || work !== undefined ? undefined : derived.detail,
    activity: disconnected
      ? undefined
      : (work ?? deriveActivity(snapshot.messages, derived.status, derived.detail)),
    task,
    taskText,
    startedAt: interval.startedAt,
    endedAt:
      disconnected && work === undefined
        ? lastObservedAssistantAt(snapshot.messages, interval.startedAt)
        : interval.endedAt,
    tokens: sessionTokens(snapshot.info.tokens),
    cost: costs.get(snapshot.info.id)?.money,
    context: contextUsage(snapshot.messages, (ref) =>
      input.contextLimit(snapshot.info.location, ref),
    ),
    lines: snapshot.lines,
    errorKind: disconnected || work !== undefined ? undefined : derived.errorKind,
    current: snapshot.info.id === input.currentID,
  };
}

function isActive(view: AgentView): boolean {
  return view.status === "running" || view.status === "waiting";
}

function byStartedAt(a: AgentView, b: AgentView): number {
  return (a.startedAt ?? 0) - (b.startedAt ?? 0);
}

function byEndedAt(a: AgentView, b: AgentView): number {
  if (a.endedAt === b.endedAt) return 0;
  if (a.endedAt === undefined) return 1;
  if (b.endedAt === undefined) return -1;
  return b.endedAt - a.endedAt;
}

export function buildFleet(input: FleetInput): FleetView {
  const tasks = delegations(input.root.messages);
  const members = new Map<string, SessionSnapshot>();
  members.set(input.root.info.id, input.root);
  for (const snapshot of [...input.children, ...input.descendants]) {
    if (!members.has(snapshot.info.id)) members.set(snapshot.info.id, snapshot);
  }
  const costs = new Map<string, SessionPrice>();
  for (const [id, snapshot] of members) costs.set(id, memberCost(input, snapshot));

  const prompt = latestUserPrompt(input.root.messages);
  const root = agentView(input, input.root, prompt?.task, prompt?.taskText, costs);
  const children = input.children.map((snapshot) => {
    const description = tasks.get(snapshot.info.id)?.description;
    return agentView(input, snapshot, firstLine(description), descriptionText(description), costs);
  });
  const active = children.filter(isActive).toSorted(byStartedAt);
  const inactive = children.filter((child) => !isActive(child)).toSorted(byEndedAt);
  return {
    root,
    active,
    inactive,
    totalCost: familyTotal(input, members, costs),
    totalTokens: familyTokens(members),
  };
}
