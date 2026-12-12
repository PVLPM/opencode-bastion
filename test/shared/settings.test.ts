import type { JsonValue } from "@opencode/client/promise";
import { describe, expect, it } from "vitest";

import {
  createSettingsStore,
  DEFAULT_SETTINGS,
  parsePatch,
  parseSettings,
  type Settings,
  type SettingsStorage,
} from "../../src/shared/settings";

const settingsCases: ReadonlyArray<readonly [JsonValue | undefined, Settings]> = [
  [undefined, DEFAULT_SETTINGS],
  [null, DEFAULT_SETTINGS],
  ["x", DEFAULT_SETTINGS],
  [{}, DEFAULT_SETTINGS],
  [{ agentFleet: false }, { agentFleet: false, resourceMonitor: true }],
  [
    { agentFleet: "no", resourceMonitor: false },
    { agentFleet: true, resourceMonitor: false },
  ],
  [
    { agentFleet: false, extra: 1 },
    { agentFleet: false, resourceMonitor: true },
  ],
];

describe("parseSettings", () => {
  it.each(settingsCases)("parses %j", (value, expected) => {
    expect(parseSettings(value)).toEqual(expected);
  });
});

const patchCases: ReadonlyArray<readonly [JsonValue | undefined, Partial<Settings> | undefined]> = [
  [{}, {}],
  [{ resourceMonitor: false }, { resourceMonitor: false }],
  [{ agentFleet: 1 }, undefined],
  [null, undefined],
];

describe("parsePatch", () => {
  it.each(patchCases)("parses %j", (value, expected) => {
    expect(parsePatch(value)).toEqual(expected);
  });
});

interface MemoryStorage {
  readonly storage: SettingsStorage;
  readonly saved: Map<string, JsonValue>;
}

function memoryStorage(initial: JsonValue | undefined): MemoryStorage {
  const saved = new Map<string, JsonValue>();
  if (initial !== undefined) saved.set("settings", initial);
  return {
    saved,
    storage: {
      get: async (key) => saved.get(key),
      set: async (key, value) => {
        saved.set(key, value);
      },
    },
  };
}

describe("createSettingsStore", () => {
  it("get returns defaults on empty storage", async () => {
    const store = createSettingsStore(memoryStorage(undefined).storage, async () => {});

    await expect(store.get()).resolves.toEqual(DEFAULT_SETTINGS);
  });

  it("get after a corrupt stored value returns defaults", async () => {
    const store = createSettingsStore(memoryStorage("garbage").storage, async () => {});

    await expect(store.get()).resolves.toEqual(DEFAULT_SETTINGS);
  });

  it("set merges, persists and emits the full settings", async () => {
    const { storage, saved } = memoryStorage(undefined);
    const emitted: Settings[] = [];
    const store = createSettingsStore(storage, async (settings) => {
      emitted.push(settings);
    });

    await expect(store.set({ agentFleet: false })).resolves.toEqual({
      agentFleet: false,
      resourceMonitor: true,
    });
    expect(saved.get("settings")).toEqual({ agentFleet: false, resourceMonitor: true });
    expect(emitted).toEqual([{ agentFleet: false, resourceMonitor: true }]);
  });

  it("overlapping sets keep both changes", async () => {
    const { storage, saved } = memoryStorage(undefined);
    const store = createSettingsStore(storage, async () => {});

    await Promise.all([store.set({ agentFleet: false }), store.set({ resourceMonitor: false })]);

    expect(saved.get("settings")).toEqual({ agentFleet: false, resourceMonitor: false });
  });
});
