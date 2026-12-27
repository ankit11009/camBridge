# Private installation and operations

For an EC2 or VPS host, follow the [deployment walkthrough](ec2.md). It covers private networking, SSH forwarding for an existing Mac RTSP feed, direct IP cameras, validation and recovery.

## New installation

Use an always-on Docker host with persistent storage and a route to the camera subnet. Keep it behind a LAN firewall or private VPN. Discovery uses UDP multicast on port 3702. Virtual networks, routers and Docker Desktop can block multicast. For those installations enter the ONVIF service URL or RTSP URL manually. A publicly hosted frontend alone cannot reach your cameras.

1. Install Docker Engine, a current Docker Compose plugin, Python 3.10 or newer, curl and OpenSSL. Run these commands from a clean checkout with Docker access. Use sudo for Docker operations if your server requires it. The operator commands always use the cambridge-private project. Confirm this is the intended installation before proceeding.
2. Run the following once. The script refuses to replace existing keys. It creates a 90-day self-signed localhost certificate and independent random credentials in private files.

~~~sh
sh scripts/init-private.sh
~~~

3. Open the private __.env.production__ file on the host. Add comma-separated literal camera IP addresses to __CAMERA_HOSTS__. Add each IP advertised by the ONVIF device, media service and stream. A blank list blocks direct camera connections. The optional relay only accepts its own reader address. Use a restricted viewer account on each camera. Restrict the backend's network egress to these cameras at the firewall too.
4. Keep the default 127.0.0.1 binding for host-only use. For LAN clients set __BIND_IP__ to the host's private address, set __CORS_ORIGIN__ to the exact HTTPS origin including the port and replace both files in __certs/__ with a certificate chain and matching private key trusted by your clients. Use the filenames __fullchain.pem__ and __privkey.pem__. Renew before expiry. Never reuse a key formerly tracked as auto.key. Never upload the environment file, password, key or camera URL to an issue.
5. The default detector image installs CPU PyTorch and checks the YOLO weights against a pinned SHA-256 digest. Allow time and disk space for this build. Choose __BACKEND_TARGET=runtime__ for a smaller video-only deployment. The detector will be unavailable in that image. Set __MAX_STREAMS__ for the CPU and disk available. The default limit of eight limits concurrent streams. Measure performance on your own host.
6. Run the production commands from the repository root. The optional relay file is included automatically when .env.relay exists. Use unquoted KEY=value lines with no spaces in the settings files and file mode 600 for private keys and environment files.

~~~sh
python3 scripts/private.py check
sh scripts/deploy-private.sh
python3 scripts/private.py verify
~~~

For a LAN deployment use a trusted hostname in CORS_ORIGIN and a system-trusted certificate or place the private CA certificate in certs/ca.pem. Only Nginx is published by default. The optional relay adds a loopback-only RTSP input. PostgreSQL has an internal network. Do not combine the development and production Compose files.

7. Open the configured URL with a browser that trusts the certificate. Create an account using the registration code from the private environment file. Rotate that code after provisioning trusted users. Recreate the backend and frontend after changing environment variables. Existing users keep their accounts. Do not use the old demo account.
8. Add one camera, connect, wait for moving video, record at least ten seconds and seek through the saved clip. Check that another account cannot see the camera. Test source loss and recovery. Test a restart before relying on the installation. Re-enable detection after each restart.

## Camera setup

| Source | What to enter | What to check |
|---|---|---|
| Mock | Camera name | The fixture plays locally without an external video service. |
| RTSP | A complete URL such as rtsp://192.168.1.35:554/live | Use the vendor's actual stream path and URL-encode embedded credentials. The backend must reach the camera. |
| ONVIF | Device service address and ONVIF credentials | Enable ONVIF, align the camera clock, check the media profile and permit each advertised IP. |
| MediaMTX | RTSP URL of a publisher you control | Use the [private relay](ec2.md#6-prove-the-camera-path-works) for an existing local RTSP publisher. The root mediamtx.yml is a separate development example that can activate a webcam. |

## Upgrading a database created by Prisma db push

Back up the database, recordings and original CRYPTO_KEY before switching images. Work on a restored copy first. Confirm volume identity and permissions. The backend runs as the node user and needs write access at /data/recordings. Using the wrong Compose project name creates new volumes. A fresh database needs no manual baseline.

1. Stop all writes. Identify the original database and recordings volume. Remove or disable the legacy demo user after preserving any data owned by that account. Rotate access and refresh secrets. Old cameras may have been stored with development encryption keys. Preserve the original key until credentials are safely re-entered or migrated.
2. With the earlier checkout and DATABASE_URL pointing at the restored database, compare its schema to the original Prisma schema. Confirm it matches migration 0001_initial. Review every difference. Only when identical, from the new backend directory with npm dependencies installed and the same DATABASE_URL, mark that initial migration as applied.

~~~sh
npx prisma migrate resolve --applied 0001_initial
npx prisma migrate deploy
npx prisma migrate diff --from-schema-datasource prisma/schema.prisma --to-schema-datamodel prisma/schema.prisma --exit-code
~~~

3. Verify the migrated copy, sign in and check multiple historical recordings before applying the procedure to the original. Older versions could substitute a sample MP4 for unavailable footage. Treat those clips as unverified. If the comparison fails, stop and reconcile the differences on a copy. Never use migrate reset on this database.

## Maintenance

- Inspect service health with `python3 scripts/private.py status` and recent logs with `docker logs --tail 100 cambridge-private-backend-1`. GET /health verifies database connectivity. It cannot confirm a specific camera or model is working.
- The application runs a single backend with process-local connection and recording state. Do not start multiple backends against the database. A restart marks interrupted recordings failed. A manual disconnect stops a recording. Deleting a camera removes its history and clips. Daily retention removes finished clips older than seven days. Keep independent copies of important evidence.
- Monitor disk space, CPU, failed recordings, downtime and certificate expiry. Estimate storage from the measured bitrate and recording duty cycle. At 2 Mb/s, one hour of video is about 900 MB. Event metadata is separate from video retention. Plan database maintenance according to your retention requirements.
- Back up before changing versions. Finish recording and allow for downtime while the API and frontend are stopped. Use an encrypted location outside the repository. Keep the environment files and TLS material separately in an encrypted backup.

~~~sh
python3 scripts/private.py backup "$HOME/cambridge-backups/$(date -u +%Y%m%d-%H%M%S)"
~~~

- Follow the [recovery procedure](ec2.md#7-back-up-and-upgrade) on a clean host. Keep the original CRYPTO_KEY. Test login, video playback and reconnection before switching over. The restore command accepts only snapshots produced by this backup command. Never use down -v on a live installation.
- Sessions use signed tokens. Logout clears browser state and media cookies. An already copied token remains usable until expiry. Shared or public service would require stronger session revocation, user administration and independent review. Protect the machine and limit shell access because the media process needs its input URL.

## Troubleshooting

| Symptom | First checks |
|---|---|
| 401 on HLS or MP4 | Log in again, verify same-origin HTTPS, and confirm the browser permits cookies. Copied media URLs require authentication. |
| 404 after disconnect | This is expected for a stopped feed. Check source connectivity and the camera status before retrying. |
| Connection rejected | Check CAMERA_HOSTS, credentials, RTSP TCP support, stream limit and routes from the backend container. |
| Registration denied | Check the current private registration code. |
| Detection unavailable | Check the detector build target, model checksum and a valid video frame. Slow CPU inference can skip samples. |
| Backend fails to start | Check migration history, PostgreSQL health, encryption settings and write permission on the recording volume. |
