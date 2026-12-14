export type GroupId = "opencode" | "harness" | "mcp" | "shared" | "unattributed";

export const GROUP_ORDER: readonly GroupId[] = [
  "opencode",
  "harness",
  "mcp",
  "shared",
  "unattributed",
];

export const GROUP_LABEL: Readonly<Record<GroupId, string>> = {
  opencode: "OpenCode",
  harness: "Agent harnesses",
  mcp: "MCP servers",
  shared: "Shared services",
  unattributed: "Unattributed",
};

/** One process as the collector reports it. `key` survives PID reuse. */
export interface ProcessRow {
  readonly key: string;
  readonly pid: number;
  readonly ppid: number;
  readonly name: string;
  /** Image path or argv; absent when the OS denies it (protected processes). */
  readonly command?: string;
  /** Cumulative CPU seconds (user + kernel); NaN while the collector cannot measure it. */
  readonly cpuTime: number;
  /** Private working set on Windows (`WorkingSetPrivateSize`); never RSS or commit. */
  readonly memory: number;
  /** Epoch milliseconds. */
  readonly startTime: number;
}

export interface SystemRow {
  /** Cumulative seconds not idle. */
  readonly busyTime: number;
  /** Cumulative seconds including idle; busy/total is CPU utilization. */
  readonly totalTime: number;
  readonly totalMemory: number;
  readonly freeMemory: number;
}

export interface RawSnapshot {
  readonly time: number;
  readonly processes: readonly ProcessRow[];
  readonly system: SystemRow;
}

export interface GroupSample {
  readonly id: GroupId;
  readonly memory: number;
  readonly processes: number;
  /** Absent when no member has two consecutive samples yet. */
  readonly cpuPct?: number;
}

export interface SystemSample {
  readonly usedMemory: number;
  readonly totalMemory: number;
  readonly cpuPct?: number;
}

/**
 * One row of the breakdown for the latest sample: a measured process, or a
 * configured instance with no local process. `memory` is absent when there is
 * nothing to measure, so the UI shows a dash instead of a fabricated zero.
 */
export interface ComponentRow {
  /** Stable identity from the collector; a configured-only row uses its name. */
  readonly key: string;
  readonly group: GroupId;
  /** The configured name when one matched, else the executable name and pid. */
  readonly label: string;
  /** The loaded plugin names of the shared runtime, or the row's one-line note. */
  readonly detail?: string;
  /** 0 for a group root, 1 for a direct child, and so on. */
  readonly depth: number;
  /** A configured remote MCP server: reachable, but no local process to measure. */
  readonly remote?: true;
  readonly memory?: number;
  readonly cpuPct?: number;
}

export interface ResourceSample {
  readonly time: number;
  /** Always all five groups, in GROUP_ORDER. */
  readonly groups: readonly GroupSample[];
  readonly system: SystemSample;
  /** Present on the latest sample only; the 60 s history keeps group totals. */
  readonly rows?: readonly ComponentRow[];
}

/** Wire shape of a subscribe answer. */
export interface SubscribeResult {
  readonly sample?: ResourceSample;
  readonly history: readonly ResourceSample[];
}
