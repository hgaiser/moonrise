#!/bin/sh
# Build Moonrise, install it into the local Decky Loader and reload it.
#
# One-time setup (Decky owns ~/homebrew/plugins as root):
#   sudo install -d -o "$USER" -g "$USER" ~/homebrew/plugins/Moonrise
#   then copy the plugin in once (this script's first run does that) and let
#   Decky load it.
#
# Decky then makes the plugin folder and its plugin.json root-owned, but the
# files inside stay ours, so updates overwrite them in place. Changes to
# plugin.json, or new top-level files, need sudo.
#
# The reload restarts the plugin's backend and frontend. Pass --restart to
# restart all of Decky instead (needs sudo).
set -eu
cd "$(dirname "$0")/.."

pnpm -s build

dest="$HOME/homebrew/plugins/Moonrise"
if [ ! -d "$dest" ]; then
	echo "$dest is missing; see the one-time setup in $0." >&2
	exit 1
fi

if [ -w "$dest" ]; then
	# First install: the folder is still ours.
	cp -r dist plugin.json package.json main.py LICENSE "$dest/"
else
	# Update in place.
	find "$dest/dist" -mindepth 1 -delete
	cp -r dist/. "$dest/dist/"
	for f in package.json main.py LICENSE; do
		cat "$f" > "$dest/$f"
	done
	if ! cmp -s plugin.json "$dest/plugin.json"; then
		echo "Note: plugin.json changed; update it with: sudo cp plugin.json $dest/" >&2
	fi
fi
echo "Deployed to $dest."

if [ "${1:-}" = "--restart" ]; then
	sudo systemctl restart plugin_loader
	echo "Restarted Decky."
else
	node scripts/reload.mjs
fi
