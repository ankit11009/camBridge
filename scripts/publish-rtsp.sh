#!/bin/sh
# Run on the source machine. Only the publish key crosses SSH on stdin.
set -eu
command -v ffmpeg >/dev/null || { echo "Install FFmpeg on the publishing computer." >&2; exit 1; }
if [ -t 0 ]; then
  echo "Pipe the server's publisher-key command into this script. See docs/ec2.md." >&2
  exit 1
fi
IFS= read -r key
case "$key" in *[!a-f0-9]*|'') echo "Invalid publisher key" >&2; exit 1;; esac
[ "${#key}" -eq 64 ] || { echo "Expected a 64-character publisher key." >&2; exit 1; }
case "${1:-}" in
  --test) set -- -re -f lavfi -i testsrc2=size=640x360:rate=15 -c:v libx264 -threads 2 -pix_fmt yuv420p -g 15 -preset veryfast -tune zerolatency ;;
  '') set -- -rtsp_transport tcp -timeout 10000000 -i "${CAMBRIDGE_SOURCE:-rtsp://127.0.0.1:8554/webcam}" -c:v copy ;;
  *) echo "Usage: publish-rtsp.sh [--test]" >&2; exit 1 ;;
esac
echo "Forwarding video to the local SSH tunnel on 18554. Stop with Ctrl+C." >&2
# Keep URLs and embedded passwords out of logs. Do not run under shell tracing.
if ! ffmpeg -nostdin -loglevel quiet "$@" -an -f rtsp -rtsp_transport tcp "rtsp://publisher:$key@127.0.0.1:18554/webcam"; then
  echo "Stream stopped. Check the local source, SSH tunnel and relay. Try --test first." >&2
  exit 1
fi
