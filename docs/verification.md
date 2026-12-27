# CamBridge verification and remaining work

The tested configuration runs one backend on a private network. These checks used a temporary database, a controlled RTSP publisher and test accounts. They establish a baseline for an installation trial. They do not certify camera hardware, sustained capacity or a permanent deployment.

## What changed and how it was checked

| Area | Finding and fix | Evidence |
|---|---|---|
| Installation | The earlier migration command succeeded without creating tables. Added an initial schema and a separate upgrade migration. | Started a blank PostgreSQL 16 database. Rehearsed an upgrade from the previous schema with a test user. Prisma reported no schema differences. |
| Account boundaries | Camera events could reach unrelated clients. Media URLs needed ownership checks. | Used two accounts to verify event isolation and denial of cross-account media access. Logout removed browser access to a previously playable MP4. |
| Secrets | Demo credentials and tracked TLS material made private installation unsafe. | Removed default seeding and the tracked key pair. Production startup checks independent secrets. Tested redaction and retention of an unchanged ONVIF password. Replace any keys used from repository history. |
| Streaming | Connection status could precede playable HLS. A dropped publisher required intervention. | Published H.264 via MediaMTX, played HLS in Chromium, stopped the publisher and kept a second simulated camera online. Recovery succeeded and a manual disconnect cancelled a pending retry. |
| Recording | Failed live recordings could be replaced with sample footage. | Restricted samples to simulation and validated completed files with FFprobe. Played saved video and tested MP4 byte ranges. Reloaded the camera page during recording and stopped it after reload. A simulated motion event produced a timed 15-second clip. |
| Restarts | Persisted status alone could leave the dashboard out of sync with running processes. | Restarted the backend, observed reconnection and recovered a playable saved clip of the same size. Interrupted recordings are marked failed. |
| Detection | Unit tests alone could not establish actual inference. | Ran YOLO11n on the CPU against live and recorded samples. The automatic monitor saved a PERSON_ENTERED event. The production container also identified a person in a test image. |
| Web delivery | Direct camera navigation and API requests share a path. | Tested Nginx over HTTPS, deep link reload, live playback, recording and logout. The camera page fit a 390-pixel viewport in Chromium. |
| Builds | End-to-end checks were absent from the old CI pipeline. | Ran 113 backend unit tests, 45 backend end-to-end tests with database doubles, 21 frontend tests, 4 Python detector tests and 5 deployment tests. Separate smoke checks exercised PostgreSQL, FFmpeg and Docker Compose. Both npm audits reported zero findings at test time. |
| API | The deployment needed a current HTTP reference. | Validated the OpenAPI document and compared all 27 HTTP operations against the route table logged by NestJS. |

The [CI workflow](../.github/workflows/ci.yml) runs the suites, production npm audits, a disposable database and simulated video, and the Docker HTTPS and detector checks. The browser, interrupted RTSP feed, old-schema upgrade and restart scenarios above were separate integration checks. A clean npm audit only covers reported npm advisories at the time of the check.

## Private deployment rehearsal

The recovery job publishes a synthetic RTSP stream through a private MediaMTX service. It registers test accounts over HTTPS, records a clip, replaces the API container, and runs a backup. It checks that existing volumes block a restore, then restores to empty storage on the disposable runner and checks the original login, saved camera credentials and MP4 checksum. The detector image is tested in a separate job. The SSH port forwards and Chromium playback were checked separately using a local SSH test server. No physical webcam or cloud account was involved.

## Before relying on real footage

1. **Protect existing data.** Follow the [backup and upgrade procedure](operations.md). Keep the original database encryption key. Replace any certificate made with the old public key material. Verify that historical clips are genuine before using them as evidence.
2. **Qualify each physical device.** Test TCP streaming, device authentication and ONVIF discovery from the actual container network. Confirm the returned camera addresses match the private allowlist. Test loss of power, network recovery, recording and playback. This review used ONVIF fixtures and simulated video sources.
3. **Measure sustained operation.** Run the intended camera count and resolution for at least 24 hours. Track memory, CPU, disk growth, latency and failed recordings. Check available storage before and after retention runs. The default eight-stream limit needs testing on your hardware.
4. **Confirm alert behavior.** The monitor detects people in a zone and resets on restart. A detection event and a motion recording are separate actions. Vendor motion subscriptions, general vehicle and animal alerts, and continuous recording remain outside the current implementation.
5. **Rehearse recovery.** Restore the database, recordings and matching configuration to another private installation. Confirm recent clips play and a second account cannot access them.

## Further improvements

Prioritize camera-specific motion subscriptions if automatic clips are required. Add a disk-space alarm and a capacity-based retention limit before increasing camera count. For shared access, add server-side session revocation and account administration. The current design keeps live processes in one backend. Deploying multiple replicas would require external coordination for stream ownership and recording locks.
