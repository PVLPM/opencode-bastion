// One derivation remembered per list identity, for the lists that are values.
//
// The two parts share this model, and their lists are not the same kind of thing. The GUI's
// adapter hands out frozen lists: a page is written whole, so one identity is one content. The
// TUI reads Solid store lists, which are mutated in place under one identity, so remembering by
// identity there would answer with a stale derivation. Every helper below therefore derives an
// unfrozen list directly and only remembers a frozen one.
//
// A merged list is an overlay on a read: the live layer appends the parts of open messages to
// the page the adapter holds. An overlay revision is a new list identity, but the derivations
// that read only types, times and completed messages cannot see what it changed. `underOverlay`
// records which read a merged list came from, so those derivations reuse the read's result.

/**
 * Memoises one derivation per frozen list: the same frozen identity is the same content, so the
 * first answer stands. An unfrozen list is derived every time, because it may have changed.
 *
 * @template T, R
 * @param {(list: readonly T[]) => R} derive
 * @returns {(list: readonly T[]) => R}
 */
export function memoByList<T, R>(derive: (list: readonly T[]) => R): (list: readonly T[]) => R {
  /** @type {WeakMap<readonly T[], { value: R }>} */
  const held = new WeakMap();
  return (list) => {
    if (!Object.isFrozen(list)) return derive(list);
    const known = held.get(list);
    if (known !== undefined) return known.value;
    const value = derive(list);
    held.set(list, { value });
    return value;
  };
}

/** The read each merged list was built from; an entry ends with its lists. */
/** @type {WeakMap<object, object>} */
const reads = new WeakMap();

/**
 * Names the read a merged list overlays. The merged list must not be frozen yet: the link is
 * made first, then the caller freezes it, so a frozen list never changes.
 *
 * @template T
 * @param {readonly T[]} base
 * @param {readonly T[]} merged
 * @returns {readonly T[]}
 */
export function underOverlay<T>(base: readonly T[], merged: readonly T[]): readonly T[] {
  reads.set(merged, base);
  return merged;
}

/**
 * Memoises one derivation per frozen list, and answers a merged list from the read it overlays:
 * for a derivation an open message cannot change, one overlay revision costs nothing.
 *
 * @template T, R
 * @param {(list: readonly T[]) => R} derive
 * @returns {(list: readonly T[]) => R}
 */
export function memoPastOverlay<T, R>(
  derive: (list: readonly T[]) => R,
): (list: readonly T[]) => R {
  /** @type {WeakMap<object, { value: R }>} */
  const held = new WeakMap();
  return (list) => {
    if (!Object.isFrozen(list)) return derive(list);
    let key: object = list;
    for (;;) {
      const known = held.get(key);
      if (known !== undefined) return known.value;
      const base = reads.get(key);
      if (base === undefined) break;
      key = base;
    }
    const value = derive(list);
    held.set(list, { value });
    return value;
  };
}
