import { describe, expect, it } from "vitest";

import { processRole } from "../../../../src/modules/resource-monitor/model/role";

describe("processRole", () => {
  it("reads the role of an Electron child from the flags in its own command line", () => {
    const cases: readonly (readonly [string | undefined, string | undefined])[] = [
      ['"C:\\app\\OpenCode.exe" --type=renderer --user-data-dir="C:\\data"', "Window"],
      ["C:/app/OpenCode.exe --type=gpu-process --gpu-preferences=...", "GPU"],
      [
        "--type=utility --utility-sub-type=network.mojom.NetworkService --lang=en-US",
        "Network service",
      ],
      ["--utility-sub-type=audio.mojom.AudioService --type=utility", "Audio service"],
      ["--type=utility --utility-sub-type=storage.mojom.StorageService", "Storage service"],
      ["--type=utility --utility-sub-type=data_decoder.mojom.DataDecoderService", "Utility"],
      ["--type=utility", "Utility"],
      ["--type=crashpad-handler --database=C:/data", "Crash reporter"],
      // A type no table names keeps the executable and pid: never a guessed role.
      ["--type=zygote", undefined],
      ["--typex=renderer", undefined],
      ["C:/app/opencode-cli.exe", undefined],
      [undefined, undefined],
    ];
    for (const [command, role] of cases) expect(processRole(command)).toBe(role);
  });
});
