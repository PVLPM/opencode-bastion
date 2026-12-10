import { descendantsOf, indexByPid, parentOf } from "./tree";
import type { GroupId, LinkState, ProcessRow, RawSnapshot, ServerLink } from "./types";

/** In-tree executables that are an agent harness; never matched outside the tree. */
export const HARNESS_NAMES: readonly string[] = ["claude", "codex", "gemini", "qwen", "vibe"];

/** Runtimes whose first argument is the script that identifies the harness. */
const INTERPRETER_NAMES: readonly string[] = ["node", "bun", "deno"];

export interface McpTarget {
  readonly name: string;
  /** argv of a local stdio server. */
  readonly command?: readonly string[];
  /** url of a remote server; a localhost one is also an endpoint. */
  readonly url?: string;
}

export interface Endpoint {
  readonly name: string;
  readonly port: number;
}

export interface AttributionContext {
  readonly serverPid: number;
  /** The server's parent when the host says it launched it; absent for a TUI or CLI server. */
  readonly clientPid: number | undefined;
  readonly mcp: readonly McpTarget[];
  readonly endpoints: readonly Endpoint[];
  /** port → listening process key, resolved when the environment was read. */
  readonly listeners: ReadonlyMap<number, string>;
}

export interface Attribution {
  /** Every measured process key → its one group. */
  readonly groups: ReadonlyMap<string, GroupId>;
  readonly links: readonly ServerLink[];
}

const LOCALHOST_URL = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::|\/|$)/iu;

/** One path segment's base name; a single path, never split at whitespace. */
function baseName(path: string): string {
  const parts = path.split(/[\\/]/u);
  const name = parts[parts.length - 1] ?? path;
  return name
    .replace(/^["']|["']$/gu, "")
    .toLowerCase()
    .replace(/\.[cm]?js$/u, "")
    .replace(/\.exe$/u, "");
}

/** The image name the collector reports, which survives a path with spaces. */
function executableName(row: ProcessRow): string {
  return baseName(row.name);
}

/**
 * The launcher a stdio server spawns is identified by the configured argv tail,
 * which survives npx, uvx and bunx wrappers; a command with no tail falls back
 * to its image name.
 */
function matchesTarget(row: ProcessRow, command: readonly string[]): boolean {
  if (row.command === undefined) return false;
  const tail = command.slice(1).join(" ");
  if (tail !== "") return row.command.toLowerCase().includes(tail.toLowerCase());
  const first = command[0];
  return first !== undefined && executableName(row) === baseName(first);
}

/** Agent CLIs shipped as an npm package run a `cli` entry under a runtime. */
const HARNESS_PACKAGE_DIRS: readonly string[] = [
  "/claude-code/",
  "/claude-agent-sdk/",
  "/@openai/codex/",
];

function isHarness(row: ProcessRow): boolean {
  const name = executableName(row);
  if (HARNESS_NAMES.includes(name)) return true;
  if (!INTERPRETER_NAMES.includes(name) || row.command === undefined) return false;
  // shortcut: a script path with a space is ambiguous in the joined argv, so it stays unattributed.
  const script = row.command.split(/\s+/u).slice(1);
  if (script.some((token) => HARNESS_NAMES.includes(baseName(token)))) return true;
  return script.some((token) => {
    const normalized = token.replace(/\\/gu, "/");
    return HARNESS_PACKAGE_DIRS.some((dir) => normalized.includes(dir));
  });
}

/** A terminal or shell parent is never the client, even when it inherits the host's environment. */
const SHELL_OR_TERMINAL =
  /^(?:cmd|powershell|pwsh|explorer|conhost|wt|windowsterminal|bash|sh|dash|zsh|fish|nu|wsl|wslhost|mintty|tmux|screen|alacritty|kitty|wezterm(?:-gui)?|terminal|iterm2?|gnome-terminal(?:-server)?-?|konsole|xterm|tilix|warp|code|cursor)$/iu;

export function isShellOrTerminal(name: string): boolean {
  const parts = name.split(/[\\/]/u);
  return SHELL_OR_TERMINAL.test((parts[parts.length - 1] ?? name).replace(/\.exe$/iu, ""));
}

/** A plain child of the runtime is not the runtime; only a named part's subtree inherits. */
function inheritGroup(parent: GroupId | undefined): GroupId {
  if (parent === "mcp" || parent === "harness" || parent === "shared") return parent;
  return "unattributed";
}

export function attribute(snapshot: RawSnapshot, context: AttributionContext): Attribution {
  const byPid = indexByPid(snapshot.processes);
  // Listeners are matched by key so a reused pid is never taken for the service read earlier.
  const byKey = new Map<string, ProcessRow>();
  for (const row of snapshot.processes) byKey.set(row.key, row);
  const groups = new Map<string, GroupId>();
  const server = byPid.get(context.serverPid);
  if (server !== undefined) groups.set(server.key, "opencode");
  const tree = descendantsOf(byPid, snapshot.processes, context.serverPid);
  const inTree = new Set<string>();
  for (const row of tree) inTree.add(row.key);

  // The client is the server's own parent when the host reports launching it; its
  // subtree is the Desktop app, minus the server tree, which keeps its own groups.
  const parent = server === undefined ? undefined : parentOf(byPid, server);
  if (parent !== undefined && parent.pid === context.clientPid && !isShellOrTerminal(parent.name)) {
    groups.set(parent.key, "opencode");
    for (const child of descendantsOf(byPid, snapshot.processes, parent.pid)) {
      if (!inTree.has(child.key)) groups.set(child.key, "opencode");
    }
  }

  const matched = new Set<string>();
  for (const row of tree) {
    const parent = parentOf(byPid, row);
    const directChild = parent !== undefined && parent.pid === context.serverPid;
    const matches: McpTarget[] = [];
    if (directChild) {
      for (const target of context.mcp) {
        if (target.command !== undefined && matchesTarget(row, target.command))
          matches.push(target);
      }
    }
    const target = matches.length === 1 ? matches[0] : undefined;
    if (target !== undefined) {
      groups.set(row.key, "mcp");
      matched.add(target.name);
      continue;
    }
    if (isHarness(row)) {
      groups.set(row.key, "harness");
      continue;
    }
    groups.set(row.key, inheritGroup(parent === undefined ? undefined : groups.get(parent.key)));
  }

  for (const endpoint of context.endpoints) {
    const key = context.listeners.get(endpoint.port);
    const row = key === undefined ? undefined : byKey.get(key);
    if (row === undefined || groups.has(row.key)) continue;
    groups.set(row.key, "shared");
    for (const child of descendantsOf(byPid, snapshot.processes, row.pid)) {
      if (!groups.has(child.key)) groups.set(child.key, "shared");
    }
  }

  const links: ServerLink[] = [];
  for (const target of context.mcp) {
    let state: LinkState = "unresolved";
    if (matched.has(target.name)) state = "local";
    else if (target.url !== undefined && !LOCALHOST_URL.test(target.url)) state = "remote";
    links.push({ name: target.name, source: "mcp", state });
  }
  for (const endpoint of context.endpoints) {
    const listener = context.listeners.get(endpoint.port);
    const row = listener === undefined ? undefined : byKey.get(listener);
    const state: LinkState = row !== undefined && groups.has(row.key) ? "local" : "unresolved";
    const existing = links.findIndex(
      (link) => link.name === endpoint.name && link.source === "mcp",
    );
    const link = links[existing];
    if (existing === -1 || link === undefined) {
      links.push({ name: endpoint.name, source: "plugin", state });
    } else if (state === "local") {
      links[existing] = { name: link.name, source: link.source, state };
    }
  }
  return { groups, links };
}
