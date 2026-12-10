/** `struct proc_bsdinfo` offsets on 64-bit macOS. */
const PBI_PPID = 16;
const PBI_COMM = 48;
const PBI_NAME = 64;
const PBI_COMM_LENGTH = 16;
const PBI_NAME_LENGTH = 32;
const PBI_START_TVSEC = 120;

/** `struct rusage_info_v4` offsets. */
const RI_USER_TIME = 16;
const RI_SYSTEM_TIME = 24;
const RI_PHYS_FOOTPRINT = 72;

const NANOSECONDS_PER_SECOND = 1_000_000_000;

function cString(buffer: Buffer, offset: number, length: number): string {
  const raw = buffer.toString("utf8", offset, offset + length);
  const end = raw.indexOf("\0");
  return end === -1 ? raw : raw.slice(0, end);
}

export interface TaskInfo {
  readonly name: string;
  readonly ppid: number;
  readonly startTime: number;
}

export function decodeTaskInfo(buffer: Buffer): TaskInfo {
  return {
    name: cString(buffer, PBI_NAME, PBI_NAME_LENGTH) || cString(buffer, PBI_COMM, PBI_COMM_LENGTH),
    ppid: buffer.readUInt32LE(PBI_PPID),
    startTime: Number(buffer.readBigUInt64LE(PBI_START_TVSEC)) * 1000,
  };
}

export interface Rusage {
  readonly cpuSeconds: number;
  readonly memory: number;
}

export function decodeRusage(buffer: Buffer): Rusage {
  const user = buffer.readBigUInt64LE(RI_USER_TIME);
  const system = buffer.readBigUInt64LE(RI_SYSTEM_TIME);
  return {
    cpuSeconds: Number(user + system) / NANOSECONDS_PER_SECOND,
    memory: Number(buffer.readBigUInt64LE(RI_PHYS_FOOTPRINT)),
  };
}
