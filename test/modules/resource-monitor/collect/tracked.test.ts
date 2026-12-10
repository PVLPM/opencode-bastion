import { describe, expect, it } from "vitest";

import { clientPidOf, trackedKeys } from "../../../../src/modules/resource-monitor/collect/tracked";
import { processRow } from "../fixtures";

describe("clientPidOf", () => {
  it("reads the host's client signal, never a shell by name", () => {
    expect(clientPidOf({ OPENCODE_CLIENT: "desktop" }, 45160)).toBe(45160);
    expect(clientPidOf({ OPENCODE_CLIENT: "cli" }, 1)).toBeUndefined();
    expect(clientPidOf({}, 1)).toBeUndefined();
  });
});

describe("trackedKeys", () => {
  it("tracks the server tree and the client's subtree, never the process above the client", () => {
    const rows = [
      processRow({
        pid: 100,
        ppid: 90,
        name: "opencode-cli.exe",
        command: "C:\\tools\\opencode-cli.exe",
      }),
      processRow({ pid: 101, ppid: 100 }),
      processRow({ pid: 90, ppid: 50, name: "OpenCode.exe", command: "C:\\app\\OpenCode.exe" }),
      processRow({ pid: 91, ppid: 90, name: "OpenCode.exe", command: "C:\\app\\OpenCode.exe" }),
      processRow({ pid: 50, ppid: 1, name: "explorer.exe", command: "C:\\Windows\\explorer.exe" }),
    ];
    const keys = trackedKeys(rows, 100, 90);
    expect([...keys].sort()).toEqual([
      "100:1700000000000",
      "101:1700000000000",
      "90:1700000000000",
      "91:1700000000000",
    ]);
  });

  it("tracks no parent when the host reports no client", () => {
    const rows = [
      processRow({
        pid: 100,
        ppid: 50,
        name: "opencode-cli",
        command: "/usr/local/bin/opencode-cli",
      }),
      processRow({ pid: 50, ppid: 1, name: "bash", command: "/usr/bin/bash" }),
    ];
    const keys = trackedKeys(rows, 100, undefined);
    expect([...keys]).toEqual(["100:1700000000000"]);
  });

  it("refuses a shell parent even when the host names it as the client", () => {
    const rows = [
      processRow({ pid: 100, ppid: 50, name: "opencode-cli.exe" }),
      processRow({ pid: 50, ppid: 1, name: "cmd.exe", command: "C:\\Windows\\cmd.exe" }),
    ];
    const keys = trackedKeys(rows, 100, 50);
    expect([...keys]).toEqual(["100:1700000000000"]);
  });

  it("tracks a caller-supplied service root and its children", () => {
    const rows = [
      processRow({ pid: 100, ppid: 1, name: "opencode-cli" }),
      processRow({ pid: 400, ppid: 1, name: "hindsight" }),
      processRow({ pid: 401, ppid: 400, name: "postgres" }),
    ];
    const keys = trackedKeys(rows, 100, undefined, [400]);
    expect([...keys].sort()).toEqual([
      "100:1700000000000",
      "400:1700000000000",
      "401:1700000000000",
    ]);
  });
});
