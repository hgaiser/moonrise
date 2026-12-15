"""Tests for the backend's parsers (run: python3 -m unittest discover tests)."""

import os
import sys
import tempfile
import types
import unittest

# main.py imports Decky's module, which only exists inside Decky Loader.
sys.modules.setdefault("decky", types.SimpleNamespace(logger=None, DECKY_USER_HOME="", DECKY_PLUGIN_RUNTIME_DIR="",
                                                      DECKY_PLUGIN_SETTINGS_DIR=""))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import main  # noqa: E402


class UnescapeTest(unittest.TestCase):
    def test_simple_escapes(self):
        self.assertEqual(main.unescape(r"a\nb\tc\\d\"e"), 'a\nb\tc\\d"e')

    def test_hex_and_octal(self):
        self.assertEqual(main.unescape(r"\x2122"), "™")
        self.assertEqual(main.unescape(r"\101"), "A")

    def test_trailing_backslash_is_kept(self):
        self.assertEqual(main.unescape("abc\\"), "abc\\")


class ParseValueTest(unittest.TestCase):
    def test_quoted(self):
        self.assertEqual(main.parse_value('"hello, world"'), "hello, world")

    def test_byte_array(self):
        self.assertEqual(main.parse_value(r"@ByteArray(-----BEGIN\nX)"), "-----BEGIN\nX")


CONFIG = r"""[General]
certificate=@ByteArray(CERT)
key=@ByteArray(KEY)

[hosts]
1\uuid=208a3146-1515-49fa-a493-8bf01d486120
1\hostname=Gaming PC
1\localaddress=192.168.1.10
1\localport=47989
1\manualaddress=pc.example
1\manualport=not-a-port
1\srvcert=@ByteArray(SRV)
1\apps\1\id=11
1\apps\1\name=Portal 2
1\apps\2\id=12
1\apps\2\name=Hidden App
1\apps\2\hidden=true
1\apps\3\name=No Id
2\hostname=No Uuid
size=2
"""


class ConfigTest(unittest.TestCase):
    def setUp(self):
        fd, self.path = tempfile.mkstemp()
        with os.fdopen(fd, "w") as f:
            f.write(CONFIG)

    def tearDown(self):
        os.unlink(self.path)

    def test_general(self):
        general = main.parse_config(self.path)["General"]
        self.assertEqual((general["certificate"], general["key"]), ("CERT", "KEY"))

    def test_hosts(self):
        hosts = main.read_hosts(main.parse_config(self.path))
        self.assertEqual(len(hosts), 1)  # the host without a uuid is skipped
        host = hosts[0]
        self.assertEqual(host["name"], "Gaming PC")
        self.assertEqual(host["server_cert"], "SRV")
        # The manual address with a damaged port is skipped, the others kept.
        self.assertEqual(host["addresses"], [{"address": "192.168.1.10", "port": 47989}])
        self.assertEqual(host["cached_apps"], [{"id": 11, "name": "Portal 2"}])


class ApplistTest(unittest.TestCase):
    def test_apps(self):
        xml = """<?xml version="1.0" encoding="utf-8"?>
<root status_code="200">
<App><IsHdrSupported>0</IsHdrSupported><AppTitle>Baldur&apos;s Gate 3</AppTitle><ID>1</ID></App>
<App><AppTitle>HELLDIVERS&#8482; 2</AppTitle><ID>-2</ID></App>
<App><AppTitle>No Id</AppTitle></App>
</root>"""
        self.assertEqual(main.parse_applist(xml), [
            {"id": 1, "name": "Baldur's Gate 3"},
            {"id": -2, "name": "HELLDIVERS™ 2"},
        ])

    def test_error_status(self):
        xml = '<root status_code="401" status_message="The client is not authorized"></root>'
        with self.assertRaisesRegex(RuntimeError, "401.*not authorized"):
            main.parse_applist(xml)


class CancelTest(unittest.TestCase):
    def test_check_status(self):
        main.check_status('<root status_code="200"><cancel>1</cancel></root>')
        with self.assertRaises(RuntimeError):
            main.check_status("not xml")


class InstalledClientsTest(unittest.TestCase):
    def test_finds_user_flatpak(self):
        with tempfile.TemporaryDirectory() as home:
            os.makedirs(os.path.join(home, ".local/share/flatpak/app/io.github.ramazankara.nightjar"))
            old = main.decky.DECKY_USER_HOME
            main.decky.DECKY_USER_HOME = home
            try:
                ids = [c["id"] for c in main.installed_clients()]
            finally:
                main.decky.DECKY_USER_HOME = old
        self.assertIn("nightjar", ids)


if __name__ == "__main__":
    unittest.main()
