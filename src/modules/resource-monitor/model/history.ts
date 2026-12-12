import type { ResourceSample } from "./types";

/** D6: one minute of samples at the one-second cadence. */
export const HISTORY_LIMIT = 60;

/** The history keeps group totals only; per-process rows describe the latest sample. */
function totalsOnly(sample: ResourceSample): ResourceSample {
  if (sample.rows === undefined) return sample;
  return { time: sample.time, groups: sample.groups, system: sample.system };
}

export function appendSample(
  history: readonly ResourceSample[],
  sample: ResourceSample,
): readonly ResourceSample[] {
  const next = [...history, totalsOnly(sample)];
  return next.length > HISTORY_LIMIT ? next.slice(next.length - HISTORY_LIMIT) : next;
}
