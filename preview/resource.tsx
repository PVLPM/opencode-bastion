import type { ResourceSource } from "../src/modules/resource-monitor/client";
import { ResourceHeader } from "../src/modules/resource-monitor/gui/header";
import type { ResourceSample, ServerLink } from "../src/modules/resource-monitor/model/types";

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

function samples(): readonly ResourceSample[] {
  const history: ResourceSample[] = [];
  for (let index = 0; index < SAMPLE_COUNT; index += 1) {
    const time = START + index * 1000;
    // The first tick has no previous sample, so every CPU value is unknown then.
    if (index === 0) {
      history.push({
        time,
        groups: groups(0, 0).map((group) => ({
          id: group.id,
          memory: group.memory,
          processes: group.processes,
        })),
        system: { usedMemory: SYSTEM.usedMemory, totalMemory: SYSTEM.totalMemory },
      });
      continue;
    }
    history.push({
      time,
      groups: groups(wave(index), index * 0.4),
      system: { ...SYSTEM },
    });
  }
  return history;
}

const LINKS: readonly ServerLink[] = [
  { name: "hindsight", source: "plugin", state: "local" },
  { name: "docs", source: "mcp", state: "remote" },
];

/** A static 60 s window shaped like a real one; no host is involved. */
function previewSource(): ResourceSource {
  const history = samples();
  return {
    sample: () => history[history.length - 1],
    history: () => history,
    links: () => LINKS,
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
      <ResourceHeader source={previewSource()} compact={props.compact} />
    </div>
  );
}
