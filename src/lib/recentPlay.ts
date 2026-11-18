/*
 * Count streaming a game as playing it on this device.
 *
 * The Home screen's "Recent Games" row sorts by when a game was last played
 * on this device (`rt_last_time_locally_played`). Streaming runs Moonrise's
 * hidden shortcut, so Steam credits the shortcut, not the game. Moonrise
 * records when it streamed each game and gives the game the newer of the two.
 *
 * This only changes Steam's UI data on the Deck. Steam rewrites app data
 * whenever the client sends updates, so we listen for those updates too and
 * re-apply the times right after Steam has processed them.
 */
import { lastStreamTimes } from "./launcher";

export function syncLocalPlayTimes(): void {
  for (const [steamAppId, streamed] of lastStreamTimes()) {
    const game = appStore.GetAppOverviewByAppID(steamAppId) as any;
    if (game && (game.rt_last_time_locally_played ?? 0) < streamed) {
      game.rt_last_time_locally_played = streamed;
    }
  }
}

/** Keep play times in sync as Steam updates app data. Returns an undo function. */
export function syncLocalPlayTimesOnUpdates(): () => void {
  let pending: ReturnType<typeof setTimeout> | null = null;
  const sync = () => {
    pending = null;
    try {
      syncLocalPlayTimes();
    } catch (e) {
      console.error("[Moonrise] Syncing play times failed", e);
    }
  };

  // Steam's own listener applies the update; ours runs alongside it, so defer
  // until Steam is done.
  // Typed as returning void, but like Steam's other Register* calls it
  // returns a handle with unregister().
  const registration: { unregister?: () => void } | undefined = (SteamClient.Apps as any).RegisterForAppOverviewChanges(() => {
    if (pending === null) {
      pending = setTimeout(sync, 0);
    }
  });
  sync();

  return () => {
    if (pending !== null) {
      clearTimeout(pending);
    }
    registration?.unregister?.();
  };
}
