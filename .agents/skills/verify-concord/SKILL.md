---
name: verify-concord
description: "Drive the live Concord web app and API the way a user does (Launch, Doctor, Playwright/HTTP drive, Evidence, Cleanup) to prove UI, routing, auth, story, Penpot, and Workbench changes work end-to-end. Use whenever verifying Concord behavior before declaring done."
---

# Verify Concord

Use this skill to prove changes against the real Concord stack (`web` on `http://localhost:4180`, `api` on `http://localhost:4100`, Postgres, Forgejo, MinIO, and optional Penpot on `http://localhost:9090`).

## Launch

Start the local Docker Compose stack (including Penpot when testing Design):

```bash
docker compose --profile penpot up -d
```

If you modified frontend or backend code, rebuild the affected service(s) first:

```bash
docker compose --profile penpot up -d --build web api
```

Wait until all services report healthy:

```bash
.agents/skills/verify-concord/scripts/doctor.sh
```

**Isolation note:** Local Docker Compose shares fixed host ports (`4180`, `4100`, `5432`, `3000`, `9000`, `9090`) and persistent named volumes. Do **not** launch a second Compose project against the same ports, and do **not** run destructive SQL (`TRUNCATE`, `DROP`) against the user's running local database. Use disposable workspaces/stories created during your run (prefixed `verify-<run-id>`) or the isolated Playwright harness (`pnpm test:e2e`) when testing mutations.

## Doctor

Run the read-only health check before driving any flow:

```bash
.agents/skills/verify-concord/scripts/doctor.sh
```

It checks:
1. Docker Compose services (`postgres`, `runner`, `api`, `worker`, `web`, `forgejo`, `minio`) are `Up` / `healthy`.
2. `GET http://localhost:4180/` returns `200` and serves the Concord SPA (`<title>Concord</title>`).
3. `GET http://localhost:4180/favicon.svg` returns `200`.
4. `GET http://localhost:4100/health/ready` returns `200`.
5. `GET http://localhost:4100/api/openapi.json` returns `200` and valid JSON.

If any check fails, stop and fix the stack before attempting UI verification.

## Drive

Read the maintained feature map in [features/README.md](./features/README.md) and follow the matching feature recipe:

- **Browser UI (preferred for web changes):** Drive `http://localhost:4180` with `agent-browser` (`agent-browser open`, `agent-browser wait --load networkidle`, `agent-browser snapshot -i`, `agent-browser fill`, `agent-browser click`, `agent-browser errors`, `agent-browser screenshot <path>`, `agent-browser close`). Alternatively, run repo Playwright specs (`pnpm exec playwright test <spec>`) if Playwright's Chromium binary is installed (`pnpm exec playwright install chromium`).
- **API / Contract proof:** Use `curl` with a cookie jar (`-c /tmp/opencode/verify-cookies.txt -b /tmp/opencode/verify-cookies.txt`) against `http://localhost:4180/api/...` (through the same nginx proxy the browser uses).
- **Never** bypass auth or call internal/test-only setters to fake a UI state.

## Evidence

Save all proof artifacts for a run under `/tmp/opencode/concord-verify-<run-id>/` (outside the repo working tree, never deleted by cleanup):

- **UI proof:** Action taken + resulting screenshot (`.png`) + accessible text / ARIA check + console/pageerror count (`0` uncaught errors).
- **API proof:** Exact endpoint, HTTP status code, and relevant response JSON snippet.
- **Mutation proof:** A second independent read (reloaded page or `GET` request) confirming persistence.

## Cleanup

- Remove any scratch cookie jars or temporary scripts in `/tmp/opencode/` (never delete `/tmp/opencode/concord-verify-<run-id>/` proof artifacts).
- If your run created disposable test stories/members in a live workspace, clean them up via the UI/API or leave them clearly labeled `verify-<run-id>`.
- Do **not** run `docker compose down -v` (that destroys the user's local Postgres/Forgejo/Penpot volumes). Leave the stack running if it was already up when you started; only `docker compose stop` containers that *your* run started from a stopped state.

## Helpers

- [scripts/doctor.sh](./scripts/doctor.sh) — executable read-only health check:
  ```bash
  .agents/skills/verify-concord/scripts/doctor.sh
  ```
