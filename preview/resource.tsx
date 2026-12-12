import type { ResourceSource } from "../src/modules/resource-monitor/client";
import { ResourceHeader } from "../src/modules/resource-monitor/gui/header";
import type { ComponentRow, ResourceSample } from "../src/modules/resource-monitor/model/types";
import { ui } from "./ui";

/** A fixed epoch, so screenshots and the demo are reproducible. */
const START = Date.UTC(2026, 11, 10, 21, 0, 0);
const SAMPLE_COUNT = 60;
/** This machine's figures from one collector run: 16 cores, 32 GB, 30.3 GB in use. */
const SYSTEM = {
  usedMemory: 32_503_681_024,
  totalMemory: 34_204_606_464,
  cpuPct: 28.5,
} as const;

const MEBIBYTE = 1024 * 1024;

/** A realistic swell with one short burst; the last two minutes of a working session. */
function wave(index: number): number {
  const swell = 3.1 + Math.sin(index / 7) * 1.4;
  const burst = index >= 31 && index < 40 ? 2.6 : 0;
  return swell + burst;
}

/** The group split of one tick, rounded the way the collector reports it. */
function groups(total: number, memoryScale: number): ResourceSample["groups"] {
  const cpu = (share: number) => Math.round(total * share * 10) / 10;
  return [
    { id: "opencode", cpuPct: cpu(0.58), memory: (604 + memoryScale) * MEBIBYTE, processes: 9 },
    { id: "harness", cpuPct: cpu(0.26), memory: 208 * MEBIBYTE, processes: 2 },
    { id: "mcp", cpuPct: cpu(0.09), memory: 95 * MEBIBYTE, processes: 3 },
    { id: "shared", cpuPct: cpu(0.06), memory: 118 * MEBIBYTE, processes: 2 },
    { id: "unattributed", cpuPct: cpu(0.01), memory: 22 * MEBIBYTE, processes: 1 },
  ];
}

const ROWS: readonly ComponentRow[] = [
  {
    key: "desktop",
    group: "opencode",
    label: "OpenCode.exe · pid 4120",
    depth: 0,
    memory: 118 * MEBIBYTE,
    cpuPct: 0.3,
  },
  {
    key: "server",
    group: "opencode",
    label: "Server + JS plugins (shared runtime)",
    detail: "opencode-bastion, superpowers, oh-my-opencode-slim",
    depth: 1,
    memory: 386 * MEBIBYTE,
    cpuPct: 2.1,
  },
  {
    key: "hindsight-child",
    group: "opencode",
    label: "hindsight-api.exe · pid 8820",
    depth: 2,
    memory: 96 * MEBIBYTE,
    cpuPct: 0.1,
  },
  {
    key: "renderer",
    group: "opencode",
    label: "Window · pid 6310",
    depth: 1,
    memory: 64 * MEBIBYTE,
    cpuPct: 0.2,
  },
  {
    key: "gpu",
    group: "opencode",
    label: "GPU · pid 6340",
    depth: 1,
    memory: 38 * MEBIBYTE,
    cpuPct: 0.1,
  },
  {
    key: "network",
    group: "opencode",
    label: "Network service · pid 6352",
    depth: 1,
    memory: 12 * MEBIBYTE,
  },
  {
    key: "claude",
    group: "harness",
    label: "claude",
    depth: 0,
    memory: 148 * MEBIBYTE,
    cpuPct: 0.9,
  },
  {
    key: "playwright",
    group: "mcp",
    label: "playwright",
    depth: 0,
    memory: 56 * MEBIBYTE,
    cpuPct: 0.1,
  },
  { key: "shadcn", group: "mcp", label: "shadcn", depth: 0, memory: 39 * MEBIBYTE },
  { key: "docs", group: "mcp", label: "docs (remote MCP): no local CPU/RAM", depth: 0 },
  {
    key: "hindsight",
    group: "shared",
    label: "hindsight",
    depth: 0,
    memory: 96 * MEBIBYTE,
    cpuPct: 0.1,
  },
  {
    key: "postgres",
    group: "shared",
    label: "postgres.exe · pid 9310",
    depth: 1,
    memory: 22 * MEBIBYTE,
  },
];

/**
 * The gallery's 60 s window. Every tick carries the same rows so a replay can
 * show the breakdown before the window reaches its end; only the live wire
 * keeps rows on the latest sample.
 */
export function syntheticHistory(): readonly ResourceSample[] {
  const history: ResourceSample[] = [];
  for (let index = 0; index < SAMPLE_COUNT; index += 1) {
    const time = START + index * 1000;
    const groupsAt = groups(wave(index), index * 0.4);
    // The first tick has no previous sample, so every CPU value is unknown then.
    if (index === 0) {
      history.push({
        time,
        groups: groupsAt.map((group) => ({
          id: group.id,
          memory: group.memory,
          processes: group.processes,
        })),
        system: { usedMemory: SYSTEM.usedMemory, totalMemory: SYSTEM.totalMemory },
        rows: ROWS,
      });
      continue;
    }
    history.push({
      time,
      groups: groupsAt,
      system: { ...SYSTEM },
      rows: ROWS,
    });
  }
  return history;
}

/** A snapshot recorded from this machine, injected by the screenshot driver. */
interface SnapshotFixture {
  readonly history: readonly ResourceSample[];
  readonly sample?: ResourceSample;
}

declare global {
  var __RM_SNAPSHOT__: SnapshotFixture | undefined;
}

/** A static 60 s window shaped like a real one; no host is involved. */
function previewSource(): ResourceSource {
  const injected = globalThis.__RM_SNAPSHOT__;
  if (injected !== undefined) {
    return {
      sample: () => injected.sample ?? injected.history[injected.history.length - 1],
      history: () => injected.history,
      connected: () => true,
    };
  }
  const history = syntheticHistory();
  return {
    sample: () => history[history.length - 1],
    history: () => history,
    connected: () => true,
  };
}

/** The widget on a header strip like the host's session title row. */
export function ResourceScene(props: { width: number; compact: boolean; label: string }) {
  return (
    <div class="pv-header" style={{ width: `${props.width}px` }} data-preview-frame={props.label}>
      <div class="pv-header__title">
        <span class="pv-header__name">Ship the pricing page</span>
        <span class="pv-header__meta">Build · Mock Model</span>
      </div>
      <ResourceHeader source={previewSource()} compact={props.compact} ui={ui} />
    </div>
  );
}
