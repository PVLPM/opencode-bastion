import type { StoredValue } from "../../../shared/settings";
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
