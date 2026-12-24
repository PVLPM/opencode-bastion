// Agent Fleet's price estimate for the window half: the one place this window asks the server for
// models.dev list prices, and the one answer it keeps. Everything the estimate is made of — whether
// a member carries usage the host did not price, which providers price its model, and how a
// models.dev body decodes — comes from the bundled model (`gui/lib/model.bundle.js`); this file
// decides only when to ask, and where the answer lives.
//
// These rules run through it (design §4.3):
//
// - **Asked once per provider.** The provider id is the key: `Store.Memory("fleet.prices.v1", {})`
//   holds one decoded body per provider, and every window reads and writes that one value, so a
//   redraw, a re-mounted panel or another window reads the answer instead of asking again. A render
//   asks only for the providers it wants and that value does not answer yet, so two families that
//   share a provider share its entry, and the value grows only to the providers models.dev lists —
//   the same bound 0.2.2's server-side whole-table cache had, rather than one body per provider set
//   the panel has seen.
// - **One attempt on the wire, and a failure is this client's own.** A provider id is asked only
//   while this client has no attempt out and has never sent that id, and an id no call answered —
//   the call failed, or the body left it out because models.dev does not list it — is remembered
//   here rather than shared, so this client does not ask again on every render while the next mount
//   — a new client — does, as 0.2.2 did when the server's cache cleared on a failed fetch. An id the
//   family only gains later, after a failure, was never sent and still is asked. An attempt is one
//   call, or consecutive calls of at most the RPC's `maxItems` when the family wants more providers
//   than one accepts: it is out until its last call settles, and each call answers for its own ids,
//   so one that failed leaves its ids unanswered while the calls that did answer still count.
// - **A whole table, or none.** A family is priced only from a table that answers every provider its
//   routes may read once this client knows each of them, however many calls that took: either it
//   holds an entry — from the shared value or from its own answer — or the call that named it
//   answered without it, which is models.dev not listing it. Those stay unpriced, exactly as they
//   did from 0.2.2's whole table. A failed call settles nothing, so the ids it named stay unanswered
//   and that family has no estimate on this mount, which is what 0.2.2 drew after a failed fetch.
//   `resolveTariff` is not subset-monotone, which is why the others wait:
//   a route whose own provider body is absent falls through to the provider its model resolves to, so
//   a subset prices a gateway member at its canonical provider's rate, and where models.dev lists the
//   gateway's model unpriced it draws an estimate the whole table then withdraws. What this client's
//   own attempts answered is kept here as well, so a shared write another window overwrote still
//   leaves this client the answer it received.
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

const {
  compactionModel,
  modelRoutes,
  needsEstimate,
  parsePriceTable,
  tariffProviders,
  usageModel,
  usageRecords,
} = model;

/** The longest id one `prices.table` call may name: the RPC's own `maxLength` (`src/rpc.ts`). */
const MAX_PROVIDER_ID_LENGTH = 64;

/**
 * The most ids one `prices.table` call may name: the RPC's own `maxItems` (`src/rpc.ts`), and so one
 * call's share of an attempt — a family that wants more providers is asked for in several calls.
 */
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
 * One member's wanted ids, remembered while its records, model, location and compaction model are
 * the same. A walk
 * re-pages one session at a time, so the other members' answers cannot have changed.
 *
 * @typedef {Readonly<{
 *   records: readonly unknown[],
 *   modelID: string | undefined,
 *   providerID: string | undefined,
 *   directory: string,
 *   compactionID: string | undefined,
 *   compactionProviderID: string | undefined,
 *   ids: readonly string[],
 * }>} WantedMemo
 */

/**
 * The ids one family is asked for: for every member, exactly the providers its tariff resolution may
 * read (`tariffProviders`) — its own, and the canonical one a billing alias or a gateway's model
 * resolves to — plus the same for the model each usage record names, because the estimate prices a
 * record's own route and a session that switched models mid-run prices through both; a compaction
 * that names none counts the route `usageModel` prices it by. Sorted so one
 * family always asks the same list, and whole: an id past the RPC's `maxItems` waits for a later call
 * of the same attempt instead of being dropped, because a route whose own body is never asked for
 * prices through the canonical fallback the whole table does not take. The one id dropped is one the
 * RPC could not name, and models.dev publishes no such id, so a whole table has no entry for it
 * either and that route prices exactly as it did from that table.
 *
 * `remembered` is the caller's per-member memo: with it, a member whose `WantedMemo` inputs
 * hold keeps its answer instead of walking every record again.
 *
 * @param {FleetReadData} data
 * @param {Members} members
 * @param {Map<string, WantedMemo>} [remembered]
 * @returns {string[]}
 */
function wantedProviders(data, members, remembered) {
  if (!needsEstimate(data, members)) return [];
  /** This call's route lookups: each location's catalog is read once, not once per record. */
  const route = modelRoutes(data);
  /** @type {Set<string>} */
  const wanted = new Set();
  for (const member of members) {
    const records = usageRecords(data.session.message.list(member.id));
    const modelID = member.model?.id;
    const providerID = member.model?.providerID;
    const directory = member.location.directory;
    const compaction = compactionModel(data.location.agent.list(member.location));
    const compactionID = compaction?.id;
    const compactionProviderID = compaction?.providerID;
    const held = remembered?.get(member.id);
    if (
      held !== undefined &&
      held.records === records &&
      held.modelID === modelID &&
      held.providerID === providerID &&
      held.directory === directory &&
      held.compactionID === compactionID &&
      held.compactionProviderID === compactionProviderID
    ) {
      for (const id of held.ids) wanted.add(id);
      continue;
    }
    /** @type {Set<string>} */
    const own = new Set();
    /**
     * Every id `resolveTariff` may read for one route at `location`, when the RPC would name it.
     *
     * @param {Parameters<typeof route>[0]} location
     * @param {Parameters<typeof route>[1]} ref
     */
    function want(location, ref) {
      for (const entry of tariffProviders(ref, route(location, ref))) {
        if (nameable(entry)) own.add(entry);
      }
    }
    if (member.model !== undefined) want(member.location, member.model);
    for (const record of records) {
      const ref = usageModel(record, compaction, member.model);
      if (ref !== undefined) want(member.location, ref);
    }
    for (const id of own) wanted.add(id);
    remembered?.set(member.id, {
      records,
      modelID,
      providerID,
      directory,
      compactionID,
      compactionProviderID,
      ids: [...own],
    });
  }
  return [...wanted].sort();
}

/**
 * The calls one attempt needs: its ids, already sorted, in consecutive lists of at most what one
 * `prices.table` call accepts. The ids after the first list are the ones a single call would have left
 * unasked, and a route whose own body is never asked for prices through another provider's fallback
 * instead of the body the whole table would have given it.
 *
 * @param {readonly string[]} providerIDs
 * @returns {string[][]}
 */
function callsOf(providerIDs) {
  /** @type {string[][]} */
  const calls = [];
  for (let start = 0; start < providerIDs.length; start += MAX_PROVIDERS) {
    calls.push(providerIDs.slice(start, start + MAX_PROVIDERS));
  }
  return calls;
}

/**
 * The table this family may be priced from: the wanted providers' entries and no other, so one
 * family's body is never drawn as another's price. Absent when it holds none of them — a family whose
 * every provider models.dev leaves unlisted has no estimate at all.
 *
 * @param {readonly string[]} wanted
 * @param {PriceTable} held
 * @returns {PriceTable | undefined}
 */
function tableFor(wanted, held) {
  /** @type {PriceTable} */
  const table = {};
  for (const providerID of wanted) {
    const entry = held[providerID];
    if (entry !== undefined) table[providerID] = entry;
  }
  return Object.keys(table).length === 0 ? undefined : table;
}

/**
 * The window's one client, created where the panel mounts its view. What it shares through `store`
 * belongs to every window — the decoded body of each provider that answered — while the in-flight
 * guard, the ids it has sent and what its own attempts answered belong to this object. That is what
 * keeps this panel's renders off the wire after a failure or an answer that left a provider out, what
 * lets the next mount — a new client — ask again, and what keeps a lost shared write from hiding an
 * answer this client already holds.
 *
 * @param {FleetPricesOptions} options
 * @returns {FleetPrices}
 */
function createFleetPrices(options) {
  const answers = options.store.Memory(PRICES, NO_PROVIDERS);
  /**
   * Whether the one attempt this client has on the wire is still out. Its calls name the ids a render
   * just added to `asked`; the attempt ends when its last call settles.
   */
  let asking = false;
  /**
   * The provider ids this client has put on the wire. Never shared, so a render stays off it after an
   * attempt that answered nothing for an id, while a client created later — a re-mounted panel,
   * another window — asks again. Recorded per id rather than per wanted list, so a family whose list
   * only changes shape asks for the ids it never sent and for no other.
   *
   * @type {Set<string>}
   */
  const asked = new Set();
  /**
   * The ids this client's own completed answers did not contain: models.dev does not list them, so
   * they are unpriced rather than unanswered, and they neither hold this family's table back nor are
   * sent again. A failed call settles nothing here — those ids stay unanswered for this mount.
   *
   * @type {Set<string>}
   */
  const absent = new Set();
  /**
   * What this client's own attempts answered, per provider. The shared value is the app's one answer,
   * but writing it is a read then set: another window's write landing in between loses this one's, and
   * since `asked` remembers the id this client would never ask for it again.
   *
   * @type {PriceTable}
   */
  const local = {};
  /** Each member's wanted provider ids, while its records, model and location hold. */
  /** @type {Map<string, WantedMemo>} */
  const wants = new Map();

  /**
   * Files one call's answer: every provider its body answered takes an entry here and in the shared
   * value, and one another window already filed there is kept — the value is the answer per provider,
   * not per call. An id the call named and the body left out was asked and answered as unlisted, so
   * it is remembered as unpriced; a body that never arrived answered nothing and settles nothing.
   *
   * @param {readonly string[]} sent
   * @param {PriceTable | undefined} table
   */
  function file(sent, table) {
    if (table === undefined) return;
    for (const providerID of sent) {
      if (table[providerID] === undefined) absent.add(providerID);
    }
    // Read the value at the write: an entry another window filed meanwhile is merged, not lost.
    const shared = answers.Get();
    /** @type {PriceTable | undefined} */
    let merged;
    for (const [providerID, entry] of Object.entries(table)) {
      if (local[providerID] === undefined) local[providerID] = entry;
      if (shared[providerID] !== undefined) continue;
      merged ??= { ...shared };
      merged[providerID] = entry;
    }
    if (merged !== undefined) answers.Set(merged);
  }

  return Object.freeze({
    /**
     * What this family's estimate may use, asking the server for every wanted provider neither the
     * shared value nor this client answers yet and this client has not sent. Safe to call from a
     * render of the panel that owns this client: one attempt of its own is on the wire at a time — in
     * as many calls as its ids need — a provider it already sent is never sent again, a family whose
     * list only changes shape is asked for the ids it gained, and a provider that arrives while
     * another attempt is out is asked by the redraw the settle fires.
     *
     * @param {FleetReadData} data
     * @param {Members} members
     * @returns {PriceTable | undefined}
     */
    prices(data, members) {
      const wanted = wantedProviders(data, members, wants);
      // The RPC refuses a list shorter than one id, and a family with nothing to price has no id to
      // name: it is never asked, and nothing is recorded for it. The one id `wantedProviders` drops —
      // one the RPC could not name — is not wanted at all, so it neither blocks a table nor prices.
      if (wanted.length === 0) return undefined;
      // The shared value holds the same body this client's own attempt would for a provider, so the
      // order only decides which of two equal answers is read.
      const held = { ...local, ...answers.Get() };
      // The ids this client cannot price yet: no entry from either value, and no answer of its own
      // saying models.dev does not list them. One of these left is what a subset would price wrongly.
      const missing = wanted.filter(
        (providerID) => held[providerID] === undefined && !absent.has(providerID),
      );
      // Only the ids this client has never put on the wire: a family that gains a provider asks for
      // the one it gained, never again for the ids an earlier attempt already covered.
      const toAsk = missing.filter((providerID) => !asked.has(providerID));
      if (toAsk.length > 0 && !asking) {
        asking = true;
        for (const providerID of toAsk) asked.add(providerID);
        // Every call goes out now, as one attempt: each files the ids it named as it answers, and the
        // attempt is out — no other ask, no table drawn — until the last of them settles.
        const settled = callsOf(toAsk).map((call) =>
          options.transport.getPrices(call).then(
            (answer) => file(call, parsePriceTable(tableOf(answer))),
            () => undefined,
          ),
        );
        // `allSettled` never rejects, and `finally` releases the guard even when filing an answer
        // throws: a stuck `asking` would keep every later render off the wire and table-less.
        void Promise.allSettled(settled).finally(() => {
          asking = false;
          options.onChange();
        });
      }
      // One wanted provider still unanswered — or this client's attempt still out — and the family has
      // no table it may be priced from: a subset prices a route whose own body is absent through the
      // canonical fallback, at a rate the whole table would not give it.
      if (missing.length > 0 || asking) return undefined;
      return tableFor(wanted, held);
    },
  });
}

module.exports = { createFleetPrices, wantedProviders, MAX_PROVIDER_ID_LENGTH, MAX_PROVIDERS };
