# 11: Connect an existing project

**What to build:** Choose an existing application and separate context repository. Show credential scope, supported operations and resumable setup. Keep legacy provisioning usable.

**Blocked by:** 03: Exercise two isolated workspaces; 04: Preserve personal ownership

**Status:** completed

Private pilot | [Local acceptance](../spec.md#testing-decisions)

- [x] Connect an existing application and a separate context repository. Distinguish the credential's actual reach from selected repositories and display unsupported operations.
- [x] Interrupt setup and resume from a verified step without overwriting existing files or duplicating connections. Disconnect without deleting either repository.
- [x] Exercise the existing Forgejo provisioning path on upgrade. Withhold unverified private content throughout setup.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Local evidence

The read-only setup in `72db1cd2` uses the saved credential to list repositories. It shows the count and the host's account permissions, which can exceed token permissions. Only public choices on the configured host qualify. Concord rechecks the selection before it queues anonymous Git synchronization. This path does not install webhooks or send the credential to Git.

On Linux with disposable PostgreSQL 19 Alpine under rootless Podman, `2f0c116b` passed 13 API and 23 worker checks. Set `TEST_DATABASE_URL` to a disposable database and run these commands in order:

```sh
pnpm --filter @concord/api exec vitest run src/app.test.ts -t 'project setup distinguishes|provisioning|Forgejo'
pnpm --filter @concord/worker exec vitest run src/service.test.ts -t 'provisioning|provisions two managed|managed replacement|repository synchronization|primary application synchronization'
pnpm --filter @concord/git exec vitest run src/forgejo.test.ts src/github.test.ts src/gitlab.test.ts
```

The API withheld private and unknown names, denied an outsider, rejected a visibility change and returned the same connection and generation for concurrent retries. It rejected a second role for the same repository and a replacement for an occupied role. Removal and reconnection succeeded. The worker tests covered queued work across upgrades, provisioning retries, managed source replacement and exact revisions. All 88 adapter tests passed with simulated hosts.

With the web app running, `pnpm test:e2e github-forge` passed on desktop and narrow Chromium with simulated API responses. The administrator connected the application, reloaded Sources, resumed with separate context, removed both connections and disconnected the host. No hosted credentials were needed.

## Upgrade and recovery

No schema, configuration or credential migration is required. The [local upgrade rehearsal](01-protect-current-installs.md#local-acceptance-on-2026-12-14) covers the earlier installation with bundled Forgejo. This change retains the managed provisioning and webhook workflows. Individual private access checks belong to ticket 12. Live provider qualification is separate.

After interruption, check public repositories again and complete the missing selection. Retry a failed synchronization under Connected repositories. Remove a connection there to leave the upstream files intact. Stop on lost data, changed access or feature lockout.
