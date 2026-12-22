import { describe, expect, it } from "vitest";

import {
  memoByList,
  memoPastOverlay,
  underOverlay,
} from "../../../../src/modules/agent-fleet/model/memo";

// The two parts share these helpers with different kinds of list. A frozen list is a value: one
// identity is one content, so a derivation may be remembered. A Solid store list is mutated in
// place under one identity, so it must be derived every time.

describe("memoByList", () => {
  it("derives a frozen list once and an unfrozen one every time", () => {
    let runs = 0;
    const derive = memoByList((list: readonly number[]) => {
      runs += 1;
      return list.length;
    });

    const frozen = Object.freeze([1, 2, 3]);
    expect(derive(frozen)).toBe(3);
    expect(derive(frozen)).toBe(3);
    expect(runs).toBe(1);

    // The TUI's store list: same identity, new content.
    const mutable = [1, 2, 3];
    expect(derive(mutable)).toBe(3);
    mutable.push(4);
    expect(derive(mutable)).toBe(4);
    expect(runs).toBe(3);
  });

  it("remembers a derivation that answers undefined", () => {
    let runs = 0;
    const derive = memoByList((list: readonly number[]) => {
      runs += 1;
      return list.length > 10 ? list.length : undefined;
    });
    const frozen = Object.freeze([1]);
    expect(derive(frozen)).toBeUndefined();
    expect(derive(frozen)).toBeUndefined();
    expect(runs).toBe(1);
  });
});

describe("memoPastOverlay", () => {
  it("answers an overlay revision from the read it was built from", () => {
    let runs = 0;
    const derive = memoPastOverlay((list: readonly number[]) => {
      runs += 1;
      return list.length;
    });
    const base = Object.freeze([1, 2, 3]);
    expect(derive(base)).toBe(3);

    const first = Object.freeze(underOverlay(base, [1, 2, 3]));
    expect(derive(first)).toBe(3);
    expect(runs).toBe(1);

    // A later revision of the same read reuses the read's answer too.
    const second = Object.freeze(underOverlay(base, [1, 2, 3, 4]));
    expect(derive(second)).toBe(3);
    expect(runs).toBe(1);
  });

  it("derives an unlinked list itself, and an unfrozen one every time", () => {
    let runs = 0;
    const derive = memoPastOverlay((list: readonly number[]) => {
      runs += 1;
      return list.length;
    });
    const alone = Object.freeze([1, 2]);
    expect(derive(alone)).toBe(2);
    expect(derive(alone)).toBe(2);
    expect(runs).toBe(1);

    const mutable = [1];
    expect(derive(mutable)).toBe(1);
    mutable.push(2);
    expect(derive(mutable)).toBe(2);
    expect(runs).toBe(3);
  });
});
