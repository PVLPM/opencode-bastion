import { describe, expect, it } from "vitest";

import {
  appendSample,
  HISTORY_LIMIT,
} from "../../../../src/modules/resource-monitor/model/history";
import { emptySample } from "../fixtures";

describe("appendSample", () => {
  it("keeps one minute of samples and drops the oldest", () => {
    let history: ReturnType<typeof appendSample> = [];
    for (let index = 0; index <= HISTORY_LIMIT; index += 1) {
      history = appendSample(history, emptySample(index));
    }
    expect(history).toHaveLength(HISTORY_LIMIT);
    expect(history[0]?.time).toBe(1);
    expect(history[HISTORY_LIMIT - 1]?.time).toBe(HISTORY_LIMIT);
  });

  it("never mutates the previous window", () => {
    const first = [emptySample(0)];
    const second = appendSample(first, emptySample(1));
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(2);
  });
});
