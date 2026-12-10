import type { RawSnapshot } from "../model/types";

export interface Collector {
  readonly cores: number;
  /** One call per tick: process rows plus system counters. Throws only when the OS call fails. */
  snapshot(): RawSnapshot;
}
