# Moonrise — design

Moonrise is a Decky Loader plugin for the Steam Deck (and Steam's gamepad UI
on other Linux machines). It reads the app list of your GameStream hosts
(Moonshine, Sunshine, Apollo, …), matches those apps to games in your Steam
library, and adds each host that has a game to that game's "Play from" menu.
Picking it and pressing the big button streams the game from the host via
Moonlight.

Nothing needs to be installed on the host.

License: BSD-2-Clause. All code is written from scratch; MoonDeck (GPLv3) was
studied for behaviour only, no code is copied or translated from it.

## Goals

- A way to stream every game the host can stream from its Steam game page,
  also when the game is installed locally.
- Works with any GameStream-compatible host; no host-side companion.
- Streaming behaves like playing the game: its Steam Input setting applies,
  and it counts for "Recent Games".
- Quality good enough for the Decky plugin store.

## Non-goals (for now)

- Steam library entries for host apps that don't match a Steam game (they
  can be streamed from the Quick Access panel).
- Wake-on-LAN, host power control: Moonlight already sends WoL.
- Pairing: done once in the Moonlight GUI.
- Syncing play time back to the Steam game.

## Components

```
moonrise/
  plugin.json, package.json           Decky metadata, build (rollup via @decky/rollup)
  main.py                             Python backend (stdlib only), incl. the launcher script
  tests/test_backend.py               Unit tests for the backend's parsers
  src/
    index.tsx                         Plugin entry, lifecycle
    patches/gamePage.tsx              Finds Steam's play button on the game page
    patches/streamingClients.tsx      Moonlight hosts as "Play from" clients
    components/QuickAccess.tsx        Quick Access panel: hosts and their apps
    components/ConfirmStopStream.tsx  "Already streaming" dialog
    components/MoonIcon.tsx           Crescent moon icon
    lib/hosts.ts                      Hosts from the backend; name matching
    lib/selection.ts                  Selected "Play from" host per game
    lib/launcher.ts                   Hidden shortcut; starting and switching streams
    lib/recentPlay.ts                 Streamed games in "Recent Games"
    lib/settings.ts                   Plugin settings, stored by the backend
```

### Backend (`main.py`)

- **Hosts**: parse Moonlight's `Moonlight.conf`
  (`~/.var/app/com.moonlight_stream.Moonlight/config/Moonlight Game Streaming Project/`,
  plus the non-Flatpak path) for paired hosts: name, local/manual/remote
  addresses, the host's certificate (`srvcert`), and the client certificate
  + key.
- **App list**: `GET https://<host>:47984/applist?uniqueid=…&uuid=…` with the
  client cert (mutual TLS, `ssl` + `http.client`). The host's certificate is
  pinned to `srvcert` instead of disabling verification; a host without one
  is not contacted. Parse XML (`AppTitle`, `ID`). When a host can't be
  reached, the app list Moonlight cached in its config is used. Refreshed on
  plugin load, every 10 minutes and on demand.
- **Quit**: `GET /cancel` the same way, to quit the app the host is running
  (what Moonlight's "Quit" does).
- **Box art** for apps without a Steam game: read from Moonlight's box art
  cache.
- **Settings**: a JSON file in Decky's settings folder.
- **Launcher script**: written to the plugin's runtime folder (see Launching).
- No third-party Python packages.

### Matching (`lib/hosts.ts`)

Input: host apps (name per host); the Steam library from the client's app
store (owned apps, installed or not).

1. Normalized name match: lowercase, strip ™ ® © and accents, collapse
   punctuation and whitespace ("HELLDIVERS™ 2" ~ "Helldivers 2").
2. No fuzzy matching: titles like "Ori and the Blind Forest" and
   "... : Definitive Edition" both exist and must not collide.

Output: normalized name -> `[{host, appName}]`, one entry per host.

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
  offer to stop it (quit the app on the host and terminate the shortcut).

### Launching (`lib/launcher.ts`, launcher script in `main.py`)

Game mode only focuses windows of processes Steam itself launched, so we
launch through one hidden non-Steam shortcut that runs the launcher script
`moonrise-launch`, created on first use. Before each launch it's set up for
the game:

1. Name: `"<Game> (Moonlight)"`, shown in Steam's menu while streaming.
2. The game's Steam Input setting (Off / Default / On), so streaming behaves
   like playing the game itself.
3. Launch options carry the target, base64-encoded so any name survives
   Steam's command line:
   `MOONRISE=1 MOONRISE_STEAM_APPID=<id> MOONRISE_HOST=<b64> MOONRISE_APP=<b64> %command%`.
4. Start it with `SteamClient.Apps.RunGame`.

The script execs Moonlight's `stream <host> <app>`: the Flatpak if installed,
else `moonlight` from `PATH`, or `MOONRISE_MOONLIGHT` if set. It must exec
Moonlight; Steam won't focus the window otherwise.

- Steam opens the shortcut's page when it starts; that page shows the Steam
  game's page instead, and the extra history entry is dropped.
- The game's play button shows Steam's "launching" state while the shortcut
  starts.
- **One stream at a time**: since every stream uses the same shortcut,
  starting the stream that's already running just brings it to the front. A
  different stream asks first; on confirmation the shortcut is terminated,
  the app is quit on the host (a host runs one app at a time), and the new
  stream starts.
- If the shortcut disappears, it's recreated on the next launch. Per-game
  shortcuts from earlier versions are migrated away.

### Quick Access panel (`components/QuickAccess.tsx`)

- Per host: online status, and its apps as a cover grid. Games in the Steam
  library open their page; other apps stream directly.
- Refresh app lists.

## Open questions

- Host apps that match several Steam apps (e.g. demo + full game): ignored
  for now; first match wins.
- Manual matching for host apps whose name differs from the Steam game.

## Milestones

1. ~~**Button prototype**~~ (done; replaced by the "Play from" menu entry).
2. ~~**Backend**~~: hosts from Moonlight's config, applist over mutual TLS
   with the host certificate pinned, Moonlight's cached list as fallback.
3. ~~**Matching**~~ by normalized name; "Play from" entries only on matched
   games.
4. ~~**Launching**~~ via one hidden shortcut + the launcher script.
5. ~~**Quick Access panel**~~: hosts and their apps.
6. Store readiness: ~~README, screenshots~~, CI build, testing on SteamOS
   Stable and Beta.
