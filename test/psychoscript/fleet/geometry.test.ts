import { describe, expect, it } from "vitest";

import type { LanesView } from "../../../src/modules/agent-fleet/model/types";
import * as frozen from "../../../src/modules/agent-fleet/model/lane-geometry";
// SAFETY: the CommonJS module's exports are declared in fixtures.ts and checked here by behavior.
import { MINUTE, T0, block, geometry, lane } from "./fixtures";

// Agent Lanes' layout, ported from the frozen GUI's `src/modules/agent-fleet/gui/lane-geometry.ts`.
// The port is proved against that module itself: same pixels, same ticks, same curves.

// The port's lane names may be absent; the frozen contract's always has one, so the fixture gives
// each lane a name and both modules are handed the same view.
const VIEW: LanesView = {
  lanes: [
    {
      ...lane("ses_root", true, [
        block({ id: "ses_root:msg_1", start: T0, end: T0 + MINUTE }),
        block({ id: "ses_root:msg_2", start: T0 + 2 * MINUTE, end: T0 + 3 * MINUTE }),
      ]),
      agent: "Build",
    },
    {
      ...lane("ses_child", false, [
        block({
          id: "ses_child:msg_1",
          start: T0 + 30_000,
          end: undefined,
          status: "running",
          label: "Fix the parser",
          text: "Fix the parser",
        }),
      ]),
      agent: "Fixer",
    },
  ],
  handoffs: [
    {
      id: "call_1",
      childID: "ses_child",
      at: T0 + 20_000,
      blockID: "ses_child:msg_1",
      kind: "delegate",
    },
  ],
  from: T0,
};

const NOW = T0 + 5 * MINUTE;

describe("formatTick", () => {
  it.each([
    0, 5, 30, 60, 90, 600, 3_600, 3_900, 7_200,
  ])("matches the frozen ladder for %d s", (seconds) => {
    expect(geometry.formatTick(seconds)).toBe(frozen.formatTick(seconds));
  });
});

describe("stepZoom", () => {
  it.each([
    [40, 1],
    [40, -1],
    [5, 1],
    [5, -1],
    [1, 1],
    [1, -1],
    [7, 1],
  ] as const)("steps %d by %d the way the frozen ladder does", (zoom, direction) => {
    expect(geometry.stepZoom(zoom, direction)).toBe(frozen.stepZoom(zoom, direction));
  });

  it("clamps at both ends of the ladder", () => {
    expect(geometry.stepZoom(40, 1)).toBe(40);
    expect(geometry.stepZoom(1, -1)).toBe(1);
    expect(geometry.stepZoom(7, 1)).toBe(geometry.DEFAULT_DETAIL_ZOOM);
  });
});

describe("fitScale", () => {
  it("maps the span onto the viewport exactly as the frozen mapping does", () => {
    const hand = geometry.fitScale(T0, T0 + 10 * MINUTE, 320);
    const original = frozen.fitScale(T0, T0 + 10 * MINUTE, 320);
    for (const at of [T0, T0 + MINUTE, T0 + 5 * MINUTE, T0 + 10 * MINUTE]) {
      expect(hand(at)).toBe(original(at));
    }
  });
});

describe("handoffPath", () => {
  it.each([
    [{ x: 0, y: 0 }, { x: 100, y: 28 }, 320],
    [{ x: 300, y: 14 }, { x: 20, y: 42 }, 320],
    [{ x: 320, y: 14 }, { x: 320, y: 42 }, 320],
  ] as const)("draws %j → %j inside %d px as the frozen path does", (start, target, right) => {
    expect(geometry.handoffPath(start, target, right)).toBe(
      frozen.handoffPath(start, target, right),
    );
  });
});

describe("laneGeometry", () => {
  it("lays the lanes out exactly as the frozen geometry does in detail", () => {
    expect(geometry.laneGeometry(VIEW, NOW, 320, "detail", 5)).toEqual(
      frozen.laneGeometry(VIEW, NOW, 320, "detail", 5),
    );
  });

  it("lays the lanes out exactly as the frozen geometry does in fit", () => {
    expect(geometry.laneGeometry(VIEW, NOW, 320, "fit")).toEqual(
      frozen.laneGeometry(VIEW, NOW, 320, "fit"),
    );
  });

  it("opens in detail at the frozen default zoom", () => {
    expect(geometry.laneGeometry(VIEW, NOW, 320)).toEqual(
      geometry.laneGeometry(VIEW, NOW, 320, "detail", 5),
    );
  });

  it("has no geometry without a time origin", () => {
    expect(
      geometry.laneGeometry({ lanes: [], handoffs: [], from: undefined }, NOW, 320),
    ).toBeUndefined();
  });
});

describe("a closed block and a live one", () => {
  const at = (now: number) => geometry.laneGeometry(VIEW, now, 320, "detail", 5);

  it("keeps a closed block still while the clock advances", () => {
    const first = at(NOW)?.lanes[0]?.blocks[0];
    const later = at(NOW + 60 * MINUTE)?.lanes[0]?.blocks[0];
    expect(later).toEqual(first);
    expect(first?.live).toBe(false);
  });

  it("extends the live block to now and marks the now line", () => {
    const now = at(NOW);
    const open = now?.lanes[1]?.blocks[0];
    expect(open?.live).toBe(true);
    expect(open?.end).toBe(NOW);
    // The block starts where it started; the now line sits at the live end, one block-width later.
    expect(now?.nowX).toBe((open?.x ?? 0) + (open?.width ?? 0));
    expect(at(NOW + MINUTE)?.lanes[1]?.blocks[0]?.width).toBeGreaterThan(open?.width ?? 0);
  });

  it("ticks detail time at the ladder step the zoom allows", () => {
    const ticks = at(NOW)?.ticks ?? [];
    expect(ticks[0]?.label).toBe("0");
    expect(ticks[1]?.label).toBe("15s");
    expect(ticks[1]?.x).toBeGreaterThan(ticks[0]?.x ?? 0);
  });

  it("labels fit ticks as ages before the end", () => {
    const ticks = geometry.laneGeometry(VIEW, NOW, 320, "fit")?.ticks ?? [];
    expect(ticks.every((tick) => tick.label.startsWith("−"))).toBe(true);
  });
});
