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

/**
 * A subscribe answer's window, followed by the `fresh` samples the stream
 * delivered while it travelled: a late answer never takes those back.
 */
export function mergeHistory(
  answered: readonly ResourceSample[],
  held: readonly ResourceSample[],
  fresh: number,
): readonly ResourceSample[] {
  const newer = fresh > 0 ? held.slice(-fresh) : [];
  const first = newer[0];
  const older =
    first === undefined ? answered : answered.filter((sample) => sample.time < first.time);
  return newer.reduce(appendSample, older);
}
