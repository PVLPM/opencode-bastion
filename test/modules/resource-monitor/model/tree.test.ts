import { describe, expect, it } from "vitest";

import {
  ancestorsOf,
  descendantsOf,
  indexByPid,
} from "../../../../src/modules/resource-monitor/model/tree";
import { processRow } from "../fixtures";

describe("tree", () => {
  it("walks descendants and rejects a parent younger than its child", () => {
    const rows = [
      processRow({ pid: 1 }),
      processRow({ pid: 2, ppid: 1 }),
      processRow({ pid: 3, ppid: 2 }),
      processRow({ pid: 4, ppid: 3 }),
      // a recycled parent: the parent's start time is later than the child's,
      // so 5 is not a child of 6
      processRow({ pid: 5, ppid: 6, startTime: 1_600_000_000_000 }),
      processRow({ pid: 6, ppid: 5 }),
    ];
    const byPid = indexByPid(rows);
    expect(
      descendantsOf(byPid, rows, 1)
        .map((row) => row.pid)
        .sort(),
    ).toEqual([2, 3, 4]);
    expect(descendantsOf(byPid, rows, 6)).toEqual([]);
  });

  it("walks ancestors only while each parent is older", () => {
    const rows = [
      processRow({ pid: 10 }),
      processRow({ pid: 11, ppid: 10, startTime: 1_700_000_000_100 }),
      processRow({ pid: 12, ppid: 11, startTime: 1_700_000_000_200 }),
    ];
    const byPid = indexByPid(rows);
    expect(ancestorsOf(byPid, 12).map((row) => row.pid)).toEqual([11, 10]);
  });
});
