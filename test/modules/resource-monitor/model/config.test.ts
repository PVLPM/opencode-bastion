import { describe, expect, it } from "vitest";

import { parseConfig } from "../../../../src/modules/resource-monitor/model/config";

describe("parseConfig", () => {
  it("reads local and remote MCP servers and localhost URLs from plugin options", () => {
    const config = [
      {
        type: "document",
        info: {
          mcp: {
            servers: {
              hindsight: { type: "local", command: ["uvx", "hindsight", "serve"] },
              docs: { type: "remote", url: "https://mcp.example.com/sse" },
              localdocs: { type: "remote", url: "http://127.0.0.1:9077/sse" },
            },
          },
          plugins: [
            { package: "opencode-bastion", options: { url: "http://localhost:9078/" } },
            "opencode-other",
          ],
        },
      },
    ];
    expect(parseConfig(config)).toEqual({
      mcp: [
        { name: "docs", url: "https://mcp.example.com/sse" },
        { name: "hindsight", command: ["uvx", "hindsight", "serve"] },
        { name: "localdocs", url: "http://127.0.0.1:9077/sse" },
      ],
      endpoints: [
        { name: "localdocs", port: 9077 },
        { name: "opencode-bastion", port: 9078 },
      ],
      plugins: ["opencode-bastion", "opencode-other"],
    });
  });

  it("ignores malformed documents", () => {
    expect(parseConfig(null)).toEqual({ mcp: [], endpoints: [], plugins: [] });
    expect(parseConfig([{ type: "document" }])).toEqual({ mcp: [], endpoints: [], plugins: [] });
  });

  it("keeps the later document's server of the same name", () => {
    const config = [
      {
        type: "document",
        info: { mcp: { servers: { docs: { type: "remote", url: "https://one.example.com" } } } },
      },
      {
        type: "document",
        info: { mcp: { servers: { docs: { type: "remote", url: "https://two.example.com" } } } },
      },
    ];
    expect(parseConfig(config).mcp).toEqual([{ name: "docs", url: "https://two.example.com" }]);
  });

  it("collects plugin names from both record and string entries, once each", () => {
    const config = [
      {
        type: "document",
        info: { plugins: ["b", { package: "a", options: {} }, "b"] },
      },
    ];
    expect(parseConfig(config).plugins).toEqual(["a", "b"]);
  });

  it.each([
    ["/home/alice/dev/my-plugin", "my-plugin"],
    ["C:\\Users\\alice\\config\\opencode\\plugin\\coding-agents", "coding-agents"],
    ["file:///home/alice/dev/my-plugin", "my-plugin"],
    ["https://oauth2:ghp_secret@gitlab.com/o/p.git", "p"],
    ["https://github.com/foo/bar-baz.git", "bar-baz"],
    ["@scope/run-meter@2.1.0", "@scope/run-meter"],
    ["left-pad@1.3.0", "left-pad"],
  ])("shortens the plugin entry %s to %s", (name, short) => {
    const config = [{ type: "document", info: { plugins: [name] } }];
    expect(parseConfig(config).plugins).toEqual([short]);
  });

  it("names a localhost endpoint after the shortened plugin name", () => {
    const config = [
      {
        type: "document",
        info: {
          plugins: [
            {
              package: "file:///home/alice/dev/my-plugin",
              options: { url: "http://localhost:8888" },
            },
          ],
        },
      },
    ];
    expect(parseConfig(config).endpoints).toEqual([{ name: "my-plugin", port: 8888 }]);
  });
});
