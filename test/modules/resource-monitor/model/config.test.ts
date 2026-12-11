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
});
