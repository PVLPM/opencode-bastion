import { describe, expect, it } from "vitest";

import { easeBezier } from "../../../../src/modules/agent-fleet/model/easing";

describe("easeBezier", () => {
  it("starts at 0 and ends at 1", () => {
    expect(easeBezier(0)).toBe(0);
    expect(easeBezier(1)).toBe(1);
  });

  it.each([
    Number.NaN,
    Number.NEGATIVE_INFINITY,
    -0.5,
  ])("clamps the unusable progress %d to the start", (progress) => {
    expect(easeBezier(progress)).toBe(0);
  });

  it("clamps progress beyond the end", () => {
    expect(easeBezier(1.5)).toBe(1);
  });

  it("climbs without ever going back or leaving the travel", () => {
    let previous = 0;
    for (let step = 1; step <= 100; step += 1) {
      const eased = easeBezier(step / 100);
      expect(eased).toBeGreaterThanOrEqual(previous);
      expect(eased).toBeLessThanOrEqual(1);
      previous = eased;
    }
    expect(previous).toBe(1);
  });
});
