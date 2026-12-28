"""Public configuration and failure handling, without using public ACME."""
from subprocess import CalledProcessError
import unittest
from unittest.mock import call, patch

import private
import public


class PublicChecks(unittest.TestCase):
    def test_detects_only_a_single_public_ipv4(self):
        with patch("public.sp.check_output", return_value="1.2.3.4\n"):
            self.assertEqual(public.public_ip(), "1.2.3.4")
        for raw in ["127.0.0.1", "10.0.0.5", "100.64.0.1", "224.1.1.1", "0.0.0.0",
                    "::1", "example.org", "1.2.3.4\nother"]:
            with self.subTest(raw=raw), patch("public.sp.check_output", return_value=raw):
                with self.assertRaises(ValueError):
                    public.public_ip()

    @patch("private.settings", return_value={"CORS_ORIGIN": "https://localhost:8443"})
    @patch("private.sp.run")
    def test_public_compose_does_not_inherit_relay_or_override_origin(self, run, settings):
        with patch.dict("os.environ", CAMBRIDGE_PUBLIC_IP="wrong", CORS_ORIGIN="bad"), \
                patch("private.RELAY") as relay:
            relay.exists.return_value = True
            private.compose("config", "--quiet", public_ip="1.2.3.4")
        cmd = run.call_args.args[0]
        self.assertIn("docker-compose.public.yml", cmd)
        self.assertNotIn("docker-compose.relay.yml", cmd)
        env = run.call_args.kwargs["env"]
        self.assertNotIn("CORS_ORIGIN", env)
        self.assertEqual(env["CAMBRIDGE_PUBLIC_IP"], "1.2.3.4")

    @patch("public.private.verify_site")
    @patch("public.sp.check_output")
    def test_checks_redirect_and_uses_system_trust(self, redirect, check):
        redirect.return_value = "200 "
        with self.assertRaises(ValueError):
            public.verify("1.2.3.4")
        check.assert_not_called()
        redirect.return_value = "308 https://1.2.3.4/login"
        public.verify("1.2.3.4")
        check.assert_called_once_with("https://1.2.3.4", "1.2.3.4", "127.0.0.1", 443)

    @patch("public.private.compose")
    def test_rejects_missing_secrets_before_build(self, compose):
        with self.assertRaisesRegex(ValueError, "JWT_ACCESS_SECRET"):
            public.deploy("1.2.3.4", {})
        compose.assert_not_called()

    @patch("public.private.validate_settings")
    @patch("public.private.compose")
    @patch("public.verify", side_effect=ValueError("Anonymous access was allowed"))
    def test_failed_access_check_stops_frontend(self, verify, compose, validated):
        with patch("public.private.RELAY") as relay:
            relay.exists.return_value = True
            with self.assertRaisesRegex(ValueError, "Anonymous"):
                public.deploy("1.2.3.4", {})
        self.assertIn(call("stop", "webcam"), compose.call_args_list)
        self.assertIn(call("stop", "frontend", public_ip="1.2.3.4"), compose.call_args_list)

    @patch("public.private.validate_settings")
    @patch("public.private.compose")
    @patch("public.time.sleep")
    @patch("public.verify", side_effect=[CalledProcessError(35, ["curl"]), None])
    def test_waits_for_acme_before_reporting_success(self, verify, sleep, compose, validated):
        public.deploy("1.2.3.4", {})
        self.assertEqual(verify.call_count, 2)
        sleep.assert_called_once()
        self.assertNotIn(call("stop", "frontend", public_ip="1.2.3.4"), compose.call_args_list)
