import { describe, expect, it } from "vitest";

import { decodeCommandLine } from "../../../../src/modules/resource-monitor/collect/windows/command-line";

describe("decodeCommandLine", () => {
  it("resolves the UNICODE_STRING pointer against the caller buffer", () => {
    const base = 1000;
    const bytes = Buffer.alloc(80);
    const text = "node script.js";
    bytes.writeUInt16LE(text.length * 2, 0);
    bytes.writeBigUInt64LE(BigInt(base + 32), 8);
    bytes.write(text, 32, "utf16le");
    expect(decodeCommandLine(bytes, base)).toBe(text);
  });

  it("rejects an empty string and a pointer outside the buffer", () => {
    const bytes = Buffer.alloc(32);
    expect(decodeCommandLine(bytes, 0)).toBeUndefined();
    bytes.writeUInt16LE(10, 0);
    bytes.writeBigUInt64LE(5000n, 8);
    expect(decodeCommandLine(bytes, 0)).toBeUndefined();
  });
});
