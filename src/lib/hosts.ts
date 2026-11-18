/*
 * Moonlight hosts and which Steam games they can stream.
 *
 * The backend reads Moonlight's paired hosts and their app lists. Here host
 * apps are matched to Steam games by name: exact names normalize to the same
 * key, and so do names that only differ in case, ™/®/©, accents and
 * punctuation ("HELLDIVERS™ 2" ~ "Helldivers 2"). No fuzzy matching: e.g.
 * "Ori and the Blind Forest" and its Definitive Edition must not collide.
 */
import { callable } from "@decky/api";

export interface HostApp {
  id: number;
  name: string;
}

export interface Host {
  /** Moonlight's unique id for the host; stable across renames. */
  uuid: string;
  name: string;
  /** Address Moonlight can reach the host at. */
  address: string;
  online: boolean;
  apps: HostApp[];
}

/** A host that can stream a given game, and the app name it uses for it. */
export interface StreamTarget {
  hostUuid: string;
  hostName: string;
  address: string;
  appName: string;
}

const getHosts = callable<[], Host[]>("get_hosts");

let hosts: Host[] = [];
let index = new Map<string, StreamTarget[]>();
const listeners = new Set<() => void>();

export function normalizeName(name: string): string {
  return name
    .replace(/[™®©]/g, "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function buildIndex(list: Host[]): Map<string, StreamTarget[]> {
  const map = new Map<string, StreamTarget[]>();
  for (const host of list) {
    for (const app of host.apps) {
      const key = normalizeName(app.name);
      if (key === "") {
        continue;
      }
      const targets = map.get(key) ?? [];
      // One entry per host, even if a host lists two apps with the same name.
      if (!targets.some((t) => t.hostUuid === host.uuid)) {
        targets.push({ hostUuid: host.uuid, hostName: host.name, address: host.address, appName: app.name });
      }
      map.set(key, targets);
    }
  }
  return map;
}

/** Reload hosts and app lists from the backend. */
export async function refreshHosts(): Promise<void> {
  hosts = await getHosts();
  index = buildIndex(hosts);
  listeners.forEach((l) => l());
}

const NO_TARGETS: StreamTarget[] = [];

/**
 * Hosts that can stream the Steam game with this name. Returns the same
 * array until the hosts change (safe for useSyncExternalStore).
 */
export function getStreamTargets(steamName: string): StreamTarget[] {
  return index.get(normalizeName(steamName)) ?? NO_TARGETS;
}

/** All hosts, as last loaded. */
export function getAllHosts(): readonly Host[] {
  return hosts;
}

export function subscribeHosts(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
