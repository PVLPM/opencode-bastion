import type { ResourceSample } from "./types";

/** D6: one minute of samples at the one-second cadence. */
export const HISTORY_LIMIT = 60;

export function appendSample(
  history: readonly ResourceSample[],
  sample: ResourceSample,
): readonly ResourceSample[] {
  const next = [...history, sample];
  return next.length > HISTORY_LIMIT ? next.slice(next.length - HISTORY_LIMIT) : next;
}
