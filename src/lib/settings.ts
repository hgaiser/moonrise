/*
 * Moonrise's persistent state, stored by the backend in Decky's settings
 * folder (~/homebrew/settings/Moonrise/settings.json).
 *
 * Loaded once at startup; reads are synchronous from memory, writes update
 * memory immediately and are saved by the backend in the background.
 */
import { callable } from "@decky/api";

const getSettings = callable<[], Record<string, unknown>>("get_settings");
const setSetting = callable<[key: string, value: unknown], void>("set_setting");

/** Earlier versions kept these in the Steam UI's localStorage. */
const LEGACY_LOCAL_STORAGE: Record<string, string> = {
  selectedHosts: "moonrise.selectedHosts",
  shortcut: "moonrise.shortcut",
  lastLaunched: "moonrise.lastLaunched",
  streamedAt: "moonrise.streamedAt",
};

let values: Record<string, unknown> = {};
let loaded = false;

/** Load settings from the backend (and migrate old localStorage values). */
export async function loadSettings(): Promise<void> {
  values = { ...await getSettings() };
  loaded = true;

  for (const [key, storageKey] of Object.entries(LEGACY_LOCAL_STORAGE)) {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw === null) {
        continue;
      }
      if (values[key] === undefined) {
        putSetting(key, JSON.parse(raw));
      }
      localStorage.removeItem(storageKey);
    } catch (e) {
      console.error(`[Moonrise] Couldn't migrate ${storageKey}`, e);
    }
  }
}

export function getSetting<T>(key: string, fallback: T): T {
  const value = values[key];
  return value === undefined ? fallback : value as T;
}

/** Store a setting; null or undefined removes it. */
export function putSetting(key: string, value: unknown): void {
  if (!loaded) {
    throw new Error(`setting ${key} written before settings were loaded`);
  }
  if (value === null || value === undefined) {
    delete values[key];
  } else {
    values[key] = value;
  }
  setSetting(key, value ?? null).catch((e) => console.error(`[Moonrise] Couldn't save ${key}`, e));
}
