import { describe, expect, it } from "vitest";

import { DEFAULT_DETAIL_ZOOM } from "../../../../src/modules/agent-fleet/model/lane-geometry";
import { readZoom, writeZoom } from "../../../../src/modules/agent-fleet/gui/zoom-store";

const KEY = "bn.agent-fleet.lanes.zoom";

function memory(entries: readonly (readonly [string, string])[] = []) {
  const values = new Map(entries);
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
}

describe("readZoom", () => {
  it.each([
    ["an empty store", undefined, DEFAULT_DETAIL_ZOOM],
    ["a remembered ladder value", "10", 10],
    ["a value off the ladder", "7", DEFAULT_DETAIL_ZOOM],
    ["a non-number", "wide", DEFAULT_DETAIL_ZOOM],
    ["an empty string", "", DEFAULT_DETAIL_ZOOM],
  ] as const)("reads %s", (_name, stored, expected) => {
    const storage = memory(stored === undefined ? [] : [[KEY, stored]]);
    expect(readZoom(storage)).toBe(expected);
  });
});

describe("writeZoom", () => {
  it("stores a ladder value", () => {
    const storage = memory();
    writeZoom(storage, 20);
    expect(storage.values.get(KEY)).toBe("20");
  });

  it("ignores a value off the ladder", () => {
    const storage = memory();
    writeZoom(storage, 7);
    expect(storage.values.has(KEY)).toBe(false);
  });
});
