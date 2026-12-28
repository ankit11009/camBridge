# CamBridge

[![CI](https://github.com/ankit11009/camBridge/actions/workflows/ci.yml/badge.svg)](https://github.com/ankit11009/camBridge/actions/workflows/ci.yml)

CamBridge is a single-host camera dashboard for a private network. Add an RTSP camera, negotiate a stream with ONVIF, or try the bundled simulation. Open a camera to watch live video, save a clip, review its timeline or monitor a zone for people.

**Existing installation?** Read [the upgrade and backup notes](docs/operations.md#upgrading-a-database-created-by-prisma-db-push) before starting this version. The database now uses versioned migrations. Keep the original encryption key.

![CamBridge dashboard with a test RTSP publisher and two simulated devices](docs/dashboard.jpg)

[EC2 and VPS walkthrough](docs/ec2.md) · [Installation and upgrades](docs/operations.md) · [OpenAPI contract](docs/openapi.yaml) · [Test results and remaining work](docs/verification.md)

## Publish a demo on Lightsail

Follow the [public HTTPS walkthrough](docs/public.md) to share a sign-in link without a webcam, custom domain or viewer SSH tunnel. This opt-in mode keeps registration invitation-only and the database private. Use it on a dedicated demo installation.

## Run privately on a server

The [step-by-step guide](docs/ec2.md) covers both a private IP camera and an existing RTSP webcam on a Mac. It shows which commands run on the server and which run on the Mac. The optional relay uses SSH and separate publisher and reader credentials. It starts without opening a webcam. Keep the camera and database ports private.

Use the production deploy script for a private host. It validates the settings and checks the HTTPS dashboard, database and access controls after starting the stack. The [backup and restore commands](docs/ec2.md#7-back-up-and-upgrade) support a rehearsal on empty volumes.

## Try it locally

Install Docker with the Compose plugin. Run these commands in a fresh directory.

~~~sh
git clone https://github.com/ankit11009/camBridge.git
cd camBridge
cp .env.example .env
docker compose up --build -d --wait
~~~

Open [the dashboard](http://localhost:5173) and create an account. Leave the registration code blank in development. Choose **Add Camera → MOCK → Create Camera**, then **Manage → Connect camera**. Play the live fixture, record at least five seconds and open **Recorded videos**. Check [database connectivity](http://localhost:5173/health).

Development binds to loopback and uses example secrets. Use the [private installation procedure](docs/operations.md) for real footage. There is no default account. The optional detector is included in the production detector image. Set __BACKEND_TARGET=detector__ in the local environment and rebuild to try it in development.

## How video travels

~~~mermaid
flowchart TD
  Browser["React dashboard"] -->|HTTPS and Socket.IO| Proxy["Nginx"]
  Proxy -->|API and media requests| API["NestJS API"]
  API -->|Ownership, events and clip metadata| DB["PostgreSQL 16"]
  API -->|Camera plugin| FF["FFmpeg"]
  Camera["RTSP or ONVIF camera"] -->|RTSP over TCP| FF
  FF -->|H.264 video| HLS["Short-lived HLS segments"]
  HLS --> API
  HLS -->|Record| Disk["MP4 volume"]
  Disk --> API
  HLS -->|Sample frames| Detector["Optional YOLO11n detector"]
  Detector -->|Zone events| API
~~~

- The browser never needs the RTSP password. The API encrypts connection settings and checks ownership on requests for playlists, segments and recordings. An access token authorizes API calls. Path-scoped HTTP-only cookies support native players. Socket.IO assigns each authenticated user a private room.
- A camera becomes connected after FFmpeg publishes its first playlist. A lost feed gets up to five retries, starting at two seconds. Explicit disconnect cancels retries. Previously active devices are scheduled for reconnection on startup.
- The player receives video-only HLS with one-second target segments. Latency varies with your camera, server and browser. Live capture remuxes the HLS video into MP4. FFprobe checks the video track before playback. Failed captures stay marked as failed.
- Manual recording and a simulated MOTION event are separate ways to start a clip. The event requests a 15-second recording if the camera is idle. The simulation uses sample footage. CamBridge does not implement continuous archival recording or ingest vendor motion alarms.
- Optional person detection samples one frame at a time. Drag a rectangle on a captured frame, then select **Start Detection**. The bottom-center of a person's box must fall in the zone. Entry, presence reminders and two consecutive empty samples drive the timeline. This measures occupancy. Manual analysis samples one frame per request. Monitor settings reset on restart.

## Connecting a client

Import the [OpenAPI 3.0 specification](docs/openapi.yaml) into an API client and set the server to your private origin. Send the access token in the Authorization header using the Bearer scheme. For camera details request application/json. For native media playback use the same origin so the browser can attach the scoped media cookies.

For real-time updates, connect a Socket.IO client with the access token in `auth.token`. Listen for `camera:status` and `camera:event`. After a token refresh reconnect with the new access token. Query the camera timeline after reconnecting to recover missed events.

## Development outside Docker

Use the latest Node 22.x, npm, FFmpeg with libx264, FFprobe and PostgreSQL 16. Keep the example environment file at the repository root. The backend reads it at runtime. Prisma CLI commands also need DATABASE_URL in the shell.

~~~sh
docker compose up -d --wait postgres
cd backend
export DATABASE_URL='postgresql://cambridge:changeme@127.0.0.1:5432/cambridge?schema=public'
npm ci
npx prisma generate
npx prisma migrate deploy
npm run start:dev
~~~

In a second terminal run these commands from the repository root.

~~~sh
cd frontend
npm ci
npm run dev
~~~

Vite proxies API, media and WebSocket requests to port 5004. Leave the Vite origin overrides unset. For optional CPU inference, run these commands from the backend directory.

~~~sh
python3 -m venv .venv
.venv/bin/pip install --upgrade pip
.venv/bin/pip download --only-binary=:all: --no-deps --dest .venv/cpu --index-url https://download.pytorch.org/whl/cpu torch==2.16.0 torchvision==0.29.2
.venv/bin/pip install .venv/cpu/*.whl -r scripts/requirements.txt
.venv/bin/python scripts/setup_detector.py
.venv/bin/python -m unittest discover -s scripts
~~~

## Verification

~~~sh
(cd backend && npm run lint && npm run build && npm test -- --runInBand && npm run test:e2e -- --runInBand && npm audit --omit=dev)
(cd frontend && npm run lint && npm test && npm run build && npm audit --omit=dev)
~~~

The Jest end-to-end suites use database doubles. With a disposable database and running API, run __node backend/scripts/smoke.cjs__ from the repository root after installing backend development dependencies. It creates two test users and removes its own cameras. It checks login, refresh, ownership, HLS delivery, MP4 ranges, event capture and WebSocket isolation. Use __SMOKE_RTSP__ for a controlled RTSP publisher. Set __CHECK_YOLO=1__ only when the test feed contains a visible person and the detector is installed.

See [operations](docs/operations.md) for camera setup, health checks, backup, upgrades, deployment and limitations. The earlier planning documents describe design goals. This guide describes the implemented single-host configuration.
