/*
 * Starting a Moonlight stream for a Steam game.
 *
 * Game mode only focuses windows of processes Steam started, so we launch
 * through Steam: one hidden non-Steam shortcut runs the backend's launcher
 * script, which execs Moonlight. Before every launch the shortcut is set up
 * for the game: its name ("<Game> (Moonlight)", shown in Steam's menu while
 * streaming), the game's Steam Input setting, and the target (host address
 * and app name) in its launch options.
 *
 * Since the shortcut is shared, Moonrise remembers which game it streamed
 * and when (for the page redirect and the "Recent Games" order).
 */
import { callable } from "@decky/api";
import { findModuleExport } from "@decky/ui";
import { confirmStopStream } from "../components/ConfirmStopStream";
import { StreamTarget } from "./hosts";
import { chosenClient, ClientId, clientName } from "./client";
import { getSetting, putSetting } from "./settings";

/** Steam's launch source for "launched from the library UI". */
const LAUNCH_SOURCE = 100;
const SHORTCUT_NAME = "Moonlight (Moonrise)";

const getLauncher = callable<[], string>("get_launcher");
const quitApp = callable<[hostUuid: string], void>("quit_app");

const KEYS = {
  shortcut: "shortcut",
  lastLaunched: "lastLaunched",
  streamedAt: "streamedAt",
  launchedTarget: "launchedTarget",
};
/** Per-game shortcuts from earlier versions (Steam UI localStorage); migrated away. */
const LEGACY_SHORTCUTS_KEY = "moonrise.shortcuts";

/** App id of the hidden shortcut, if created. */
const shortcutId = () => getSetting<number | null>(KEYS.shortcut, null);
/** The Steam game streamed most recently. */
const lastLaunched = () => getSetting<number | null>(KEYS.lastLaunched, null);
/** What the shortcut was last launched with (see targetKey). */
const launchedTarget = () => getSetting<string | null>(KEYS.launchedTarget, null);
/** Steam app id -> when it was last streamed (unix seconds). */
const streamedAt = () => getSetting<Record<string, number>>(KEYS.streamedAt, {});

function base64(text: string): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForOverview(appId: number, timeoutMs = 5000): Promise<any> {
  for (let waited = 0; waited < timeoutMs; waited += 100) {
    const overview = appStore.GetAppOverviewByAppID(appId);
    if (overview) {
      return overview;
    }
    await sleep(100);
  }
  return null;
}

/** Create the hidden shortcut; removes it again on any failure. */
async function createShortcut(exe: string): Promise<number> {
  const appId = await SteamClient.Apps.AddShortcut(SHORTCUT_NAME, exe, "", "");
  if (typeof appId !== "number") {
    throw new Error("Steam didn't create the shortcut");
  }
  try {
    if (!await waitForOverview(appId)) {
      throw new Error("the new shortcut didn't show up in Steam");
    }
    collectionStore.SetAppsAsHidden([appId], true);
    return appId;
  } catch (e) {
    // Never leave half-made shortcuts behind.
    SteamClient.Apps.RemoveShortcut(appId);
    throw e;
  }
}

/** The hidden shortcut, created if missing, pointing at the launcher. */
async function ensureShortcut(): Promise<number> {
  const exe = await getLauncher();
  const existing = shortcutId();
  if (existing !== null && appStore.GetAppOverviewByAppID(existing)) {
    SteamClient.Apps.SetShortcutExe(existing, `"${exe}"`);
    return existing;
  }
  const created = await createShortcut(exe);
  putSetting(KEYS.shortcut, created);
  return created;
}

/** When each game was last streamed, as [Steam app id, unix seconds]. */
export function lastStreamTimes(): [number, number][] {
  return Object.entries(streamedAt()).map(([appId, time]) => [Number(appId), time]);
}

/** Whether this app id is Moonrise's hidden shortcut. */
export function isMoonriseShortcut(appId: number): boolean {
  return appId === shortcutId();
}

/** The Steam game a page for this app id should show instead, if any. */
export function steamAppForShortcut(appId: number): number | null {
  return appId === shortcutId() ? lastLaunched() : null;
}

/**
 * Earlier versions made one shortcut per game. Keep their last-played times
 * and remove them.
 */
export function migrateLegacyShortcuts(): void {
  let legacy: Record<string, number> = {};
  try {
    legacy = JSON.parse(localStorage.getItem(LEGACY_SHORTCUTS_KEY) ?? "{}");
  } catch {
    // Nothing to migrate.
  }
  const entries = Object.entries(legacy);
  if (entries.length === 0) {
    return;
  }
  const times = { ...streamedAt() };
  for (const [steamAppId, id] of entries) {
    const played = (appStore.GetAppOverviewByAppID(id) as any)?.rt_last_time_locally_played;
    if (typeof played === "number" && played > (times[steamAppId] ?? 0)) {
      times[steamAppId] = played;
    }
    if (appStore.GetAppOverviewByAppID(id)) {
      SteamClient.Apps.RemoveShortcut(id);
    }
  }
  putSetting(KEYS.streamedAt, times);
  localStorage.removeItem(LEGACY_SHORTCUTS_KEY);
}

/** Shortcut we just launched; Steam navigates to its page as it starts. */
let pendingLaunch: { shortcutId: number; until: number } | null = null;

/**
 * True once, if Steam is opening the page of a shortcut we launched in the
 * last few seconds. The caller then navigates back, so the history doesn't
 * end up with the game's page twice.
 */
export function consumeLaunchNavigation(appId: number): boolean {
  const match = pendingLaunch !== null && pendingLaunch.shortcutId === appId && Date.now() < pendingLaunch.until;
  if (match) {
    pendingLaunch = null;
  }
  return match;
}

/**
 * Give the shortcut the game's Steam Input setting (Off / Default / On, as
 * set in the game's controller properties), so streaming behaves like playing
 * the game itself.
 */
function copySteamInputSetting(steamAppId: number, shortcutId: number): void {
  const setting = appDetailsStore.GetAppDetails(steamAppId)?.eEnableThirdPartyControllerConfiguration;
  if (setting === undefined) {
    return;
  }
  if (appDetailsStore.GetAppDetails(shortcutId)?.eEnableThirdPartyControllerConfiguration !== setting) {
    SteamClient.Apps.SetThirdPartyControllerConfiguration(shortcutId, setting);
  }
}

/** Steam's game launch manager (internal); tracks launches in progress. */
interface LaunchManager {
  AddActiveLaunch(gameId: string, actionId: number): void;
  RemoveActiveLaunch(gameId: string): void;
  GetActiveLaunches(): Map<string, number>;
}

let launchManager: LaunchManager | null | undefined;

function getLaunchManager(): LaunchManager | null {
  if (launchManager === undefined) {
    launchManager = findModuleExport((e: any) =>
      typeof e?.AddActiveLaunch === "function" &&
      typeof e?.RemoveActiveLaunch === "function" &&
      typeof e?.GetActiveLaunches === "function") ?? null;
  }
  return launchManager ?? null;
}

/** Action id we register; Steam's own action ids are never 0. */
const MIRRORED_ACTION_ID = 0;

/**
 * Show the game's play button in its "launching" state (spinner) while the
 * hidden shortcut launches. Steam only tracks the shortcut's launch, so we
 * register the game as launching too, and remove it once Steam is done
 * launching the shortcut (or never started it).
 */
function mirrorLaunchState(steamAppId: number, shortcutGameId: string): void {
  const manager = getLaunchManager();
  if (manager === null) {
    return;
  }
  const key = String(steamAppId);
  manager.AddActiveLaunch(key, MIRRORED_ACTION_ID);

  const started = Date.now();
  let seen = false;
  const timer = setInterval(() => {
    const active = manager.GetActiveLaunches().has(shortcutGameId);
    seen ||= active;
    const elapsed = Date.now() - started;
    if ((seen && !active) || (!seen && elapsed > 5000) || elapsed > 60_000) {
      clearInterval(timer);
      // Only remove our own entry, not one from a real launch of the game.
      if (manager.GetActiveLaunches().get(key) === MIRRORED_ACTION_ID) {
        manager.RemoveActiveLaunch(key);
      }
    }
  }, 250);
}

/** The hidden shortcut's overview, if it's running right now. */
function runningShortcut(id: number): any {
  return SteamUIStore.RunningApps.find((app) => app.appid === id);
}

/** Stop the running shortcut (and so Moonlight) and wait until it's gone. */
async function stopShortcut(id: number, gameId: string, timeoutMs = 10_000): Promise<void> {
  SteamClient.Apps.TerminateApp(gameId, false);
  for (let waited = 0; waited < timeoutMs; waited += 200) {
    if (!runningShortcut(id)) {
      return;
    }
    await sleep(200);
  }
  throw new Error("the running stream didn't stop");
}

/** Identifies what the shortcut streams, to tell a relaunch from a new stream. */
const targetKey = (target: StreamTarget, client: ClientId) =>
  JSON.stringify([target.hostUuid, target.address, target.appName, client]);

/** The host (uuid) and app name of a stored target key, if it has them. */
function parseTargetKey(key: string | null): { hostUuid: string; appName: string } | null {
  try {
    const parsed = JSON.parse(key ?? "null");
    return Array.isArray(parsed) && parsed.length >= 3 ? { hostUuid: parsed[0], appName: parsed[2] } : null;
  } catch {
    return null;
  }
}

/** Steam Input "use the default setting" (EThirdPartyControllerConfiguration). */
const STEAM_INPUT_DEFAULT = 1;

/**
 * Stream an app from a Moonlight host. `steamAppId` is the Steam game it
 * matches, or null for host apps that aren't in the Steam library.
 */
export async function launchStream(
  steamAppId: number | null,
  name: string,
  target: StreamTarget,
  client: ClientId = chosenClient(),
): Promise<void> {
  const id = await ensureShortcut();

  // Only one stream at a time: every stream runs through the same shortcut,
  // so changing it while it runs would mislabel the running stream, and
  // RunGame wouldn't start the new one.
  const running = runningShortcut(id);
  if (running) {
    if (launchedTarget() === targetKey(target, client)) {
      // Same stream: let Steam bring it back to the front.
      SteamClient.Apps.RunGame(running.m_gameid, "", -1, LAUNCH_SOURCE);
      return;
    }
    const previous = parseTargetKey(launchedTarget());
    const runningName = previous?.appName ?? String(running.display_name ?? "").replace(/ \((Moonlight|Nightjar)\)$/, "");
    if (!await confirmStopStream(runningName || "Another app", name)) {
      return;
    }
    await stopShortcut(id, running.m_gameid);
    // Closing Moonlight leaves the app running on the host, and a host runs
    // one app at a time. Quit it there too, as the user just confirmed.
    if (previous !== null) {
      try {
        await quitApp(previous.hostUuid);
      } catch (e) {
        // Moonlight then asks to quit it itself.
        console.warn("[Moonrise] Couldn't quit the app on the host", e);
      }
    }
  }

  SteamClient.Apps.SetShortcutName(id, `${name} (${clientName(client)})`);
  if (steamAppId !== null) {
    copySteamInputSetting(steamAppId, id);
  } else {
    // Don't carry over the previous game's setting.
    SteamClient.Apps.SetThirdPartyControllerConfiguration(id, STEAM_INPUT_DEFAULT);
  }
  SteamClient.Apps.SetAppLaunchOptions(id, [
    "MOONRISE=1",
    ...(steamAppId !== null ? [`MOONRISE_STEAM_APPID=${steamAppId}`] : []),
    `MOONRISE_HOST=${base64(target.address)}`,
    `MOONRISE_APP=${base64(target.appName)}`,
    ...(client === "nightjar" ? ["MOONRISE_CLIENT=nightjar", `MOONRISE_HOST_ID=${base64(target.hostUuid)}`] : []),
    "%command%",
  ].join(" "));

  const overview = await waitForOverview(id);
  if (!overview) {
    throw new Error("the Moonrise shortcut is missing");
  }

  // null clears it, so the shortcut's page isn't redirected to an old game.
  putSetting(KEYS.lastLaunched, steamAppId);
  putSetting(KEYS.launchedTarget, targetKey(target, client));
  if (steamAppId !== null) {
    putSetting(KEYS.streamedAt, { ...streamedAt(), [String(steamAppId)]: Math.floor(Date.now() / 1000) });
  }

  pendingLaunch = { shortcutId: id, until: Date.now() + 10_000 };
  if (steamAppId !== null) {
    mirrorLaunchState(steamAppId, overview.m_gameid);
  }
  SteamClient.Apps.RunGame(overview.m_gameid, "", -1, LAUNCH_SOURCE);
}
