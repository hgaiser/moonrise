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

/** The installed clients. */
export const loadInstalledClients = () => getClients();

/** The chosen client; Moonlight unless Nightjar was picked. */
export function chosenClient(): ClientId {
  return getSetting<string>(KEY, "moonlight") === "nightjar" ? "nightjar" : "moonlight";
}

export function setChosenClient(id: ClientId): void {
  putSetting(KEY, id === "moonlight" ? null : id);
}

export const clientName = (id: ClientId) => (id === "nightjar" ? "Nightjar" : "Moonlight");
