// Run the real collector for one history window and report its own cost.
// Usage: bun scripts/measure-collector.ts [seconds] [pid]
// `pid` is read as an extra tree root, so a live host (opencode-cli.exe) is
// covered while the measuring process stays the collector's own root.
import { cpus } from "node:os";

import { createCollector } from "../src/modules/resource-monitor/collect/index.ts";
import { SAMPLE_INTERVAL_MS } from "../src/modules/resource-monitor/model/lease.ts";

const seconds = Number(Bun.argv[2] ?? 60);
const rootArg = Bun.argv[3];
const extraRoots = rootArg === undefined ? [] : [Number(rootArg)];
if (!Number.isInteger(seconds) || seconds < 2) {
  throw new Error(`seconds must be an integer >= 2, got ${Bun.argv[2]}`);
}
if (extraRoots.some((pid) => !Number.isInteger(pid) || pid <= 0)) {
  throw new Error(`pid must be a positive integer, got ${rootArg}`);
}

const collector = createCollector();
const cores = cpus().length;
const me = process.pid;
const ticks: number[] = [];
let processes = 0;
let first: { cpuTime: number; memory: number; time: number } | undefined;
let last: { cpuTime: number; memory: number; time: number } | undefined;

for (let index = 1; index <= seconds; index += 1) {
  const at = performance.now();
  const snapshot = collector.snapshot(extraRoots);
  ticks.push(performance.now() - at);
  processes = Math.max(processes, snapshot.processes.length);
  const own = snapshot.processes.find((entry) => entry.pid === me);
  if (own === undefined) throw new Error("the collector did not see its own process");
  first ??= { cpuTime: own.cpuTime, memory: own.memory, time: snapshot.time };
  last = { cpuTime: own.cpuTime, memory: own.memory, time: snapshot.time };
  if (index < seconds) await Bun.sleep(SAMPLE_INTERVAL_MS);
}

if (first === undefined || last === undefined) throw new Error("no samples");
const elapsed = (last.time - first.time) / 1000;
const cpuSeconds = last.cpuTime - first.cpuTime;
const machinePct = (cpuSeconds / elapsed / cores) * 100;
const corePct = (cpuSeconds / elapsed) * 100;
const median = [...ticks].sort((left, right) => left - right)[Math.floor(ticks.length / 2)] ?? 0;
const root = rootArg === undefined ? "own process" : `${rootArg} + own process`;

console.log(`platform     ${process.platform} (${cores} cores, Bun ${Bun.version})`);
console.log(`roots        ${root}`);
console.log(`samples      ${ticks.length} at ${SAMPLE_INTERVAL_MS} ms, ${elapsed.toFixed(1)} s`);
console.log(`processes    max ${processes} seen`);
console.log(`tick         median ${median.toFixed(2)} ms`);
console.log(
  `own CPU      ${machinePct.toFixed(3)} % of the machine (${corePct.toFixed(2)} % of one core)`,
);
console.log(`own private  ${(last.memory / 1024 ** 2).toFixed(1)} MB`);
if (!(machinePct >= 0 && machinePct < 100)) throw new Error("implausible CPU share");
if (!(last.memory > 1024 * 1024)) throw new Error("implausible private memory");
