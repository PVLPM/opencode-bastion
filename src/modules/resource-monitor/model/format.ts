import { GROUP_LABEL, type ResourceSample, type ServerLink } from "./types";

const SPARK = "▁▂▃▄▅▆▇█";
const UNITS = ["kB", "MB", "GB", "TB"];

export function formatCpu(pct: number | undefined): string {
  if (pct === undefined) return "—";
  if (pct > 0 && pct < 10) return `${(Math.round(pct * 10) / 10).toFixed(1)}%`;
  return `${Math.round(pct)}%`;
}

export function formatMemory(bytes: number): string {
  let value = bytes;
  let unit = "B";
  for (const next of UNITS) {
    if (value < 1024) break;
    value /= 1024;
    unit = next;
  }
  const digits = unit === "B" || value >= 10 ? 0 : 1;
  return `${value.toFixed(digits)} ${unit}`;
}

function gigabytes(bytes: number): string {
  return (bytes / 1024 ** 3).toFixed(1);
}

/** Absent when no group has two consecutive samples yet. */
export function totalCpu(sample: ResourceSample): number | undefined {
  let sum: number | undefined;
  for (const group of sample.groups) {
    if (group.cpuPct === undefined) continue;
    sum = (sum ?? 0) + group.cpuPct;
  }
  return sum;
}

export function totalMemory(sample: ResourceSample): number {
  let sum = 0;
  for (const group of sample.groups) sum += group.memory;
  return sum;
}

export function formatSystem(sample: ResourceSample): string {
  const cpu = sample.system.cpuPct === undefined ? "" : `${formatCpu(sample.system.cpuPct)} · `;
  const used = gigabytes(sample.system.usedMemory);
  const total = gigabytes(sample.system.totalMemory);
  return `System ${cpu}${used}/${total} GB`;
}

export function sparkline(values: readonly (number | undefined)[]): string {
  let text = "";
  for (const value of values) {
    if (value === undefined) {
      text += " ";
      continue;
    }
    const level = Math.min(
      SPARK.length - 1,
      Math.max(0, Math.round((value / 100) * (SPARK.length - 1))),
    );
    text += SPARK.charAt(level);
  }
  return text;
}

export function formatDetails(sample: ResourceSample, links: readonly ServerLink[]): string {
  const lines = [
    `CPU ${formatCpu(totalCpu(sample))} · RAM ${formatMemory(totalMemory(sample))}`,
    formatSystem(sample),
    "",
  ];
  for (const group of sample.groups) {
    // D8: a shared service belongs to the total too, and says so.
    const label =
      group.id === "shared" ? "Shared services (also used by other apps)" : GROUP_LABEL[group.id];
    const cpu = formatCpu(group.cpuPct).padStart(5);
    lines.push(`${label.padEnd(40)} ${cpu}  ${formatMemory(group.memory)}`);
  }
  if (links.length > 0) {
    const text = links.map((link) => `${link.name}: ${link.state}`).join(", ");
    lines.push("", `Linked: ${text}`);
  }
  return lines.join("\n");
}
