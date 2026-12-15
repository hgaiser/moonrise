/*
 * Which streaming client Moonrise launches: Moonlight or Nightjar.
 *
 * The choice is a setting, and only offered when both are installed. A
 * choice whose client was uninstalled falls back to Moonlight (the launcher
 * script does the same). Nightjar pairs separately from Moonlight, so a host
 * must be paired in both for the switch to work; Moonrise still lists hosts
 * from Moonlight's pairing.
 */
import { callable } from "@decky/api";
import { getSetting, putSetting } from "./settings";

export type ClientId = "moonlight" | "nightjar";

export interface Client {
  id: ClientId;
  name: string;
}

const getClients = callable<[], Client[]>("get_clients");

const KEY = "client";

let installed: Client[] = [];
const listeners = new Set<() => void>();

/** Look up the installed clients (the backend checks again each time). */
export async function refreshClients(): Promise<void> {
  installed = await getClients();
  listeners.forEach((l) => l());
}

/** The installed clients, as of the last refresh. */
export const installedClients = () => installed;

export function subscribeClients(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const hasBothClients = () => installed.some((c) => c.id === "moonlight") && installed.some((c) => c.id === "nightjar");

/**
 * A "Play from" entry's key: the host's uuid for Moonlight (as stored by
 * earlier versions), "nightjar:<uuid>" for Nightjar.
 */
export const entryKey = (client: ClientId, hostUuid: string) => client === "nightjar" ? `nightjar:${hostUuid}` : hostUuid;

export function parseEntryKey(key: string): { client: ClientId; hostUuid: string } {
  return key.startsWith("nightjar:")
    ? { client: "nightjar", hostUuid: key.slice("nightjar:".length) }
    : { client: "moonlight", hostUuid: key };
}

/** The chosen client; Moonlight unless Nightjar was picked. */
export function chosenClient(): ClientId {
  return getSetting<string>(KEY, "moonlight") === "nightjar" ? "nightjar" : "moonlight";
}

export function setChosenClient(id: ClientId): void {
  putSetting(KEY, id === "moonlight" ? null : id);
}

export const clientName = (id: ClientId) => (id === "nightjar" ? "Nightjar" : "Moonlight");
