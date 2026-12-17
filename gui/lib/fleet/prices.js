// Agent Fleet's price estimate for the window half: the one place this window asks the server for
// models.dev list prices, and the one answer it keeps. Everything the estimate is made of — whether
// a member carries usage the host did not price, which providers price its model, and how a
// models.dev body decodes — comes from the bundled model (`gui/lib/model.bundle.js`); this file
// decides only when to ask, and where the answer lives.
//
// Three rules run through it (design §4.3):
//
// - **Asked once per provider set.** The sorted ids are the key: `Store.Memory("fleet.prices.v1", {})`
//   holds one entry per asked set, and every window reads and writes that one value, so a redraw, a
//   re-mounted panel or another window reads the answer instead of asking again.
// - **One attempt on the wire, and a failure every window reads.** A set is asked only while this
//   window has no attempt out, and a failure is filed in that same shared value, so no window asks
//   that set again during this run. The estimate is then simply absent: the card draws the host's
//   own figure, without the "~" that marks an estimate.
// - **Never asked for nothing.** A family the host priced in full names no provider, and the RPC
//   refuses an empty list (`minItems: 1`): nothing is asked, and nothing is recorded.
//
// A set's entry is filed under the exact ids it answered, so a set the family has moved on from is
// never drawn as the current one; it stays shared under its own key for whichever render wants it
// next.

/** @typedef {typeof import("../model.bundle.js")} ModelBundle */

/** @type {ModelBundle} */
const model = require("../model.bundle.js");

const { modelFor, needsEstimate, parsePriceTable, tariffProviders } = model;

/** The longest id one `prices.table` call may name: the RPC's own `maxLength` (`src/rpc.ts`). */
const MAX_PROVIDER_ID_LENGTH = 64;

/** The most ids one `prices.table` call may name: the RPC's own `maxItems` (`src/rpc.ts`). */
const MAX_PROVIDERS = 32;

/** The one value every window of the app shares: one entry per asked set, keyed by its sorted ids. */
const PRICES = "fleet.prices.v1";

/**
 * What that value holds before any ask: nothing. An entry is either the body that answered its set
 * or `null` where the server could not answer it, and an ask writes only its own entry.
 *
 * @type {Record<string, PriceTable | null>}
 */
const NO_ANSWERS = {};

/**
 * @typedef {import("../model.bundle.js").FleetReadData} FleetReadData
 * @typedef {import("../model.bundle.js").PriceTable} PriceTable
 * @typedef {import("../settings.js").BastionJson} BastionJson
 */

/**
 * The members of one family, as the bundle's own reading takes them: the root, its children and its
 * descendants, priced together.
 *
 * @typedef {Parameters<typeof needsEstimate>[1]} Members
 */

/**
 * The one method this module calls on `lib/rpc.js`: the models.dev body pruned to `providers`. Its
 * `prices.unavailable` error arrives here as a rejected call.
 *
 * @typedef {Readonly<{
 *   getPrices: (providers: readonly string[]) => Promise<BastionJson | undefined>,
 * }>} PriceTransport
 */

/**
 * What the window hands its one client: the host's `Store`, whose one value holds every window's
 * answers and failures; the RPC; and the redraw every settled attempt fires.
 *
 * @typedef {Readonly<{
 *   store: StoreService,
 *   transport: PriceTransport,
 *   onChange: () => void,
 * }>} FleetPricesOptions
 */

/**
 * @typedef {Readonly<{
 *   prices: (data: FleetReadData, members: Members) => PriceTable | undefined,
 * }>} FleetPrices
 */

/**
 * A plain JSON object, which is the shape one provider's entry and the whole body both have.
 *
 * @param {BastionJson | undefined} value
 * @returns {value is { readonly [key: string]: BastionJson }}
 */
function isJsonObject(value) {
  return Object.prototype.toString.call(value) === "[object Object]";
}

/**
 * The models.dev body an answer carries, or nothing when it carries none. Whether the body is
 * readable is the decoder's question, not this one's.
 *
 * @param {BastionJson | undefined} answer
 * @returns {BastionJson | undefined}
 */
function tableOf(answer) {
  return isJsonObject(answer) ? answer["table"] : undefined;
}

/**
 * Whether one id may be named at all: the RPC refuses an empty one (`minLength`) and one past its
 * `maxLength`, and a single refused id fails the whole call.
 *
 * @param {string} providerID
 */
function nameable(providerID) {
  return providerID.length > 0 && providerID.length <= MAX_PROVIDER_ID_LENGTH;
}

/**
 * The ids one call should name: for every member, exactly the providers its tariff resolution may
 * read (`tariffProviders`) — its own, and the canonical one a billing alias or a gateway's model
 * resolves to. An id the RPC would refuse is dropped the same honest way a member past the cap is:
 * that member simply has no estimate. Sorted so one family always asks the same list, and cut at the
 * RPC's bound — sorting before the cut is what keeps the same 32 every render.
 *
 * @param {FleetReadData} data
 * @param {Members} members
 * @returns {string[]}
 */
function wantedProviders(data, members) {
  if (!needsEstimate(data, members)) return [];
  /** @type {Set<string>} */
  const wanted = new Set();
  for (const member of members) {
    const ref = member.model;
    if (ref === undefined) continue;
    for (const providerID of tariffProviders(ref, modelFor(data, member.location, ref))) {
      if (nameable(providerID)) wanted.add(providerID);
    }
  }
  return [...wanted].sort().slice(0, MAX_PROVIDERS);
}

/**
 * The window's one client, created where the window creates its view. What it shares through `store`
 * belongs to every window, but the in-flight guard is this object's, so a client created per render
 * would race its own asks for one set.
 *
 * @param {FleetPricesOptions} options
 * @returns {FleetPrices}
 */
function createFleetPrices(options) {
  const answers = options.store.Memory(PRICES, NO_ANSWERS);
  /** The set whose call is on the wire: at most one attempt of this window's is ever out. */
  /** @type {string | undefined} */
  let asking;

  /**
   * Ends the attempt for `key` with the body it decoded to, or with nothing. Either way the set gets
   * its entry in the shared value — the body where the server answered, `null` where it could not —
   * so every window reads that and none asks the set again during this run.
   *
   * @param {string} key
   * @param {PriceTable | undefined} table
   */
  function settle(key, table) {
    asking = undefined;
    // Read the value at the write: an entry another window filed meanwhile is merged, not lost.
    answers.Set({ ...answers.Get(), [key]: table ?? null });
    options.onChange();
  }

  return Object.freeze({
    /**
     * What this family's estimate may use, asking the server for any provider set no window has an
     * answer or a failure for. Safe to call from a render of the window that owns this client: one
     * attempt of its own is on the wire at a time, an answered or failed set is never asked again,
     * and a set that arrives while another is out is asked by the redraw the settle fires.
     *
     * @param {FleetReadData} data
     * @param {Members} members
     * @returns {PriceTable | undefined}
     */
    prices(data, members) {
      const wanted = wantedProviders(data, members);
      // The RPC refuses a list shorter than one id, and a family with nothing to price has no id to
      // name: it is never asked, and nothing is recorded for it.
      if (wanted.length === 0) return undefined;
      const key = JSON.stringify(wanted);
      // An entry is either the body that answered this set or `null` where the server could not:
      // either way it is recorded, so no window asks again, and only a body draws an estimate.
      const known = answers.Get()[key];
      if (known === null) return undefined;
      if (known !== undefined) return known;
      if (asking !== undefined) return undefined;
      asking = key;
      void options.transport.getPrices(wanted).then(
        (answer) => settle(key, parsePriceTable(tableOf(answer))),
        () => settle(key, undefined),
      );
      return undefined;
    },
  });
}

module.exports = { createFleetPrices, wantedProviders, MAX_PROVIDER_ID_LENGTH, MAX_PROVIDERS };
