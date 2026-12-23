# Werkli readiness for an invitation-only EU pilot

Keep invitations paused until the operator verifies recovery, upgrades and workspace isolation on the same release candidate. Keep public signup closed.

Start with two independent teams in private workspaces. Administrators create the accounts. Keep user commands, editing guests, remote execution and paid inference off. Keep Git synchronization and publication available.

The local tests used [main at e1130c75fcb8c802618f2557286e297924312fda](https://github.com/razzeee/Werkli/tree/e1130c75fcb8c802618f2557286e297924312fda) as the base on 23 December 2026. The cost estimate assumes four virtual CPUs, 8 GB of RAM and 75 GB of disk space. We have yet to measure how many teams that host can support.

## Before invitations

Install the [pilot override](../hosting.md#run-the-invitation-only-pilot)
with the matching images. Local tests verified the merged Compose settings,
HTTP denials, disabled device sockets and Runner Git access. On disposable
PostgreSQL 17, the worker left a queued Run pending, removed recurring
execution sweeps and retained publication handling. Mock filesystem tests
covered byte and inode thresholds, failed checks and recovery. The
[storage guard](../hosting.md#respond-to-storage-pressure) cannot stop jobs
already dispatched or protect another filesystem. Test both cases on staging.

### 1. Separate clients behind the HTTPS proxy

By default, clients behind Caddy and Nginx share one IP address for rate limits. Even with signup closed, one client can exhaust the login budget for everyone.

The [Caddyfile](../../Caddyfile#L7-L9) sends traffic to the loopback web port. [Nginx](../../apps/web/nginx.conf#L49-L56) appends its peer to `X-Forwarded-For` and sets `X-Forwarded-Proto` to its own scheme. [Fastify ignores forwarded addresses by default](https://fastify.dev/docs/latest/Reference/Server/#trustproxy).

The [API](../../apps/api/src/app.ts#L635-L710) allows ten requests per minute on each signup route, 60 per minute for login and 600 per minute by default. Some routes use the signed-in user's ID and fall back to the IP address. The [login attempt counter](../../apps/api/src/app.ts#L3345-L3352) uses both IP address and email.

I ran Caddy 2.11.9 with local TLS and Nginx 1.30.9 on loopback. I adapted the host, ports, logging paths and upstream address, retained the API forwarding directives and used Fastify 5.12.1 with `@fastify/rate-limit` 11.3.0. A stub handled `POST /api/auth/signup/request` with the same limits. It returned the observed IP and headers without touching accounts, mail or registration. Client A used `127.0.0.2`, B used `127.0.0.3`. Each request supplied a different synthetic forwarding address.

| Fastify policy                                       | A requests 1 to 10 | A request 11 | B request 1 |
| ---------------------------------------------------- | ------------------ | ------------ | ----------- |
| Current default                                      | 200                | 429          | 429         |
| Trust only the two expected loopback proxy positions | 200                | 429          | 200         |

For A, Fastify saw `127.0.0.2, 127.0.0.1` and scheme `http`. [Caddy discarded the supplied address](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#defaults). Fastify initially used `127.0.0.1` for both clients. The second run used a fresh limiter and resolved each client correctly.

The [API regression test](../../apps/api/src/rate-limit.test.ts) reproduced B's 429 with an invalid signup payload. I repeated the HTTPS test with the full API and updated Nginx configuration. With [the two verified peers configured](../hosting.md#separate-clients-behind-caddy), A's eleventh request received HTTP 429 and B reached validation with HTTP 400. Without the configuration both received HTTP 429. The API only uses the forwarded address for rate limits and login attempts. It keeps the original peer in logs and leaves Fastify's host and protocol handling unchanged. Docker address translation and the deployed network remain unverified.

Recreate the containers in a disposable Compose project. Repeat the test with two clients on different networks. Check login, signup and a route with the default limit. Client B should still reach the handler when A hits its limit. A should regain access after the window expires. Verify that direct requests and malformed headers cannot change the client address. Check that authenticated users retain separate limits where applicable. Users behind one NAT still share an IP address, so test a whole office signing in at once.

### 2. Prove a complete restore

Use the [cold backup](../reference-recovery.md#backup) for the pilot if participants accept a measured daily outage. Block ingress, drain jobs and stop every writer. The [script](../../scripts/reference-recovery.sh#L39-L64) checks mounted volumes before and after sequential archives, encrypts the environment, signs checksums and stages a complete local bundle. Keep the project stopped until it succeeds. Resume after readiness checks. Transfer and verify both independent EU off-host copies outside the outage. Alert on the age of the last verified recovery point, including transfer time. Schedule enough margin for retries before 24 hours.

If the outage is too long, test [reflink capture](../reference-recovery.md#reduce-backup-downtime-with-reflinks). In a disposable Podman project, both backup modes restored eight small volumes and the environment. With reflinks, a write to the source during archiving left the backup unchanged. We still need to time a restore with representative data and verify the recovered application.

For continuous writes, [PostgreSQL base backups and WAL replay](https://www.postgresql.org/docs/17/continuous-archiving.html) recover the database only. Require a common recovery point across Git, artifacts, journals and databases, with versioned files or a coordinated checkpoint and a tested reconciliation procedure. Never replay PostgreSQL past the matching file state. Prefer the short pause until a concurrent publication, deletion and pending question survive repeated restores.

Follow the [retention and recovery targets](../../.scratch/hosted-concord-delivery/spec.md#operator-responsibilities). Keep seven daily and four weekly copies plus the verified pre-upgrade bundle, with separate keys. Restore monthly and before major storage changes on an isolated host with matching image digests and database versions. Time recovery through usable service. Target at most 24 hours of lost data and 24 hours to restore.

Verify signatures, checksums and the [store inventory](../reference-recovery.md#L9-L19), including optional volumes and separately managed external services. Apply [current deletion records](../reference-recovery.md#workspace-deletion-records) before starting readers. Keep outbound effects blocked. Check credentials, tenant access, drafts, pinned commits and attachments. Answer one parked question exactly once. Reconcile both command journals and external effects without repeating uncertain work. Fail the drill on missing state or duplicate effects.

### 3. Measure capacity before inviting teams

[Workspace storage](../../apps/api/src/workspace-storage.ts#L5-L35) counts regular files under two workspace artifact paths and skips `.tmp` entries. `WERKLI_STORAGE_WARNINGS=true` warns at 900 million and one billion bytes. [The brief](../../.scratch/hosted-concord-delivery/spec.md#L186) explicitly allows further uploads. Enable [fair dispatch](../../apps/worker/src/service.ts#L7075-L7094) with `WERKLI_FAIR_DISPATCH=true`. Neither setting reserves disk space.

Before invites, monitor free bytes and inodes, growth by store, database and WAL, Git, worktrees, journals, logs, temporary files and backup staging. Reserve room for the largest measured backup, peak import, growth during operator response and a safety margin. For example, on 75 GB with a 20 GB staged bundle, staying below 80% during backup leaves less than 40 GB for everything else before extra reserves. Pause intake earlier if the next backup cannot fit. Review excess with the owner. A hard workspace quota would require a policy change and atomic reservations across concurrent writers.

Run this proposed rehearsal on isolated matching hardware before invitations. Repeat with observed pilot workloads on the intended hardware for [Issue #55](../../.scratch/hosted-concord-delivery/issues/55-measure-production-capacity.md):

1. Record the revision, image digests, disk layout, profiles and start state. Use two unrelated owners with three accounts each. Give one owner two workspaces. Seed each workspace with a private 250 MB repository, 500 Stories, drafts and 900 MB of artifacts. Include many small files. Use synthetic data and approved test integrations. Keep inference and user commands off.
2. Measure idle and single-user performance for 15 minutes. Run six concurrent sessions for an hour. Each reads a Story every ten seconds and saves a draft every minute. Each team publishes every five minutes. Exercise login bursts, simultaneous edits, invitations and revocation. Queue repeated imports and indexing under the first owner while the other publishes and synchronizes. Cross both warning thresholds and verify uploads continue. Repeat at four then eight teams in 30-minute steps while healthy. Drain for 15 minutes after each step.
3. Record per-owner throughput, oldest queued job, completion time, retries, HTTP errors and 429s, p95 latency, database waits, CPU, memory, disk latency and peak bytes. Include a cold backup and restore at the largest passing load. Estimate monthly growth, two retained backup sets, mail, traffic and support cost against the €50 planning target. Keep telemetry free of private content.
4. Proposed pass criteria: p95 reads and saves below one second and below twice the single-user baseline, fewer than 1% unexpected errors, no unexpected throttling, progress for both owners every five minutes while queued, and backlog back to baseline within 15 minutes. Stop immediately for isolation failures, lost writes, duplicate effects, unhealthy services or insufficient backup reserve. Repeat the largest passing step for a full working day before expanding. Record the first failed condition and leave headroom below the passing load.
5. Simulate [disk alerts](../../.scratch/hosted-concord-delivery/spec.md#L217) on a bounded test volume. At 70% investigate growth, at 80% slow heavy jobs, at 90% pause registration and large imports, at 95% restrict nonessential writes. Exercise invitation shutdown separately. Verify existing access, cleanup and queue recovery before reopening. Record missing controls as blockers. Never fill the production disk.

#### Simulate draft reads and saves

On the disposable host, sign in with a separate test account for each session. Create a separate editable Story draft per account with a title starting with `[capacity] `. Keep synthetic content only. Put this JSON in a private file outside the repository. Replace the sample IDs, session cookie value, local web port, data filesystem path and reserve with the fixture values. Add a session entry per account.

```json
{
  "origin": "http://127.0.0.1:4180",
  "dataPath": "/var/lib/docker/volumes",
  "reserveBytes": 25000000000,
  "minutes": 15,
  "sessions": [
    {
      "workspace": "11111111-1111-4111-8111-111111111111",
      "draft": "22222222-2222-4222-8222-222222222222",
      "token": "replace with the werkli_session cookie value"
    }
  ]
}
```

Run `node scripts/pilot-capacity.mjs --disposable < "$PRIVATE_FIXTURE"` with Node 24. The [script](../../scripts/pilot-capacity.mjs) accepts only a loopback origin. It changes draft text, checks each save against the last read revision and reports request counts, p95 latencies and minimum free bytes. It stops on the first HTTP failure, unexpected draft, save mismatch, timeout or disk sample at or below 20% free or the configured reserve. Stop with Ctrl+C. Revoke the sessions and remove the private file after the trial.

Six accounts in two workspaces completed 36 reads and six saves against the local API and disposable PostgreSQL 17. This single cycle used an empty Git snapshot reader and skipped the delays between requests. To measure capacity, repeat the test under sustained traffic. Collect server metrics and check publication, imports, isolation, admission and the external proxy during the run.

### 4. Record pilot admission

Follow [Issue #17](../../.scratch/hosted-concord-delivery/issues/17-qualify-the-private-candidate.md) and [Issue #18](../../.scratch/hosted-concord-delivery/issues/18-verify-mail-and-private-git-live.md) for fresh and upgraded installs, hosted staging, private Git permissions, revocation, mail and interrupted operations. Workspace invitations appear in the recipient's account. Verify mail separately. Require [Issue #19](../../.scratch/hosted-concord-delivery/issues/19-restore-a-complete-installation.md) and the installation owner's authorized upgrade evidence under [Issue #20](../../.scratch/hosted-concord-delivery/issues/20-verify-the-existing-production-upgrade.md), including existing bundled execution where required.

Record the operator, date, revision, evidence and decision in [Issue #21](../../.scratch/hosted-concord-delivery/issues/21-admit-the-first-invited-team.md). Keep invitations paused until the operator approves admission. Verify that administrators can create accounts and that OIDC respects provisioning restrictions. Publish to private Git without a Personal runner. Pause invitations independently of signup and confirm that existing members retain access. [Closed signup does not hide public workspaces](../hosting.md#enable-https-and-verify). Check that anonymous visitors cannot access either team's private workspace. Leave federation off.

## Before public registration

[Issue #57](../../.scratch/hosted-concord-delivery/issues/57-decide-on-public-registration.md) requires five decisions or evidence sets. Two paths involve compute:

- [Issue #35](../../.scratch/hosted-concord-delivery/issues/35-enable-pilot-compute.md) requires [Issue #33](../../.scratch/hosted-concord-delivery/issues/33-qualify-remote-execution.md) and [Issue #34](../../.scratch/hosted-concord-delivery/issues/34-qualify-bundled-execution.md). Teams fund compute and inference under this plan. A compute hold does not establish approval to launch without it.
- [Issue #56](../../.scratch/hosted-concord-delivery/issues/56-obtain-independent-security-review.md) independently requires remote qualification, [Issue #48](../../.scratch/hosted-concord-delivery/issues/48-qualify-anonymous-access.md) and [Issue #51](../../.scratch/hosted-concord-delivery/issues/51-qualify-sign-in-and-shutdown.md). An independent reviewer must cover identity, tenant isolation, Git permissions, credentials, Runner traffic, public content and abuse. Fix critical and high findings, obtain independent retests and have the release maintainer verify closure.
- [Issue #53](../../.scratch/hosted-concord-delivery/issues/53-approve-hosted-policies.md) requires approved privacy, terms, acceptable use, abuse contact and any applicable imprint. Verify signed-out access. [Issue #54](../../.scratch/hosted-concord-delivery/issues/54-assess-the-invitation-pilot.md) requires real participant feedback and incident review. [Issue #55](../../.scratch/hosted-concord-delivery/issues/55-measure-production-capacity.md) requires actual capacity evidence. Simulations cannot replace these.

For a collaboration-only public launch, maintainers must explicitly approve a separate path in both the registration decision and security review, or complete the existing prerequisites. Retain bundled upgrade compatibility checks. Defer activation-specific evidence only for capabilities the operator can prove are disabled. Require full qualification and a new decision before enabling them.

Use this proposed decision record for each candidate. Leave the existing dependencies in force until maintainers accept both changes:

| Decision                                        | Required evidence                                                                                                                                    | Current result |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| Maintainers accept a collaboration-only release | Candidate SHA and image digests, exposed capabilities, approved exceptions for remote qualification and pilot compute, bundled compatibility results | Pending        |
| Independent reviewer accepts the reduced scope  | Denied execution tests, remaining exposed routes, anonymous and sign-in qualification, findings and independent retests                              | Pending        |
| Release maintainer verifies closure             | No unresolved critical or high findings, evidence matches the release                                                                                | Pending        |
| Operator authorizes admission                   | Named operator, date, signed-off policies, pilot feedback, measured limits, restore and upgrade results, tested stop switches                        | Hold           |

Missing KVM prevents guest execution, while [device pairing and read-only turns](../runner-devices.md#run-a-read-only-workbench-turn) have separate paths. Require a server-side policy across [device routes](../../apps/api/src/app.ts#L3534-L3700), sockets, Workbench, analysis, reviews, Schedules and worker dispatch. Test direct requests, existing grants, queued work, retries and restarts. Confirm zero user execution, model calls or fallback, while Git import and publication still work. Review exposed denial paths independently.

Test withdrawal of public content, moderation, email verification and GitHub and OIDC callbacks. Pause signup and invitations independently. [Signup checks the mode, pause and revision](../../apps/api/src/registration.ts#L61-L92). Verify that completing a stale request creates no account, grant or session. Existing users must still be able to sign in.

Keep signup closed until the [hosted operator](../../.scratch/hosted-concord-delivery/spec.md#human-decisions) reviews the upgrade, restore, monitoring and security evidence for the same release and records approval. This decision applies only to the hosted service.
