import type { Listeners } from "../collect/ports/types";
import { clientPidOf } from "../collect/tracked";
import type { AttributionContext } from "../model/attribution";
import type { ParsedConfig } from "../model/config";
import type { ProcessRow } from "../model/types";

/** The attribution inputs the collector and config provide at subscribe time. */
export interface Environment extends AttributionContext {
  /** Listener pids, for the collector's private-memory read of linked services. */
  readonly listenerPids: readonly number[];
}

export interface EnvironmentSource {
  readonly mcp: () => Promise<{ readonly data: readonly { readonly name: string }[] }>;
  readonly config: () => Promise<ParsedConfig>;
}

/** The server process the collector runs in, and the host's client signal. */
export interface ServerIdentity {
  readonly pid: number;
  readonly ppid: number;
  readonly client: string | undefined;
}

/**
 * Reads the host's MCP list and the client's config once per subscribe. Each
 * listener pid is resolved to the process key seen in `processes`: a later pid
 * reuse then stays unresolved instead of being taken for the service. Local MCP
 * servers stay even when not connected; remote servers only when active.
 */
export async function readEnvironment(
  source: EnvironmentSource,
  server: ServerIdentity,
  processes: readonly ProcessRow[],
  listeners: () => Listeners,
): Promise<Environment> {
  const [servers, config] = await Promise.all([source.mcp(), source.config()]);
  const active = new Set(servers.data.map((entry) => entry.name));
  const keyByPid = new Map<number, string>();
  for (const row of processes) keyByPid.set(row.pid, row.key);
  const keys = new Map<number, string>();
  const pids: number[] = [];
  for (const [port, pid] of listeners()) {
    const key = keyByPid.get(pid);
    if (key === undefined) continue;
    keys.set(port, key);
    pids.push(pid);
  }
  return {
    serverPid: server.pid,
    clientPid: clientPidOf({ OPENCODE_CLIENT: server.client }, server.ppid),
    mcp: config.mcp.filter((target) => target.command !== undefined || active.has(target.name)),
    endpoints: config.endpoints,
    listeners: keys,
    listenerPids: [...new Set(pids)],
    plugins: config.plugins,
  };
}
