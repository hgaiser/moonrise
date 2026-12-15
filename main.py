"""Moonrise backend: reads Moonlight's paired hosts and their app lists.

Hosts, client certificate and the hosts' pinned server certificates come from
Moonlight's own config file, so pairing stays Moonlight's job. App lists are
fetched from each host over GameStream's HTTPS API (mutual TLS with
Moonlight's client certificate). When a host can't be reached, the app list
Moonlight cached in its config is used instead.

Only the Python standard library is used, and only the parts bundled with
Decky's Python (no xml package, for example).
"""

import asyncio
import base64
import contextlib
import http.client
import json
import os
import re
import shutil
import ssl
import tempfile
import uuid
from typing import Any, Iterator

import decky

CONFIG_PATHS = [
    # Flatpak
    ".var/app/com.moonlight_stream.Moonlight/config/Moonlight Game Streaming Project/Moonlight.conf",
    # Native
    ".config/Moonlight Game Streaming Project/Moonlight.conf",
]
# Moonlight identifies itself with this fixed unique id; the host matches the
# client by its certificate.
CLIENT_UNIQUE_ID = "0123456789ABCDEF"
DEFAULT_HTTP_PORT = 47989
# GameStream's HTTPS port is the HTTP port minus 5.
HTTPS_PORT_OFFSET = 5
REQUEST_TIMEOUT = 3.0


def find_config() -> str | None:
    for rel in CONFIG_PATHS:
        path = os.path.join(decky.DECKY_USER_HOME, rel)
        if os.path.isfile(path):
            return path
    return None


SIMPLE_ESCAPES = {"a": "\a", "b": "\b", "f": "\f", "n": "\n", "r": "\r", "t": "\t", "v": "\v",
                  "\\": "\\", '"': '"', "'": "'", "?": "?", ";": ";", ",": ",", "=": "="}
HEX_DIGITS = "0123456789abcdefABCDEF"


def unescape(value: str) -> str:
    """Undo QSettings' INI escaping (\\n, \\", \\xHHHH, octal \\0..)."""
    out = []
    i = 0
    while i < len(value):
        c = value[i]
        if c != "\\" or i + 1 == len(value):
            out.append(c)
            i += 1
            continue
        n = value[i + 1]
        if n in SIMPLE_ESCAPES:
            out.append(SIMPLE_ESCAPES[n])
            i += 2
        elif n == "x":
            j = i + 2
            while j < len(value) and j < i + 6 and value[j] in HEX_DIGITS:
                j += 1
            out.append(chr(int(value[i + 2:j], 16)) if j > i + 2 else "x")
            i = j
        elif n in "01234567":
            j = i + 1
            while j < len(value) and j < i + 4 and value[j] in "01234567":
                j += 1
            out.append(chr(int(value[i + 1:j], 8)))
            i = j
        else:
            out.append(n)
            i += 2
    return "".join(out)


def parse_value(raw: str) -> str:
    """Decode a QSettings INI value: optional quotes, backslash escapes, @ByteArray()."""
    value = raw.strip()
    if len(value) >= 2 and value[0] == '"' and value[-1] == '"':
        value = value[1:-1]
    value = unescape(value)
    if value.startswith("@ByteArray(") and value.endswith(")"):
        value = value[len("@ByteArray("):-1]
    return value


def parse_config(path: str) -> dict[str, dict[str, str]]:
    """Parse a QSettings INI file into {section: {key: value}}."""
    sections: dict[str, dict[str, str]] = {}
    current: dict[str, str] = sections.setdefault("General", {})
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.rstrip("\n")
            if line.startswith("[") and line.endswith("]"):
                current = sections.setdefault(line[1:-1], {})
            elif "=" in line:
                key, value = line.split("=", 1)
                current[key.strip()] = parse_value(value)
    return sections


def read_hosts(config: dict[str, dict[str, str]]) -> list[dict[str, Any]]:
    """Extract paired hosts, with their addresses and cached app lists."""
    entries: dict[str, dict[str, str]] = {}
    for key, value in config.get("hosts", {}).items():
        index, sep, field = key.partition("\\")
        if sep:
            entries.setdefault(index, {})[field] = value

    hosts = []
    for index in sorted(entries, key=lambda i: int(i) if i.isdigit() else 0):
        e = entries[index]
        if not e.get("uuid") or not e.get("hostname"):
            continue

        addresses = []
        for kind in ("manual", "local", "remote"):
            address = e.get(f"{kind}address", "")
            if address:
                try:
                    port = int(e.get(f"{kind}port") or DEFAULT_HTTP_PORT) or DEFAULT_HTTP_PORT
                except ValueError:
                    # A damaged entry shouldn't hide the host's other addresses.
                    continue
                addresses.append({"address": address, "port": port})

        apps: dict[str, dict[str, Any]] = {}
        for field, value in e.items():
            parts = field.split("\\")
            if len(parts) == 3 and parts[0] == "apps":
                apps.setdefault(parts[1], {})[parts[2]] = value
        cached_apps = [
            {"id": int(a["id"]), "name": a["name"]}
            for a in apps.values()
            if a.get("name") and a.get("id", "").lstrip("-").isdigit() and a.get("hidden") != "true"
        ]

        hosts.append({
            "uuid": e["uuid"],
            "name": e["hostname"],
            "addresses": addresses,
            "server_cert": e.get("srvcert", ""),
            "cached_apps": cached_apps,
        })
    return hosts


def gamestream_get(address: str, port: int, path: str, cert_file: str, key_file: str, server_cert_pem: str) -> str:
    """GET a GameStream HTTPS endpoint, pinning the host's certificate; returns the XML body."""
    # Without the paired certificate the host can't be verified, so don't
    # talk to it (for the app list, the cached one is used instead).
    if not server_cert_pem:
        raise ssl.SSLError("Moonlight has no stored certificate for this host")
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    # The host's certificate is self-signed and not issued for its address;
    # instead it's compared to the one Moonlight stored when pairing.
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    context.load_cert_chain(cert_file, key_file)

    conn = http.client.HTTPSConnection(address, port - HTTPS_PORT_OFFSET, timeout=REQUEST_TIMEOUT, context=context)
    try:
        conn.connect()
        peer = conn.sock.getpeercert(binary_form=True)
        if peer != ssl.PEM_cert_to_DER_cert(server_cert_pem):
            raise ssl.SSLError("host certificate doesn't match the one Moonlight paired with")
        conn.request("GET", f"{path}?uniqueid={CLIENT_UNIQUE_ID}&uuid={uuid.uuid4().hex}")
        response = conn.getresponse()
        body = response.read()
    finally:
        conn.close()
    return body.decode("utf-8", "replace")


def check_status(xml: str) -> None:
    """Raise if a GameStream response's root status isn't 200."""
    status = re.search(r'<root[^>]*\bstatus_code="(\d+)"', xml)
    if status is None or status.group(1) != "200":
        message = re.search(r'status_message="([^"]*)"', xml)
        raise RuntimeError(f"host answered with status {status and status.group(1)}: {message and xml_unescape(message.group(1))}")


def fetch_applist(address: str, port: int, cert_file: str, key_file: str, server_cert_pem: str) -> list[dict[str, Any]]:
    """Fetch a host's app list."""
    return parse_applist(gamestream_get(address, port, "/applist", cert_file, key_file, server_cert_pem))


def quit_running_app(address: str, port: int, cert_file: str, key_file: str, server_cert_pem: str) -> None:
    """Quit the app the host is streaming (what Moonlight's "Quit" does)."""
    xml = gamestream_get(address, port, "/cancel", cert_file, key_file, server_cert_pem)
    check_status(xml)
    cancelled = re.search(r"<cancel>\s*(\d+)\s*</cancel>", xml)
    if cancelled is None or cancelled.group(1) == "0":
        raise RuntimeError("host didn't quit the app")


XML_ENTITIES = {"amp": "&", "lt": "<", "gt": ">", "quot": '"', "apos": "'"}


def xml_unescape(text: str) -> str:
    def replace(m: re.Match[str]) -> str:
        entity = m.group(1)
        if entity.startswith("#x") or entity.startswith("#X"):
            return chr(int(entity[2:], 16))
        if entity.startswith("#"):
            return chr(int(entity[1:]))
        return XML_ENTITIES.get(entity, m.group(0))
    return re.sub(r"&(#[xX][0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);", replace, text)


def parse_applist(xml: str) -> list[dict[str, Any]]:
    """Parse GameStream's /applist response (a flat, simple XML document)."""
    check_status(xml)
    apps = []
    for block in re.findall(r"<App>(.*?)</App>", xml, re.DOTALL):
        name = re.search(r"<AppTitle>(.*?)</AppTitle>", block, re.DOTALL)
        app_id = re.search(r"<ID>\s*(-?\d+)\s*</ID>", block)
        if name and app_id:
            apps.append({"id": int(app_id.group(1)), "name": xml_unescape(name.group(1)).strip()})
    return apps


BOXART_CACHE_PATHS = [
    # Flatpak
    ".var/app/com.moonlight_stream.Moonlight/cache/Moonlight Game Streaming Project/Moonlight/boxart",
    # Native
    ".cache/Moonlight Game Streaming Project/Moonlight/boxart",
]
HOST_UUID_PATTERN = re.compile(r"^[0-9a-fA-F-]{1,64}$")


def read_boxart(host_uuid: str, app_id: int) -> str | None:
    """Moonlight's cached box art for a host app, as a data: URL."""
    # Both values end up in a file path; only accept what Moonlight uses.
    if not HOST_UUID_PATTERN.match(host_uuid) or not isinstance(app_id, int):
        return None
    for rel in BOXART_CACHE_PATHS:
        path = os.path.join(decky.DECKY_USER_HOME, rel, host_uuid, f"{app_id}.png")
        try:
            with open(path, "rb") as f:
                return "data:image/png;base64," + base64.b64encode(f.read()).decode("ascii")
        except OSError:
            continue
    return None


LAUNCHER_NAME = "moonrise-launch"
# Run by Steam through the hidden per-game shortcuts. It must be a script that
# execs Moonlight: Steam (gamescope) only tracks and focuses windows of the
# process it started.
LAUNCHER_SCRIPT = """#!/bin/sh
# Moonrise launcher, started by Steam through a hidden Moonrise shortcut.
# The shortcut's launch options carry the target, base64-encoded so any app
# name survives Steam's command line:
#   MOONRISE_HOST=<base64> MOONRISE_APP=<base64> %command%
# Optional: MOONRISE_MOONLIGHT=<path> to use a specific Moonlight binary. By
# default the Flatpak is used if installed, else `moonlight` from PATH.
# MOONRISE_CLIENT=nightjar (set from Moonrise's client setting) streams with
# Nightjar instead, if it's installed: Flatpak first, else `nightjar` from PATH.
# Nightjar pairs separately from Moonlight, and selects the host by name or uuid.
host=$(printf '%s' "${MOONRISE_HOST:-}" | base64 -d) || exit 1
app=$(printf '%s' "${MOONRISE_APP:-}" | base64 -d) || exit 1
if [ -z "$host" ] || [ -z "$app" ]; then
\techo "moonrise-launch: MOONRISE_HOST and MOONRISE_APP must be set" >&2
\texit 1
fi
# SDL (Moonlight's stream window) opens Steam's on-screen keyboard when it
# starts text input under Steam on a Deck, which SDL 2 does by default when
# it creates a window. Steam's own keyboard (Steam + X) still works.
export SDL_ENABLE_SCREEN_KEYBOARD=0
if [ "${MOONRISE_CLIENT:-}" = nightjar ]; then
\thost_id=$(printf '%s' "${MOONRISE_HOST_ID:-}" | base64 -d 2>/dev/null)
\t[ -n "$host_id" ] || host_id=$host
\tif command -v flatpak >/dev/null 2>&1 && flatpak info io.github.ramazankara.nightjar >/dev/null 2>&1; then
\t\texec flatpak run --env=SDL_ENABLE_SCREEN_KEYBOARD=0 io.github.ramazankara.nightjar --host "$host_id" --app "$app"
\tfi
\tif command -v nightjar >/dev/null 2>&1; then
\t\texec nightjar --host "$host_id" --app "$app"
\tfi
\techo "moonrise-launch: Nightjar isn't installed, using Moonlight" >&2
fi
if [ -n "${MOONRISE_MOONLIGHT:-}" ]; then
\texec "$MOONRISE_MOONLIGHT" stream "$host" "$app"
fi
if command -v flatpak >/dev/null 2>&1 && flatpak info com.moonlight_stream.Moonlight >/dev/null 2>&1; then
\texec flatpak run --env=SDL_ENABLE_SCREEN_KEYBOARD=0 com.moonlight_stream.Moonlight stream "$host" "$app"
fi
# Natively installed Moonlight (e.g. from a distribution's packages).
exec moonlight stream "$host" "$app"
"""


CLIENTS = {
    "moonlight": ("Moonlight", "com.moonlight_stream.Moonlight", "moonlight"),
    "nightjar": ("Nightjar", "io.github.ramazankara.nightjar", "nightjar"),
}


def installed_clients() -> list[dict[str, str]]:
    """The streaming clients found (Flatpak, user or system, or on the PATH)."""
    found = []
    for client_id, (name, app_id, binary) in CLIENTS.items():
        flatpak_dirs = [
            os.path.join(decky.DECKY_USER_HOME, ".local/share/flatpak/app", app_id),
            os.path.join("/var/lib/flatpak/app", app_id),
        ]
        if any(os.path.isdir(d) for d in flatpak_dirs) or shutil.which(binary):
            found.append({"id": client_id, "name": name})
    return found


def install_launcher() -> str:
    """Write the launcher script (if outdated) and return its path."""
    path = os.path.join(decky.DECKY_PLUGIN_RUNTIME_DIR, LAUNCHER_NAME)
    try:
        with open(path, encoding="utf-8") as f:
            current = f.read()
    except OSError:
        current = None
    if current != LAUNCHER_SCRIPT:
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            f.write(LAUNCHER_SCRIPT)
        os.chmod(tmp, 0o755)
        os.replace(tmp, path)
    return path


@contextlib.contextmanager
def client_identity(general: dict[str, str]) -> Iterator[tuple[str, str] | None]:
    """Moonlight's client certificate and key as private temporary files, or None if unpaired."""
    cert, key = general.get("certificate", ""), general.get("key", "")
    if not cert or not key:
        yield None
        return
    with tempfile.TemporaryDirectory(dir=decky.DECKY_PLUGIN_RUNTIME_DIR) as tmp:
        cert_file, key_file = os.path.join(tmp, "client.crt"), os.path.join(tmp, "client.key")
        for file, content in ((cert_file, cert), (key_file, key)):
            fd = os.open(file, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "w") as f:
                f.write(content)
        yield cert_file, key_file


SETTINGS_FILE = "settings.json"


class Settings:
    """Moonrise's state, as a JSON object in Decky's settings folder."""

    def __init__(self) -> None:
        self.path = os.path.join(decky.DECKY_PLUGIN_SETTINGS_DIR, SETTINGS_FILE)
        self.lock = asyncio.Lock()
        self.values: dict[str, Any] = self._load()

    def _load(self) -> dict[str, Any]:
        try:
            with open(self.path, encoding="utf-8") as f:
                values = json.load(f)
            return values if isinstance(values, dict) else {}
        except FileNotFoundError:
            return {}
        except (OSError, ValueError) as e:
            decky.logger.error(f"Couldn't read settings, starting fresh: {e}")
            return {}

    def _save(self) -> None:
        os.makedirs(os.path.dirname(self.path), exist_ok=True)
        tmp = self.path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(self.values, f, indent=2, sort_keys=True)
        os.replace(tmp, self.path)

    async def set(self, key: str, value: Any) -> None:
        async with self.lock:
            if value is None:
                self.values.pop(key, None)
            else:
                self.values[key] = value
            self._save()


class Plugin:
    _settings: Settings | None = None

    def settings(self) -> Settings:
        # Created on first use: frontend calls may arrive before _main runs.
        if self._settings is None:
            self._settings = Settings()
        return self._settings

    async def get_settings(self) -> dict[str, Any]:
        """All stored settings."""
        return self.settings().values

    async def set_setting(self, key: str, value: Any) -> None:
        """Store one setting; None removes it."""
        await self.settings().set(key, value)

    async def get_boxart(self, host_uuid: str, app_id: int) -> str | None:
        """Moonlight's cached box art for a host app (data: URL), if any."""
        return await asyncio.to_thread(read_boxart, host_uuid, app_id)

    async def get_clients(self) -> list[dict[str, str]]:
        """Installed streaming clients: [{id, name}]."""
        return await asyncio.to_thread(installed_clients)

    async def get_launcher(self) -> str:
        """Path of the launcher script the hidden shortcuts run."""
        return install_launcher()

    async def get_hosts(self) -> list[dict[str, Any]]:
        """Paired hosts with their app lists (live if reachable, else cached)."""
        path = find_config()
        if path is None:
            decky.logger.warning("Moonlight config not found")
            return []

        config = parse_config(path)
        hosts = read_hosts(config)

        with client_identity(config.get("General", {})) as identity:
            async def resolve(host: dict[str, Any]) -> dict[str, Any]:
                errors = []
                if identity is not None:
                    for a in host["addresses"]:
                        try:
                            apps = await asyncio.to_thread(
                                fetch_applist, a["address"], a["port"], *identity, host["server_cert"])
                            return {"uuid": host["uuid"], "name": host["name"], "address": a["address"],
                                    "online": True, "apps": apps}
                        except Exception as e:  # noqa: BLE001 - any failure means "try the next address"
                            errors.append(f"{a['address']}: {e}")
                decky.logger.info(f"{host['name']}: using cached app list ({'; '.join(errors) or 'no client certificate'})")
                fallback = host["addresses"][0]["address"] if host["addresses"] else host["name"]
                return {"uuid": host["uuid"], "name": host["name"], "address": fallback,
                        "online": False, "apps": host["cached_apps"]}

            results = await asyncio.gather(*(resolve(h) for h in hosts))
        return list(results)

    async def quit_app(self, host_uuid: str) -> None:
        """Quit the app a host is running, like Moonlight's "Quit". Raises if that fails."""
        path = find_config()
        if path is None:
            raise RuntimeError("Moonlight config not found")
        config = parse_config(path)
        host = next((h for h in read_hosts(config) if h["uuid"] == host_uuid), None)
        if host is None:
            raise RuntimeError("host is no longer paired in Moonlight")

        with client_identity(config.get("General", {})) as identity:
            if identity is None:
                raise RuntimeError("Moonlight has no client certificate")
            errors = []
            for a in host["addresses"]:
                try:
                    await asyncio.to_thread(quit_running_app, a["address"], a["port"], *identity, host["server_cert"])
                    decky.logger.info(f"{host['name']}: quit the running app")
                    return
                except Exception as e:  # noqa: BLE001 - any failure means "try the next address"
                    errors.append(f"{a['address']}: {e}")
        raise RuntimeError(f"couldn't quit the app on {host['name']} ({'; '.join(errors) or 'no address'})")

    async def _main(self):
        self.settings()
        install_launcher()
        decky.logger.info("Moonrise loaded")

    async def _unload(self):
        decky.logger.info("Moonrise unloaded")
