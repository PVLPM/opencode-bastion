import { descendantsOf, indexByPid, parentOf } from "./tree";
import type { GroupId, ProcessRow, RawSnapshot } from "./types";

/** In-tree executables that are an agent harness; never matched outside the tree. */
export const HARNESS_NAMES: readonly string[] = [
  "claude",
  "codex",
  "gemini",
  "qwen",
  "vibe",
  "vibe-acp",
];

/** The ACP agent is `vibe-acp` on disk; the product and the UI call it vibe. */
function harnessLabel(name: string): string {
  return name === "vibe-acp" ? "vibe" : name;
}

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
  /** Names of the plugins loaded into the server's runtime, for its one row. */
  readonly plugins: readonly string[];
}

export interface Attribution {
  /** Every measured process key → its one group. */
  readonly groups: ReadonlyMap<string, GroupId>;
  /** The configured name of a matched process, by key. */
  readonly names: ReadonlyMap<string, string>;
  /** The server process, which hosts the shared JS runtime, and its plugin names. */
  readonly runtime?: { readonly key: string; readonly plugins: readonly string[] };
  /** The Desktop main process, when the host reports launching the server. */
  readonly desktop?: string;
  /** Configured remote MCP servers: reachable, but with no local process to measure. */
  readonly remote: readonly string[];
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

/** The file name as reported, for a label that keeps its extension. */
export function fileName(row: ProcessRow): string {
  const parts = row.name.split(/[\\/]/u);
  return (parts[parts.length - 1] ?? row.name).replace(/^["']|["']$/gu, "");
}

/** Split a command line into argv tokens; quotes group a path with spaces. */
function commandTokens(command: string): readonly string[] {
  const tokens: string[] = [];
  let current = "";
  let quoted = false;
  for (const character of command) {
    if (character === '"') {
      quoted = !quoted;
      continue;
    }
    if (!quoted && /\s/u.test(character)) {
      if (current !== "") tokens.push(current);
      current = "";
      continue;
    }
    current += character;
  }
  if (current !== "") tokens.push(current);
  return tokens;
}

/** True when `tail` appears as a contiguous run of whole tokens in `tokens`. */
function containsRun(tokens: readonly string[], tail: readonly string[]): boolean {
  if (tail.length === 0) return false;
  const haystack = tokens.map((token) => token.toLowerCase());
  const needle = tail.map((token) => token.toLowerCase());
  for (let start = 0; start + needle.length <= haystack.length; start += 1) {
    let matched = true;
    for (let offset = 0; offset < needle.length; offset += 1) {
      if (haystack[start + offset] !== needle[offset]) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }
  return false;
}

/**
 * `cmd /c ""launcher" "arg""` wraps one more quote pair around the real argv,
 * so a plain quote pass would merge the launcher into its first argument.
 */
function cmdPayload(command: string): string {
  const payload = /(?:^|\s)\/c\s+([\s\S]+)$/iu.exec(command)?.[1]?.trim();
  if (payload === undefined || !payload.startsWith('""') || !payload.endsWith('""')) {
    return command;
  }
  return payload.slice(1, -1);
}

/**
 * The launcher a stdio server spawns is identified by the configured argv tail,
 * which survives npx, uvx and bunx wrappers. The tail must be a contiguous run
 * of whole tokens, so `browse`'s `mcp` never claims `mcp-for-blender`; a command
 * with no tail falls back to its image name.
 */
function matchesTarget(row: ProcessRow, command: readonly string[]): boolean {
  if (row.command === undefined) return false;
  const tokens = commandTokens(cmdPayload(row.command));
  const tail = command.slice(1);
  if (tail.length > 0) return containsRun(tokens, tail);
  const first = command[0];
  return first !== undefined && executableName(row) === baseName(first);
}

/** The most specific matching target; an equal longest pair stays ambiguous. */
function bestTarget(matches: readonly McpTarget[]): McpTarget | undefined {
  const lengthOf = (target: McpTarget): number => (target.command?.length ?? 0) - 1;
  let best: McpTarget | undefined;
  let tied = false;
  for (const match of matches) {
    if (best === undefined || lengthOf(match) > lengthOf(best)) {
      best = match;
      tied = false;
    } else if (lengthOf(match) === lengthOf(best)) {
      tied = true;
    }
  }
  return tied ? undefined : best;
}

/** Agent CLIs shipped as an npm package run a `cli` entry under a runtime. */
const HARNESS_PACKAGE_DIRS: readonly (readonly [string, string])[] = [
  ["/claude-code/", "claude"],
  ["/claude-agent-sdk/", "claude"],
  ["/@openai/codex/", "codex"],
];

/** The harness a process is, or undefined; never matched outside the tree. */
function harnessName(row: ProcessRow): string | undefined {
  const name = executableName(row);
  if (HARNESS_NAMES.includes(name)) return harnessLabel(name);
  if (!INTERPRETER_NAMES.includes(name) || row.command === undefined) return undefined;
  // shortcut: a script path with a space is ambiguous in the joined argv, so it stays unattributed.
  const script = row.command.split(/\s+/u).slice(1);
  for (const token of script) {
    const base = baseName(token);
    if (HARNESS_NAMES.includes(base)) return harnessLabel(base);
  }
  for (const token of script) {
    const normalized = token.replace(/\\/gu, "/");
    for (const [dir, harness] of HARNESS_PACKAGE_DIRS) {
      if (normalized.includes(dir)) return harness;
    }
  }
  return undefined;
}

/** A terminal or shell parent is never the client, even when it inherits the host's environment. */
const SHELL_OR_TERMINAL =
  /^(?:cmd|powershell|pwsh|explorer|conhost|wt|windowsterminal|bash|sh|dash|zsh|fish|nu|wsl|wslhost|mintty|tmux|screen|alacritty|kitty|wezterm(?:-gui)?|terminal|iterm2?|gnome-terminal(?:-server)?-?|konsole|xterm|tilix|warp|code|cursor)$/iu;

function isShellOrTerminal(name: string): boolean {
  const parts = name.split(/[\\/]/u);
  return SHELL_OR_TERMINAL.test((parts[parts.length - 1] ?? name).replace(/\.exe$/iu, ""));
}

/**
 * The Desktop app's image name: `OpenCode` on macOS, where only the case tells it from the
 * `opencode` CLI, else `opencode-desktop`, which Linux cuts to 15 characters.
 */
const DESKTOP_APP = /^(?:OpenCode|opencode-desktop?(?:\.exe)?)$/u;

/**
 * The Desktop main process: the server's parent when the host reports launching it. A server
 * outlives the Desktop that started it, or is shared with one that did not, so otherwise it is
 * the app by name; the oldest one, because a second launch hands over to it and exits.
 */
export function desktopOf(
  rows: readonly ProcessRow[],
  byPid: ReadonlyMap<number, ProcessRow>,
  serverPid: number,
  clientPid: number | undefined,
): ProcessRow | undefined {
  const server = byPid.get(serverPid);
  const parent = server === undefined ? undefined : parentOf(byPid, server);
  if (parent !== undefined && parent.pid === clientPid && !isShellOrTerminal(parent.name)) {
    return parent;
  }
  let oldest: ProcessRow | undefined;
  for (const row of rows) {
    if (!DESKTOP_APP.test(row.name)) continue;
    if (oldest === undefined || row.startTime < oldest.startTime) oldest = row;
  }
  return oldest;
}

/**
 * Everything the server starts is OpenCode's footprint, so its children inherit
 * the server's group unless a named part starts its own subtree.
 */
function inheritGroup(parent: GroupId | undefined): GroupId {
  return parent === undefined ? "unattributed" : parent;
}

export function attribute(snapshot: RawSnapshot, context: AttributionContext): Attribution {
  const byPid = indexByPid(snapshot.processes);
  // Listeners are matched by key so a reused pid is never taken for the service read earlier.
  const byKey = new Map<string, ProcessRow>();
  for (const row of snapshot.processes) byKey.set(row.key, row);
  const groups = new Map<string, GroupId>();
  const names = new Map<string, string>();
  const server = byPid.get(context.serverPid);
  if (server !== undefined) groups.set(server.key, "opencode");
  const tree = descendantsOf(byPid, snapshot.processes, context.serverPid);
  const inTree = new Set<string>();
  for (const row of tree) inTree.add(row.key);

  // The Desktop's subtree is the app, minus the server tree, which keeps its own groups.
  const app = desktopOf(snapshot.processes, byPid, context.serverPid, context.clientPid);
  if (app !== undefined) {
    groups.set(app.key, "opencode");
    for (const child of descendantsOf(byPid, snapshot.processes, app.pid)) {
      if (!inTree.has(child.key)) groups.set(child.key, "opencode");
    }
  }

  for (const row of tree) {
    const parentRow = parentOf(byPid, row);
    const directChild = parentRow !== undefined && parentRow.pid === context.serverPid;
    const matches: McpTarget[] = [];
    if (directChild) {
      for (const target of context.mcp) {
        if (target.command !== undefined && matchesTarget(row, target.command)) {
          matches.push(target);
        }
      }
    }
    const target = bestTarget(matches);
    if (target !== undefined) {
      groups.set(row.key, "mcp");
      names.set(row.key, target.name);
      continue;
    }
    const harness = harnessName(row);
    if (harness !== undefined) {
      groups.set(row.key, "harness");
      names.set(row.key, harness);
      continue;
    }
    groups.set(
      row.key,
      inheritGroup(parentRow === undefined ? undefined : groups.get(parentRow.key)),
    );
  }

  for (const endpoint of context.endpoints) {
    const key = context.listeners.get(endpoint.port);
    const row = key === undefined ? undefined : byKey.get(key);
    if (row === undefined) continue;
    // A listener outside the OpenCode tree is a shared service; its own children follow it.
    if (!groups.has(row.key)) {
      groups.set(row.key, "shared");
      for (const child of descendantsOf(byPid, snapshot.processes, row.pid)) {
        if (!groups.has(child.key)) groups.set(child.key, "shared");
      }
    }
    if (!names.has(row.key)) names.set(row.key, endpoint.name);
  }

  const remote: string[] = [];
  for (const target of context.mcp) {
    if (target.url !== undefined && !LOCALHOST_URL.test(target.url)) remote.push(target.name);
  }

  const runtime = server === undefined ? undefined : { key: server.key, plugins: context.plugins };
  let result: Attribution = { groups, names, remote };
  if (runtime !== undefined) result = { ...result, runtime };
  if (app !== undefined) result = { ...result, desktop: app.key };
  return result;
}
