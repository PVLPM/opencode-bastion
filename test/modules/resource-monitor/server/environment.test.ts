import { describe, expect, it } from "vitest";

import { attribute } from "../../../../src/modules/resource-monitor/model/attribution";
import type { ServerLink } from "../../../../src/modules/resource-monitor/model/types";
import {
  readEnvironment,
  type EnvironmentSource,
  type ServerIdentity,
} from "../../../../src/modules/resource-monitor/server/environment";
import { processRow, rawSnapshot } from "../fixtures";

const identity: ServerIdentity = { pid: 100, ppid: 50, client: undefined };

const empty: EnvironmentSource = {
  mcp: async () => ({ data: [] }),
  config: async () => ({ mcp: [], endpoints: [] }),
};

function sourceOf(overrides: Partial<EnvironmentSource> = {}): EnvironmentSource {
  return { ...empty, ...overrides };
}

describe("readEnvironment", () => {
  it("resolves a listener pid to its process key, not the pid", async () => {
    const environment = await readEnvironment(
      sourceOf({
        config: async () => ({ mcp: [], endpoints: [{ name: "hindsight", port: 9077 }] }),
      }),
      identity,
      [processRow({ pid: 400, ppid: 1, name: "hindsight.exe" })],
      () => new Map([[9077, 400]]),
    );
    expect(environment.listeners.get(9077)).toBe("400:1700000000000");
    expect(environment.listenerPids).toEqual([400]);
    const result = attribute(
      rawSnapshot([processRow({ pid: 400, ppid: 1, name: "hindsight.exe" })]),
      environment,
    );
    expect(result.groups.get("400:1700000000000")).toBe("shared");
    expect(result.links).toContainEqual({ name: "hindsight", source: "plugin", state: "local" });
  });

  it("leaves a listener unresolved when its pid has no row", async () => {
    const environment = await readEnvironment(
      sourceOf({
        config: async () => ({ mcp: [], endpoints: [{ name: "hindsight", port: 9077 }] }),
      }),
      identity,
      [],
      () => new Map([[9077, 400]]),
    );
    expect(environment.listeners.size).toBe(0);
    expect(environment.listenerPids).toEqual([]);
    const result = attribute(rawSnapshot([]), environment);
    expect(result.links).toContainEqual({
      name: "hindsight",
      source: "plugin",
      state: "unresolved",
    } satisfies ServerLink);
  });

  it("keeps a configured local MCP server and drops an inactive remote one", async () => {
    const environment = await readEnvironment(
      sourceOf({
        mcp: async () => ({ data: [{ name: "codegraph" }] }),
        config: async () => ({
          mcp: [
            { name: "codegraph", command: ["codegraph"] },
            { name: "docs", url: "https://mcp.example.com/sse" },
          ],
          endpoints: [],
        }),
      }),
      identity,
      [],
      () => new Map(),
    );
    expect(environment.mcp.map((target) => target.name)).toEqual(["codegraph"]);
  });

  it("takes the client pid only from the host's desktop signal", async () => {
    const desktop = await readEnvironment(
      empty,
      { pid: 100, ppid: 50, client: "desktop" },
      [],
      () => new Map(),
    );
    expect(desktop.clientPid).toBe(50);
    const cli = await readEnvironment(
      empty,
      { pid: 100, ppid: 50, client: undefined },
      [],
      () => new Map(),
    );
    expect(cli.clientPid).toBeUndefined();
  });
});
