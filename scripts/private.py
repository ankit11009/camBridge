#!/usr/bin/env python3
"""Operate one private CamBridge stack with Docker Compose and Python 3.10+."""
import argparse
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import ssl
import subprocess as sp
import sys
import time
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
PROJECT = "cambridge-private"
ENV = Path(".env.production")
RELAY = Path(".env.relay")
CERT = Path("certs/fullchain.pem")
KEY = Path("certs/privkey.pem")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def settings(path):
    require(path.is_file(), f"Missing {path}. See docs/ec2.md.")
    require(not path.stat().st_mode & 0o077, f"Run chmod 600 {path} first.")
    values = {}
    for n, line in enumerate(path.read_text().splitlines(), 1):
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        match = re.fullmatch(r"([A-Z][A-Z0-9_]*)=([a-zA-Z0-9_.,:/+@=-]*)", line)
        require(match and match[1] not in values,
                f"Invalid or duplicate entry in {path} line {n}. Use plain KEY=value.")
        values[match[1]] = match[2]
    return values


def relay_keys():
    keys = settings(RELAY)
    for field in ("WEBCAM_PUBLISH_KEY", "WEBCAM_READ_KEY"):
        require(re.fullmatch("[a-f0-9]{64}", keys.get(field, "")), f"Invalid {field}")
    require(keys["WEBCAM_PUBLISH_KEY"] != keys["WEBCAM_READ_KEY"], "Use distinct relay keys")
    return keys


def compose(*args, public_ip=None, **kwargs):
    cmd = ["docker", "compose", "-p", PROJECT, "--env-file", str(ENV),
           "-f", "docker-compose.prod.yml"]
    env = os.environ.copy()
    # Keep the deployment file authoritative even if a developer exported variables.
    for key in settings(ENV).keys() | {"CAMERA_HOSTS", "BIND_IP", "HTTPS_PORT",
                                      "DETECTION_CONFIDENCE", "MAX_STREAMS", "BACKEND_TARGET"}:
        env.pop(key, None)
    if public_ip is not None:
        env["CAMBRIDGE_PUBLIC_IP"] = public_ip
        cmd.extend(["-f", "docker-compose.public.yml"])
    elif RELAY.exists():
        for key in relay_keys():
            env.pop(key, None)
        cmd.extend(["--env-file", str(RELAY), "-f", "docker-compose.relay.yml"])
    return sp.run([*cmd, *args], check=True, env=env, **kwargs)


def validate_settings(cfg):
    for key in ("JWT_ACCESS_SECRET", "JWT_REFRESH_SECRET", "CRYPTO_KEY", "REGISTRATION_CODE"):
        require(len(cfg.get(key, "")) >= 32, f"Check {key} in {ENV}")
    require(len({cfg[k] for k in ("JWT_ACCESS_SECRET", "JWT_REFRESH_SECRET", "CRYPTO_KEY",
                                  "REGISTRATION_CODE")}) == 4, "Use independent production secrets")
    for key in ("POSTGRES_USER", "POSTGRES_DB"):
        require(re.fullmatch("[a-zA-Z_][a-zA-Z0-9_]*", cfg.get(key, "")), f"Invalid {key}")
    require(re.fullmatch("[A-Za-z0-9_-]{24,}", cfg.get("POSTGRES_PASSWORD", "")),
            "Choose a random URL-safe POSTGRES_PASSWORD of at least 24 characters.")
    require(cfg.get("BACKEND_TARGET", "detector") in ("runtime", "detector"), "Bad BACKEND_TARGET")
    require(int(cfg.get("MAX_STREAMS", "8")) > 0, "MAX_STREAMS must be positive")
    for host in filter(None, cfg.get("CAMERA_HOSTS", "").split(",")):
        ipaddress.ip_address(host)


def validate(cfg):
    validate_settings(cfg)
    bind = ipaddress.IPv4Address(cfg.get("BIND_IP", "127.0.0.1"))
    require(any(bind in ipaddress.ip_network(cidr) for cidr in
                ("127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10")),
            "Bind the dashboard to loopback or a private IPv4 address.")
    port = int(cfg.get("HTTPS_PORT", "8443"))
    origin = cfg.get("CORS_ORIGIN", "").split(",")[0]
    url = urlsplit(origin)
    require(url.scheme == "https" and url.hostname and not url.username and not url.path
            and 1 <= port <= 65535 and (url.port or 443) == port,
            "Set CORS_ORIGIN to the HTTPS origin including the published port.")
    require(CERT.is_file() and KEY.is_file(), "Missing TLS certificate or key.")
    require(not KEY.stat().st_mode & 0o077, f"Run chmod 600 {KEY} first.")
    ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER).load_cert_chain(CERT, KEY, password=lambda: b"")
    sp.run(["openssl", "x509", "-in", CERT, "-noout", "-checkend", "86400"], check=True)
    if RELAY.exists():
        relay_keys()
    return origin, url.hostname, str(bind), port


def check(cfg):
    validate(cfg)
    sp.run(["docker", "info", "--format", "{{.ServerVersion}}"], check=True)
    compose("config", "--quiet")
    print("Configuration accepted. Relay " + ("enabled." if RELAY.exists() else "disabled."))


def verify(cfg):
    origin, host, bind, port = validate(cfg)
    ca = Path("certs/ca.pem")
    if not ca.is_file():
        ca = CERT if host in ("localhost", "127.0.0.1") else None
    verify_site(origin, host, bind, port, ca)


def verify_site(origin, host, bind, port, ca=None):
    # Preserve the requested hostname for TLS even when probing a local binding.
    curl = ["curl", "--silent", "--show-error", "--noproxy", "*", "--max-time", "10",
            "--resolve", f"{host}:{port}:{bind}"]
    if ca:
        curl.extend(["--cacert", str(ca)])
    def fetch(path, *args):
        return sp.check_output([*curl, *args, origin + path], text=True)
    health = json.loads(fetch("/health", "--fail"))
    require(health.get("status") == "ok" and health.get("database") == "connected",
            "API or database unavailable")
    page = fetch("/cameras/check", "--fail", "-H", "Accept: text/html")
    require('id="root"' in page, "Frontend route failed")
    code = fetch("/cameras", "-o", os.devnull, "-w", "%{http_code}")
    require(code == "401", f"Unauthenticated camera request returned {code}, expected 401")
    print(f"Verified TLS, UI routing, API, PostgreSQL and anonymous access denial at {origin}.")


def deploy(cfg):
    check(cfg)
    compose("build")
    # Allow Nginx to resolve the new backend IP before waiting on proxy health.
    services = ["postgres", "backend"] + (["webcam"] if RELAY.exists() else [])
    compose("up", "-d", "--wait", "--wait-timeout", "240", *services)
    compose("up", "-d", "--no-deps", "--force-recreate", "--wait", "--wait-timeout",
            "120", "frontend")
    verify(cfg)
    compose("ps")


def digest(path):
    checksum = hashlib.sha256()
    with path.open("rb") as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b""):
            checksum.update(chunk)
    return checksum.hexdigest()


def manifest(folder, cfg):
    return {
        "format": 1,
        "key_id": hashlib.sha256(cfg["CRYPTO_KEY"].encode()).hexdigest(),
        "database": digest(folder / "database.dump"),
        "video": digest(folder / "recordings.tar"),
    }


def backup(cfg, folder):
    # A short maintenance window keeps clip files and database rows in sync.
    check(cfg)
    verify(cfg)
    require(not folder.is_relative_to(ROOT), "Choose a backup directory outside the checkout.")
    folder.mkdir(mode=0o700, parents=True, exist_ok=False)
    try:
        compose("stop", "frontend", "backend")
        with (folder / "database.dump").open("xb") as dest:
            compose("exec", "-T", "postgres", "pg_dump", "-Fc", "-U", cfg["POSTGRES_USER"],
                    "-d", cfg["POSTGRES_DB"], stdout=dest)
        with (folder / "recordings.tar").open("xb") as dest:
            compose("run", "--rm", "-T", "--no-deps", "--entrypoint", "tar", "backend",
                    "-C", "/data/recordings", "-cf", "-", ".", stdout=dest)
    finally:
        compose("start", "backend", "frontend")
    with (folder / "database.dump").open("rb") as source:
        compose("exec", "-T", "postgres", "pg_restore", "--list", stdin=source, stdout=sp.DEVNULL)
    (folder / "manifest.json").write_text(json.dumps(manifest(folder, cfg), indent=2) + "\n")
    print(f"Snapshot saved in {folder}. Store your configuration and keys separately.")
    for attempt in range(30):
        try:
            verify(cfg)
            break
        except (sp.CalledProcessError, ValueError):
            if attempt == 29:
                raise
            time.sleep(2)


def restore(cfg, folder):
    # Deliberately no in-place restore, no reset and no deleting existing volumes.
    check(cfg)
    require(json.loads((folder / "manifest.json").read_text()) == manifest(folder, cfg),
            "Backup integrity or CRYPTO_KEY mismatch")
    volumes = sp.check_output(["docker", "volume", "ls", "-q"], text=True).splitlines()
    require(not any(f"{PROJECT}_{v}" in volumes for v in ("pgdata", "recordings")),
            "Existing installation detected. Restore only on a clean host.")
    compose("build", "backend")
    compose("up", "-d", "--wait", "--wait-timeout", "120", "postgres")
    with (folder / "database.dump").open("rb") as source:
        compose("exec", "-T", "postgres", "pg_restore", "--single-transaction", "--no-owner",
                "--no-privileges", "-U", cfg["POSTGRES_USER"], "-d", cfg["POSTGRES_DB"], stdin=source)
    with (folder / "recordings.tar").open("rb") as source:
        compose("run", "--rm", "-T", "--no-deps", "--entrypoint", "tar", "backend",
                "-C", "/data/recordings", "--no-same-owner", "-xf", "-", stdin=source)
    print("Restored database and clips. Run deploy to start and verify the application.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["check", "deploy", "verify", "status", "backup",
                                           "restore", "enable-relay", "reader-url", "publisher-key",
                                           "registration-code"])
    parser.add_argument("directory", nargs="?", type=Path)
    args = parser.parse_args()
    folder = args.directory.resolve() if args.directory else None
    os.chdir(ROOT)
    os.umask(0o077)
    action = args.action
    if action in ("backup", "restore"):
        require(folder, "Specify a backup directory.")
    else:
        require(folder is None, "Unexpected directory argument.")
    cfg = settings(ENV)
    if action == "enable-relay":
        with RELAY.open("x") as out:
            out.write(f"WEBCAM_PUBLISH_KEY={secrets.token_hex(32)}\n")
            out.write(f"WEBCAM_READ_KEY={secrets.token_hex(32)}\n")
        print("Relay keys created. Deploy to enable the private RTSP input.")
    elif action in ("reader-url", "publisher-key", "registration-code"):
        require(not sys.stdout.isatty(), "Pipe this private value to a clipboard or publisher.")
        if action == "registration-code":
            print(cfg["REGISTRATION_CODE"])
        elif action == "reader-url":
            print("rtsp://reader:" + relay_keys()["WEBCAM_READ_KEY"] + "@webcam:8554/webcam")
        else:
            print(relay_keys()["WEBCAM_PUBLISH_KEY"])
    elif action == "status":
        compose("ps", "--all")
    elif action == "backup":
        backup(cfg, folder)
    elif action == "restore":
        restore(cfg, folder)
    else:
        {"check": check, "deploy": deploy, "verify": verify}[action](cfg)


if __name__ == "__main__":
    try:
        main()
    except sp.CalledProcessError as error:
        sys.exit(f"{error.cmd[0]} failed (exit {error.returncode}). Check the output above.")
    except (KeyError, OSError, ValueError) as error:
        sys.exit(f"CamBridge setup failed. {error}")
