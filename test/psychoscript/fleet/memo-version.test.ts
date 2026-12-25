import { createRequire } from "node:module";

import { describe, expect, it } from "vitest";

import type { MemoVersion } from "../stub-host";

const require = createRequire(import.meta.url);
// SAFETY: gui/ is plain CommonJS; this is the surface the test exercises.
const { createVersionGate } = require("../../../gui/lib/memo-version.js") as {
  readonly createVersionGate: (maxKeys?: number) => Readonly<{
    version: (key: string, version: MemoVersion) => number;
    forget: () => void;
    size: () => number;
  }>;
};

// The gate stands between a whole session's JSON and the host's 4,096-unit memo budget: it may
// only hand out a token that moves when the full version changes, and it may not grow without
// bound with the family.

describe("the bounded memo version gate", () => {
  it("keeps a token while the full version is unchanged and moves it when it changes", () => {
    const gate = createVersionGate();
    const first = gate.version("track", "[1,2,3]");
    expect(gate.version("track", "[1,2,3]")).toBe(first);
    const changed = gate.version("track", "[1,2,4]");
    expect(changed).not.toBe(first);
    // Back to an old value is a new token, never the old one: the host may still hold it.
    const back = gate.version("track", "[1,2,3]");
    expect(back).not.toBe(first);
    expect(back).not.toBe(changed);
  });

  it("compares exactly, not by type coercion or a lossy summary", () => {
    const gate = createVersionGate();
    expect(gate.version("key", 1)).not.toBe(gate.version("key", "1"));
    // Two long strings that differ only at the end are different versions.
    const base = "x".repeat(100_000);
    const one = gate.version("key", `${base}a`);
    const two = gate.version("key", `${base}b`);
    expect(one).not.toBe(two);
  });

  it("compares a nested array version element by element", () => {
    const gate = createVersionGate();
    const first = gate.version("key", ["a", 1, [true, null]]);
    expect(gate.version("key", ["a", 1, [true, null]])).toBe(first);
    // One nested element changed: a new token.
    expect(gate.version("key", ["a", 1, [true, false]])).not.toBe(first);
    // An array is not its joined text: the same elements in another grouping differ.
    expect(gate.version("key", ["a1"])).not.toBe(gate.version("key", ["a", 1]));
    // A missing tail is a different version, not an equal prefix.
    expect(gate.version("key", ["a", 1, [true, null], undefined])).not.toBe(first);
    // A long string inside an array is still compared by value, never by a hash.
    const long = "x".repeat(20_000);
    const held = gate.version("text", [long, 1]);
    expect(gate.version("text", [long, 1])).toBe(held);
    expect(gate.version("text", [`${long}y`, 1])).not.toBe(held);
  });

  it("keeps keys apart and forgets the oldest past its bound", () => {
    const gate = createVersionGate(2);
    const a = gate.version("a", "same");
    const b = gate.version("b", "same");
    // The same version text under two keys is two entries, not one shared token.
    expect(a).not.toBe(b);
    expect(gate.size()).toBe(2);
    gate.version("c", "same");
    expect(gate.size()).toBe(2);
    // A forgotten key only rebuilds once: it answers a token it never had.
    const again = gate.version("a", "same");
    expect(again).not.toBe(a);
  });

  it("forgets everything on demand so a failed memo builds again", () => {
    const gate = createVersionGate();
    const before = gate.version("track", "[1]");
    gate.forget();
    expect(gate.size()).toBe(0);
    expect(gate.version("track", "[1]")).not.toBe(before);
  });
});
