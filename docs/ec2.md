# CamBridge on EC2 or a VPS

Deploy one private installation on an Ubuntu server. You can keep the RTSP publisher that already works on your Mac. You will build the server, send it a test pattern, switch to your camera and recover a saved clip.

**Choose the path first.** If the server already reaches the camera over a private network, use the direct path. If the working camera URL starts with `rtsp://localhost` or `rtsp://127.0.0.1` on your Mac, use the relay path. An EC2 process cannot read your Mac's loopback interface.

| Path | What stays running | What CamBridge reads |
|---|---|---|
| Mac webcam via relay | Mac, existing H.264 RTSP publisher, SSH tunnel and FFmpeg forwarder | The authenticated MediaMTX reader URL inside Docker |
| Direct private camera | Camera and private route from Docker to the camera | A literal camera IP on the server's allowlist |
| MOCK | Server only | Bundled video for testing. It never activates a webcam. |

## 1. Follow the request and video

~~~mermaid
flowchart TD
    W["Mac webcam"] --> M["Existing RTSP publisher"]
    M --> F["FFmpeg on Mac"]
    F -->|SSH tunnel on 18554| R["Private MediaMTX relay"]
    R -->|RTSP over TCP| B["CamBridge backend and FFmpeg"]
    C["Camera on private network"] -->|Direct RTSP alternative| B
    B --> D["PostgreSQL metadata"]
    B --> V["MP4 volume"]
    B --> H["Live HLS segments"]
    H --> P["Authenticated media endpoint"]
    V --> P
    P --> N["Nginx on server"]
    N -->|HTTPS through SSH on 8443| U["Browser on Mac"]
~~~

The two SSH forwards serve different purposes. Your browser opens the local end of port 8443 to reach Nginx. Your Mac's FFmpeg opens the local end of 18554 to send the camera stream. Docker binds both listeners to the server’s loopback address. The relay gives its publisher and reader different passwords and permissions. The API checks ownership before serving HLS, events or recordings. The detector is optional.

## 2. Prepare an Ubuntu host

**Why** — FFmpeg, the API and the recording volume must remain available after a browser closes. This deployment runs one backend because its live stream and recording state is held in memory.

**On AWS or your VPS provider**

1. Use a fresh Ubuntu 24.04 LTS x86-64 machine for this walkthrough. Supply a key pair you control and persistent encrypted storage. For one test feed, try 2 vCPUs, 4 GiB RAM and 40 GiB of disk with the video-only build. Treat these as starting estimates. Measure under your actual workload before enabling inference or adding cameras. Review cost and volume deletion settings before launching.
2. For this SSH design, allow inbound TCP 22 from your own IP address or trusted management network. Keep 5173, 5004, 5432, 8443, 8554 and 18554 closed to the internet. Permit outbound network access needed for installation, and limit camera connections to approved private destinations.
3. Keep the private key on your Mac. Verify the SSH host fingerprint with the provider before accepting a first connection. Use the [AWS launch guide](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/EC2_GetStarted.html) and [security group reference](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/security-group-rules-reference.html) for provider-specific controls.

**On your Mac**, add a host alias to `~/.ssh/config`. Replace the example host and key path. A non-AWS image may use a different login name.

~~~sshconfig
Host cambridge-vps
    HostName YOUR_SERVER_ADDRESS
    User ubuntu
    IdentityFile ~/.ssh/cambridge.pem
    IdentitiesOnly yes
    ServerAliveInterval 30
    ServerAliveCountMax 3
~~~

~~~sh
chmod 600 ~/.ssh/cambridge.pem
ssh cambridge-vps
~~~

**On the server**, install the tools. These commands assume a fresh Ubuntu host. On an existing Docker host, check the installed versions first and preserve the current setup. See the [Docker Ubuntu installation guide](https://docs.docker.com/engine/install/ubuntu/).

~~~sh
sudo apt-get update
sudo apt-get install -y ca-certificates curl git openssl python3
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | sudo tee /etc/apt/sources.list.d/docker.list
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
sudo docker compose version
sudo docker info --format '{{.ServerVersion}}'
~~~

**Check your understanding.** The first check confirms that the Compose command exists. The second asks the Docker daemon for its version. If you can run Docker without sudo, omit sudo from the project commands below.

## 3. Create private settings once

**On the server**, run this only for a new installation. An existing database needs its original key and the [upgrade procedure](operations.md#upgrading-a-database-created-by-prisma-db-push). The development database on a Mac is separate.

~~~sh
cd "$HOME"
git clone https://github.com/ankit11009/camBridge.git
cd camBridge
git rev-parse HEAD
BACKEND_TARGET=runtime sh scripts/init-private.sh
~~~

This creates a 90-day localhost certificate, its private key and a private `.env.production` file. The runtime image skips the large model download so you can verify video first. For CPU person detection, change `BACKEND_TARGET=runtime` to `BACKEND_TARGET=detector` and deploy again. The app checks the model digest during the build.

| Setting | Why it exists |
|---|---|
| POSTGRES_PASSWORD | Allows the backend to connect to its dedicated database. Changing the file does not rotate the password of an existing database. |
| JWT_ACCESS_SECRET and JWT_REFRESH_SECRET | Sign short-lived access credentials and refresh credentials independently. |
| CRYPTO_KEY | Recovers stored camera connection settings. Losing it can require re-entering camera credentials. |
| REGISTRATION_CODE | Restricts who can create an account. Change it and redeploy after onboarding. |
| BIND_IP and HTTPS_PORT | Keep the listener at 127.0.0.1 on port 8443 for this SSH setup. |
| CORS_ORIGIN | Use https://localhost:8443 in the browser so the origin matches. |
| CAMERA_HOSTS | Authorizes specific IP addresses for direct camera connections. The relay has its own restricted endpoint. |

Keep an encrypted, off-host copy of the settings and private keys. Use simple unquoted KEY=value lines in the generated files. Never paste secrets into a ticket, chat, code or screenshot.

### A. Existing Mac webcam

**On the server**, enable the optional relay once.

~~~sh
python3 scripts/private.py enable-relay
~~~

This creates `.env.relay` with two independent credentials. Store it with the other private settings. Leave CAMERA_HOSTS empty for a relay-only installation. No setup command starts a camera. The separate development example in the root mediamtx.yml is unnecessary on this server.

### B. Direct private network

Skip enable-relay. In `.env.production`, set `CAMERA_HOSTS=10.8.0.15` using the actual camera IP. Separate multiple IPs with commas and no spaces. For ONVIF, include each approved address that the device returns. A private IP requires an actual route, such as a VPN between the camera network and your server. An allowlist by itself cannot create that route. If multicast discovery does not cross the VPN, use the device service address directly.

## 4. Deploy and check

**On the server**, from `~/camBridge`, run the following.

~~~sh
sudo python3 scripts/private.py check
sudo sh scripts/deploy-private.sh
sudo python3 scripts/private.py status
~~~

The check reads the private settings, verifies the listener address, TLS key pair, certificate lifetime and Docker configuration. Deployment builds the images. PostgreSQL starts with a persistent volume. The backend validates settings, applies Prisma migrations and starts the API. The frontend is recreated so Nginx resolves the current backend container. [Compose health dependencies](https://docs.docker.com/compose/how-tos/startup-order/) control the startup sequence.

A successful deployment reports a valid HTTPS response, a working frontend route, database connectivity and HTTP 401 for an anonymous camera request. You should see three services, or four if you enabled the relay. The relay has no separate container health probe. Confirm live media in step 6.

~~~sh
python3 scripts/private.py verify
curl --cacert certs/fullchain.pem https://localhost:8443/health
~~~

Look for `"database":"connected"`. This checks the application and database. A physical camera can still be offline.

## 5. Open the dashboard from your Mac

**Mac Terminal 1** — keep this [SSH forwarding session](https://man.openbsd.org/ssh.1#L) open. Use only the 8443 forward for the direct-camera path.

~~~sh
ssh -N -o ExitOnForwardFailure=yes \
  -L 127.0.0.1:8443:127.0.0.1:8443 \
  -L 127.0.0.1:18554:127.0.0.1:18554 cambridge-vps
~~~

A quiet terminal is normal. In each forward, the first address belongs to your Mac. The second belongs to the VPS. This is why localhost now works even though the Docker stack lives elsewhere.

**Mac Terminal 2** — copy only the public certificate over your verified SSH connection and check the dashboard route.

~~~sh
scp cambridge-vps:camBridge/certs/fullchain.pem "$HOME/cambridge-localhost.pem"
curl --cacert "$HOME/cambridge-localhost.pem" https://localhost:8443/health
openssl x509 -in "$HOME/cambridge-localhost.pem" -noout -fingerprint -sha256
ssh cambridge-vps 'openssl x509 -in ~/camBridge/certs/fullchain.pem -noout -fingerprint -sha256'
~~~

Compare fingerprints. For this private test, trust only the matching localhost certificate for SSL in your Mac login keychain, or install a certificate from your trusted private CA. Do not import the server private key. Remove temporary trust when retiring the installation. Renew the certificate before its 90-day expiration and check the new fingerprint. A certificate for a different hostname requires a matching origin and tunnel configuration.

Open [https://localhost:8443](https://localhost:8443). To register, copy the code privately to the Mac clipboard, paste it into the registration form and clear the clipboard. Do this only in a trusted session with clipboard history and synchronization disabled.

~~~sh
ssh cambridge-vps 'cd ~/camBridge && python3 scripts/private.py registration-code' | tr -d '\n' | pbcopy
~~~

Once pasted, clear the clipboard with `pbcopy </dev/null`. Keep the session password separate from the invitation code.

## 6. Prove the camera path works

### A. Mac webcam through the relay

**Mac Terminal 2** — get the forwarding script from the same server checkout. You need FFmpeg on your Mac. It forwards an existing source without opening a new camera device.

~~~sh
mkdir -p "$HOME/cambridge-tools"
scp cambridge-vps:camBridge/scripts/publish-rtsp.sh "$HOME/cambridge-tools/"
cd "$HOME/cambridge-tools"
ffmpeg -version
ssh cambridge-vps 'cd ~/camBridge && python3 scripts/private.py publisher-key' | sh publish-rtsp.sh --test
~~~

Keep it running. This creates a synthetic moving test pattern. The publishing password flows through the pipe. The URL passed to FFmpeg can be visible to local process inspectors, so limit access to the host.

**Mac Terminal 3** — get the reader URL without displaying it.

~~~sh
ssh cambridge-vps 'cd ~/camBridge && python3 scripts/private.py reader-url' | tr -d '\n' | pbcopy
~~~

In CamBridge select **Add Camera → RTSP**, name it **Mac webcam**, paste the URL, create the camera and clear the clipboard. Select **Manage → Connect camera**. The address uses Docker's internal service name `webcam` because the backend reads the video. Do not use that reader URL in a Mac player.

After seeing motion, disconnect the camera in CamBridge. Stop the test pattern with **Ctrl+C** in Terminal 2. Start the same local RTSP publisher you previously used for your webcam. Keep it bound to loopback or another trusted private interface. Verify its address without putting a password into shell history.

**Mac Terminal 2** — adjust this example to your existing H.264 source. The test pattern and the real source cannot publish simultaneously.

~~~sh
cd "$HOME/cambridge-tools"
export CAMBRIDGE_SOURCE=rtsp://127.0.0.1:8554/webcam
ffprobe -v error -rtsp_transport tcp -select_streams v:0 -show_entries stream=codec_name,width,height "$CAMBRIDGE_SOURCE"
ssh cambridge-vps 'cd ~/camBridge && python3 scripts/private.py publisher-key' | sh publish-rtsp.sh
~~~

Reconnect the same camera card. Move a hand in front of the webcam to confirm you see the real feed. FFmpeg copies the video without audio or a second camera capture. Your Mac, the publisher, forwarding process and tunnel must stay running. For unattended service, prefer an independently powered IP camera on a private route.

### B. Direct camera

Choose **Add Camera → RTSP** and enter the existing private camera URL, or use **ONVIF** with the approved device service address and a restricted viewer account. The VPS needs connectivity to the selected IP. Use **Manage → Connect camera** and confirm the picture moves. The direct camera can continue running when the browser closes.

### Both paths

1. Record a 15-second clip. Reload during capture, stop it, open **Recorded videos** and seek to the middle. Confirm the subject and timestamp.
2. Test a brief source interruption and reconnection. Check event history. Disconnecting explicitly cancels retries.
3. Confirm that another account cannot view the camera or play a copied recording link. Sign out and retry the link.
4. For the detector build, draw a zone, start detection and try an entry and exit. The monitor resets on a backend restart. Person events, simulated motion-triggered clips and continuous recording are different capabilities. This version does not implement continuous archival recording or camera-native motion subscriptions.

## 7. Back up and upgrade

**Server** — use a maintenance window. Finish active recordings first. The backup command pauses the frontend and API to keep database rows and MP4 files consistent. It restarts them even when copying fails. Keep enough space for a second copy. The archive contains private footage in plain form, so use encrypted storage and transfer it to a protected off-host location.

~~~sh
cd ~/camBridge
backup="$HOME/cambridge-backups/$(date -u +%Y%m%d-%H%M%S)"
sudo python3 scripts/private.py backup "$backup"
git rev-parse HEAD
git pull --ff-only
sudo python3 scripts/private.py check
sudo sh scripts/deploy-private.sh
sudo python3 scripts/private.py status
~~~

Keep the previous commit ID with the snapshot. The archive contains database.dump, recordings.tar and a manifest with checksums. It excludes the environment files and private TLS key. Save those separately. Checksums detect accidental corruption. Restore only trusted backups. Retention removes finished clips older than seven days, including on startup. Export important clips separately before relying on a restore.

**Recovery or rollback on a clean, isolated host**

1. Install the prerequisites. Check out the recorded commit that supports these tools. Copy the matching `.env.production`, optional `.env.relay`, and valid TLS material into place. Restore file modes with `chmod 600 .env.production certs/privkey.pem` and `chmod 600 .env.relay` if used. Do not initialize new keys.
2. Transfer the backup directory to a secure location outside the checkout. Restore into empty volumes with the original CRYPTO_KEY. The tool refuses to overwrite existing volumes.
3. Deploy, sign in and play a known clip before switching over. Start only one active publisher per relay. A restored database may cause active cameras to reconnect. Keep the recovery host isolated until ready.

~~~sh
cd ~/camBridge
sudo python3 scripts/private.py restore /absolute/path/to/snapshot
sudo sh scripts/deploy-private.sh
python3 scripts/private.py verify
~~~

## 8. Diagnose failures from the outside in

| Symptom | Check | What it tests |
|---|---|---|
| localhost refused the connection | Check Terminal 1 and run the server status command | A listener must exist on both sides of the tunnel. Port 5173 belongs to development. |
| TLS warning or curl error | Compare fingerprints, hostname and expiry | Browser trust is separate from SSH authentication. |
| HTTP 502 | Check backend health and recent container logs | Nginx must resolve and reach the API. |
| HTTP 401 on an anonymous camera request | Sign in before requesting media | This is expected protection. |
| Test pattern works, webcam fails | Check the source URL with ffprobe, verify H.264 and keep the original publisher running | The tunnel and remote relay already work. |
| No feed from a private IP | Check the route, allowlist, camera credentials and RTSP TCP support | The server needs a path to the device. |
| No person detection | Check BACKEND_TARGET and re-enable the zone monitor | The runtime image contains video tools only. |

For diagnosis on the server, run these read-only checks. Do not publish raw logs, the resolved Compose configuration or environment files.

~~~sh
cd ~/camBridge
sudo python3 scripts/private.py status
sudo docker logs --tail 60 cambridge-private-backend-1
sudo docker stats --no-stream
df -h
openssl x509 -in certs/fullchain.pem -noout -enddate
~~~

Before relying on the installation, run a 24-hour trial at your intended resolution. Track CPU, free disk space, lost feeds and failed clips. Docker log rotation limits container logs only. It does not cap the recording volume. At 2 Mb/s a total of one recorded hour takes roughly 900 MB before overhead.

**Interview exercise.** Explain why the API is reachable through the browser while port 5004 is closed. Then explain how the same clip remains available after a container is replaced. Trace one request through SSH, Nginx, authorization, PostgreSQL and the recording volume. Finish by describing what would be lost if the server disk failed without a backup.
