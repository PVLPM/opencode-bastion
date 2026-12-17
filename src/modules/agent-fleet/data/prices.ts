import type { JsonValue } from "@opencode/client/promise";

import { parsePriceTable, type PriceTable } from "../model/pricing";

/** The models.dev body as received: one provider entry per id. */
type PriceBody = { readonly [providerID: string]: JsonValue };

interface Prices {
  readonly body: PriceBody;
  readonly table: PriceTable;
}

function isRecord(value: JsonValue | undefined): value is PriceBody {
  return Object.prototype.toString.call(value) === "[object Object]";
}

/**
 * models.dev list prices: the plugin's only network request. A cache fetches the
 * body at most once; a failure clears it, so the next reader asks again rather
 * than keeping a rejection forever. Either way a failure means no estimate.
 */
export function createPriceCache(request: typeof fetch = fetch) {
  let loading: Promise<Prices> | undefined;

  async function load(): Promise<Prices> {
    const response = await request("https://models.dev/api.json");
    if (!response.ok) throw new Error(`models.dev ${response.status}`);
    // The body is external JSON: decode it before use, and keep it undecoded for
    // the window, which decodes the same shape again.
    const payload: JsonValue = await response.json();
    if (!isRecord(payload)) throw new Error("models.dev returned an unexpected body");
    const table = parsePriceTable(payload);
    if (table === undefined) throw new Error("models.dev returned an unexpected body");
    return { body: payload, table };
  }

  function cached(): Promise<Prices> {
    loading ??= load().catch((cause: unknown) => {
      loading = undefined;
      throw cause;
    });
    return loading;
  }

  return {
    /** The decoded table, for the parts that read prices in this process. */
    async fetchPrices(): Promise<PriceTable> {
      return (await cached()).table;
    },
    /**
     * The body pruned to `providers`, for `prices.table`. An id models.dev does
     * not know is simply absent from the answer.
     */
    async priceTable(providers: readonly string[]): Promise<PriceBody> {
      const body = (await cached()).body;
      const wanted = new Set(providers);
      const pruned: Record<string, JsonValue> = {};
      for (const [providerID, value] of Object.entries(body)) {
        if (wanted.has(providerID)) pruned[providerID] = value;
      }
      return pruned;
    },
  };
}

/** The process-wide cache: one fetch, however many readers ask. */
const prices = createPriceCache();

/** Fetched only when a session needs an estimate; a failure means no estimate. */
export const fetchPrices = prices.fetchPrices;

/** Served over `prices.table` for a window that prices what it loaded. */
export const priceTable = prices.priceTable;
