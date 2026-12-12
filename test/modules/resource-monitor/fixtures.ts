import { GROUP_ORDER } from "../../../src/modules/resource-monitor/model/types";
import type {
  ProcessRow,
  RawSnapshot,
  ResourceSample,
  SystemRow,
} from "../../../src/modules/resource-monitor/model/types";

const MB = 1024 * 1024;
const START = 1_700_000_000_000;

export function processRow(overrides: Partial<ProcessRow> & { pid: number }): ProcessRow {
  return {
    key: `${overrides.pid}:${overrides.startTime ?? START}`,
    ppid: 0,
    name: "node",
    command: "C:/app/resources/opencode-cli.exe",
    cpuTime: 0,
    memory: 0,
    startTime: START,
    ...overrides,
  };
}

export function rawSnapshot(
  processes: readonly ProcessRow[],
  system: Partial<SystemRow> = {},
  time = START,
): RawSnapshot {
  return {
    time,
    processes,
    system: {
      busyTime: 0,
      totalTime: 0,
      totalMemory: 32 * 1024 * MB,
      freeMemory: 16 * 1024 * MB,
      ...system,
    },
  };
}

export function emptySample(time = 0): ResourceSample {
  return {
    time,
    groups: GROUP_ORDER.map((id) => ({ id, memory: 0, processes: 0 })),
    system: { usedMemory: 0, totalMemory: 1 },
  };
}
