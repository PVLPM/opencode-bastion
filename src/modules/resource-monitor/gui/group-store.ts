import { GROUP_ORDER, type GroupId } from "../model/types";
import type { BreakdownGroup } from "../model/breakdown";

/**
 * Presentation-only state: the groups the user expanded on this device. The
 * window's localStorage persists across panel mounts and app restarts, and a
 * group starts collapsed until the user asks for its rows.
 */
const EXPANDED_KEY = "bn.resource-monitor.groups";

function isGroupId(value: string): value is GroupId {
  return GROUP_ORDER.some((id) => id === value);
}

export function readExpanded(storage: Pick<Storage, "getItem">): ReadonlySet<GroupId> {
  const stored = storage.getItem(EXPANDED_KEY);
  if (stored === null) return new Set();
  const ids = new Set<GroupId>();
  for (const part of stored.split(",")) if (isGroupId(part)) ids.add(part);
  return ids;
}

export function writeExpanded(storage: Pick<Storage, "setItem">, ids: ReadonlySet<GroupId>): void {
  storage.setItem(EXPANDED_KEY, [...ids].join(","));
}

/** True when every group that has rows is expanded; the icon then collapses them. */
export function everyGroupExpanded(
  groups: readonly BreakdownGroup[],
  ids: ReadonlySet<GroupId>,
): boolean {
  const expandable = groups.filter((group) => !group.empty);
  return expandable.length > 0 && expandable.every((group) => ids.has(group.id));
}
