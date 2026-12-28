#!/usr/bin/env python3
"""Publish a camera-free demo with email and password signup on Lightsail."""
import argparse
import ipaddress
import os
import subprocess as sp
import sys
import time

import private


def public_ip():
    # Lightsail maps the public IPv4 to a private interface on this host.
    value = sp.check_output(["curl", "-4fsS", "--noproxy", "*", "--max-time", "10",
                             "https://checkip.amazonaws.com"], text=True).strip()
    ip = ipaddress.IPv4Address(value)
    private.require(ip.is_global and not ip.is_multicast, "Expected a public IPv4 address.")
    return str(ip)


def verify(ip):
    # Connect locally even on a VPS without NAT loopback. Keep the public
    # identity for Host and certificate validation. Never trust the private CA.
    redirect = sp.check_output([
        "curl", "-fsS", "--noproxy", "*", "--max-time", "10", "--resolve", f"{ip}:80:127.0.0.1",
        "-o", os.devnull, "-w", "%{http_code} %{redirect_url}", f"http://{ip}/login",
    ], text=True)
    private.require(redirect == f"308 https://{ip}/login", "Missing HTTP to HTTPS redirect.")
    private.verify_site(f"https://{ip}", ip, "127.0.0.1", 443)


def deploy(ip, cfg):
    private.validate_settings(cfg, public_demo=True)
    private.require(not cfg.get("CAMERA_HOSTS"), "Use a demo installation without real cameras.")

    def compose(*args):
        return private.compose(*args, public_ip=ip)

    compose("config", "--quiet")
    # Build sequentially on small instances, before changing the running stack.
    for service in ("backend", "frontend"):
        compose("build", service)
    compose("run", "--rm", "--no-deps", "frontend", "caddy", "validate",
            "--config", "/etc/caddy/Caddyfile")
    if private.RELAY.exists():
        private.compose("stop", "webcam")
    compose("up", "-d", "--no-build", "--wait", "--wait-timeout", "240", "postgres", "backend")
    try:
        compose("up", "-d", "--no-build", "--no-deps", "--wait", "--wait-timeout",
                "120", "frontend")
        print("Waiting for a publicly trusted certificate...", flush=True)
        for attempt in range(30):
            try:
                verify(ip)
                break
            except sp.CalledProcessError as exc:
                # A new certificate can take a little time to issue.
                if exc.returncode not in (7, 35, 60) or attempt == 29:
                    raise
                time.sleep(4)
        print(f"Check https://{ip}/login from outside the server before sharing it.")
    except (Exception, KeyboardInterrupt):
        print("Public checks failed. Stopping public access. See docs/public.md.", file=sys.stderr)
        compose("stop", "frontend")
        compose("logs", "--tail", "15", "frontend")
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["deploy", "verify"])
    args = parser.parse_args()
    os.chdir(private.ROOT)
    os.umask(0o077)
    ip = public_ip()
    if args.action == "verify":
        verify(ip)
    else:
        print(f"Public HTTPS address: https://{ip}", flush=True)
        deploy(ip, private.settings(private.ENV))


if __name__ == "__main__":
    try:
        main()
    except sp.CalledProcessError as error:
        sys.exit(f"{error.cmd[0]} failed (exit {error.returncode}). Check the output above.")
    except (KeyError, OSError, ValueError) as error:
        sys.exit(f"CamBridge setup failed. {error}")
