import type { StoredValue } from "../../../shared/settings";
import type { Endpoint, McpTarget } from "./attribution";

const LOCALHOST_URL = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):(\d{1,5})(?:\/|$)/iu;

export interface ParsedConfig {
  readonly mcp: readonly McpTarget[];
  readonly endpoints: readonly Endpoint[];
  /** One-line names of the loaded plugins; only names cross the RPC. */
  readonly plugins: readonly string[];
}

const EMPTY: ParsedConfig = { mcp: [], endpoints: [], plugins: [] };

function isRecord(
  value: StoredValue | undefined,
): value is { readonly [key: string]: StoredValue } {
  return Object.prototype.toString.call(value) === "[object Object]";
}

/** `String` reproduces a string verbatim; every other JSON value changes under it. */
function textValue(value: StoredValue | undefined): string | undefined {
  const text = String(value);
  return text === value ? text : undefined;
}

function stringList(value: StoredValue | undefined): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list: string[] = [];
  for (const entry of value) {
    const text = textValue(entry);
    if (text === undefined) return undefined;
    list.push(text);
  }
  return list;
}

/** Top-level option strings and arrays of strings; nested objects are ignored. */
function optionStrings(options: { readonly [key: string]: StoredValue }): readonly string[] {
  const values: string[] = [];
  for (const entry of Object.values(options)) {
    const text = textValue(entry);
    if (text !== undefined) {
      values.push(text);
      continue;
    }
    const list = stringList(entry);
    if (list !== undefined) values.push(...list);
  }
  return values;
}

function localPort(url: string): number | undefined {
  const match = LOCALHOST_URL.exec(url);
  if (match === null) return undefined;
  const port = Number(match[1]);
  return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : undefined;
}

/**
 * A config entry is an npm spec, a path or a URL, and a row has one line: a URL
 * keeps only its last path segment, so credentials never reach a label; a path
 * shows its last segment; a scoped package keeps its scope; an npm spec drops
 * its version range.
 */
function shortPlugin(name: string): string {
  const url = URL.canParse(name) && name.includes("://") ? new URL(name) : undefined;
  const path =
    url === undefined ? name : (url.pathname.split("/").filter(Boolean).pop() ?? url.hostname);
  const trimmed = path.replace(/[\\/]+$/, "").replace(/\.git$/, "");
  if (trimmed.startsWith("@")) {
    const [scope, rest] = trimmed.split("/");
    const pkg = rest?.split("@")[0];
    return pkg === undefined ? trimmed : `${scope ?? ""}/${pkg}`;
  }
  const segment = trimmed.split(/[\\/]/).pop() ?? trimmed;
  if (segment !== trimmed) return segment;
  const spec = trimmed.indexOf("@");
  return spec > 0 ? trimmed.slice(0, spec) : trimmed;
}

function byName(left: McpTarget, right: McpTarget): number {
  return left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
}

/**
 * MCP servers and localhost endpoints from the host's config documents. A later
 * document wins for a repeated name; endpoints keep the first name per port.
 */
export function parseConfig(value: StoredValue | undefined): ParsedConfig {
  if (!Array.isArray(value)) return EMPTY;
  const mcp = new Map<string, McpTarget>();
  const endpoints = new Map<number, Endpoint>();
  const plugins = new Set<string>();
  for (const document of value) {
    if (!isRecord(document)) continue;
    const info = document.info;
    if (!isRecord(info)) continue;

    const mcpInfo = info.mcp;
    const servers = isRecord(mcpInfo) ? mcpInfo.servers : undefined;
    if (isRecord(servers)) {
      for (const [name, entry] of Object.entries(servers)) {
        if (!isRecord(entry)) continue;
        const type = textValue(entry.type);
        if (type === "local") {
          const command = stringList(entry.command);
          if (command !== undefined) mcp.set(name, { name, command });
        } else if (type === "remote") {
          const url = textValue(entry.url);
          if (url === undefined) continue;
          mcp.set(name, { name, url });
          const port = localPort(url);
          if (port !== undefined && !endpoints.has(port)) endpoints.set(port, { name, port });
        }
      }
    }

    const infoPlugins = info.plugins;
    if (Array.isArray(infoPlugins)) {
      for (const plugin of infoPlugins) {
        const name =
          textValue(plugin) ?? (isRecord(plugin) ? textValue(plugin.package) : undefined);
        if (name === undefined || name === "") continue;
        const short = shortPlugin(name);
        if (short === "") continue;
        plugins.add(short);
        if (!isRecord(plugin)) continue;
        const options = plugin.options;
        if (!isRecord(options)) continue;
        for (const text of optionStrings(options)) {
          const port = localPort(text);
          if (port !== undefined && !endpoints.has(port))
            endpoints.set(port, { name: short, port });
        }
      }
    }
  }
  return {
    mcp: [...mcp.values()].sort(byName),
    endpoints: [...endpoints.values()].sort((left, right) => left.port - right.port),
    plugins: [...plugins].sort(),
  };
}
