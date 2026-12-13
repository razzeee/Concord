# 03: Exercise two isolated workspaces

**What to build:** Use independent users to prove direct API, background jobs, attachments, search and live events stay scoped. Fix exposed paths before admitting tenants.

**Blocked by:** None

**Status:** completed

Private pilot | [Local acceptance](../spec.md#testing-decisions)

- [x] Use disposable PostgreSQL with two private workspaces and distinct users. Verify authorized requests succeed before testing cross-workspace denial for the same resources.
- [x] Check identifiers, counts, attachments, job results, search, live events and direct API responses. No hidden metadata or unauthorized writes reach the other user.
- [x] Revoke access during a job and an open session. Verify delivery stops while independent authorized work continues. Keep reproducible regression cases for each leak.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Comments

Local verification on Linux, 2026-12-14. Candidate `e2c8cee3` ran from source with Node 24.22.0 and disposable PostgreSQL 17.11 under rootless Podman. The database image was `postgres:17-alpine@sha256:b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24`. The API and worker used local journals and fixture providers without hosted credentials.

On `a9799058`, a removed viewer received another presence event. The worker saved a later message and marked the analysis complete after membership removal. On the candidate, the stream closed before the next event. The worker kept the earlier message, recorded `analysis_access_denied` and withheld the report. The other workspace completed analysis of the same revision.

With `TEST_DATABASE_URL` set to a disposable database for each suite:

- 16 API cases passed. `pnpm --filter @concord/api exec vitest run src/workbench-search.test.ts src/app.test.ts src/workspace-access-tokens.test.ts --no-file-parallelism --testTimeout=30000 -t 'Workbench message search|Workspace Access Tokens|analysis reads expose|event streams replay'` covered live delivery, search totals, attachment downloads, thread edits and analysis findings. The authorized title survived both denied edits.
- 20 worker cases passed. `pnpm --filter @concord/worker exec vitest run src/service.test.ts -t 'analysis|continuation|revocation stops' --testTimeout=30000` included revocation, cancellation and pg-boss dispatch.

Upgrade both the API and worker. Drain old workers and close old streams before admitting tenants. No schema, configuration or journal conversion is required. If access or data checks fail, stop admission and keep execution paused. Reconcile in-flight work before restarting. Restore access only with authorization and start a new analysis if needed. The worker does not retry an access denial.
