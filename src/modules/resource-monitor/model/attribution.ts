import { isUnder } from "./install-root";
import { ancestorsOf, descendantsOf, indexByPid, parentOf } from "./tree";
import type { GroupId, LinkState, ProcessRow, RawSnapshot, ServerLink } from "./types";

/** In-tree executables that are an agent harness; never matched outside the tree. */
export const HARNESS_NAMES: readonly string[] = ["claude", "codex", "gemini", "qwen", "vibe"];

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
  readonly installRoot: string;
  readonly caseInsensitive: boolean;
  readonly mcp: readonly McpTarget[];
  readonly endpoints: readonly Endpoint[];
  /** port → listening pid, resolved when the environment was read. */
  readonly listeners: ReadonlyMap<number, number>;
}

export interface Attribution {
  /** Every measured process key → its one group. */
  readonly groups: ReadonlyMap<string, GroupId>;
  readonly links: readonly ServerLink[];
}

const LOCALHOST_URL = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::|\/|$)/iu;

/** The executable's base name, from an image path or a space-joined argv. */
function baseName(command: string): string {
  const executable = command.split(/\s+/u)[0] ?? command;
  const parts = executable.split(/[\\/]/u);
  const name = parts[parts.length - 1] ?? executable;
  return name.toLowerCase().replace(/\.exe$/u, "");
}

function matchesTarget(row: ProcessRow, command: readonly string[]): boolean {
  const first = command[0];
  if (first === undefined || row.command === undefined) return false;
  if (baseName(row.command) !== baseName(first)) return false;
  const second = command[1];
  return second === undefined || row.command.toLowerCase().includes(second.toLowerCase());
}

function isHarness(row: ProcessRow): boolean {
  return HARNESS_NAMES.includes(
    row.command === undefined ? baseName(row.name) : baseName(row.command),
  );
}

function underRoot(row: ProcessRow, context: AttributionContext): boolean {
  return (
    row.command !== undefined && isUnder(row.command, context.installRoot, context.caseInsensitive)
  );
}

/** A plain child of the runtime is not the runtime; only a named part's subtree inherits. */
function inheritGroup(parent: GroupId | undefined): GroupId {
  if (parent === "mcp" || parent === "harness" || parent === "shared") return parent;
  return "unattributed";
}

export function attribute(snapshot: RawSnapshot, context: AttributionContext): Attribution {
  const byPid = indexByPid(snapshot.processes);
  const groups = new Map<string, GroupId>();
  const server = byPid.get(context.serverPid);
  if (server !== undefined) groups.set(server.key, "opencode");
  const tree = descendantsOf(byPid, snapshot.processes, context.serverPid);
  const inTree = new Set<string>();
  for (const row of tree) inTree.add(row.key);

  // Desktop ancestry: the server's parents while each stays inside the install root.
  const desktop = new Map<string, ProcessRow>();
  for (const row of ancestorsOf(byPid, context.serverPid)) {
    if (!underRoot(row, context)) break;
    if (!inTree.has(row.key)) desktop.set(row.key, row);
    for (const child of descendantsOf(byPid, snapshot.processes, row.pid)) {
      if (!inTree.has(child.key) && underRoot(child, context)) desktop.set(child.key, child);
    }
  }
  for (const row of desktop.values()) groups.set(row.key, "opencode");

  const matched = new Set<string>();
  for (const row of tree) {
    const matches: McpTarget[] = [];
    for (const target of context.mcp) {
      if (target.command !== undefined && matchesTarget(row, target.command)) matches.push(target);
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
    const parent = parentOf(byPid, row);
    groups.set(row.key, inheritGroup(parent === undefined ? undefined : groups.get(parent.key)));
  }

  for (const endpoint of context.endpoints) {
    const pid = context.listeners.get(endpoint.port);
    if (pid === undefined) continue;
    const row = byPid.get(pid);
    if (row === undefined || groups.has(row.key)) continue;
    groups.set(row.key, "shared");
    for (const child of descendantsOf(byPid, snapshot.processes, pid)) {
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
    const pid = context.listeners.get(endpoint.port);
    const row = pid === undefined ? undefined : byPid.get(pid);
    const state: LinkState = row !== undefined && groups.has(row.key) ? "local" : "unresolved";
    links.push({ name: endpoint.name, source: "plugin", state });
  }
  return { groups, links };
}
