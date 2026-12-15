/*
 * Moonlight hosts as entries in Steam's "Play from" menu.
 *
 * Steam's play button reads the game's overview: `per_client_data` lists the
 * devices the game can be played from (this Deck, Remote Play hosts) and
 * `selected_clientid` says which one the big button acts on. The arrow and
 * menu appear when there's more than one client.
 *
 * We give the play button a view of the overview with one extra client per
 * Moonlight host that has the game, and with our selection applied. Steam's
 * own code then draws the arrow, the menu entries, the checkmark and the
 * "Stream" button. Two Steam calls are intercepted for our clients:
 *  - SetStreamingClientForApp: selecting an entry in the menu;
 *  - StreamGame: pressing the big button with our entry selected.
 */
import { forwardRef, useMemo, useSyncExternalStore } from "react";
import { ClientId, clientName, entryKey, hasBothClients, installedClients, subscribeClients } from "../lib/client";
import { getStreamTargets, StreamTarget, subscribeHosts } from "../lib/hosts";
import { getSelectedHost, setSelectedHost, subscribeSelection } from "../lib/selection";

/* eslint-disable @typescript-eslint/no-explicit-any */

const CLIENT_ID_PREFIX = "moonrise:";
/**
 * Display status Steam reports for a Remote Play host that can stream the
 * game right away (observed on a live client); maps to the "Stream" action.
 */
const DISPLAY_STATUS_READY_TO_STREAM = 11;

export function clientIdFor(key: string): string {
  return CLIENT_ID_PREFIX + key;
}

/** The entry key (see entryKey) a Steam client id carries, if it's ours. */
export function hostFromClientId(clientId: unknown): string | null {
  return typeof clientId === "string" && clientId.startsWith(CLIENT_ID_PREFIX)
    ? clientId.slice(CLIENT_ID_PREFIX.length)
    : null;
}

function makeClient(target: StreamTarget, client: ClientId) {
  return {
    clientid: clientIdFor(entryKey(client, target.hostUuid)),
    client_name: `${target.hostName} (${clientName(client)})`,
    display_status: DISPLAY_STATUS_READY_TO_STREAM,
    status_percentage: 100,
    installed: true,
    is_available_on_current_platform: true,
  };
}

function proxyOverview(overview: any, targets: StreamTarget[], selectedHost: string | undefined): any {
  // One entry per host, or per host and client when both are installed.
  const kinds: ClientId[] = hasBothClients() ? ["moonlight", "nightjar"] : ["moonlight"];
  const clients = targets.flatMap((t) => kinds.map((k) => makeClient(t, k)));
  const selectedId = selectedHost !== undefined && clients.some((c) => c.clientid === clientIdFor(selectedHost))
    ? clientIdFor(selectedHost)
    : null;

  return new Proxy(overview, {
    get(target, prop, receiver) {
      if (prop === "per_client_data") {
        return [...Reflect.get(target, prop, receiver), ...clients];
      }
      if (prop === "selected_clientid" && selectedId !== null) {
        return selectedId;
      }
      // Everything else, including getters like selected_per_client_data and
      // methods like GetPerClientData, runs against the proxy and so sees
      // the two overrides above.
      return Reflect.get(target, prop, receiver);
    },
  });
}

interface Props {
  /** Steam's play button component this wraps. */
  inner: any;
  overview: any;
  [prop: string]: any;
}

/** Renders Steam's play button with Moonlight hosts added as clients. */
export const MoonrisePlayButton = forwardRef<unknown, Props>(function MoonrisePlayButton({ inner: Inner, overview, ...rest }, ref) {
  const appId: number = overview.appid;
  const name: string = overview.display_name;
  const selected = useSyncExternalStore(subscribeSelection, () => getSelectedHost(appId));
  const targets = useSyncExternalStore(subscribeHosts, () => getStreamTargets(name));
  const clients = useSyncExternalStore(subscribeClients, installedClients);

  const view = useMemo(
    () => (targets.length > 0 ? proxyOverview(overview, targets, selected) : overview),
    [overview, targets, selected, clients],
  );

  return <Inner {...rest} overview={view} ref={ref} />;
});

/** Global marker, so wrappers from earlier copies of the plugin are recognized too. */
const PLAY_BUTTON_MARK = Symbol.for("moonrise.playButton");
(MoonrisePlayButton as any)[PLAY_BUTTON_MARK] = true;

export function isMoonrisePlayButton(type: unknown): boolean {
  return (type as any)?.[PLAY_BUTTON_MARK] === true;
}

/**
 * Intercept Steam's client selection and stream calls for our clients.
 * Returns a function that restores the originals.
 */
export function interceptClientCalls(onStream: (appId: number, entryKey: string) => void): () => void {
  const apps = SteamClient.Apps as any;
  const originalSelect = apps.SetStreamingClientForApp;
  const originalStream = apps.StreamGame;

  apps.SetStreamingClientForApp = function (appId: number, clientId: string, ...rest: unknown[]) {
    const host = hostFromClientId(clientId);
    if (host !== null) {
      setSelectedHost(appId, host);
      return undefined;
    }
    // Picking one of Steam's own entries ends our selection.
    setSelectedHost(appId, null);
    return originalSelect.call(this, appId, clientId, ...rest);
  };

  apps.StreamGame = function (appId: number, clientId: string, ...rest: unknown[]) {
    const host = hostFromClientId(clientId);
    if (host !== null) {
      onStream(appId, host);
      return undefined;
    }
    return originalStream.call(this, appId, clientId, ...rest);
  };

  return () => {
    apps.SetStreamingClientForApp = originalSelect;
    apps.StreamGame = originalStream;
  };
}
