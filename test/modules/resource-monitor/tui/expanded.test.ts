import type { Plugin } from "@opencode/plugin/tui";
import { describe, expect, it } from "vitest";

import { expandedStore } from "../../../../src/modules/resource-monitor/tui/expanded";

type Storage = Pick<Plugin.Context["storage"], "store">;

/**
 * A slot that already holds `stored`, like a second run of the TUI: the host
 * seeds the plugin with what the previous run wrote.
 */
function stored(stored: readonly string[]): Storage {
  return {
    store: <Value extends object>(_key: string, options: { readonly initial: Value }) => {
      Object.assign(options.initial, { groups: [...stored] });
      return [
        options.initial,
        (mutation: (draft: Value) => void) => {
          mutation(options.initial);
          return Promise.resolve();
        },
      ] as const;
    },
  };
}

describe("expandedStore", () => {
  it("reads the groups a previous run left open", () => {
    const store = expandedStore(stored(["opencode", "mcp"]));
    expect([...store.expanded()].sort()).toEqual(["mcp", "opencode"]);
  });

  it("ignores a value this version no longer knows", () => {
    expect([...expandedStore(stored(["opencode", "retired"])).expanded()]).toEqual(["opencode"]);
  });

  it("writes the whole set through the host's durable store", () => {
    const store = expandedStore(stored([]));
    expect([...store.expanded()]).toEqual([]);
    store.setExpanded(new Set(["shared", "harness"]));
    expect([...store.expanded()].sort()).toEqual(["harness", "shared"]);
    store.setExpanded(new Set());
    expect([...store.expanded()]).toEqual([]);
  });
});
