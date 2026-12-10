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
  /** Private bytes, never RSS. */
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

export interface ResourceSample {
  readonly time: number;
  /** Always all five groups, in GROUP_ORDER. */
  readonly groups: readonly GroupSample[];
  readonly system: SystemSample;
}

export type LinkState = "local" | "remote" | "unresolved";

/** A configured endpoint the sample could or could not link to a process. */
export interface ServerLink {
  readonly name: string;
  readonly source: "mcp" | "plugin";
  readonly state: LinkState;
}

/** Wire shape of a subscribe answer. */
export interface SubscribeResult {
  readonly sample?: ResourceSample;
  readonly history: readonly ResourceSample[];
  readonly servers: readonly ServerLink[];
}
