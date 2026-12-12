import { describe, expect, it } from "vitest";

import { parseSpi } from "../../../../src/modules/resource-monitor/collect/windows/spi";

const ENTRY = 0x100;

interface Entry {
  readonly next: number;
  readonly createTime: bigint;
  readonly userTime: bigint;
  readonly kernelTime: bigint;
  readonly nameOffset: number;
  readonly pid: number;
  readonly ppid: number;
  readonly privateBytes: number;
}

function writeEntry(buffer: Buffer, offset: number, values: Entry): void {
  buffer.writeUInt32LE(values.next, offset);
  buffer.writeBigInt64LE(BigInt(values.privateBytes), offset + 0x08);
  buffer.writeBigUInt64LE(values.createTime, offset + 0x20);
  buffer.writeBigUInt64LE(values.userTime, offset + 0x28);
  buffer.writeBigUInt64LE(values.kernelTime, offset + 0x30);
  buffer.writeUInt16LE("opencode-cli.exe".length * 2, offset + 0x38);
  buffer.writeBigUInt64LE(BigInt(values.nameOffset), offset + 0x40);
  buffer.writeBigUInt64LE(BigInt(values.pid), offset + 0x50);
  buffer.writeBigUInt64LE(BigInt(values.ppid), offset + 0x58);
}

describe("parseSpi", () => {
  it("resolves an absolute ImageName pointer against the buffer base", () => {
    const buffer = Buffer.alloc(ENTRY * 2);
    const nameOffset = ENTRY + 0x80;
    writeEntry(buffer, 0, {
      next: ENTRY,
      createTime: 133_000_000_000_000_000n, // FILETIME, 100 ns since 1601
      userTime: 10_000_000n,
      kernelTime: 5_000_000n,
      nameOffset,
      pid: 4242,
      ppid: 4241,
      privateBytes: 35 * 1024 * 1024,
    });
    buffer.write("opencode-cli.exe", nameOffset, "utf16le");
    writeEntry(buffer, ENTRY, {
      next: 0,
      createTime: 0n,
      userTime: 0n,
      kernelTime: 0n,
      nameOffset: 0,
      pid: 0,
      ppid: 0,
      privateBytes: 0,
    });

    const rows = parseSpi(buffer, 0, Date.now());
    const expectedStart = Number(133_000_000_000_000_000n / 10_000n - 11_644_473_600_000n);
    expect(rows).toEqual([
      {
        key: `4242:${expectedStart}`,
        pid: 4242,
        ppid: 4241,
        name: "opencode-cli.exe",
        cpuTime: 1.5,
        memory: 35 * 1024 * 1024,
        startTime: expectedStart,
      },
    ]);
  });
});
