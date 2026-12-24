/** D6: one sample per second. */
export const SAMPLE_INTERVAL_MS = 1_000;

/**
 * A client is dropped once this many emitted samples go unacknowledged. Counting
 * samples rather than wall time means a blocked tick costs no client its lease.
 * One that vanished without unsubscribing costs these samples plus the tick that
 * notices, and the timer, window and links are then dropped.
 */
export const MISSED_SAMPLES = 3;

/** How long a client waits on a silent stream before it subscribes again. */
export const LEASE_MS = MISSED_SAMPLES * SAMPLE_INTERVAL_MS;
