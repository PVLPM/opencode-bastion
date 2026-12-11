/** D6: one sample per second. */
export const SAMPLE_INTERVAL_MS = 1_000;

/**
 * Three ticks: two missed acks are tolerated before sampling stops. Derived from
 * D6; there is no independent cadence. A client that vanished without
 * unsubscribing costs at most this lease plus the tick that notices, and the
 * timer, window and links are then dropped.
 */
export const LEASE_MS = 3 * SAMPLE_INTERVAL_MS;
