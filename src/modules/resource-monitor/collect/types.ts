import type { RawSnapshot } from "../model/types";

export interface Collector {
  readonly cores: number;
  /**
   * One call per tick: process rows plus system counters. `extraPids` are
   * endpoint listener roots outside the tree whose private memory is read too.
   * Throws only when the OS call fails.
   */
  snapshot(extraPids?: readonly number[]): RawSnapshot;
}
