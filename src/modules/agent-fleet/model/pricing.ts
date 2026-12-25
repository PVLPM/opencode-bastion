import type {
  AgentInfo,
  ModelCost,
  ModelInfo,
  ModelRef,
  SessionMessageInfo,
  TokenUsageInfo,
} from "@opencode/client/promise";

import { memoPastOverlay } from "./memo";
import type { Money } from "./types";
import { tokenTotal } from "./usage";

/** USD per million tokens for one request, before cache fallbacks. */
interface PriceRate {
  readonly input: number;
  readonly output: number;
  readonly cacheRead?: number;
  readonly cacheWrite?: number;
}

/** A context tier replaces the base rates once the request context passes its size. */
interface PriceTier extends PriceRate {
  readonly size: number;
}

interface PriceModel {
  readonly cost?: PriceRate;
  readonly tiers?: readonly PriceTier[];
  /** Catalog display name, used only for explicit unversioned aliases. */
  readonly name?: string;
}

/** The same entry while the decoder fills it in. */
interface MutablePriceModel {
  cost?: PriceRate;
  tiers?: PriceTier[];
  name?: string;
}

export type PriceTable = Record<string, { readonly models?: Record<string, PriceModel> }>;

/**
 * A models.dev body as its reader has it: the same values as the SDK's `JsonValue`, and read-only.
 * The server decodes the fetch's body and a window decodes what `prices.table` served it, and
 * neither may write to what it was given.
 */
export type PriceJson =
  | null
  | boolean
  | number
  | string
  | readonly PriceJson[]
  | { readonly [key: string]: PriceJson };

/** The rates that apply to one model route. */
export interface ModelTariff {
  readonly base: PriceRate;
  readonly tiers: readonly PriceTier[];
}

/**
 * Billing aliases that are not models.dev providers but use another provider's
 * list price. `claude-agent` is Anthropic's CLI routing for subscription use;
 * its model ids are Anthropic ids, so the estimate is API-list-price equivalent,
 * not subscription spend. Keep this explicit: a model id alone cannot price.
 */
export function canonicalPriceProvider(providerID: string): string | undefined {
  switch (providerID.toLowerCase()) {
    case "claude-agent":
    case "google-vertex-anthropic":
      return "anthropic";
    default:
      return undefined;
  }
}

/**
 * Providers that meter usage in dollars even when a plan covers it. OpenCode answers a covered
 * Go or Zen request with a charge of 0, and the host records that zero, yet the route's own rates
 * are what the usage counts at, so such a price is exact. Every other zero stays an estimate: a
 * Claude or ChatGPT login has no published dollar meter. No other provider needs naming here, since
 * the host records a real cost wherever it knows a price.
 */
const DOLLAR_METERED: ReadonlySet<string> = new Set(["opencode", "opencode-go", "commandcode"]);

function isJsonObject(
  value: PriceJson | undefined,
): value is { readonly [key: string]: PriceJson } {
  return Object.prototype.toString.call(value) === "[object Object]";
}

/** A finite, non-negative price or token count; anything else is unusable data. */
function amount(value: PriceJson | undefined): number | undefined {
  if (Object.prototype.toString.call(value) !== "[object Number]") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function optionalAmount(value: PriceJson | undefined): number | undefined {
  // models.dev uses null for an unpublished cache rate; the input rate applies.
  return value === undefined || value === null ? undefined : amount(value);
}

function parseRate(value: PriceJson | undefined): PriceRate | undefined {
  if (!isJsonObject(value)) return undefined;
  const input = amount(value["input"]);
  const output = amount(value["output"]);
  if (input === undefined || output === undefined) return undefined;
  const cacheRead = optionalAmount(value["cache_read"]);
  const cacheWrite = optionalAmount(value["cache_write"]);
  if (cacheRead === undefined) {
    return cacheWrite === undefined ? { input, output } : { input, output, cacheWrite };
  }
  return cacheWrite === undefined
    ? { input, output, cacheRead }
    : { input, output, cacheRead, cacheWrite };
}

function parseTier(value: PriceJson | undefined): PriceTier | undefined {
  if (!isJsonObject(value)) return undefined;
  const meta = value["tier"];
  if (!isJsonObject(meta) || meta["type"] !== "context") return undefined;
  const size = amount(meta["size"]);
  if (size === undefined || size <= 0) return undefined;
  const rate = parseRate(value);
  return rate === undefined ? undefined : { ...rate, size: Math.trunc(size) };
}

/** Ascending, one tier per threshold; upstream order never changes the result. */
function sortedTiers(tiers: readonly PriceTier[]): PriceTier[] {
  return [...tiers]
    .sort((a, b) => a.size - b.size)
    .filter((tier, index, list) => list.findIndex((entry) => entry.size === tier.size) === index);
}

function parseModel(value: PriceJson | undefined): PriceModel | undefined {
  if (!isJsonObject(value)) return undefined;
  const model: MutablePriceModel = {};
  const name = value["name"];
  if (Object.prototype.toString.call(name) === "[object String]") {
    const text = String(name);
    if (text.trim() !== "") model.name = text;
  }
  const rawCost = value["cost"];
  const cost = parseRate(rawCost);
  if (cost !== undefined) model.cost = cost;
  // models.dev publishes context tiers inside the same cost object.
  if (isJsonObject(rawCost)) {
    const rawTiers = rawCost["tiers"];
    if (Array.isArray(rawTiers)) {
      const tiers: PriceTier[] = [];
      for (const tier of rawTiers) {
        const parsed = parseTier(tier);
        if (parsed !== undefined) tiers.push(parsed);
      }
      if (tiers.length > 0) model.tiers = sortedTiers(tiers);
    }
  }
  return model.name === undefined && model.cost === undefined && model.tiers === undefined
    ? undefined
    : model;
}

function parseModels(value: PriceJson | undefined): Record<string, PriceModel> | undefined {
  if (!isJsonObject(value)) return undefined;
  const models: Record<string, PriceModel> = {};
  for (const [modelID, raw] of Object.entries(value)) {
    const model = parseModel(raw);
    if (model !== undefined) models[modelID] = model;
  }
  return models;
}

/** Decode the models.dev body once; an unreadable root or provider yields no price. */
export function parsePriceTable(value: PriceJson | undefined): PriceTable | undefined {
  if (!isJsonObject(value)) return undefined;
  const providers: Record<string, { models: Record<string, PriceModel> }> = {};
  for (const [providerID, raw] of Object.entries(value)) {
    if (!isJsonObject(raw)) continue;
    const models = parseModels(raw["models"]);
    if (models === undefined) continue;
    providers[providerID] = { models };
  }
  return providers;
}

function allZero(rates: readonly PriceRate[]): boolean {
  return rates.every(
    (rate) =>
      rate.input === 0 &&
      rate.output === 0 &&
      (rate.cacheRead ?? 0) === 0 &&
      (rate.cacheWrite ?? 0) === 0,
  );
}

function nativeRate(cost: ModelCost): PriceRate | undefined {
  const input = amount(cost.input);
  const output = amount(cost.output);
  const cacheRead = amount(cost.cache?.read);
  const cacheWrite = amount(cost.cache?.write);
  if (
    input === undefined ||
    output === undefined ||
    cacheRead === undefined ||
    cacheWrite === undefined
  ) {
    return undefined;
  }
  return { input, output, cacheRead, cacheWrite };
}

/**
 * The host's own rates are authoritative when they carry a real price. An
 * all-zero native cost cannot distinguish free from a subscription route, so
 * it falls through to models.dev instead of claiming zero spend.
 */
export function nativeTariff(costs: readonly ModelCost[] | undefined): ModelTariff | undefined {
  if (costs === undefined) return undefined;
  const baseCost = costs.find((cost) => cost.tier === undefined);
  if (baseCost === undefined) return undefined;
  const base = nativeRate(baseCost);
  if (base === undefined) return undefined;
  const tiers: PriceTier[] = [];
  for (const cost of costs) {
    if (cost.tier?.type !== "context") continue;
    const size = amount(cost.tier.size);
    if (size === undefined || size <= 0) continue;
    const rate = nativeRate(cost);
    if (rate !== undefined) tiers.push({ ...rate, size: Math.trunc(size) });
  }
  const ordered = sortedTiers(tiers);
  if (allZero([base, ...ordered])) return undefined;
  return { base, tiers: ordered };
}

function catalogTariff(model: PriceModel | undefined): ModelTariff | undefined {
  // A catalog entry without a cost is known but unpriced, not free.
  if (model?.cost === undefined) return undefined;
  return { base: model.cost, tiers: model.tiers ?? [] };
}

type CatalogLookup =
  | { readonly found: false; readonly tariff: undefined }
  | { readonly found: true; readonly tariff: ModelTariff | undefined };

/** Distinguishes "not listed" (fall through) from "listed but unpriced" (stop). */
function lookupCatalog(
  table: PriceTable | undefined,
  providerID: string | undefined,
  modelID: string,
): CatalogLookup {
  const model = providerID === undefined ? undefined : table?.[providerID]?.models?.[modelID];
  return model === undefined
    ? { found: false, tariff: undefined }
    : { found: true, tariff: catalogTariff(model) };
}

/**
 * Match a native display name against the provider's catalog exactly or as its
 * vendor-prefixed form ("Sonnet 5.5" against "Claude Sonnet 5.5"). The suffix
 * must start at a word boundary and "(latest)" is never stripped, so an alias
 * cannot silently borrow a different pinned version.
 */
function displayNameTariff(
  table: PriceTable | undefined,
  providerID: string,
  nativeName: string,
): ModelTariff | undefined {
  const name = nativeName.trim();
  if (table === undefined || name === "") return undefined;
  let matched: PriceModel | undefined;
  let matches = 0;
  for (const model of Object.values(table[providerID]?.models ?? {})) {
    if (model.name === undefined) continue;
    const catalogName = model.name.trim();
    if (catalogName !== name && !catalogName.endsWith(` ${name}`)) continue;
    matches += 1;
    matched = model;
  }
  // The name itself must be unique, priced or not; a second listing is ambiguity.
  return matches === 1 && matched !== undefined ? catalogTariff(matched) : undefined;
}

export interface TariffLookup {
  readonly table: PriceTable | undefined;
  readonly ref: ModelRef;
  /** The host's model record for this exact route, when the location lists it. */
  readonly native: ModelInfo | undefined;
}

/** An unversioned alias such as "sonnet"; a concrete id carries a version digit. */
function unversioned(modelID: string): boolean {
  return !/\d/u.test(modelID);
}

/** The provider the host's own record resolves this route to, when it names one. */
function resolvedProvider(native: ModelInfo | undefined): string | undefined {
  return native?.canonical === undefined || native.canonical === "" ? undefined : native.canonical;
}

/**
 * Resolve one route's tariff, strongest evidence first:
 * 1. the host's own usable rates for the exact route;
 * 2. the catalog's exact provider/model entry;
 * 3. the canonical provider with the same explicit model id;
 * 4. the host's resolved model id against the canonical catalog;
 * 5. for an unversioned alias only, an exact display-name match.
 *
 * No other provider's price is borrowed by model id alone, and an ambiguous
 * display name stays unknown. `tariffProviders` is this function's companion and
 * has to list every provider it reads: a fetch names exactly those ids, so a
 * lookup added here without a matching id there stays unknown.
 */
export function resolveTariff(lookup: TariffLookup): ModelTariff | undefined {
  const { table, ref, native } = lookup;
  const nativeRates = nativeTariff(native?.cost);
  if (nativeRates !== undefined) return nativeRates;

  const direct = lookupCatalog(table, ref.providerID, ref.id);
  if (direct.found) return direct.tariff;

  const explicitCanonical = canonicalPriceProvider(ref.providerID);
  const canonical = explicitCanonical ?? resolvedProvider(native);
  if (canonical !== undefined && canonical !== ref.providerID) {
    const explicit = lookupCatalog(table, canonical, ref.id);
    if (explicit.found) return explicit.tariff;
  }

  if (native !== undefined && native.modelID !== ref.id) {
    const resolved = lookupCatalog(table, canonical, native.modelID);
    if (resolved.found) return resolved.tariff;
  }

  if (explicitCanonical !== undefined && unversioned(ref.id) && native?.name !== undefined) {
    return displayNameTariff(table, explicitCanonical, native.name);
  }
  return undefined;
}

/**
 * The provider ids `resolveTariff` may read the table for, for one route: the
 * route's own provider, then the canonical provider it bills as. A price fetch
 * names exactly these, so a gateway whose model resolves to a priced provider is
 * asked for that provider's entry, and neither list can drift from the other.
 */
export function tariffProviders(ref: ModelRef, native: ModelInfo | undefined): readonly string[] {
  const canonical = canonicalPriceProvider(ref.providerID) ?? resolvedProvider(native);
  return canonical === undefined || canonical === ref.providerID
    ? [ref.providerID]
    : [ref.providerID, canonical];
}

function usableTokens(tokens: TokenUsageInfo): TokenUsageInfo | undefined {
  const { input, output, reasoning } = tokens;
  const { read, write } = tokens.cache;
  const values = [input, output, reasoning, read, write];
  return values.every((value) => Number.isFinite(value) && value >= 0) ? tokens : undefined;
}

function selectRate(tariff: ModelTariff, context: number | undefined): PriceRate {
  if (context === undefined) return tariff.base;
  // The host selects the highest tier strictly below the request context.
  let selected: PriceTier | undefined;
  for (const tier of tariff.tiers) {
    if (context > tier.size) selected = tier;
  }
  return selected ?? tariff.base;
}

/**
 * One request's cost. A tier is applied only when the request's own context is
 * known; aggregated compaction usage passes no context and keeps base rates.
 */
export function usageCost(
  tariff: ModelTariff,
  tokens: TokenUsageInfo,
  aggregated = false,
): number | undefined {
  const usable = usableTokens(tokens);
  if (usable === undefined) return undefined;
  if (tokenTotal(usable) === 0) return 0;
  const context = usable.input + usable.cache.read + usable.cache.write;
  const rate = selectRate(tariff, aggregated ? undefined : context);
  const output = usable.output + usable.reasoning;
  // models.dev omits cache prices for some providers; those tokens bill at input.
  const cacheRead = rate.cacheRead ?? rate.input;
  const cacheWrite = rate.cacheWrite ?? rate.input;
  const cost =
    (usable.input * rate.input +
      output * rate.output +
      usable.cache.read * cacheRead +
      usable.cache.write * cacheWrite) /
    1_000_000;
  return Number.isFinite(cost) && cost >= 0 ? cost : undefined;
}

/** One completed request's usage; compaction may aggregate several calls. */
export interface UsageRecord {
  readonly tokens: TokenUsageInfo;
  readonly cost: number | undefined;
  readonly model: ModelRef | undefined;
  readonly aggregated: boolean;
  /** For a compaction that names no model: the model of the nearest assistant before it. */
  readonly earlier?: ModelRef | undefined;
}

function named(value: string | undefined): boolean {
  return Object.prototype.toString.call(value) === "[object String]" && value !== "";
}

/**
 * The model the location configures for its compaction agent. A window reads its catalog from
 * unvalidated JSON, so a ref without both ids is no model.
 */
export function compactionModel(agents: readonly AgentInfo[] | undefined): ModelRef | undefined {
  const model = agents?.find((agent) => agent.id === "compaction")?.model;
  return named(model?.id) && named(model?.providerID) ? model : undefined;
}

/**
 * The model one record is priced by. A failed compaction never names its model, so it takes the
 * host's own rule (compaction.ts `selectModel`): the compaction agent's model, else the session's
 * current one, which the nearest earlier assistant shows better than the session's model now.
 */
export function usageModel(
  record: UsageRecord,
  compaction: ModelRef | undefined,
  session: ModelRef | undefined,
): ModelRef | undefined {
  if (record.model !== undefined || !record.aggregated) return record.model;
  return compaction ?? record.earlier ?? session;
}

/**
 * The usage of the messages a thinned list no longer carries, as flat columns of numbers and
 * one small table of the models they named: a dropped message costs numbers, never an object.
 * `model` indexes `models`, -1 when the record names none; `cost` is `NaN` when it reports
 * none; `aggregated` is 1 for a compaction record, which prices at base rates.
 */
export interface UsageLedger {
  readonly models: readonly ModelRef[];
  readonly model: readonly number[];
  readonly cost: readonly number[];
  readonly input: readonly number[];
  readonly output: readonly number[];
  readonly reasoning: readonly number[];
  readonly cacheRead: readonly number[];
  readonly cacheWrite: readonly number[];
  readonly aggregated: readonly number[];
}

/** A ledger with nothing in it: what a session starts from. */
export const EMPTY_LEDGER: UsageLedger = Object.freeze({
  models: Object.freeze([]),
  model: Object.freeze([]),
  cost: Object.freeze([]),
  input: Object.freeze([]),
  output: Object.freeze([]),
  reasoning: Object.freeze([]),
  cacheRead: Object.freeze([]),
  cacheWrite: Object.freeze([]),
  aggregated: Object.freeze([]),
});

/** The key a history list's ledger rides under: this module's own, set before the list freezes. */
const LEDGER = "__fleetUsage";

/**
 * Links one list to its ledger. The list must not be frozen yet; a frozen list that came back
 * through the store is relinked by copying it first, in the adapter.
 *
 * @param list the entry's list, about to be frozen
 * @param ledger the usage of the messages it no longer carries
 */
export function withLedger<T>(list: T[], ledger: UsageLedger): readonly T[] {
  Object.defineProperty(list, LEDGER, { value: ledger });
  return list;
}

/** The ledger of one history list, when it carries one. */
export function ledgerOf(list: readonly unknown[]): UsageLedger | undefined {
  // SAFETY: the property is this module's own, set by `withLedger` on the entry's list.
  return (list as { readonly __fleetUsage?: UsageLedger }).__fleetUsage;
}

/**
 * The usage one message carries, if any: only completed assistant turns and finished
 * compaction attempts have final usage. A streaming assistant has partial tokens and is
 * skipped.
 */
export function usageRow(message: SessionMessageInfo): UsageRecord | undefined {
  if (message.type === "assistant") {
    if (message.time.completed === undefined || message.tokens === undefined) return undefined;
    return {
      tokens: message.tokens,
      cost: message.cost,
      model: message.model,
      aggregated: false,
    };
  }
  if (message.type !== "compaction" || message.status === "running") return undefined;
  if (message.tokens === undefined) return undefined;
  return {
    tokens: message.tokens,
    cost: message.cost,
    model: "model" in message ? message.model : undefined,
    aggregated: true,
  };
}

/** One ledger column's entry, which every column has by construction. */
function column(values: readonly number[], at: number): number {
  // SAFETY: every column holds one entry per record, and `at` indexes them together.
  return values[at] as number;
}

/** One record the ledger kept, in the shape the list's own records have. */
function ledgerRecord(ledger: UsageLedger, at: number): UsageRecord {
  const model = column(ledger.model, at);
  const cost = column(ledger.cost, at);
  return {
    tokens: {
      input: column(ledger.input, at),
      output: column(ledger.output, at),
      reasoning: column(ledger.reasoning, at),
      cache: { read: column(ledger.cacheRead, at), write: column(ledger.cacheWrite, at) },
    },
    cost: Number.isNaN(cost) ? undefined : cost,
    model: model < 0 ? undefined : ledger.models[model],
    aggregated: column(ledger.aggregated, at) === 1,
  };
}

/**
 * Only completed assistant turns and finished compaction attempts carry final
 * usage. A streaming assistant has partial tokens and is skipped. A message id
 * appears once: the host filters loaded pages against the window but not
 * duplicates inside one fetched batch, so the last payload of a repeated id
 * wins. A thinned list carries the usage of the messages it dropped in its
 * ledger, appended after its own records: those ids were dropped once and are
 * filtered from every later page, so no id appears in both.
 *
 * The answer is remembered per frozen list: an overlay only touches open
 * messages, which carry no final usage, so a merged list answers the read's.
 */
export const usageRecords = memoPastOverlay(
  (messages: readonly SessionMessageInfo[]): UsageRecord[] => {
    const records = new Map<string, UsageRecord>();
    // Thinning keeps the last assistant of every stretch, so this is the same on a thinned list.
    let earlier: ModelRef | undefined;
    for (const message of messages) {
      if (message.type === "assistant") earlier = message.model;
      const row = usageRow(message);
      if (row === undefined) continue;
      const modelless = row.aggregated && row.model === undefined && earlier !== undefined;
      records.set(message.id, modelless ? { ...row, earlier } : row);
    }
    const kept = [...records.values()];
    const ledger = ledgerOf(messages);
    if (ledger === undefined) return kept;
    for (let at = 0; at < ledger.model.length; at += 1) kept.push(ledgerRecord(ledger, at));
    return kept;
  },
);

export interface SessionPrice {
  readonly money: Money | undefined;
  /**
   * Dollars priced here for loaded zero-cost records, not already present in the
   * store's cumulative cost. The loaded window may be incomplete.
   */
  readonly extra: number | undefined;
}

export interface SessionPriceInput {
  /** The store's cumulative reported cost for this session. */
  readonly base: number;
  /**
   * The store's cumulative tokens; not a completeness proof, because the ledger
   * also includes usage with no message record.
   */
  readonly tokens: TokenUsageInfo;
  /** Usage from the loaded message window only. */
  readonly records: readonly UsageRecord[];
  /** What a record that names no model is priced by; see `usageModel`. */
  readonly compactionModel?: ModelRef | undefined;
  readonly sessionModel?: ModelRef | undefined;
  price(ref: ModelRef | undefined, tokens: TokenUsageInfo, aggregated: boolean): number | undefined;
}

/**
 * The reported cumulative cost is authoritative for priced requests. Only
 * zero-cost records are priced here, so a subscription route adds on top instead
 * of replacing what the host already charged. Every loaded record is priced;
 * token coverage is not proof that the window is complete, because the ledger
 * also includes title, generate and reverted usage that has no message. The
 * result therefore covers loaded messages only and may be incomplete.
 *
 * A session with nothing reported, zero ledger tokens and no loaded usage
 * evidence is a measured $0. Loaded usage can still produce an estimate;
 * positive ledger usage with no loaded message evidence is unknown rather than
 * priced at one model's tariff.
 */
export function priceSession(input: SessionPriceInput): SessionPrice {
  if (!Number.isFinite(input.base) || input.base < 0) {
    return { money: undefined, extra: undefined };
  }

  let recorded = 0;
  let metered = 0;
  let estimated = 0;
  let covered = 0;
  let unknown = false;

  for (const record of input.records) {
    const tokens = usableTokens(record.tokens);
    const reported = record.cost;
    if (reported !== undefined && (!Number.isFinite(reported) || reported < 0)) {
      unknown = true;
      continue;
    }
    if (tokens === undefined) {
      unknown = true;
      continue;
    }
    const total = tokenTotal(tokens);
    covered += total;
    if (reported !== undefined && reported > 0) {
      recorded += reported;
      continue;
    }
    if (total === 0) continue;
    const model = usageModel(record, input.compactionModel, input.sessionModel);
    const quote = input.price(model, record.tokens, record.aggregated);
    if (quote === undefined || !Number.isFinite(quote) || quote < 0) {
      unknown = true;
      continue;
    }
    if (model !== undefined && DOLLAR_METERED.has(model.providerID)) metered += quote;
    else estimated += quote;
  }

  if (unknown) return { money: undefined, extra: undefined };

  const reported = input.base > 0 ? input.base : recorded;
  if (reported === 0) {
    const sessionTokens = usableTokens(input.tokens);
    if (sessionTokens === undefined) return { money: undefined, extra: undefined };
    // No loaded request carries usage, but the ledger does: title, generate or
    // reverted calls may be the only usage, and none of them has a message.
    if (covered === 0 && tokenTotal(sessionTokens) > 0) {
      return { money: undefined, extra: undefined };
    }
  }

  const extra = metered + estimated;
  const usd = reported + extra;
  if (!Number.isFinite(usd) || usd < 0) return { money: undefined, extra: undefined };
  return {
    money: {
      usd,
      // A free model adds nothing, so the total stays exact, a zero included.
      estimated: estimated > 0,
    },
    extra,
  };
}
