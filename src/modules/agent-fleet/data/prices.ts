import type { JsonValue } from "@opencode/client/promise";

import { parsePriceTable, type PriceTable } from "../model/pricing";

/**
 * models.dev list prices: the plugin's only network request, fetched lazily
 * only when a session needs an estimate. A failed fetch means no estimate.
 */
export async function fetchPrices(): Promise<PriceTable> {
  const response = await fetch("https://models.dev/api.json");
  if (!response.ok) throw new Error(`models.dev ${response.status}`);
  // The body is external JSON: decode its shape before use.
  const payload: JsonValue = await response.json();
  const table = parsePriceTable(payload);
  if (table === undefined) throw new Error("models.dev returned an unexpected body");
  return table;
}
