import { describe, expect, it } from "vitest";

import {
  attribute,
  type AttributionContext,
  HARNESS_NAMES,
} from "../../../../src/modules/resource-monitor/model/attribution";
import { processRow, rawSnapshot } from "../fixtures";

const SERVER = 100;
const CLIENT = 90;

function context(overrides: Partial<AttributionContext> = {}): AttributionContext {
  return {
    serverPid: SERVER,
    clientPid: CLIENT,
    mcp: [],
    endpoints: [],
    listeners: new Map(),
    plugins: [],
    ...overrides,
  };
}

const server = processRow({
  pid: SERVER,
  ppid: CLIENT,
  name: "opencode-cli.exe",
  command: "C:\\tools\\opencode-cli.exe",
});
const client = processRow({
  pid: CLIENT,
  ppid: 50,
  startTime: 1_699_999_999_000,
  name: "OpenCode.exe",
  command: "C:\\Program Files\\OpenCode\\OpenCode.exe",
});
const shell = processRow({
  pid: 50,
  startTime: 1_699_999_999_000,
  name: "explorer.exe",
  command: "C:\\Windows\\explorer.exe",
});

describe("attribute", () => {
  it("puts the server and its client parent's subtree in opencode, never the process above it", () => {
    const snapshot = rawSnapshot([server, processRow({ pid: 101, ppid: SERVER }), client, shell]);
    const result = attribute(snapshot, context());
    expect(result.groups.get(server.key)).toBe("opencode");
    expect(result.groups.get(`${101}:1700000000000`)).toBe("opencode");
    expect(result.groups.get(client.key)).toBe("opencode");
    expect(result.groups.has(shell.key)).toBe(false);
  });

  it("takes every process under the client, including renderers and helpers", () => {
    const snapshot = rawSnapshot([
      server,
      client,
      processRow({
        pid: 92,
        ppid: CLIENT,
        startTime: 1_699_999_999_200,
        name: "OpenCode.exe",
        command: "C:\\Program Files\\OpenCode\\OpenCode.exe",
      }),
      processRow({
        pid: 95,
        ppid: CLIENT,
        startTime: 1_699_999_999_300,
        name: "cmd.exe",
        command: "C:\\Windows\\System32\\cmd.exe",
      }),
      shell,
    ]);
    const result = attribute(snapshot, context());
    expect(result.groups.get(`${92}:1699999999200`)).toBe("opencode");
    expect(result.groups.get(`${95}:1699999999300`)).toBe("opencode");
    expect(result.groups.has(shell.key)).toBe(false);
  });

  it("includes no parent when the host reports no client", () => {
    const snapshot = rawSnapshot([server, client, shell]);
    const result = attribute(snapshot, context({ clientPid: undefined }));
    expect(result.groups.get(server.key)).toBe("opencode");
    expect(result.groups.has(client.key)).toBe(false);
    expect(result.groups.has(shell.key)).toBe(false);
  });

  it("finds a reopened Desktop by name, and keeps to the first when a second one starts", () => {
    const orphan = processRow({ pid: SERVER, ppid: 1, name: "opencode" });
    const app = processRow({ pid: 300, ppid: 1, name: "opencode-desktop.exe" });
    const helper = processRow({ pid: 301, ppid: 300, name: "opencode-browser-engine.exe" });
    const second = processRow({
      pid: 310,
      ppid: 1,
      startTime: 1_700_000_009_000,
      name: "opencode-desktop.exe",
    });
    const result = attribute(rawSnapshot([second, orphan, app, helper]), context());
    expect(result.desktop).toBe(app.key);
    expect(result.groups.get(app.key)).toBe("opencode");
    expect(result.groups.get(helper.key)).toBe("opencode");
    expect(result.groups.has(second.key)).toBe(false);
  });

  it("refuses a shell parent even when the host names it as the client", () => {
    const bash = processRow({
      pid: 50,
      ppid: 1,
      name: "bash",
      command: "/usr/bin/bash",
    });
    const innerServer = processRow({
      pid: SERVER,
      ppid: 50,
      name: "opencode-cli",
      command: "/usr/local/bin/opencode-cli",
    });
    const result = attribute(rawSnapshot([innerServer, bash]), context({ clientPid: 50 }));
    expect(result.groups.get(innerServer.key)).toBe("opencode");
    expect(result.groups.has(bash.key)).toBe(false);
  });

  it("keeps the server tree's own classification inside the client subtree", () => {
    const snapshot = rawSnapshot([
      server,
      client,
      processRow({
        pid: 200,
        ppid: SERVER,
        name: "claude.exe",
        command: "C:\\tools\\claude.exe",
      }),
      processRow({
        pid: 92,
        ppid: CLIENT,
        startTime: 1_699_999_999_200,
        name: "OpenCode.exe",
        command: "C:\\Program Files\\OpenCode\\OpenCode.exe",
      }),
    ]);
    const result = attribute(snapshot, context());
    expect(result.groups.get(`${200}:1700000000000`)).toBe("harness");
    expect(result.groups.get(`${92}:1699999999200`)).toBe("opencode");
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
    expect(result.groups.get(`${212}:1700000000000`)).toBe("opencode");
    expect(result.names.get(`${210}:1700000000000`)).toBe("hindsight");
    expect(result.names.get(`${211}:1700000000000`)).toBeUndefined();
  });

  it("matches an npx MCP launcher by its argv tail and gives its children the group", () => {
    const snapshot = rawSnapshot([
      server,
      processRow({
        pid: 260,
        ppid: SERVER,
        name: "npx",
        command: "/usr/local/bin/npx @playwright/mcp",
      }),
      processRow({
        pid: 261,
        ppid: 260,
        name: "node",
        command: "/usr/local/bin/node /opt/playwright/mcp/index.js",
      }),
    ]);
    const result = attribute(
      snapshot,
      context({ mcp: [{ name: "playwright", command: ["npx", "@playwright/mcp"] }] }),
    );
    expect(result.groups.get(`${260}:1700000000000`)).toBe("mcp");
    expect(result.groups.get(`${261}:1700000000000`)).toBe("mcp");
    expect(result.names.get(`${260}:1700000000000`)).toBe("playwright");
  });

  it("never matches an MCP argv tail below the server's direct children", () => {
    const snapshot = rawSnapshot([
      server,
      processRow({ pid: 270, ppid: SERVER, name: "claude", command: "/opt/harness/claude" }),
      processRow({
        pid: 271,
        ppid: 270,
        name: "npx",
        command: "/usr/local/bin/npx @playwright/mcp",
      }),
    ]);
    const result = attribute(
      snapshot,
      context({ mcp: [{ name: "playwright", command: ["npx", "@playwright/mcp"] }] }),
    );
    expect(result.groups.get(`${271}:1700000000000`)).toBe("harness");
    expect(result.names.get(`${271}:1700000000000`)).toBeUndefined();
  });

  it("classifies an agent CLI run from a known npm package directory", () => {
    const snapshot = rawSnapshot([
      server,
      processRow({
        pid: 280,
        ppid: SERVER,
        name: "node",
        command: "/usr/local/bin/node /opt/app/node_modules/@anthropic-ai/claude-agent-sdk/cli.js",
      }),
      processRow({
        pid: 281,
        ppid: SERVER,
        name: "node.exe",
        command:
          '"C:\\Program Files\\nodejs\\node.exe" "C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js"',
      }),
      processRow({
        pid: 282,
        ppid: SERVER,
        name: "node",
        command: "/usr/local/bin/node /opt/app/node_modules/@openai/codex/bin/run.js",
      }),
      processRow({
        pid: 283,
        ppid: SERVER,
        name: "node",
        command: "/usr/local/bin/node /opt/app/index.js",
      }),
    ]);
    const result = attribute(snapshot, context());
    expect(result.groups.get(`${280}:1700000000000`)).toBe("harness");
    expect(result.groups.get(`${281}:1700000000000`)).toBe("harness");
    expect(result.groups.get(`${282}:1700000000000`)).toBe("harness");
    expect(result.groups.get(`${283}:1700000000000`)).toBe("opencode");
  });

  it.each([
    {
      name: "a one-token tail never matches a longer token",
      commandRow: "C:/Users/User/.local/bin/uvx.EXE mcp-for-blender",
      targets: [
        { name: "blender", command: ["uvx.EXE", "mcp-for-blender"] },
        { name: "browse", command: ["browse.exe", "mcp"] },
      ],
      expected: "blender",
    },
    {
      name: "the browse launcher matches its own mcp tail",
      commandRow: "C:/Users/User/.local/bin/browse.exe mcp",
      targets: [
        { name: "blender", command: ["uvx.EXE", "mcp-for-blender"] },
        { name: "browse", command: ["browse.exe", "mcp"] },
      ],
      expected: "browse",
    },
    {
      name: "a quoted launcher path keeps its spaces",
      commandRow: '"C:/Program Files/uvx/uvx.exe" hindsight serve',
      targets: [{ name: "hindsight", command: ["C:/Program Files/uvx/uvx.exe", "hindsight"] }],
      expected: "hindsight",
    },
    {
      name: "a longer configured command wins when several tails match",
      commandRow: "/usr/local/bin/npx mcp server",
      targets: [
        { name: "short", command: ["npx", "mcp"] },
        { name: "long", command: ["npx", "mcp", "server"] },
      ],
      expected: "long",
    },
  ])("matches whole argv tokens: $name", ({ commandRow, targets, expected }) => {
    const snapshot = rawSnapshot([
      server,
      processRow({ pid: 290, ppid: SERVER, name: "launcher.exe", command: commandRow }),
    ]);
    const result = attribute(snapshot, context({ mcp: targets }));
    expect(result.groups.get(`${290}:1700000000000`)).toBe("mcp");
    expect(result.names.get(`${290}:1700000000000`)).toBe(expected);
  });

  it.each([
    {
      name: "the uvx blender launcher is not browse's mcp tail",
      commandRow: "C:/Users/User/.local/bin/uvx.EXE mcp-for-blender",
      targets: [
        { name: "blender", command: ["C:/Users/User/.local/bin/uvx.EXE", "mcp-for-blender"] },
        { name: "browse", command: ["C:/Users/User/.local/bin/browse.exe", "mcp"] },
      ],
      expected: "blender",
    },
    {
      name: "the codegraph cmd wrapper keeps its own name",
      commandRow:
        'C:/WINDOWS/system32/cmd.exe /d /e:on /v:off /s /c ""C:/Users/User/AppData/Roaming/npm/codegraph.CMD" "serve" "--mcp""',
      targets: [
        { name: "codegraph", command: ["codegraph", "serve", "--mcp"] },
        { name: "browse", command: ["C:/Users/User/.local/bin/browse.exe", "mcp"] },
      ],
      expected: "codegraph",
    },
    {
      name: "the shadcn cmd wrapper keeps its own name",
      commandRow:
        'C:/WINDOWS/system32/cmd.exe /d /e:on /v:off /s /c ""C:/Program Files/nodejs/npx.CMD" "shadcn@latest" "mcp""',
      targets: [
        { name: "shadcn", command: ["npx", "shadcn@latest", "mcp"] },
        { name: "browse", command: ["C:/Users/User/.local/bin/browse.exe", "mcp"] },
      ],
      expected: "shadcn",
    },
    {
      name: "the playwright npx launcher keeps its own name across a quoted path",
      commandRow:
        '"C:/Program Files/nodejs/node.exe" "C:/Program Files/nodejs/node_modules/npm/bin/npx-cli.js" "-y" "@playwright/mcp@latest" "--config" "C:/Users/User/dyad-apps/HGS Hesapla/playwright-mcp.config.json"',
      targets: [
        {
          name: "playwright",
          command: [
            "npx",
            "-y",
            "@playwright/mcp@latest",
            "--config",
            "C:/Users/User/dyad-apps/HGS Hesapla/playwright-mcp.config.json",
          ],
        },
        { name: "browse", command: ["C:/Users/User/.local/bin/browse.exe", "mcp"] },
      ],
      expected: "playwright",
    },
    {
      name: "the one real browse launcher is browse",
      commandRow: "C:/Users/User/.local/bin/browse.exe mcp",
      targets: [
        { name: "codegraph", command: ["codegraph", "serve", "--mcp"] },
        { name: "shadcn", command: ["npx", "shadcn@latest", "mcp"] },
        { name: "browse", command: ["C:/Users/User/.local/bin/browse.exe", "mcp"] },
      ],
      expected: "browse",
    },
  ])("matches this machine's local MCP roots: $name", ({ commandRow, targets, expected }) => {
    const snapshot = rawSnapshot([
      server,
      processRow({ pid: 294, ppid: SERVER, command: commandRow }),
    ]);
    const result = attribute(snapshot, context({ mcp: targets }));
    expect(result.groups.get(`${294}:1700000000000`)).toBe("mcp");
    expect(result.names.get(`${294}:1700000000000`)).toBe(expected);
  });

  it.each([
    {
      name: "an upper-case claude.EXE with an mcp config path",
      image: "claude.EXE",
      commandRow:
        'C:/Users/User/AppData/Local/Programs/claude/claude.EXE --output-format stream-json --input-format stream-json --mcp-config "C:/Users/User/.claude/mcp.json"',
    },
    {
      name: "a bare claude image name",
      image: "claude",
      commandRow: "claude --output-format stream-json --permission-mode acceptEdits",
    },
  ])("classifies a Claude Code harness by its image name: $name", ({ image, commandRow }) => {
    const snapshot = rawSnapshot([
      server,
      processRow({ pid: 295, ppid: SERVER, name: image, command: commandRow }),
    ]);
    const result = attribute(
      snapshot,
      context({
        mcp: [{ name: "browse", command: ["C:/Users/User/.local/bin/browse.exe", "mcp"] }],
      }),
    );
    expect(result.groups.get(`${295}:1700000000000`)).toBe("harness");
    expect(result.names.get(`${295}:1700000000000`)).toBe("claude");
  });

  it("does not match a one-token tail inside a longer token", () => {
    const snapshot = rawSnapshot([
      server,
      processRow({
        pid: 291,
        ppid: SERVER,
        name: "npx.exe",
        command: "C:/tools/npx.exe mcp-for-blender",
      }),
    ]);
    const result = attribute(
      snapshot,
      context({ mcp: [{ name: "browse", command: ["browse.exe", "mcp"] }] }),
    );
    expect(result.groups.get(`${291}:1700000000000`)).toBe("opencode");
    expect(result.names.get(`${291}:1700000000000`)).toBeUndefined();
  });

  it("names the ACP agent harness vibe, not vibe-acp", () => {
    const snapshot = rawSnapshot([
      server,
      processRow({
        pid: 292,
        ppid: SERVER,
        name: "vibe-acp.exe",
        command: "C:/tools/vibe-acp.exe",
      }),
    ]);
    const result = attribute(snapshot, context());
    expect(HARNESS_NAMES).toContain("vibe-acp");
    expect(result.groups.get(`${292}:1700000000000`)).toBe("harness");
    expect(result.names.get(`${292}:1700000000000`)).toBe("vibe");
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
    expect(result.groups.get(`${220}:1700000000000`)).toBe("opencode");
    // Two targets match the same command, so the process is not named by either.
    expect(result.names.get(`${220}:1700000000000`)).toBeUndefined();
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
        listeners: new Map([[9077, "400:1700000000000"]]),
      }),
    );
    expect(result.groups.get(`${400}:1700000000000`)).toBe("shared");
    expect(result.groups.get(`${401}:1700000000000`)).toBe("shared");
    expect(result.names.get(`${400}:1700000000000`)).toBe("hindsight");
  });

  it("does not attribute a reused pid to an endpoint", () => {
    const snapshot = rawSnapshot([
      server,
      processRow({ pid: 400, ppid: 1, startTime: 1_800_000_000_000, name: "other.exe" }),
    ]);
    const result = attribute(
      snapshot,
      context({
        endpoints: [{ name: "hindsight", port: 9077 }],
        listeners: new Map([[9077, "400:1700000000000"]]),
      }),
    );
    expect(result.groups.get("400:1800000000000")).toBeUndefined();
    expect(result.names.get("400:1800000000000")).toBeUndefined();
  });

  it("reports a remote MCP server without numbers and an unresolved endpoint", () => {
    const result = attribute(
      rawSnapshot([server]),
      context({
        mcp: [{ name: "docs", url: "https://mcp.example.com/sse" }],
        endpoints: [{ name: "hindsight", port: 9077 }],
      }),
    );
    expect(result.remote).toEqual(["docs"]);
    // A configured local endpoint without a listener has no row to name.
    expect(result.names.size).toBe(0);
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
    const result = attribute(snapshot, context());
    expect(result.groups.get(`${240}:1700000000000`)).toBe("harness");
    expect(result.groups.get(`${241}:1700000000000`)).toBe("harness");
    expect(result.groups.has(`${242}:1700000000000`)).toBe(false);
  });

  it("unquotes the script in a Windows interpreter command line", () => {
    const snapshot = rawSnapshot([
      server,
      processRow({
        pid: 250,
        ppid: SERVER,
        name: "node.exe",
        command: '"C:\\Program Files\\nodejs\\node.exe" "C:\\tools\\claude.exe" --serve',
      }),
    ]);
    expect(attribute(snapshot, context()).groups.get(`${250}:1700000000000`)).toBe("harness");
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
        listeners: new Map([[9077, "400:1700000000000"]]),
      }),
    );
    expect(result.names.get("400:1700000000000")).toBe("localdocs");
  });

  it("keeps one unresolved link for a localhost MCP server with no listener", () => {
    const result = attribute(
      rawSnapshot([server]),
      context({
        mcp: [{ name: "localdocs", url: "http://127.0.0.1:9077/sse" }],
        endpoints: [{ name: "localdocs", port: 9077 }],
      }),
    );
    expect(result.remote).toEqual([]);
    expect(result.names.size).toBe(0);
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

  it("reports the runtime, its plugin names and the Desktop main process", () => {
    const result = attribute(
      rawSnapshot([server, client]),
      context({ plugins: ["opencode-bastion", "superpowers"] }),
    );
    expect(result.runtime).toEqual({
      key: server.key,
      plugins: ["opencode-bastion", "superpowers"],
    });
    expect(result.desktop).toBe(client.key);
  });

  it("names a harness by the token it matched", () => {
    const result = attribute(
      rawSnapshot([
        server,
        processRow({
          pid: 200,
          ppid: SERVER,
          name: "claude.exe",
          command: "C:\\tools\\claude.exe",
        }),
        processRow({
          pid: 201,
          ppid: SERVER,
          name: "node",
          command: "/usr/local/bin/node /opt/app/node_modules/@openai/codex/bin/run.js",
        }),
      ]),
      context(),
    );
    expect(result.names.get("200:1700000000000")).toBe("claude");
    expect(result.names.get("201:1700000000000")).toBe("codex");
  });

  it("names a plugin-launched endpoint listener without moving it out of opencode", () => {
    const result = attribute(
      rawSnapshot([server, processRow({ pid: 410, ppid: SERVER, name: "hindsight-api.exe" })]),
      context({
        endpoints: [{ name: "hindsight", port: 9077 }],
        listeners: new Map([[9077, "410:1700000000000"]]),
      }),
    );
    expect(result.groups.get("410:1700000000000")).toBe("opencode");
    expect(result.names.get("410:1700000000000")).toBe("hindsight");
  });
});
