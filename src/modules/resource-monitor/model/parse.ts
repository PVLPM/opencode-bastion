import type { StoredValue } from "../../../shared/settings";
import type { Endpoint, McpTarget } from "./attribution";
import type { ParsedConfig } from "./config";
import {
  GROUP_ORDER,
  type GroupId,
  type GroupSample,
  type LinkState,
  type ResourceSample,
  type ServerLink,
  type SubscribeResult,
  type SystemSample,
} from "./types";

const LINK_STATES: readonly LinkState[] = ["local", "remote", "unresolved"];
const LINK_SOURCES: readonly ServerLink["source"][] = ["mcp", "plugin"];

function isRecord(
  value: StoredValue | undefined,
): value is { readonly [key: string]: StoredValue } {
  return Object.prototype.toString.call(value) === "[object Object]";
}

/** `Number.isFinite` accepts only number primitives, so `Number` keeps the value. */
function finite(value: StoredValue | undefined): number | undefined {
  return Number.isFinite(value) ? Number(value) : undefined;
}

/** `String` reproduces a string verbatim; every other JSON value changes under it. */
function textValue(value: StoredValue | undefined): string | undefined {
  const text = String(value);
  return text === value ? text : undefined;
}

function nonNegative(value: StoredValue | undefined): number | undefined {
  const number = finite(value);
  return number === undefined || number < 0 ? undefined : number;
}

function optionalPct(record: { readonly [key: string]: StoredValue }): number | undefined {
  const value = finite(record.cpuPct);
  return value === undefined || value > 100 ? undefined : value;
}

function groupIdOf(value: StoredValue | undefined): GroupId | undefined {
  const text = textValue(value);
  return GROUP_ORDER.find((id) => id === text);
}

function parseGroup(value: StoredValue | undefined): GroupSample | undefined {
  if (!isRecord(value)) return undefined;
  const id = groupIdOf(value.id);
  const memory = nonNegative(value.memory);
  const processes = nonNegative(value.processes);
  if (id === undefined || memory === undefined || processes === undefined) return undefined;
  const cpuPct = optionalPct(value);
  return cpuPct === undefined ? { id, memory, processes } : { id, memory, processes, cpuPct };
}

function parseSystem(value: StoredValue | undefined): SystemSample | undefined {
  if (!isRecord(value)) return undefined;
  const usedMemory = nonNegative(value.usedMemory);
  const totalMemory = nonNegative(value.totalMemory);
  if (usedMemory === undefined || totalMemory === undefined) return undefined;
  const cpuPct = optionalPct(value);
  return cpuPct === undefined ? { usedMemory, totalMemory } : { usedMemory, totalMemory, cpuPct };
}

export function parseSample(value: StoredValue | undefined): ResourceSample | undefined {
  if (!isRecord(value)) return undefined;
  const time = finite(value.time);
  const groups = value.groups;
  if (time === undefined || !Array.isArray(groups)) return undefined;
  const parsed: GroupSample[] = [];
  for (const group of groups) {
    const row = parseGroup(group);
    if (row === undefined) return undefined;
    parsed.push(row);
  }
  const system = parseSystem(value.system);
  if (system === undefined) return undefined;
  return { time, groups: parsed, system };
}

function parseLink(value: StoredValue | undefined): ServerLink | undefined {
  if (!isRecord(value)) return undefined;
  const name = textValue(value.name);
  const sourceText = textValue(value.source);
  const stateText = textValue(value.state);
  const source = LINK_SOURCES.find((entry) => entry === sourceText);
  const state = LINK_STATES.find((entry) => entry === stateText);
  if (name === undefined || name === "" || source === undefined || state === undefined) {
    return undefined;
  }
  return { name, source, state };
}

function parseList<T>(
  value: StoredValue | undefined,
  item: (entry: StoredValue | undefined) => T | undefined,
): readonly T[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const parsed: T[] = [];
  for (const entry of value) {
    const next = item(entry);
    if (next === undefined) return undefined;
    parsed.push(next);
  }
  return parsed;
}

export function parseSubscribeResult(value: StoredValue | undefined): SubscribeResult | undefined {
  if (!isRecord(value)) return undefined;
  const history = parseList(value.history, parseSample);
  const servers = parseList(value.servers, parseLink);
  if (history === undefined || servers === undefined) return undefined;
  if (value.sample === undefined) return { history, servers };
  const sample = parseSample(value.sample);
  return sample === undefined ? undefined : { history, servers, sample };
}

const EMPTY_CONFIG: ParsedConfig = { mcp: [], endpoints: [] };

function parseCommand(value: StoredValue | undefined): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const command: string[] = [];
  for (const entry of value) {
    const text = textValue(entry);
    if (text === undefined) return undefined;
    command.push(text);
  }
  return command;
}

function parseTarget(value: StoredValue | undefined): McpTarget | undefined {
  if (!isRecord(value)) return undefined;
  const name = textValue(value.name);
  if (name === undefined || name === "") return undefined;
  const url = textValue(value.url);
  const command = parseCommand(value.command);
  if (value.url !== undefined && url === undefined) return undefined;
  if (value.command !== undefined && command === undefined) return undefined;
  if (command !== undefined) return url === undefined ? { name, command } : { name, command, url };
  return url === undefined ? undefined : { name, url };
}

function parseEndpoint(value: StoredValue | undefined): Endpoint | undefined {
  if (!isRecord(value)) return undefined;
  const name = textValue(value.name);
  const port = finite(value.port);
  if (name === undefined || name === "" || port === undefined) return undefined;
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) return undefined;
  return { name, port };
}

/** The attribution subset a client sends with its subscribe; it carries no config secrets. */
export function parseAttributionConfig(value: StoredValue | undefined): ParsedConfig | undefined {
  if (!isRecord(value)) return undefined;
  const mcp = parseList(value.mcp, parseTarget);
  const endpoints = parseList(value.endpoints, parseEndpoint);
  if (mcp === undefined || endpoints === undefined) return undefined;
  return { mcp, endpoints };
}

export function parseResourceClient(value: StoredValue | undefined): string | undefined {
  if (!isRecord(value)) return undefined;
  const client = textValue(value.client);
  return client === undefined || client === "" ? undefined : client;
}

export interface ResourceSubscribe {
  readonly client: string;
  readonly config: ParsedConfig;
}

export function parseResourceSubscribe(
  value: StoredValue | undefined,
): ResourceSubscribe | undefined {
  if (!isRecord(value)) return undefined;
  const client = parseResourceClient(value);
  if (client === undefined) return undefined;
  return { client, config: parseAttributionConfig(value.config) ?? EMPTY_CONFIG };
}
