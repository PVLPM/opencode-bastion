// Agent Fleet's price estimate for the window half: the one place this window asks the server for
// models.dev list prices, and the one answer it keeps. Everything the estimate is made of — whether
// a member carries usage the host did not price, which provider prices its model, and how a
// models.dev body decodes — comes from the bundled model (`gui/lib/model.bundle.js`); this file
// decides only when to ask, and where the answer lives.
//
// Three rules run through it (design §4.3):
//
// - **Asked once per provider set.** The sorted ids are the key: `Store.Memory("fleet.prices.v1", {})`
//   holds one decoded body per set, and every window reads and writes that one value, so a redraw, a
//   re-mounted panel or another window reads the answer instead of asking again.
// - **One attempt on the wire.** A set is asked only while no other attempt is out, and a failure is
//   recorded against its set, so no render asks it a second time. The estimate is then simply
//   absent: the card draws the host's own figure, without the "~" that marks an estimate.
// - **Never asked for nothing.** A family the host priced in full names no provider, and the RPC
//   refuses an empty list (`minItems: 1`): nothing is asked, and nothing is recorded.
//
// An answer is filed under the exact list it answered, so a set the family has moved on from is
// never drawn as the current one; it stays cached under its own key for whichever render wants it
// next.

/** @typedef {typeof import("../model.bundle.js")} ModelBundle */

/** @type {ModelBundle} */
const model = require("../model.bundle.js");

const { canonicalPriceProvider, needsEstimate, parsePriceTable } = model;

/** The most ids one `prices.table` call may name: the RPC's own `maxItems` (`src/rpc.ts`). */
const MAX_PROVIDERS = 32;

/** The one value every window of the app shares: a decoded body per sorted provider list. */
const PRICES = "fleet.prices.v1";

/**
 * What that value holds before any answer. An answer replaces it whole, so it is never written to.
 *
 * @type {Record<string, PriceTable>}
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
 * `store` is the host's `Store` service; `onChange` is the redraw, which every settled attempt fires
 * once so a set that waited behind another gets its turn.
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
 * The ids one call should name: every member's own provider, plus the canonical provider a billing
 * alias is billed as (`claude-agent` bills as `anthropic`), sorted so one family always asks the same
 * list, and cut at the RPC's bound — sorting before the cut is what keeps the same 32 every render.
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
    const providerID = member.model?.providerID;
    if (providerID === undefined) continue;
    wanted.add(providerID);
    const canonical = canonicalPriceProvider(providerID);
    if (canonical !== undefined) wanted.add(canonical);
  }
  return [...wanted].sort().slice(0, MAX_PROVIDERS);
}

/**
 * @param {FleetPricesOptions} options
 * @returns {FleetPrices}
 */
function createFleetPrices(options) {
  const answers = options.store.Memory(PRICES, NO_ANSWERS);
  /** The set whose call is on the wire: at most one attempt is ever out. */
  /** @type {string | undefined} */
  let asking;
  /** The sets the server could not answer, so that a render reads this rather than asking again. */
  /** @type {Set<string>} */
  const failed = new Set();

  /**
   * Ends the attempt for `key` with the body it decoded to, or with nothing. A decoded body is filed
   * under the set it answered; a failure is remembered instead, and both free the wire.
   *
   * @param {string} key
   * @param {PriceTable | undefined} table
   */
  function settle(key, table) {
    asking = undefined;
    if (table === undefined) failed.add(key);
    else answers.Set({ ...answers.Get(), [key]: table });
    options.onChange();
  }

  return Object.freeze({
    /**
     * What this family's estimate may use, asking the server for any provider set this window has not
     * been answered about. Safe to call from a render: one attempt is on the wire at a time, an
     * answered or failed set is never asked again, and a set that arrives while another is out is
     * asked by the redraw the settle fires.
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
      const known = answers.Get()[key];
      if (known !== undefined) return known;
      if (asking !== undefined || failed.has(key)) return undefined;
      asking = key;
      void options.transport.getPrices(wanted).then(
        (answer) => settle(key, parsePriceTable(tableOf(answer))),
        () => settle(key, undefined),
      );
      return undefined;
    },
  });
}

module.exports = { createFleetPrices, wantedProviders, MAX_PROVIDERS };
