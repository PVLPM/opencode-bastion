// One bounded version per host memo key.
//
// The host caps what one memo version may cost: 4,096 units per key, where an array costs its
// length plus every item and a string costs `1 + bytes / 256`, and a throw from `view.Memo` stops
// the whole plugin half until it is reloaded (rune-psychoscript `ui/view.rs`). A version built from
// a whole session's geometry or a card's full JSON passes that cap on a big session, so this gate
// keeps every version small whatever the data:
//
// - it remembers the last full version per key and compares it exactly - never a hash, so a
//   changed version can never be mistaken for the old drawing;
// - it hands the host a counter that moves only when that full version changes;
// - it remembers at most `maxKeys` entries, forgetting the oldest first, so a family that keeps
//   creating keys cannot grow it without bound. A forgotten key only costs one rebuild.
//
// Counters never repeat within one gate, so an evicted key that comes back gets a new one instead
// of a token the host may still hold for other content.

/** How many keys one gate remembers by default. */
const MAX_KEYS = 512;

/**
 * @typedef {string | number | boolean | null | undefined} MemoVersion
 */

/**
 * @param {number} [maxKeys]
 * @returns {Readonly<{ version: (key: string, version: MemoVersion) => number, forget: () => void, size: () => number }>}
 */
function createVersionGate(maxKeys = MAX_KEYS) {
  /** @type {Map<string, Readonly<{ token: number, version: MemoVersion }>>} */
  const known = new Map();
  let serial = 0;
  return Object.freeze({
    /**
     * The token for one memo key: the same number while the full version is unchanged, a new one
     * when it changes.
     *
     * @param {string} key
     * @param {MemoVersion} version
     * @returns {number}
     */
    version(key, version) {
      const entry = known.get(key);
      if (entry !== undefined && entry.version === version) return entry.token;
      if (entry !== undefined) known.delete(key);
      serial += 1;
      known.set(key, { token: serial, version });
      if (known.size > maxKeys) {
        const oldest = known.keys().next();
        if (!oldest.done) known.delete(oldest.value);
      }
      return serial;
    },
    /**
     * Drops every remembered version: the next render hands the host a fresh token for each key,
     * so a memo that cached a failed build's empty node is built again. Counters keep counting,
     * so no old token is ever reused.
     *
     * @returns {void}
     */
    forget() {
      known.clear();
    },
    /** How many keys are remembered now, for the bound's own test. @returns {number} */
    size() {
      return known.size;
    },
  });
}

module.exports = { MAX_KEYS, createVersionGate };
