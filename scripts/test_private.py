"""Deployment preflight regression tests. No Docker host or live data required."""
import os
import shutil
import json
from pathlib import Path
import ssl
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import private


class DeploymentChecks(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(work.name)
        Path("scripts").mkdir()
        shutil.copy(private.ROOT / "scripts/init-private.sh", "scripts")
        self.init()
        self.cfg = private.settings(private.ENV)

    def init(self):
        return subprocess.run(
            ["sh", "scripts/init-private.sh"],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True,
        )

    def test_initialization_does_not_overwrite_private_material(self):
        self.assertEqual(private.validate(self.cfg)[1:], ("localhost", "127.0.0.1", 8443))
        key = private.KEY.read_bytes()
        with self.assertRaises(subprocess.CalledProcessError):
            self.init()
        self.assertEqual(private.settings(private.ENV), self.cfg)
        self.assertEqual(private.KEY.read_bytes(), key)

    def test_only_the_public_demo_can_omit_the_invitation(self):
        config = self.cfg.copy()
        del config["REGISTRATION_CODE"]
        private.validate_settings(config, public_demo=True)
        with self.assertRaisesRegex(ValueError, "REGISTRATION_CODE"):
            private.validate(config)

    def test_bad_bindings_keys_and_camera_addresses(self):
        for changes in [
            {"BIND_IP": "0.0.0.0"}, {"BIND_IP": "8.8.8.8"},
            {"CAMERA_HOSTS": "example.org"}, {"CORS_ORIGIN": "http://localhost:8443"},
            {"HTTPS_PORT": "443"}, {"BACKEND_TARGET": "wrong"},
            {"REGISTRATION_CODE": self.cfg["CRYPTO_KEY"]},
        ]:
            with self.subTest(changes=list(changes)), self.assertRaises(ValueError):
                private.validate(self.cfg | changes)
        private.ENV.chmod(0o644)
        with self.assertRaisesRegex(ValueError, "chmod"):
            private.settings(private.ENV)

    def test_key_must_match_certificate(self):
        original = private.KEY.read_bytes()
        for path in [private.KEY, private.CERT, private.ENV]:
            path.unlink()
        self.init()
        private.KEY.write_bytes(original)
        with self.assertRaises(ssl.SSLError):
            private.validate(self.cfg)

    def test_web_route_and_access_policy_are_verified(self):
        healthy = '{"status":"ok","database":"connected"}'
        page = '<div id="root"></div>'
        for responses in [[healthy, "404"], [healthy, page, "200"],
                          ['{"status":"ok","database":"disconnected"}']]:
            with patch("private.sp.check_output", side_effect=responses), self.assertRaises(ValueError):
                private.verify(self.cfg)

    def test_restore_refuses_a_changed_snapshot_before_starting_containers(self):
        folder = Path("copy")
        folder.mkdir()
        (folder / "database.dump").write_bytes(b"sample")
        (folder / "recordings.tar").write_bytes(b"archive")
        (folder / "manifest.json").write_text(json.dumps(private.manifest(folder, self.cfg)))
        (folder / "recordings.tar").write_bytes(b"corrupt")
        with patch("private.check"), patch("private.compose") as compose:
            with self.assertRaisesRegex(ValueError, "integrity"):
                private.restore(self.cfg, folder)
            compose.assert_not_called()
