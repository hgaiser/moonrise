/*
 * Which Moonlight host is selected as the "Play from" target, per game.
 *
 * Mirrors Steam's own selection: once picked in the play button's menu it
 * stays selected until another entry is picked. Keyed by Steam app id; the
 * value is the host's Moonlight uuid. Stored in the plugin's settings.
 */
import { getSetting, putSetting } from "./settings";

const KEY = "selectedHosts";

const listeners = new Set<() => void>();

function selected(): Record<string, string> {
  return getSetting<Record<string, string>>(KEY, {});
}

/** The selected host uuid for a game, or undefined if Steam's selection applies. */
export function getSelectedHost(appId: number): string | undefined {
  return selected()[String(appId)];
}

/** Select a host for a game, or pass null to fall back to Steam's selection. */
export function setSelectedHost(appId: number, hostUuid: string | null): void {
  const key = String(appId);
  const current = selected();
  if ((current[key] ?? null) === hostUuid) {
    return;
  }
  const next = { ...current };
  if (hostUuid === null) {
    delete next[key];
  } else {
    next[key] = hostUuid;
  }
  putSetting(KEY, next);
  listeners.forEach((l) => l());
}

export function subscribeSelection(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
