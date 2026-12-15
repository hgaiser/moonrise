# Moonrise

A [Decky Loader](https://decky.xyz) plugin that lets you stream games from your
GameStream host (Sunshine, Apollo, Moonshine, …) with
[Moonlight](https://moonlight-stream.org), straight from the game's page in your
Steam library.

Moonrise reads the app list of the hosts you paired in Moonlight and matches those
apps to the games in your Steam library by name. For every match, the host shows
up in Steam's own **Play from** menu, next to "This device" and any Steam Remote
Play hosts. Pick it and the big button becomes **Stream from &lt;host&gt; (Moonlight)**.

![The Steam game page with Moonrise: the play button streams from a Moonlight host](docs/screenshots/game-page.png)

![Steam's "Play from" menu with the Moonlight host added by Moonrise](docs/screenshots/play-from-menu.png)

## Features

- **Uses Steam's own play button**: the selection is remembered per game, like
  Steam's own "Play from" choice.
- **Works with games that are installed locally**: switch between playing on this
  device and streaming from the menu.
- **Nothing to install on the host**: Moonrise uses Moonlight's pairing and the
  standard GameStream API. The host's certificate is pinned to the one Moonlight
  stored when pairing.
- **Works with your Steam Input settings**: streams run through a hidden Steam
  shortcut that gets the game's Steam Input setting, so streaming behaves like
  playing the game itself. Streamed games also move to the front of "Recent Games".
- **Quick Access panel**: lists every host with its apps, including apps that
  aren't in your Steam library, which you can stream from there.
- **Works offline**: if a host can't be reached, the app list Moonlight cached
  last time is used.

## Requirements

- Steam in Game Mode / Big Picture (Steam Deck, SteamOS, or another Linux
  distribution running Steam's gamepad UI) with
  [Decky Loader](https://decky.xyz).
- Moonlight, as the Flatpak (`com.moonlight_stream.Moonlight`) or installed
  natively (`moonlight` on the `PATH`).
- At least one host paired in Moonlight. Pairing is done once in the Moonlight
  app; Moonrise doesn't pair itself.

## Moonlight or Nightjar

If [Nightjar](https://github.com/RamazanKara/nightjar) is installed next to
Moonlight, the Quick Access panel shows a **Stream with** option to switch
between them. Nightjar pairs separately from Moonlight, so pair each host in
Nightjar too; Moonrise still reads the host list from Moonlight's pairing and
tells Nightjar which host to use by its uuid.

## Matching

Host apps are matched to Steam games by name, ignoring case, accents, ™/®/© and
punctuation, so "HELLDIVERS™ 2" on the host matches "Helldivers 2" in Steam.
There is deliberately no fuzzy matching: "Ori and the Blind Forest" and
"Ori and the Blind Forest: Definitive Edition" are different games. If a host app
doesn't show up on its game's page, rename it on the host to match the Steam name.

## Building

```sh
pnpm install
pnpm build          # writes dist/index.js
pnpm typecheck
```

`scripts/deploy.sh` builds, installs into the local Decky Loader
(`~/homebrew/plugins/Moonrise`) and reloads the plugin. See the comments in the
script for the one-time setup.

## How it works

See [docs/design.md](docs/design.md).

## License

BSD-2-Clause. See [LICENSE](LICENSE).
