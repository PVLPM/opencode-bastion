import { describe, expect, it } from "vitest";

import { parseLsof } from "../../../../src/modules/resource-monitor/collect/ports/darwin";
import { parseNetTcp } from "../../../../src/modules/resource-monitor/collect/ports/linux";
import { parseTcpTable } from "../../../../src/modules/resource-monitor/collect/ports/tcp-table";

describe("parseNetTcp", () => {
  it("keeps listening ports and their inode, ignoring established sockets", () => {
    const text = [
      "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
      "   0: 0100007F:2375 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 4242 1 0 100 0 0 10 0",
      "   1: 0100007F:1F90 0100007F:9999 01 00000000:00000000 00:00000000 00000000  1000        0 5151 1 0 100 0 0 10 0",
    ].join("\n");
    expect(parseNetTcp(text)).toEqual([{ port: 9077, inode: 4242 }]);
  });
});

describe("parseLsof", () => {
  it("reads pid and listening port pairs", () => {
    const text = "p400\nn*:9077\nn127.0.0.1:9078\np500\nn[::1]:9079\n";
    expect(parseLsof(text)).toEqual([
      { port: 9077, pid: 400 },
      { port: 9078, pid: 400 },
      { port: 9079, pid: 500 },
    ]);
  });
});

describe("parseTcpTable", () => {
  it("reads big-endian local ports and owner pids from the table", () => {
    const bytes = Buffer.alloc(4 + 24 * 2);
    bytes.writeUInt32LE(2, 0);
    bytes.writeUInt16BE(9077, 4 + 8);
    bytes.writeUInt32LE(400, 4 + 20);
    bytes.writeUInt16BE(9078, 4 + 24 + 8);
    bytes.writeUInt32LE(500, 4 + 24 + 20);
    expect(parseTcpTable(bytes)).toEqual([
      { port: 9077, pid: 400 },
      { port: 9078, pid: 500 },
    ]);
  });
});
