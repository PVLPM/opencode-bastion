import { describe, expect, it } from "vitest";

import { trackedKeys } from "../../../../src/modules/resource-monitor/collect/tracked";
import { processRow } from "../fixtures";

const commandOf = (row: { readonly command?: string }): string | undefined => row.command;

describe("trackedKeys", () => {
  it("tracks the server tree, the Desktop ancestry and the app processes beside it", () => {
    const rows = [
      processRow({
        pid: 100,
        ppid: 90,
        name: "opencode-cli.exe",
        command: "C:\\app\\resources\\opencode-cli.exe",
      }),
      processRow({ pid: 101, ppid: 100 }),
      processRow({ pid: 90, ppid: 50, name: "OpenCode.exe", command: "C:\\app\\OpenCode.exe" }),
      processRow({ pid: 91, ppid: 90, name: "OpenCode.exe", command: "C:\\app\\OpenCode.exe" }),
      processRow({ pid: 50, ppid: 1, name: "explorer.exe", command: "C:\\Windows\\explorer.exe" }),
    ];
    const keys = trackedKeys(rows, 100, "C:\\app\\resources\\opencode-cli.exe", true, commandOf);
    expect([...keys].sort()).toEqual([
      "100:1700000000000",
      "101:1700000000000",
      "90:1700000000000",
      "91:1700000000000",
    ]);
  });

  it("admits no ancestor when the executable is not inside a Desktop install", () => {
    const rows = [
      processRow({
        pid: 100,
        ppid: 50,
        name: "opencode-cli.exe",
        command: "C:\\tools\\opencode-cli.exe",
      }),
      processRow({ pid: 50, ppid: 1, name: "cmd.exe", command: "C:\\Windows\\cmd.exe" }),
    ];
    const keys = trackedKeys(rows, 100, "C:\\tools\\opencode-cli.exe", true, commandOf);
    expect([...keys]).toEqual(["100:1700000000000"]);
  });
});
