# Host Werkli with HTTPS

Allow about 15 minutes once you have a server, DNS access and a published build. DNS changes and image downloads can take longer. This setup runs one invite-only site on a dedicated Ubuntu 24.04 host. Caddy handles HTTPS. Only Caddy and SSH accept traffic from the internet.

## Set up the host and DNS

1. Choose a [Hetzner Cloud CX33](https://www.hetzner.com/cloud/cost-optimized/) if available, or another Intel or AMD x86-64 plan with at least 4 vCPUs, 8 GB RAM and 40 GB SSD. Select a public IPv4 address and upload your SSH public key. Leave optional profiles off. [Hetzner Cloud lacks nested virtualization](https://docs.hetzner.com/cloud/servers/faq/). Git checkouts work, but sandboxed commands and editing guests require a [KVM host](runner-host.md).
2. Attach a [Hetzner Firewall](https://docs.hetzner.com/cloud/firewalls/overview/) at creation. Allow inbound TCP 22 only from your admin IP and TCP 80 and 443 from the internet. Leave all other inbound traffic blocked on both IP families. Leave outbound traffic unrestricted. Verify key login in a second session before disabling SSH password login.
3. In [Porkbun DNS](https://kb.porkbun.com/article/231-how-to-add-dns-records-on-porkbun), open **DNS** under your domain. Add an `A` record with Host `werkli` and Answer set to the server IPv4 address. Remove conflicting records for that host, including stale `AAAA` records. Check `getent ahostsv4 werkli.example.org` against the server address.
4. Connect over SSH. As root, apply Ubuntu security updates and install [Docker Engine with the Compose plugin](https://docs.docker.com/engine/install/ubuntu/) and [Caddy 2](https://caddyserver.com/docs/install#debian-ubuntu-raspbian). Use Docker Engine 28 or later for [loopback port isolation](https://docs.docker.com/engine/network/port-publishing/). Keep Docker access restricted to trusted administrators.

## Install a published build

For the [invitation-only pilot](#run-the-invitation-only-pilot), stop after `bash init-env.sh` and install the pilot override. The base installation allows execution.

In Bash, replace the hostname, email and full 40-character commit SHA from a successful [image build](https://github.com/razzeee/Werkli/actions/workflows/publish-images.yml). For private images, run `docker login ghcr.io` with a classic GitHub token with `read:packages` first. Use a new project with no existing volumes.

```bash
mkdir -m 700 /opt/werkli
cd /opt/werkli
site=werkli.example.org
rev=FULL_COMMIT_SHA
base=https://raw.githubusercontent.com/razzeee/Werkli/$rev
curl -fsSLO "$base/compose.yaml"
curl -fsSLO "$base/scripts/init-env.sh"
curl -fsSLO "$base/Caddyfile"
bash init-env.sh "$rev" "$site"
docker compose up -d --wait
docker compose ps
curl -fsS http://127.0.0.1:4180/health/ready
```

Stop on any error. The installer creates a private `.env` with random secrets and sets `WEB_ORIGIN` to your HTTPS origin, `COOKIE_SECURE=true` and `WERKLI_REGISTRATION_MODE=closed`. Keep `PUBLIC_API_URL` at its internal default for bundled Forgejo. For external webhooks, [configure the callback host](integrations.md#penpot). Never share `.env` or expanded Compose configuration.

Create the first administrator with a unique password before opening the proxy:

```bash
read -rsp 'Admin password (12+ characters): ' BOOTSTRAP_PASSWORD; echo
export BOOTSTRAP_PASSWORD
docker compose exec -e BOOTSTRAP_EMAIL=admin@example.org -e BOOTSTRAP_PASSWORD \
  api node packages/auth/dist/bootstrap.js
unset BOOTSTRAP_PASSWORD
```

## Enable HTTPS and verify

The [Caddyfile](../Caddyfile) replaces the stock configuration on a fresh host. It proxies the web service only. Leave access logging off and keep the HTTP log exclusion. Proxy errors can contain Penpot bearer URLs and sign-in codes.

```bash
sed "s/werkli.example.org/$site/" Caddyfile > /etc/caddy/Caddyfile
caddy validate --config /etc/caddy/Caddyfile
systemctl reload caddy
curl -I "http://$site/"
curl -fsS "https://$site/health/ready"
curl -fsS "https://$site/api/auth/signup"
```

Expect an HTTPS redirect, a successful readiness check after certificate issuance and `{"version":null}`. Check `docker compose ps` for `127.0.0.1` on every published port. From another machine, confirm TCP 3000, 4100, 4101, 4102, 4180, 5432 and 9090 are unreachable. Sign in over HTTPS and check the session cookie for `Secure` and `HttpOnly` in browser storage.

Create accounts in **Admin > Users**, then invite those accounts to private workspaces. Closed registration prevents new visitors from signing up. It does not hide public workspaces. After a host reboot, run `docker compose up -d --wait` in `/opt/werkli` and repeat the checks.

## Separate clients behind Caddy

Werkli uses the direct peer for rate limits by default. Behind Caddy and
Nginx that gives all users one login budget. On a dedicated host where only
trusted services can reach the loopback ports, configure the API with the two
exact peers in order. With the default Docker bridge for this project, inspect
the addresses after starting the web service:

```sh
docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}},{{.Gateway}}{{end}}' "$(docker compose ps -q web)"
```

Confirm the first address belongs to Nginx on the API network. Confirm the
second matches the peer Nginx sees for a request through Caddy. Check a normal
request for `/` in the web access log. Port forwarding can change that address.
For example, if you verified `172.20.0.4,172.20.0.1`, put
`WERKLI_RATE_LIMIT_PROXIES=172.20.0.4,172.20.0.1` in `.env`. Recreate the API
and reload Nginx so it resolves the new API address. Recheck both addresses
after container or network changes.

Only enable this option when Caddy replaces incoming forwarding headers and
no untrusted process can use the same gateway or impersonate either peer.
Leave it unset on shared hosts or with other proxy layouts. The API accepts
exactly one client IP followed by the configured ingress peer in
`X-Forwarded-For` from the configured web peer. Other requests use their
socket address. The setting affects rate limits and login attempts only.

On staging, send ten empty JSON objects to `POST /api/auth/signup/request`
from one client in a minute. Expect ten validation errors, then HTTP 429 on
the eleventh. A second client on another network should still get HTTP 400.
Repeat with different client-supplied forwarding headers and check that the
first client stays limited until the window expires. Keep signup closed.

## Run the invitation-only pilot

Use a dedicated project. Block external traffic and leave optional profiles
off. Compose loads `compose.override.yaml` alongside `compose.yaml` by default.
If an override already exists, stop before downloading the pilot settings.

```bash
curl -fsSLo compose.override.yaml "$base/compose.pilot.yaml"
```

1. Set `WERKLI_STORAGE_RESERVE_BYTES` in `.env` to a positive integer. Allow
   for the largest staged backup, peak import, expected growth during incident
   response and a safety margin.
2. Set `WERKLI_RATE_LIMIT_PROXIES=192.0.2.1,192.0.2.2` in `.env` for the
   first isolated start. These placeholder addresses let you start the web
   service before you know its address.
3. Run `docker compose config --quiet`. Return to the [installation steps](#install-a-published-build)
   at `docker compose up -d --wait`. Create the administrator and pause invitations.
4. [Identify both proxy addresses](#separate-clients-behind-caddy) and replace
   the placeholders. Run `docker compose up -d --wait` and
   `docker compose exec web nginx -s reload`. Verify HTTPS and run the
   two-client test before opening access to participants.

Check `WERKLI_EXECUTION_MODE=off` inside the API, worker and Runner. The API
closes signup, requires administrator access to create workspaces and
organizations, and uses secure cookies. Federation stays off. Keep workspaces
private and check anonymous access separately. Verify a draft publishes to
private Git. Expect HTTP 403 for Workbench, device pairing and new Runs.
The worker skips execution queues and removes recurring Schedule and Workbench
watch sweeps. The Runner keeps Git available without starting a command runtime.

Keep both files together during upgrades and restores. Passing only
`-f compose.yaml` skips the override.

Before switching an existing installation to pilot mode, block external
traffic, pause schedules and drain jobs. Reconcile outstanding commands against
both journals. Stop all services, then take and verify a backup.

Never run workers in different modes together. Switching modes leaves queued
jobs in place and cannot stop work already running. Review pending jobs,
grants and schedules before any authorized return to standard mode.

To roll back, block external traffic and restore the matching release,
environment, volumes and pilot override. Keep the installation isolated if the
old release lacks these controls.

### Respond to storage pressure

Monitor each filesystem separately. Alert at 70% usage and on `storagePressure`
in API readiness logs. A healthy database can still return HTTP 200 during
storage pressure. The guard checks the artifact filesystem only.

- `low` means free blocks or reported free inodes have fallen to 20% or less,
  or free bytes have fallen to the reserve or below. The API returns HTTP 503 for imports, repository
  changes, new workspaces and other bulk requests. The worker holds new
  synchronization and background jobs in the outbox. Pause invitations and
  investigate growth.
- `critical` means free blocks or reported free inodes have fallen to 5% or
  less, or the filesystem check failed. The API rejects most writes. Reads, sign-in,
  deletion and emergency controls remain available. Block ingress and stop
  writers if usage keeps rising. Already dispatched jobs and periodic tasks
  can still write.

Expand storage or remove verified disposable data. Check every mount, backup
space and the oldest pending job. Admission resumes automatically when the
guard reports `normal`. Watch the backlog drain before resuming invitations.
Workspace warnings allow uploads past their thresholds. Concurrent writes
can consume the reserve.

## Back up and restore

Before accepting work, download `scripts/reference-recovery.sh` and `scripts/apply-workspace-deletions.sql` from the same commit. Follow the [cold backup procedure](reference-recovery.md#backup) with project `werkli` and `/opt/werkli/.env`. Block ingress, drain jobs and stop all services together. Keep signed, encrypted copies of the environment and volumes off-host. Save the Compose and Caddy files, image digests and [current deletion records](reference-recovery.md#workspace-deletion-records) separately.

Rehearse a [restore](reference-recovery.md#restore-drill) on an isolated host with empty volumes and the original release. Recover the environment and journals from the same backup. Replay deletion records before starting the API and worker. Verify accounts, Git revisions, artifacts and pending work before reopening traffic.

## Upgrade an existing installation

Before upgrading, confirm that `WEB_ORIGIN` matches the installation and tell users how permanent Handles work. Werkli assigns a Handle to each account that lacks one. It uses the part of the email address before `@` and adds a number if the name is taken. Anyone who can read the Git repository can see that part of the address in committed Handles and link contributions across projects. Changing an email address later leaves the Handle unchanged. The upgrade keeps existing Handles and federation choices.

Follow [upgrade and rollback](reference-recovery.md#upgrade-and-rollback). Take a cold backup first. Keep the project name, `.env`, profiles, volume names and keys. Never run the installer again or use `down -v`. Download the matching Compose files, set `WERKLI_IMAGE_TAG` to the new SHA and run `docker compose pull api worker runner web`. Keep traffic blocked through migration and verification. For older image overrides, follow [the migration steps](runner-host.md#upgrade-an-older-compose-installation).

`WERKLI_DB_PASSWORD` must match the stored password. There is no default. Editing `.env` alone cannot rotate the password. Take a new backup after rotation. For a first [Penpot install](integrations.md#penpot), generate its secrets separately.

Before exposing an older site, set the three HTTPS and registration settings above. If the old ports were publicly reachable, investigate possible compromise before reopening.

To check the installer and rendered configuration from a source checkout, run `node --test scripts/hosting.test.mjs`. It needs Docker Compose and OpenSSL. It starts no services.
