import type { ModuleId } from "./module";

export type Settings = Readonly<Record<ModuleId, boolean>>;

/** A JSON value in the host store's readonly shape. */
export type StoredValue =
  | null
  | boolean
  | number
  | string
  | readonly StoredValue[]
  | { readonly [key: string]: StoredValue };

export const DEFAULT_SETTINGS: Settings = { agentFleet: true, resourceMonitor: true };

// SAFETY: DEFAULT_SETTINGS has exactly one entry per ModuleId.
const MODULE_IDS = Object.keys(DEFAULT_SETTINGS) as readonly ModuleId[];

function isBoolean(value: StoredValue | undefined): value is boolean {
  return value === true || value === false;
}

export function isJsonObject(
  value: StoredValue | undefined,
): value is { readonly [key: string]: StoredValue } {
  return Object.prototype.toString.call(value) === "[object Object]";
}

/** Each missing or invalid field falls back to its default; never throws. */
export function parseSettings(value: StoredValue | undefined): Settings {
  if (!isJsonObject(value)) return DEFAULT_SETTINGS;
  const settings: Record<ModuleId, boolean> = { ...DEFAULT_SETTINGS };
  for (const id of MODULE_IDS) {
    const field = value[id];
    if (isBoolean(field)) settings[id] = field;
  }
  return settings;
}

/** The known toggles in a patch, or undefined when any present field is invalid. */
export function parsePatch(value: StoredValue | undefined): Partial<Settings> | undefined {
  if (!isJsonObject(value)) return undefined;
  const patch: Partial<Record<ModuleId, boolean>> = {};
  for (const id of MODULE_IDS) {
    const field = value[id];
    if (field === undefined) continue;
    if (!isBoolean(field)) return undefined;
    patch[id] = field;
  }
  return patch;
}

export interface SettingsStorage {
  get(key: string): Promise<StoredValue | undefined>;
  set(key: string, value: Settings): Promise<void>;
}

const SETTINGS_KEY = "settings";

interface SettingsStore {
  get(): Promise<Settings>;
  set(patch: Partial<Settings>): Promise<Settings>;
}

export function createSettingsStore(
  storage: SettingsStorage,
  emit: (settings: Settings) => Promise<void>,
): SettingsStore {
  const get = async (): Promise<Settings> => parseSettings(await storage.get(SETTINGS_KEY));
  const write = async (patch: Partial<Settings>): Promise<Settings> => {
    const settings: Settings = { ...(await get()), ...patch };
    await storage.set(SETTINGS_KEY, settings);
    await emit(settings);
    return settings;
  };
  // Writes run one at a time so two quick toggles cannot overwrite each other.
  let queue: Promise<unknown> = Promise.resolve();
  return {
    get,
    set(patch) {
      const result = queue.then(() => write(patch));
      queue = result.catch(() => undefined);
      return result;
    },
  };
}
