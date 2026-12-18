// Agent Fleet's price estimate for the window half: the one place this window asks the server for
// models.dev list prices, and the one answer it keeps. Everything the estimate is made of — whether
// a member carries usage the host did not price, which providers price its model, and how a
// models.dev body decodes — comes from the bundled model (`gui/lib/model.bundle.js`); this file
// decides only when to ask, and where the answer lives.
//
// Three rules run through it (design §4.3):
//
// - **Asked once per provider.** The provider id is the key: `Store.Memory("fleet.prices.v1", {})`
//   holds one decoded body per provider, and every window reads and writes that one value, so a
//   redraw, a re-mounted panel or another window reads the answer instead of asking again. A render
//   asks only for the providers it wants and that value does not answer yet, so two families that
//   share a provider share its entry, and the value grows only to the providers models.dev lists —
//   the same bound 0.2.2's server-side whole-table cache had, rather than one body per provider set
//   the panel has seen.
// - **One attempt on the wire, and a failure is this client's own.** A wanted list is asked only
//   while this client has no attempt out, and a list its attempt did not answer — the call failed, or
//   the body left a provider out because models.dev does not list it — is remembered here rather than
//   shared, so this client does not ask again on every render while the next mount — a new client —
//   does, as 0.2.2 did when the server's cache cleared on a failed fetch. The estimate is then simply
//   absent: the card draws the host's own figure, without the "~" that marks an estimate.
// - **Never asked for nothing.** A family the host priced in full names no provider, and the RPC
//   refuses an empty list (`minItems: 1`): nothing is asked, and nothing is recorded.
//
// What the caller owes this module:
//
// - **One client per panel mount**, created where the panel is mounted. What this client remembers
//   of its own asks is what keeps this panel's renders off the wire; a client created per render
//   would forget every ask and put a call out on each render, where 0.2.2 fetched once per mount
//   (`createPriceTable`).
// - **`members` is the whole family**: the root, its direct children and its descendants. A
//   descendant's usage is part of the family cost, so a provider only it names has to be asked for
//   too; left out, the family total is unknown where one member's would not be.

/** @typedef {typeof import("../model.bundle.js")} ModelBundle */

/** @type {ModelBundle} */
const model = require("../model.bundle.js");

const { modelFor, needsEstimate, parsePriceTable, tariffProviders, usageRecords } = model;

/** The longest id one `prices.table` call may name: the RPC's own `maxLength` (`src/rpc.ts`). */
const MAX_PROVIDER_ID_LENGTH = 64;

/** The most ids one `prices.table` call may name: the RPC's own `maxItems` (`src/rpc.ts`). */
const MAX_PROVIDERS = 32;

/** The one value every window of the app shares: one decoded body per provider id. */
const PRICES = "fleet.prices.v1";

/**
 * What that value holds before any ask: nothing. An entry is the body that answered its provider and
 * nothing else, so a provider the server answered without is never shared.
 *
 * @type {PriceTable}
 */
const NO_PROVIDERS = {};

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
 * The providers one render still has to ask about: the wanted ones the shared value does not answer
 * yet, so a provider another family has already fetched is never asked for again.
 *
 * @param {readonly string[]} wanted
 * @param {PriceTable} shared
 * @returns {string[]}
 */
function unheldProviders(wanted, shared) {
  return wanted.filter((providerID) => shared[providerID] === undefined);
}

/**
 * The table this family may be priced from: the wanted providers' entries and no other, so one
 * family's body is never drawn as another's price. Absent while the value answers none of them.
 *
 * @param {readonly string[]} wanted
 * @param {PriceTable} shared
 * @returns {PriceTable | undefined}
 */
function tableFor(wanted, shared) {
  /** @type {PriceTable} */
  const table = {};
  for (const providerID of wanted) {
    const entry = shared[providerID];
    if (entry !== undefined) table[providerID] = entry;
  }
  return Object.keys(table).length === 0 ? undefined : table;
}

/**
 * The window's one client, created where the panel mounts its view. What it shares through `store`
 * belongs to every window — the decoded body of each provider that answered — while the in-flight
 * guard and the wanted lists it has asked for belong to this object. That is what keeps this panel's
 * renders off the wire after a failure or an answer that left a provider out, and what lets the next
 * mount — a new client — ask again.
 *
 * @param {FleetPricesOptions} options
 * @returns {FleetPrices}
 */
function createFleetPrices(options) {
  const answers = options.store.Memory(PRICES, NO_PROVIDERS);
  /** The wanted list whose call is on the wire: at most one attempt of this client's is ever out. */
  /** @type {string | undefined} */
  let asking;
  /**
   * The wanted lists this client has put on the wire. Never shared, so a render stays off it after an
   * attempt that answered nothing for a provider, while a client created later — a re-mounted panel,
   * another window — asks again.
   *
   * @type {Set<string>}
   */
  const asked = new Set();

  /**
   * Ends the attempt with the body it decoded to, or with nothing. Every provider the body answered
   * takes an entry in the shared value, and one another window already filed there is kept: the value
   * is the answer per provider, not per call.
   *
   * @param {PriceTable | undefined} table
   */
  function settle(table) {
    asking = undefined;
    if (table !== undefined) {
      // Read the value at the write: an entry another window filed meanwhile is merged, not lost.
      const shared = answers.Get();
      /** @type {PriceTable | undefined} */
      let merged;
      for (const [providerID, entry] of Object.entries(table)) {
        if (shared[providerID] !== undefined) continue;
        merged ??= { ...shared };
        merged[providerID] = entry;
      }
      if (merged !== undefined) answers.Set(merged);
    }
    options.onChange();
  }

  return Object.freeze({
    /**
     * What this family's estimate may use, asking the server for every wanted provider the shared
     * value does not answer yet and this client has not already asked about. Safe to call from a
     * render of the panel that owns this client: one attempt of its own is on the wire at a time, an
     * answered provider is never asked for again, a wanted list this client already asked is asked
     * again by the next mount rather than by the next render, and a provider that arrives while
     * another attempt is out is asked by the redraw the settle fires.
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
      const shared = answers.Get();
      const missing = unheldProviders(wanted, shared);
      // One attempt at a time, and one per wanted list on this client: a list that answered without a
      // provider — models.dev does not list it — leaves that one entry unknown, and is no reason for
      // the next render to put the same call out again.
      const key = JSON.stringify(wanted);
      if (missing.length > 0 && asking === undefined && !asked.has(key)) {
        asking = key;
        asked.add(key);
        void options.transport.getPrices(missing).then(
          (answer) => settle(parsePriceTable(tableOf(answer))),
          () => settle(undefined),
        );
      }
      return tableFor(wanted, shared);
    },
  });
}

module.exports = { createFleetPrices, wantedProviders, MAX_PROVIDER_ID_LENGTH, MAX_PROVIDERS };
