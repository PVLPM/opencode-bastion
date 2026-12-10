/** The Linux userspace clock-tick constant (USER_HZ). */
export const USER_HZ = 100;

export interface ProcessStat {
  readonly pid: number;
  readonly name: string;
  readonly ppid: number;
  readonly cpuSeconds: number;
  readonly startTicks: number;
}

export function parseProcessStat(line: string): ProcessStat | undefined {
  const open = line.indexOf("(");
  const close = line.lastIndexOf(")");
  if (open <= 0 || close <= open) return undefined;
  const pid = Number(line.slice(0, open).trim());
  const name = line.slice(open + 1, close);
  const fields = line.slice(close + 2).split(" ");
  const ppid = Number(fields[1]);
  const user = Number(fields[11]);
  const system = Number(fields[12]);
  const start = Number(fields[19]);
  if (![pid, ppid, user, system, start].every(Number.isFinite)) return undefined;
  return { pid, name, ppid, cpuSeconds: (user + system) / USER_HZ, startTicks: start };
}

export interface SystemStat {
  readonly busySeconds: number;
  readonly totalSeconds: number;
  readonly bootTimeMs: number;
}

/** user nice system idle iowait irq softirq steal; guest and guest_nice are already in user/nice. */
const CPU_FIELDS = 8;

export function parseSystemStat(text: string): SystemStat | undefined {
  const lines = text.split("\n");
  const cpu = lines.find((line) => line.startsWith("cpu "));
  const btime = lines.find((line) => line.startsWith("btime "));
  if (cpu === undefined || btime === undefined) return undefined;
  const ticks = cpu.trim().split(/\s+/u).slice(1).map(Number);
  if (ticks.length < CPU_FIELDS || ticks.some((tick) => !Number.isFinite(tick))) return undefined;
  const counted = ticks.slice(0, CPU_FIELDS);
  const idle = (counted[3] ?? 0) + (counted[4] ?? 0); // idle + iowait
  const total = counted.reduce((sum, tick) => sum + tick, 0);
  return {
    busySeconds: (total - idle) / USER_HZ,
    totalSeconds: total / USER_HZ,
    bootTimeMs: Number(btime.slice(6)) * 1000,
  };
}

export function parseMeminfo(
  text: string,
): { readonly totalMemory: number; readonly freeMemory: number } | undefined {
  const total = /^MemTotal:\s+(\d+) kB$/mu.exec(text);
  const available = /^MemAvailable:\s+(\d+) kB$/mu.exec(text);
  if (total === null || available === null) return undefined;
  return { totalMemory: Number(total[1]) * 1024, freeMemory: Number(available[1]) * 1024 };
}
