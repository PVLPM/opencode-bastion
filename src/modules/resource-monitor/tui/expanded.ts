import type { Plugin } from "@opencode/plugin/tui";

import { GROUP_ORDER, type GroupId } from "../model/types";

const KEY = "resource-monitor.expanded";

const known = (value: string): value is GroupId => GROUP_ORDER.some((id) => id === value);

export interface ExpandedState {
  readonly expanded: () => ReadonlySet<GroupId>;
  readonly setExpanded: (next: ReadonlySet<GroupId>) => void;
}

/**
 * The groups a reader opened, kept in the host's durable TUI store so they
 * survive a restart. Presentation only: no host data lives here.
 */
export function expandedStore(storage: Pick<Plugin.Context["storage"], "store">): ExpandedState {
  const [state, mutate] = storage.store<{ groups: string[] }>(KEY, { initial: { groups: [] } });
  return {
    expanded: () => new Set(state.groups.filter(known)),
    setExpanded: (next) => {
      void mutate((draft) => {
        draft.groups = [...next];
      });
    },
  };
}
