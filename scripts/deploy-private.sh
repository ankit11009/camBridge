#!/bin/sh
# Backwards-compatible entry point. See docs/ec2.md.
set -eu
cd "$(dirname "$0")/.."
exec python3 scripts/private.py deploy
