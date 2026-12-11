import type { ProcessRow } from "../../model/types";

/** SYSTEM_PROCESS_INFORMATION offsets on x64, measured on Windows 11 26300. */
const NEXT = 0x00;
const PRIVATE = 0x08; // WorkingSetPrivateSize, bytes on this build
const CREATE = 0x20; // CreateTime, FILETIME
const USER = 0x28;
const KERNEL = 0x30;
const NAME_LENGTH = 0x38;
const NAME_BUFFER = 0x40;
const PID = 0x50;
const PPID = 0x58;

const HUNDRED_NS_PER_SECOND = 10_000_000;
const FILETIME_EPOCH_OFFSET_MS = 11_644_473_600_000;

function decodeImageName(bytes: Uint8Array, base: number, pointer: number, length: number): string {
  const start = pointer - base;
  if (length === 0 || start < 0 || start + length > bytes.byteLength) return "";
  return Buffer.from(bytes.buffer, bytes.byteOffset + start, length)
    .toString("utf16le")
    .replace(/\0+$/u, "");
}

/** Decodes the SPI buffer. `base` is `ptr(buffer)`; pointers inside the buffer are absolute. */
export function parseSpi(bytes: Uint8Array, base: number, now: number): readonly ProcessRow[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rows: ProcessRow[] = [];
  let offset = 0;
  for (;;) {
    if (offset + PPID + 8 > view.byteLength) break;
    const next = view.getUint32(offset + NEXT, true);
    const pid = Number(view.getBigUint64(offset + PID, true));
    if (pid > 0) {
      const nameLength = view.getUint16(offset + NAME_LENGTH, true);
      const namePointer = Number(view.getBigUint64(offset + NAME_BUFFER, true));
      const createTime = view.getBigUint64(offset + CREATE, true);
      const cpuTime =
        (Number(view.getBigUint64(offset + USER, true)) +
          Number(view.getBigUint64(offset + KERNEL, true))) /
        HUNDRED_NS_PER_SECOND;
      const startTime = Math.min(Number(createTime / 10_000n) - FILETIME_EPOCH_OFFSET_MS, now);
      rows.push({
        key: `${pid}:${startTime}`,
        pid,
        ppid: Number(view.getBigUint64(offset + PPID, true)),
        name: decodeImageName(bytes, base, namePointer, nameLength) || `<pid ${pid}>`,
        cpuTime,
        memory: Math.max(0, Number(view.getBigInt64(offset + PRIVATE, true))),
        startTime,
      });
    }
    if (next === 0) break;
    offset += next;
  }
  return rows;
}
