import { describe, expect, it } from "vitest";

import {
  installRootOf,
  isUnder,
} from "../../../../src/modules/resource-monitor/model/install-root";

describe("installRootOf", () => {
  it.each([
    [
      "C:\\Users\\u\\AppData\\Local\\Programs\\opencode\\resources\\opencode-cli.exe",
      "C:\\Users\\u\\AppData\\Local\\Programs\\opencode",
    ],
    ["/Applications/OpenCode.app/Contents/Resources/opencode-cli", "/Applications/OpenCode.app"],
    ["/usr/local/bin/opencode", "/usr/local/bin"],
    ["C:\\Users\\u\\.bun\\bin\\opencode.exe", "C:\\Users\\u\\.bun\\bin"],
  ])("roots %s", (execPath, expected) => {
    expect(installRootOf(execPath)).toBe(expected);
  });
});

describe("isUnder", () => {
  it("compares case-insensitively on Windows and exactly elsewhere", () => {
    expect(isUnder("C:\\APP\\OpenCode.exe", "c:\\app", true)).toBe(true);
    expect(isUnder("/opt/App/OpenCode", "/opt/app", false)).toBe(false);
    expect(isUnder("/opt/app2/OpenCode", "/opt/app", false)).toBe(false);
  });
});
