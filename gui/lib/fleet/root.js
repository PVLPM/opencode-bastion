// The family-root walk the history adapter uses: it walks `parentId` up through the sessions this
// window has loaded. A parent the window has not loaded ends the walk: the furthest ancestor it
// knows is a truthful answer, and guessing past it would root the family on nothing. A parent cycle
// is not a chain either: the walk stops at the last session before one it already visited, so a
// cycle can never spin forever. `pending` is the parent it could not read, which the caller may ask
// the server for; `rootOf` is the same walk when only the answer matters.

/**
 * The family root of a session, by walking `parentId` up through the sessions this window has
 * loaded, and the first parent it could not read.
 *
 * @template {{ id: string, parentId?: string | undefined }} T
 * @param {T} session
 * @param {(id: string) => T | null | undefined} get
 * @returns {Readonly<{ root: T, pending: string | undefined }>}
 */
function rootWalk(session, get) {
  let current = session;
  const seen = new Set([session.id]);
  for (;;) {
    const parentID = current.parentId;
    if (parentID === undefined) return { root: current, pending: undefined };
    const parent = get(parentID);
    if (parent === null || parent === undefined) return { root: current, pending: parentID };
    if (seen.has(parent.id)) return { root: current, pending: undefined };
    seen.add(parent.id);
    current = parent;
  }
}

/**
 * The family root of a session, by walking `parentId` up through the sessions this window has
 * loaded.
 *
 * @template {{ id: string, parentId?: string | undefined }} T
 * @param {T} session
 * @param {(id: string) => T | null | undefined} get
 * @returns {T}
 */
function rootOf(session, get) {
  return rootWalk(session, get).root;
}

module.exports = { rootOf, rootWalk };
