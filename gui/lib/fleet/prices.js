// Agent Fleet's price estimate for the window half: the one place this window asks the server for
// models.dev list prices, and the one answer it keeps. Everything the estimate is made of — whether
// a member carries usage the host did not price, which providers price its model, and how a
// models.dev body decodes — comes from the bundled model (`gui/lib/model.bundle.js`); this file
// decides only when to ask, and where the answer lives.
//
// Three rules run through it (design §4.3):
//
// - **Asked once per provider set.** The sorted ids are the key: `Store.Memory("fleet.prices.v1", {})`
//   holds the body that answered each asked set, and every window reads and writes that one value, so
//   a redraw, a re-mounted panel or another window reads the answer instead of asking again.
// - **One attempt on the wire, and a failure is this client's own.** A set is asked only while this
//   client has no attempt out, and a set its attempt could not answer is remembered here rather than
//   shared, so this client does not ask again on every render while the next mount — a new client —
//   does, as 0.2.2 did when the server's cache cleared on a failed fetch. The estimate is then simply
//   absent: the card draws the host's own figure, without the "~" that marks an estimate.
// - **Never asked for nothing.** A family the host priced in full names no provider, and the RPC
//   refuses an empty list (`minItems: 1`): nothing is asked, and nothing is recorded.
//
// A set's body is filed under the exact ids it answered, so a set the family has moved on from is
// never drawn as the current one; it stays shared under its own key for whichever render wants it
// next.

/** @typedef {typeof import("../model.bundle.js")} ModelBundle */

/** @type {ModelBundle} */
const model = require("../model.bundle.js");

const { modelFor, needsEstimate, parsePriceTable, tariffProviders, usageRecords } = model;

/** The longest id one `prices.table` call may name: the RPC's own `maxLength` (`src/rpc.ts`). */
const MAX_PROVIDER_ID_LENGTH = 64;

/** The most ids one `prices.table` call may name: the RPC's own `maxItems` (`src/rpc.ts`). */
const MAX_PROVIDERS = 32;

/** The one value every window of the app shares: one entry per asked set, keyed by its sorted ids. */
const PRICES = "fleet.prices.v1";

/**
 * What that value holds before any ask: nothing. An entry is the body that answered its set and
 * nothing else, so a set the server could not answer is never shared.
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
 * What the window hands its one client: the host's `Store`, whose one value holds every window's
 * answers; the RPC; and the redraw every settled attempt fires.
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
 * resolves to — plus the same for the model each usage record names, because the estimate prices a
 * record's own route and a session that switched models mid-run prices through both. An id the RPC
 * would refuse is dropped the same honest way a member past the cap is: that route simply has no
 * estimate. Sorted so one family always asks the same list, and cut at the RPC's bound — sorting
 * before the cut is what keeps the same 32 every render.
 *
 * @param {FleetReadData} data
 * @param {Members} members
 * @returns {string[]}
 */
function wantedProviders(data, members) {
  if (!needsEstimate(data, members)) return [];
  /** @type {Set<string>} */
  const wanted = new Set();
  /**
   * Every id `resolveTariff` may read for one route at `location`, when the RPC would name it.
   *
   * @param {Parameters<typeof modelFor>[1]} location
   * @param {Parameters<typeof modelFor>[2]} ref
   */
  function want(location, ref) {
    for (const providerID of tariffProviders(ref, modelFor(data, location, ref))) {
      if (nameable(providerID)) wanted.add(providerID);
    }
  }
  for (const member of members) {
    if (member.model !== undefined) want(member.location, member.model);
    for (const record of usageRecords(data.session.message.list(member.id))) {
      if (record.model !== undefined) want(member.location, record.model);
    }
  }
  return [...wanted].sort().slice(0, MAX_PROVIDERS);
}

/**
 * The window's one client, created where the window creates its view. What it shares through `store`
 * belongs to every window — the bodies that answered an ask — while the in-flight guard and the sets
 * its own attempts could not answer belong to this object. That is what keeps a client created per
 * render from racing its own asks, and what lets the next mount ask a failed set again.
 *
 * @param {FleetPricesOptions} options
 * @returns {FleetPrices}
 */
function createFleetPrices(options) {
  const answers = options.store.Memory(PRICES, NO_ANSWERS);
  /** The set whose call is on the wire: at most one attempt of this client's is ever out. */
  /** @type {string | undefined} */
  let asking;
  /**
   * The sets this client's own attempts could not answer. Never shared, so a render of this client
   * does not ask again while a client created later — a re-mounted panel, another window — does.
   *
   * @type {Set<string>}
   */
  const unanswered = new Set();

  /**
   * Ends the attempt for `key` with the body it decoded to, or with nothing. A body takes its entry
   * in the shared value without replacing one another window already filed there; a failure stays
   * this client's own, so the shared value never records a set the server did not answer.
   *
   * @param {string} key
   * @param {PriceTable | undefined} table
   */
  function settle(key, table) {
    asking = undefined;
    if (table === undefined) {
      unanswered.add(key);
    } else {
      // Read the value at the write: an entry another window filed meanwhile is merged, not lost.
      const shared = answers.Get();
      if (shared[key] === undefined) answers.Set({ ...shared, [key]: table });
    }
    options.onChange();
  }

  return Object.freeze({
    /**
     * What this family's estimate may use, asking the server for any provider set no window holds
     * an answer for and this client has not already failed. Safe to call from a render of the window
     * that owns this client: one attempt of its own is on the wire at a time, an answered set is
     * never asked again, a set this client failed is asked again by the next mount rather than by
     * the next render, and a set that arrives while another is out is asked by the redraw the settle
     * fires.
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
      // A body is the only thing the shared value keeps, so its presence is the whole answer: every
      // window draws it, and none asks that set again.
      const known = answers.Get()[key];
      if (known !== undefined) return known;
      if (unanswered.has(key)) return undefined;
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
