# A public sign-in page for a Lightsail demo

Use this on a dedicated demo instance with no private footage or real camera addresses. Visitors can open the sign-in and registration pages. Creating an account requires the registration code. An authenticated user can use the built-in MOCK camera without connecting a physical device. The web app cannot use the browser's camera or microphone. This setup does not give visitors a guest account.

## Publish

Start from a working [private deployment](ec2.md). Keep its settings and backup. Use Docker Compose 2.24.4 or later for the port and volume overrides. The script reuses the existing project, database, recordings and secrets. Switching web containers briefly interrupts active sessions.

1. For a lasting link, [attach a static IPv4 address](https://docs.aws.amazon.com/lightsail/latest/userguide/lightsail-create-static-ip.html) before publishing. Attaching it replaces your old address, so reconnect through Lightsail if needed. Otherwise your URL can change when you stop and start the instance.
2. Allow public IPv4 TCP 80 and 443 in Lightsail and any host firewall. Keep SSH restricted. Leave all other application ports closed. Use an instance with its own public IPv4 and direct outbound access. A shared NAT or proxy address will not work.
3. In the **Ubuntu instance terminal**, run the following commands. Publishing asks Let's Encrypt for a [public IP certificate](https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability/) under its [subscriber agreement](https://letsencrypt.org/repository/). Your public IP will appear in certificate transparency logs.

~~~sh
cd ~/camBridge
git pull --ff-only
sudo python3 scripts/public.py deploy
~~~

The helper detects the instance's IPv4 using checkip.amazonaws.com and sets one allowed HTTPS origin. It builds the images one at a time. It stops the optional relay, leaves its keys on disk, and disallows physical camera destinations. The public web container uses Caddy in place of the private Nginx container. It serves the React build and forwards API, media and WebSocket requests to NestJS. Only Caddy publishes ports. The existing login, registration code, rate limits and ownership checks still apply.

Caddy handles HTTP redirects, certificate issuance and renewal. Keep ports 80 and 443 reachable and preserve its data volume. A denied certificate request or an incorrect redirect, app route or access check stops the public web container. Leave the private keys on the server.

## Verify before sharing

Open the printed login URL from a phone on mobile data. Confirm a sign-in page and no certificate warning. The Mac and its SSH tunnel can be off. An unauthenticated request to the same origin at /cameras must return 401. The following check runs on the server with the public certificate and checks the app locally. It cannot test inbound firewall rules.

~~~sh
cd ~/camBridge
sudo python3 scripts/public.py verify
~~~

For your own account, [copy the invitation privately](ec2.md) using your current SSH address. Do not publish codes, credentials or camera URLs. No browser certificate installation is needed. For an optional demonstration, use **Add Camera → MOCK**.

## Maintenance and rollback

Run the publish command after an upgrade or an IP address change. Remove stale links immediately if you lose an IP. If issuance fails, check the IP, firewall, free ports, system clock and Caddy logs before retrying. Avoid repeated requests to the certificate authority.

~~~sh
sudo docker compose -p cambridge-private --env-file .env.production -f docker-compose.prod.yml logs --tail 40 frontend
~~~

To take the site offline immediately, stop the web container. To resume private access, follow with the private deployment command. It uses your original localhost certificate and re-enables the private relay if previously configured. Renew the private certificate first if needed. Use private mode for the [backup and recovery procedure](ec2.md#7-back-up-and-upgrade). Keep all volumes.

~~~sh
cd ~/camBridge
sudo docker compose -p cambridge-private --env-file .env.production -f docker-compose.prod.yml stop frontend
sudo env COMPOSE_PARALLEL_LIMIT=1 sh scripts/deploy-private.sh
~~~
