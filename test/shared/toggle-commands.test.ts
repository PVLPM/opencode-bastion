import { describe, expect, it, vi } from "vitest";

import type { Settings } from "../../src/shared/settings";
import { toggleCommands } from "../../src/shared/toggle-commands";

const titleCases: ReadonlyArray<readonly [Settings, readonly [string, string]]> = [
  [
    { agentFleet: true, resourceMonitor: true },
    ["Bastion: disable Agent Fleet", "Bastion: disable Resource Monitor"],
  ],
  [
    { agentFleet: true, resourceMonitor: false },
    ["Bastion: disable Agent Fleet", "Bastion: enable Resource Monitor"],
  ],
  [
    { agentFleet: false, resourceMonitor: true },
    ["Bastion: enable Agent Fleet", "Bastion: disable Resource Monitor"],
  ],
  [
    { agentFleet: false, resourceMonitor: false },
    ["Bastion: enable Agent Fleet", "Bastion: enable Resource Monitor"],
  ],
];

describe("toggleCommands", () => {
  it.each(titleCases)("titles the commands for %j", (settings, titles) => {
    expect(toggleCommands(settings, () => {}).map((command) => command.title)).toEqual(titles);
  });

  it("disabling Agent Fleet sets only that toggle", () => {
    const set = vi.fn<(patch: Partial<Settings>) => void>();
    const [fleet] = toggleCommands({ agentFleet: true, resourceMonitor: true }, set);

    expect(fleet?.title).toBe("Bastion: disable Agent Fleet");
    fleet?.run();

    expect(set).toHaveBeenCalledWith({ agentFleet: false });
  });
});
