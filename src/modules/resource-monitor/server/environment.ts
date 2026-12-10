import { listListeners } from "../collect/ports";
import type { Listeners } from "../collect/ports/types";
import { clientPidOf } from "../collect/tracked";
import type { AttributionContext } from "../model/attribution";
import { parseConfig } from "../model/config";
import type { StoredValue } from "../../../shared/settings";

/** The attribution inputs the collector and config provide at subscribe time. */
export type Environment = AttributionContext;

export interface EnvironmentSource {
  readonly mcp: () => Promise<{ readonly data: readonly { readonly name: string }[] }>;
  readonly config: () => Promise<readonly StoredValue[]>;
}

/** The server process the collector runs in, and the host's client signal. */
export interface ServerIdentity {
  readonly pid: number;
  readonly ppid: number;
  readonly client: string | undefined;
}

/**
 * Reads the host's MCP list and config once per subscribe. Local servers stay
 * even when their status is not connected; remote servers only when configured.
 */
export async function readEnvironment(
  source: EnvironmentSource,
  server: ServerIdentity,
  listeners: () => Listeners = listListeners,
): Promise<Environment> {
  const [servers, config] = await Promise.all([source.mcp(), source.config()]);
  const parsed = parseConfig(config);
  const active = new Set(servers.data.map((entry) => entry.name));
  return {
    serverPid: server.pid,
    clientPid: clientPidOf({ OPENCODE_CLIENT: server.client }, server.ppid),
    mcp: parsed.mcp.filter((target) => target.command !== undefined || active.has(target.name)),
    endpoints: parsed.endpoints,
    listeners: listeners(),
  };
}
