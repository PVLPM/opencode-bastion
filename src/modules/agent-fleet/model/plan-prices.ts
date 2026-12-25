import type { JsonValue } from "@opencode/client/promise";

/** The models.dev body, or any object inside it. */
export type PriceBody = { readonly [key: string]: JsonValue };

/**
 * models.dev names every subscription after its plan ("zai-coding-plan", "xiaomi-token-plan-cn")
 * and lists its models at zero, exactly as it lists a free model. The name is the only mark.
 */
const PLAN = /-(?:ai-)?[a-z]+-plan(?:-|$)/u;

function objectOf(value: JsonValue | undefined): PriceBody | undefined {
  // SAFETY: a JSON value whose tag is Object is a JSON object.
  return Object.prototype.toString.call(value) === "[object Object]"
    ? (value as PriceBody)
    : undefined;
}

function priced(cost: JsonValue | undefined): boolean {
  const rates = objectOf(cost);
  return Number(rates?.["input"] ?? 0) > 0 || Number(rates?.["output"] ?? 0) > 0;
}

function modelsOf(body: PriceBody, providerID: string): PriceBody {
  return objectOf(objectOf(body[providerID])?.["models"]) ?? {};
}

function pricedCost(model: JsonValue | undefined): JsonValue | undefined {
  const cost = objectOf(model)?.["cost"];
  return priced(cost) ? cost : undefined;
}

/**
 * What the model's own maker charges for it: the entry `canonical_model_id` names, or the one the
 * maker lists under another id for the same model; else the same id at the plan's own company. No
 * third provider's price is borrowed.
 */
function makerCost(
  body: PriceBody,
  planID: string,
  modelID: string,
  model: PriceBody,
): JsonValue | undefined {
  const link = model["canonical_model_id"];
  const canonical = link === undefined || link === null ? "" : String(link);
  const slash = canonical.indexOf("/");
  if (slash > 0) {
    const models = modelsOf(body, canonical.slice(0, slash));
    const named = pricedCost(models[canonical.slice(slash + 1)]);
    if (named !== undefined) return named;
    for (const entry of Object.values(models)) {
      if (objectOf(entry)?.["canonical_model_id"] !== canonical) continue;
      const cost = pricedCost(entry);
      if (cost !== undefined) return cost;
    }
  }
  return pricedCost(modelsOf(body, planID.slice(0, planID.search(PLAN)))[modelID]);
}

/** One plan's entry with its zero-priced models at their maker's price. */
function pricePlan(body: PriceBody, planID: string, provider: PriceBody): JsonValue {
  const models = Object.entries(modelsOf(body, planID)).map(([modelID, entry]) => {
    const model = objectOf(entry);
    if (model === undefined || priced(model["cost"])) return [modelID, entry] as const;
    return [modelID, { ...model, cost: makerCost(body, planID, modelID, model) ?? null }] as const;
  });
  return { ...provider, models: Object.fromEntries(models) };
}

/**
 * The models.dev body with each plan's zero-priced models at their maker's API price, so a
 * subscription reads as an API-price equivalent instead of as free. A model without a known maker
 * price loses its cost: unknown, not zero.
 */
export function pricePlans(body: PriceBody) {
  return Object.fromEntries(
    Object.entries(body).map(([providerID, entry]) => {
      const provider = PLAN.test(providerID) ? objectOf(entry) : undefined;
      return [
        providerID,
        provider === undefined ? entry : pricePlan(body, providerID, provider),
      ] as const;
    }),
  );
}
