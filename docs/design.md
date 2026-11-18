# Moonrise — design

Moonrise is a Decky Loader plugin for the Steam Deck. It reads the app list of
your GameStream hosts (Moonshine, Sunshine, Apollo, …), matches those apps to
games in your Steam library, and adds a Moonrise button next to Play on each
matched game's page. Pressing it streams the game from the host via Moonlight.

Nothing needs to be installed on the host.

License: BSD-2-Clause. All code is written from scratch; MoonDeck (GPLv3) was
studied for behaviour only, no code is copied or translated from it.

## Goals

- Button on the Steam game page for every game the host can stream, shown
  next to Play even when the game is installed locally.
- Works with any GameStream-compatible host; no host-side companion.
- Per-game controller configuration.
- Quality good enough for the Decky plugin store.

## Non-goals (for now)

- Shortcuts for host apps that don't match a Steam game (planned later).
- Wake-on-LAN, host power control: Moonlight already sends WoL.
- Pairing: done once in the Moonlight GUI.
- Syncing "last played" back to the Steam game.

## Components

```
moonrise/
  plugin.json, package.json        Decky metadata, build (rollup via @decky/rollup)
  main.py                          Python backend (stdlib only)
  bin/moonrise-launch              Shell wrapper run by the hidden shortcuts
  src/
    index.tsx                      Plugin entry, lifecycle
    patches/gamePage.tsx           Finds Steam's play button on the game page
    patches/streamingClients.tsx   Moonlight hosts as "Play from" clients
    components/MoonIcon.tsx        Crescent moon icon (+ stop variant)
    components/Settings.tsx        Quick-access panel: hosts, sync, overrides
    lib/hosts.ts                   Hosts from the backend; name matching
    lib/selection.ts               Selected "Play from" host per game
    lib/shortcuts.ts               Hidden per-game shortcut management
    lib/steam.ts                   Thin wrappers around SteamClient.Apps.*
```

### Backend (`main.py`)

- **Hosts**: parse Moonlight's `Moonlight.conf`
  (`~/.var/app/com.moonlight_stream.Moonlight/config/Moonlight Game Streaming Project/`,
  plus the non-Flatpak path) for paired hosts: name, local/manual/remote
  addresses, and the client certificate + key.
- **App list**: `GET https://<host>:47984/applist?uniqueid=…&uuid=…` with the
  client cert (mutual TLS, `ssl` + `http.client`). Pin the host's server cert
  from `Moonlight.conf` (`srvcert`) instead of disabling verification. Parse
  XML (`AppTitle`, `ID`). Verified working against Moonshine.
- **Box art** (later, for unmatched apps): `GET /appasset?appid=<id>&AssetType=2&AssetIdx=0`.
- Results are cached on disk so the button appears instantly; refreshed in the
  background on plugin load and on demand.
- No third-party Python packages.

### Matching (`lib/matcher.ts`)

Input: host apps (name per host); the Steam library from the client's app
store (owned apps, installed or not).

1. Manual override (settings) wins.
2. Exact name match.
3. Normalized match: lowercase, strip ™ ® ©, unify quotes/dashes, collapse
   punctuation and whitespace.
4. No fuzzy matching by default: titles like "Ori and the Blind Forest" and
   "... : Definitive Edition" both exist and must not collide.

Output: `steamAppId -> [{host, appName}]`. Unmatched host apps are listed in the
settings panel so the user can assign them manually.

### "Play from" menu (`patches/gamePage.tsx`, `patches/streamingClients.tsx`)

Moonlight hosts appear in Steam's own "Play from" menu (the arrow next to
Play/Install that Steam shows when a Remote Play host is available), and
behave like Steam's entries: pick "Gaming PC (Moonlight)", it gets the checkmark,
and the big button becomes "Stream from Gaming PC (Moonlight)" until another
entry is picked. The selection is per game and persists.

How:

- Steam's play button reads the game's overview: `per_client_data` lists the
  devices it can be played from and `selected_clientid` the one the big button
  acts on. The arrow appears when there's more than one client.
- `gamePage.tsx` finds Steam's play button on the game page (route patch, then
  following the components that carry the overview down to the ActionRow;
  the ActionRow's owner is patched in place because it also re-renders on its
  own) and wraps it in `MoonrisePlayButton`.
- `MoonrisePlayButton` passes Steam's button a Proxy of the overview with one
  extra client per Moonlight host that has the game (`clientid`
  `moonrise:<host uuid>`, display status "ready to stream"), and with our
  selection as `selected_clientid`. Steam's code then draws the arrow, menu,
  checkmark and Stream button itself, so the arrow also shows when Steam isn't
  running on the host.
- Two Steam calls are intercepted for `moonrise:` client ids:
  `SetStreamingClientForApp` (menu selection; picking a Steam entry clears
  ours) and `StreamGame` (the big button, which starts Moonlight).
- Games without a match are left untouched.

To do:

- The sticky play bar (shown when scrolling down the page) still shows Steam's
  unmodified state.
- While a Moonrise session for the game is running, the big button should
  offer to stop it: quit the app on the host (`moonlight quit <host>`) and
  terminate the hidden shortcut (`SteamClient.Apps.TerminateApp`).
- Selection is stored in the Steam UI's localStorage; move it to the plugin's
  settings.

### Launching (`lib/shortcuts.ts`, `bin/moonrise-launch`)

Game mode only focuses windows of processes Steam itself launched, so we
launch through a Steam shortcut:

1. On first press for a Steam game, create a non-Steam shortcut
   `"<Game> (Moonrise)"` whose exe is `bin/moonrise-launch`, and hide it from
   the library.
2. Store the target in its launch options, e.g.
   `MOONRISE_HOST=<host> MOONRISE_APP=<app> MOONRISE_STEAM_APPID=<id> %command%`.
   Updated before each launch (host or app name may change).
3. Start it with `SteamClient.Apps.RunGame`.
4. `moonrise-launch` execs `flatpak run com.moonlight_stream.Moonlight stream "$MOONRISE_HOST" "$MOONRISE_APP"`
   (or a configured Moonlight binary). It must be a shell script that execs
   Moonlight; Steam won't focus the window otherwise.

One hidden shortcut per game gives each game its own Steam controller layout,
set via the Steam button while streaming and applied on the next launch.

The plugin tracks its shortcuts by a marker in the launch options
(`MOONRISE=1`), not by name. Robustness rules:

- After `AddShortcut`, wait for the app overview, set the name explicitly and
  verify it; delete the shortcut on any failure so no duplicates are left.
- If a tracked shortcut disappears, recreate it on the next launch.
- "Remove all Moonrise shortcuts" in settings (may require a Steam restart).

### Settings (`components/Settings.tsx`)

- Hosts found in Moonlight's config, reachable or not, app count, last sync.
- Sync now.
- Unmatched host apps, each with "assign to Steam game…" (search the library).
- Matched apps, with "unlink" / "reassign".
- Moonlight path (Flatpak by default, custom binary optional).

Settings persist in the plugin's settings dir via the backend.

## Open questions

- Host apps that match several Steam apps (e.g. demo + full game): ignored
  for now; first match wins.

## Milestones

1. ~~**Button prototype**~~ (done; replaced by the "Play from" menu entry).
2. ~~**Backend**~~: hosts from Moonlight's config, applist over mutual TLS
   with the host certificate pinned, Moonlight's cached list as fallback.
3. ~~**Matching**~~ by normalized name; "Play from" entries only on matched
   games.
4. **Launching** via hidden per-game shortcut + `moonrise-launch`.
5. **Settings panel**: sync, overrides, host picker.
6. Store readiness: README, screenshots, error handling, CI build.
