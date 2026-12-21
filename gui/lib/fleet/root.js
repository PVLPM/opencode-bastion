// The family-root walk shared by the pill and the history adapter: both walk `parentId` up through
// the sessions this window has loaded, so both need the same bounds. A parent the window has not
// loaded ends the walk: the furthest ancestor it knows is a truthful answer, and guessing past it
// would root the family on nothing. A parent cycle is not a chain either: the walk stops at the last
// session before one it already visited, so a cycle can never spin forever.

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
  let current = session;
  const seen = new Set([session.id]);
  for (;;) {
    const parentID = current.parentId;
    if (parentID === undefined) return current;
    const parent = get(parentID);
    if (parent === null || parent === undefined) return current;
    if (seen.has(parent.id)) return current;
    seen.add(parent.id);
    current = parent;
  }
}

module.exports = { rootOf };
