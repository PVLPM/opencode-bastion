import { describe, expect, it } from "vitest";

import {
  attribute,
  type AttributionContext,
  HARNESS_NAMES,
} from "../../../../src/modules/resource-monitor/model/attribution";
import { processRow, rawSnapshot } from "../fixtures";

const SERVER = 100;
const ROOT = "C:\\app";

function context(overrides: Partial<AttributionContext> = {}): AttributionContext {
  return {
    serverPid: SERVER,
    installRoot: ROOT,
    caseInsensitive: true,
    mcp: [],
    endpoints: [],
    listeners: new Map(),
    ...overrides,
  };
}

const server = processRow({
  pid: SERVER,
  ppid: 90,
  name: "opencode-cli.exe",
  command: `${ROOT}\\resources\\opencode-cli.exe`,
});
const desktop = processRow({
  pid: 90,
  startTime: 1_699_999_999_000,
  name: "OpenCode.exe",
  command: `${ROOT}\\OpenCode.exe`,
});
const shell = processRow({
  pid: 50,
  startTime: 1_699_999_999_000,
  name: "cmd.exe",
  command: "C:\\Windows\\System32\\cmd.exe",
});

describe("attribute", () => {
  it("puts the server and the Desktop ancestry in opencode, never the shell above it", () => {
    const snapshot = rawSnapshot([
      server,
      processRow({ pid: 101, ppid: SERVER }),
      { ...desktop, ppid: 50 },
      shell,
    ]);
    const result = attribute(snapshot, context());
    expect(result.groups.get(server.key)).toBe("opencode");
    expect(result.groups.get(desktop.key)).toBe("opencode");
    expect(result.groups.has(shell.key)).toBe(false);
  });

  it("takes the Desktop app's own processes from the install root, not its neighbours", () => {
    const snapshot = rawSnapshot([
      server,
      { ...desktop, ppid: 50 },
      processRow({
        pid: 91,
        ppid: 90,
        startTime: 1_699_999_999_100,
        name: "OpenCode.exe",
        command: `${ROOT}\\OpenCode.exe`,
      }),
      shell,
    ]);
    const result = attribute(snapshot, context());
    expect(result.groups.get(`${91}:1699999999100`)).toBe("opencode");
    expect(result.groups.has(shell.key)).toBe(false);
  });

  it("includes a renderer under the app directory and measures nothing outside it", () => {
    const snapshot = rawSnapshot([
      server,
      { ...desktop, ppid: 50 },
      processRow({
        pid: 92,
        ppid: 90,
        startTime: 1_699_999_999_200,
        name: "OpenCode.exe",
        command: `${ROOT}\\OpenCode.exe`,
      }),
      processRow({
        pid: 95,
        ppid: 90,
        startTime: 1_699_999_999_300,
        name: "cmd.exe",
        command: "C:\\Windows\\System32\\cmd.exe",
      }),
    ]);
    const result = attribute(snapshot, context());
    expect(result.groups.get(`${92}:1699999999200`)).toBe("opencode");
    expect(result.groups.has(`${95}:1699999999300`)).toBe(false);
  });

  it("classifies in-tree harnesses and their children, and never a same-named outsider", () => {
    const snapshot = rawSnapshot([
      server,
      processRow({ pid: 200, ppid: SERVER, name: "claude.exe", command: "C:\\tools\\claude.exe" }),
      processRow({ pid: 201, ppid: 200 }),
      processRow({ pid: 300, ppid: 1, name: "claude.exe", command: "C:\\tools\\claude.exe" }),
    ]);
    const result = attribute(snapshot, context());
    expect(result.groups.get(`${200}:1700000000000`)).toBe("harness");
    expect(result.groups.get(`${201}:1700000000000`)).toBe("harness");
    expect(result.groups.has(`${300}:1700000000000`)).toBe(false);
    expect(HARNESS_NAMES).toContain("claude");
  });

  it("matches a configured local MCP server by its command line and takes its children", () => {
    const snapshot = rawSnapshot([
      server,
      processRow({
        pid: 210,
        ppid: SERVER,
        name: "uvx.exe",
        command: "C:\\tools\\uvx.exe hindsight serve",
      }),
      processRow({ pid: 211, ppid: 210, name: "postgres.exe" }),
      processRow({
        pid: 212,
        ppid: SERVER,
        name: "uvx.exe",
        command: "C:\\tools\\uvx.exe other serve",
      }),
    ]);
    const result = attribute(
      snapshot,
      context({ mcp: [{ name: "hindsight", command: ["uvx", "hindsight"] }] }),
    );
    expect(result.groups.get(`${210}:1700000000000`)).toBe("mcp");
    expect(result.groups.get(`${211}:1700000000000`)).toBe("mcp");
    expect(result.groups.get(`${212}:1700000000000`)).toBe("unattributed");
    expect(result.links).toContainEqual({ name: "hindsight", source: "mcp", state: "local" });
  });

  it("leaves an ambiguous MCP command line unattributed", () => {
    const snapshot = rawSnapshot([
      server,
      processRow({
        pid: 220,
        ppid: SERVER,
        name: "uvx.exe",
        command: "C:\\tools\\uvx.exe hindsight",
      }),
    ]);
    const result = attribute(
      snapshot,
      context({
        mcp: [
          { name: "one", command: ["uvx", "hindsight"] },
          { name: "two", command: ["uvx", "hindsight"] },
        ],
      }),
    );
    expect(result.groups.get(`${220}:1700000000000`)).toBe("unattributed");
    expect(result.links.every((link) => link.state === "unresolved")).toBe(true);
  });

  it("links a localhost endpoint to the listening process and its children as shared", () => {
    const snapshot = rawSnapshot([
      server,
      processRow({ pid: 400, ppid: 1, name: "hindsight.exe" }),
      processRow({ pid: 401, ppid: 400, name: "postgres.exe" }),
    ]);
    const result = attribute(
      snapshot,
      context({
        endpoints: [{ name: "hindsight", port: 9077 }],
        listeners: new Map([[9077, 400]]),
      }),
    );
    expect(result.groups.get(`${400}:1700000000000`)).toBe("shared");
    expect(result.groups.get(`${401}:1700000000000`)).toBe("shared");
    expect(result.links).toContainEqual({ name: "hindsight", source: "plugin", state: "local" });
  });

  it("reports a remote MCP server without numbers and an unresolved endpoint", () => {
    const result = attribute(
      rawSnapshot([server]),
      context({
        mcp: [{ name: "docs", url: "https://mcp.example.com/sse" }],
        endpoints: [{ name: "hindsight", port: 9077 }],
      }),
    );
    expect(result.links).toContainEqual({ name: "docs", source: "mcp", state: "remote" });
    expect(result.links).toContainEqual({
      name: "hindsight",
      source: "plugin",
      state: "unresolved",
    });
  });

  it("reads the executable from the image name, never a path split at whitespace", () => {
    const snapshot = rawSnapshot([
      server,
      processRow({
        pid: 230,
        ppid: SERVER,
        name: "claude.exe",
        command: "C:\\Program Files\\Claude\\claude.exe",
      }),
      processRow({
        pid: 231,
        ppid: SERVER,
        name: "uvx.exe",
        command: "C:\\Program Files\\uvx\\uvx.exe hindsight serve",
      }),
    ]);
    const result = attribute(
      snapshot,
      context({
        mcp: [{ name: "hindsight", command: ["C:\\Program Files\\uvx\\uvx.exe", "hindsight"] }],
      }),
    );
    expect(result.groups.get(`${230}:1700000000000`)).toBe("harness");
    expect(result.groups.get(`${231}:1700000000000`)).toBe("mcp");
  });

  it("classifies an in-tree JS harness by the script its interpreter runs", () => {
    const snapshot = rawSnapshot([
      server,
      processRow({
        pid: 240,
        ppid: SERVER,
        name: "node",
        command: "/usr/local/bin/node /opt/harness/claude --serve",
      }),
      processRow({
        pid: 241,
        ppid: SERVER,
        name: "bun",
        command: "/usr/local/bin/bun /opt/harness/codex.js",
      }),
      processRow({
        pid: 242,
        ppid: 1,
        name: "node",
        command: "/usr/local/bin/node /opt/harness/claude",
      }),
    ]);
    const result = attribute(snapshot, context({ caseInsensitive: false }));
    expect(result.groups.get(`${240}:1700000000000`)).toBe("harness");
    expect(result.groups.get(`${241}:1700000000000`)).toBe("harness");
    expect(result.groups.has(`${242}:1700000000000`)).toBe(false);
  });

  it("merges a localhost MCP server and its endpoint into one link", () => {
    const snapshot = rawSnapshot([
      server,
      processRow({ pid: 400, ppid: 1, name: "hindsight.exe" }),
    ]);
    const result = attribute(
      snapshot,
      context({
        mcp: [{ name: "localdocs", url: "http://127.0.0.1:9077/sse" }],
        endpoints: [{ name: "localdocs", port: 9077 }],
        listeners: new Map([[9077, 400]]),
      }),
    );
    expect(result.links.filter((link) => link.name === "localdocs")).toEqual([
      { name: "localdocs", source: "mcp", state: "local" },
    ]);
  });

  it("keeps one unresolved link for a localhost MCP server with no listener", () => {
    const result = attribute(
      rawSnapshot([server]),
      context({
        mcp: [{ name: "localdocs", url: "http://127.0.0.1:9077/sse" }],
        endpoints: [{ name: "localdocs", port: 9077 }],
      }),
    );
    expect(result.links.filter((link) => link.name === "localdocs")).toEqual([
      { name: "localdocs", source: "mcp", state: "unresolved" },
    ]);
  });

  it("gives every measured pid exactly one group", () => {
    const snapshot = rawSnapshot([
      server,
      processRow({ pid: 101, ppid: SERVER, name: "node.exe", command: "C:\\tools\\node.exe" }),
      processRow({ pid: 102, ppid: 101 }),
    ]);
    const result = attribute(snapshot, context());
    const keys = [...result.groups.keys()];
    expect(new Set(keys).size).toBe(keys.length);
    expect([...result.groups.values()]).toHaveLength(3);
  });
});
