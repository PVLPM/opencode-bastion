import { createRequire } from "node:module";

import { afterEach, describe, expect, it } from "vitest";

import { beams, frameHarness, type FrameHarness, type FrameLoop } from "./frame-harness";

const require = createRequire(import.meta.url);

interface Row {
  readonly id: string;
  readonly top: number;
  readonly index: number;
}

interface MotionRow {
  readonly offset: Readonly<{ x?: number; y?: number }>;
  readonly opacity: number;
}

interface CardMotion {
  readonly sync: (input: {
    readonly family: string;
    readonly rows: readonly Row[];
    readonly first: number;
    readonly last: number;
    readonly reduced: boolean;
    readonly measured: boolean;
    readonly width: number;
  }) => boolean;
  readonly move: (id: string) => number;
  readonly enter: (id: string) => number;
  readonly transform: (id: string) => MotionRow;
  readonly version: (id: string) => string;
  readonly travelling: () => boolean;
  readonly reset: () => void;
}

interface CardMotionModule {
  readonly createCardMotion: (deps: { readonly motion: FrameLoop }) => CardMotion;
}

// SAFETY: the card-row tracker is a plain CommonJS view module.
const cardMotionModule = require("../../../gui/lib/fleet/card-motion.js") as CardMotionModule;

type Harness = FrameHarness & { readonly card: CardMotion };

let current: Harness | undefined;

function harness(): Harness {
  const host = frameHarness();
  const card = cardMotionModule.createCardMotion({ motion: host.loop });
  current = { ...host, card };
  return current;
}

afterEach(() => {
  current?.dispose();
  current = undefined;
});

function sync(
  card: CardMotion,
  rows: readonly Row[],
  options: Readonly<{
    family?: string;
    first?: number;
    last?: number;
    reduced?: boolean;
    measured?: boolean;
  }> = {},
): boolean {
  return card.sync({
    family: options.family ?? "family-a",
    rows,
    first: options.first ?? 0,
    last: options.last ?? 30,
    reduced: options.reduced ?? false,
    measured: options.measured ?? true,
    width: PANE,
  });
}

const PANE = 360;
const AT_REST = { offset: { x: 0, y: 0 }, opacity: 1 };

function row(id: string, index: number, top: number): Row {
  return { id, index, top };
}

describe("card row motion", () => {
  it("glides from the old place to 0 and continues from the current offset on a row set change", async () => {
    const host = harness();
    const original = [row("a", 1, 81), row("b", 2, 160)];
    expect(sync(host.card, original)).toBe(false);
    expect(host.loop.active()).toBe(false);

    // A group header arrives, so the row count changes and the host relayouts its list at once:
    // a rises by 79 pt and b falls by 79 pt, starting at their old places.
    const withHeader = [row("b", 1, 81), row("h", 2, 160), row("a", 3, 239)];
    expect(sync(host.card, withHeader)).toBe(true);
    expect(host.card.move("a")).toBeCloseTo(-158, 5);
    expect(host.card.move("b")).toBeCloseTo(79, 5);
    expect(host.card.transform("a").offset.y).toBeCloseTo(-158, 5);
    expect(host.loop.active()).toBe(true);

    await host.run(120);
    const halfA = host.card.move("a");
    const halfB = host.card.move("b");
    expect(halfA).toBeGreaterThan(-158);
    expect(halfA).toBeLessThan(0);
    expect(halfB).toBeGreaterThan(0);
    expect(halfB).toBeLessThan(79);

    // The header leaves mid-move: the rows glide again from where they are now, not from their
    // previous layout values.
    const closed = [row("b", 1, 81), row("a", 2, 160)];
    expect(sync(host.card, closed)).toBe(true);
    expect(host.card.move("a")).toBeCloseTo(239 + halfA - 160, 5);
    expect(host.card.move("b")).toBeCloseTo(81 + halfB - 81, 5);

    await host.run(beams.CARD_MOVE_MS);
    expect(host.card.move("a")).toBe(0);
    expect(host.card.move("b")).toBe(0);
    expect(host.card.transform("a")).toEqual(AT_REST);
    await host.run(beams.RAIL_HOLD_MS);
    expect(host.loop.active()).toBe(false);
    expect(host.pendingFrames()).toBe(0);
  });

  it("starts no move for a pure reorder with an unchanged row set", async () => {
    // The host's ui.virtualList keeps its old row tops for a moment after a reorder whose rows
    // are unchanged and slides the keyed rows itself, so a move transition on the new tops lands
    // the cards the wrong way first. Leave such a reorder to the host.
    const host = harness();
    const original = [row("a", 1, 81), row("b", 2, 160)];
    expect(sync(host.card, original)).toBe(false);
    const swapped = [row("b", 1, 81), row("a", 2, 160)];
    // Only the rail's hold starts: the host is sliding the rows.
    expect(sync(host.card, swapped)).toBe(true);
    expect(host.card.move("a")).toBe(0);
    expect(host.card.move("b")).toBe(0);
    expect(host.card.transform("a").offset.y).toBe(0);
    await host.run(beams.CARD_MOVE_MS * 2);
    expect(host.card.travelling()).toBe(true);
    await host.run(beams.RAIL_HOLD_MS);
    expect(host.card.travelling()).toBe(false);
    expect(host.loop.active()).toBe(false);
    expect(host.pendingFrames()).toBe(0);
  });

  it("cancels an in-flight glide when a pure reorder arrives mid-move", async () => {
    // A finished child's idle timestamp arrives a few hundred ms after it finishes, re-sorting
    // the finished group while the first glide is still running; that reorder starts nothing new.
    const host = harness();
    sync(host.card, [row("a", 1, 81), row("b", 2, 160)]);
    expect(sync(host.card, [row("b", 1, 81), row("h", 2, 160), row("a", 3, 239)])).toBe(true);
    await host.run(120);
    expect(host.card.move("a")).not.toBe(0);
    expect(host.card.move("b")).not.toBe(0);
    // Same three rows, new order: a pure reorder, so our moves are cancelled.
    expect(sync(host.card, [row("a", 1, 81), row("b", 2, 160), row("h", 3, 239)])).toBe(true);
    expect(host.card.move("a")).toBe(0);
    expect(host.card.move("b")).toBe(0);
    expect(host.card.move("h")).toBe(0);
  });

  it("slides an arrival in from the pane's right edge, never vertically", async () => {
    const host = harness();
    sync(host.card, [row("held", 0, 2)]);
    sync(host.card, [row("held", 0, 2), row("new", 1, 81)]);
    expect(host.card.transform("new")).toEqual({ offset: { x: PANE, y: 0 }, opacity: 0 });
    await host.run(140);
    const half = host.card.transform("new");
    expect(half.offset.x).toBeGreaterThan(0);
    expect(half.offset.x).toBeLessThan(PANE / 2);
    expect(half.offset.y).toBe(0);
    expect(half.opacity).toBeCloseTo(1 - (half.offset.x ?? 0) / PANE, 8);
    await host.run(200);
    expect(host.card.transform("new")).toEqual(AT_REST);
  });

  it("staggers arrivals by 40 ms, caps the delay at 160 ms and settles at rest", async () => {
    const host = harness();
    const base = [row("held", 0, 2)];
    expect(sync(host.card, base)).toBe(false);

    const ids = ["n1", "n2", "n3", "n4", "n5", "n6"];
    const arrived = [...base, ...ids.map((id, index) => row(id, index + 1, 81 + index * 79))];
    expect(sync(host.card, arrived)).toBe(true);
    for (const id of ids) {
      expect(host.card.transform(id)).toEqual({ offset: { x: PANE, y: 0 }, opacity: 0 });
    }

    // 160 ms in: the four uncapped arrivals are ordered, and both capped arrivals are still absent.
    await host.run(160);
    const early = ids.map((id) => host.card.enter(id));
    expect(early[0]).toBeGreaterThan(early[1] ?? 0);
    expect(early[1]).toBeGreaterThan(early[2] ?? 0);
    expect(early[2]).toBeGreaterThan(early[3] ?? 0);
    expect(early[3]).toBeGreaterThan(0);
    expect(early[4]).toBe(0);
    expect(early[5]).toBe(0);

    // 40 ms later both capped arrivals start together rather than one after the other.
    await host.run(40);
    const capped = ids.slice(4).map((id) => host.card.enter(id));
    expect(capped[0]).toBeGreaterThan(0);
    expect(capped[1]).toBeCloseTo(capped[0] ?? 0, 8);

    await host.run(400);
    for (const id of ids) {
      expect(host.card.transform(id)).toEqual(AT_REST);
      expect(host.card.version(id)).toBe("0.00:0.00:1.000");
    }
    expect(host.loop.active()).toBe(false);
    expect(host.pendingFrames()).toBe(0);
  });

  it.each([
    [
      "first open",
      (host: Harness) => {
        expect(sync(host.card, [row("a", 1, 81), row("b", 2, 160)])).toBe(false);
      },
    ],
    [
      "another family",
      (host: Harness) => {
        sync(host.card, [row("a", 1, 81)], { family: "family-a" });
        expect(sync(host.card, [row("b", 1, 81)], { family: "family-b" })).toBe(true);
      },
    ],
    [
      "reduced motion",
      (host: Harness) => {
        sync(host.card, [row("a", 1, 81)]);
        expect(sync(host.card, [row("a", 2, 160)], { reduced: true })).toBe(true);
      },
    ],
  ])("starts no transition on %s", (_name, run) => {
    const host = harness();
    run(host);
    expect(host.loop.active()).toBe(false);
    expect(host.pendingFrames()).toBe(0);
    for (const id of ["a", "b"]) {
      expect(host.card.move(id)).toBe(0);
      expect(host.card.transform(id)).toEqual(AT_REST);
    }
  });

  it("animates only rows in view plus one screen; others jump", async () => {
    const host = harness();
    const rows = [row("near", 1, 81), row("far", 12, 81 + 11 * 79), row("below", 13, 81 + 12 * 79)];
    // Visible rows 0..5, so the buffer reaches index 11; index 12 and below are out of range.
    expect(sync(host.card, rows, { first: 0, last: 5 })).toBe(false);
    const reordered = [
      row("near", 4, 81 + 3 * 79),
      row("far", 12, 81 + 13 * 79),
      row("below", 13, 81 + 14 * 79),
    ];
    expect(sync(host.card, reordered, { first: 0, last: 5 })).toBe(true);
    expect(host.card.move("near")).not.toBe(0);
    expect(host.card.move("far")).toBe(0);
    expect(host.card.move("below")).toBe(0);

    // A new row outside the buffer starts at rest instead of arriving off screen.
    const withArrival = [
      ...reordered,
      row("offscreen-new", 20, 81 + 20 * 79),
      row("onscreen-new", 2, 81 + 79),
    ];
    expect(sync(host.card, withArrival, { first: 0, last: 5 })).toBe(true);
    expect(host.card.enter("offscreen-new")).toBe(1);
    expect(host.card.enter("onscreen-new")).toBe(0);

    await host.run(beams.RAIL_HOLD_MS);
    expect(host.card.move("near")).toBe(0);
    expect(host.card.enter("onscreen-new")).toBe(1);
    expect(host.loop.active()).toBe(false);
  });

  it("skips motion while row heights are unknown and resumes from a fresh baseline", async () => {
    const host = harness();
    sync(host.card, [row("a", 1, 81), row("b", 2, 160)]);
    expect(sync(host.card, [row("b", 1, 81), row("a", 2, 160)], { measured: false })).toBe(true);
    expect(host.loop.active()).toBe(false);
    expect(host.card.move("a")).toBe(0);
    expect(host.card.move("b")).toBe(0);

    // Back to measured: the first order after details close is the new baseline, not a move.
    expect(sync(host.card, [row("b", 1, 81), row("a", 2, 160)])).toBe(false);
    expect(host.card.move("a")).toBe(0);
    expect(host.card.move("b")).toBe(0);
    expect(host.loop.active()).toBe(false);
  });
});

describe("the move curve and timing", () => {
  it("exports the 0.2.2 durations and evaluates the move curve", () => {
    expect(beams.CARD_MOVE_MS).toBe(240);
    expect(beams.CARD_ENTER_MS).toBe(280);
    expect(beams.CARD_STAGGER_MS).toBe(40);
    expect(beams.CARD_STAGGER_MAX_MS).toBe(160);
    expect(beams.transitionEase(0, "move")).toBe(0);
    expect(beams.transitionEase(1, "move")).toBe(1);
    expect(beams.transitionEase(0.25, "move")).toBeGreaterThan(0);
    expect(beams.transitionEase(0.75, "move")).toBeLessThan(1);
    expect(beams.transitionEase(0.5, "move")).not.toBeCloseTo(beams.transitionEase(0.5, "out"), 2);
  });
});
