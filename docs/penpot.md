# Penpot live acceptance

Issue 20's disposable qualification runs real Penpot **2.17.2**, Concord's built API and exported worker handlers, PostgreSQL, and a local artifact volume. No fixture provider participates in this path. It does not use the normal application compose stack.

## Run

Prerequisites are Docker with Compose, Bash, tar, and an installed and built checkout. No account, token, design file, host database, or externally provisioned storage is needed.

```sh
pnpm install --frozen-lockfile
pnpm build
bash scripts/penpot-acceptance.sh
```

The script copies the checkout and installed dependencies into a container-owned volume. This works when the Docker daemon cannot bind-mount the CLI's workspace. It excludes `.env` files, Git metadata, scratch issues, and browser reports. Build immediately before running so the copied `dist` files match the source. The script does not build or modify shared application code.

Allow several minutes after the first image pull. Native `update-file` notifications have a two-minute batch timeout, followed by Penpot worker scheduling. The test waits up to five minutes for the real delivery; it does not shorten Penpot's batch interval or manufacture that initial POST.

Every run first deletes, then recreates the reserved Compose project `concord-penpot-acceptance`. Do not run two copies concurrently. Successful and failed runs clean up their own deployment by default.

```sh
# Retain this deployment for diagnosis after the script exits.
PENPOT_ACCEPTANCE_KEEP=1 bash scripts/penpot-acceptance.sh

# Inspect service status. Logs and database contents can contain test credentials.
docker compose -p concord-penpot-acceptance -f compose.penpot-test.yaml ps

# Remove only this reserved project and its volumes.
bash scripts/penpot-acceptance.sh down
```

Retaining the deployment leaves Penpot, the databases, Redis, and an idle Node runner. The test closes the Concord API listener when it finishes. Rerun the shell entry point, not the JavaScript file, to start another acceptance run with clean databases.

## Isolation and configuration

- The stack publishes no host ports. Neither PostgreSQL service is reachable through port 55439.
- `concord-penpot-test-db` belongs to the separate database integration suites. This runner never connects to, truncates, stops, or removes it.
- All service, network and volume names belong to `concord-penpot-acceptance`. Cleanup does not use Docker prune or the normal `compose.yaml`; unrelated `backend-*` containers are untouched.
- Penpot backend, frontend, and exporter all use the `2.17.2` image tag. Backend and exporter share Redis; Penpot has its own PostgreSQL 15 database and asset volume. Concord uses a separate PostgreSQL 17 database and applies the real migrations.
- Flags explicitly enable registration, password login, access tokens and webhooks. Email verification and secure cookies are disabled only for this private HTTP deployment. Telemetry is disabled.
- The public URI is `http://penpot-frontend:8080`. Native callbacks go to `http://receiver:3000` on the project network.
- `PENPOT_SSRF_ALLOWED_HOSTS=receiver` permits that exact callback hostname. It does not disable SSRF checks globally or allow all private-network destinations.
- Credentials in the compose file are disposable test credentials. Do not reuse this configuration for production or publish its services to the internet.

## Provisioning protocol

The runner uses JSON RPC at `/api/main/methods/<method>`, with `Accept: application/json`, `Content-Type: application/json`, and `X-Client: concord`.

1. `prepare-register-profile`, `register-profile`, and `login-with-password` create a random test account and obtain its session cookie.
2. `create-access-token` creates a real PAT. Subsequent calls authenticate with `Authorization: Token <PAT>`.
3. `create-file` uses the profile's default project. `update-file` creates a board with `add-obj`, a flow with `set-flow`, and a component definition with `add-component`. The main component instance is the new board. Penpot validates and persists these changes; the test does not insert serialized design documents into SQL.
4. `create-file-snapshot` creates the labelled, user-saved version used by historical provider reads and retained Concord evidence.
5. Concord's admin API saves the encrypted PAT, selects the file and rotates a random callback secret. Penpot's `create-webhook` performs a real HEAD request to this URL. `update-webhook` explicitly sets `isActive: true` before testing delivery.

Explicit activation matters: the 2.17.2 `create-webhook` handler passes a nullable `is-active` value to its insert, and webhook lookup requires `is_active=true`. Creating a URL without activating it passed HEAD validation but did not produce a POST in the initial qualification attempt.

Primary sources, pinned to the same release:

- [Official compose example](https://github.com/penpot/penpot/blob/2.17.2/docker/images/docker-compose.yaml).
- [Registration and password login](https://github.com/penpot/penpot/blob/2.17.2/backend/src/app/rpc/commands/auth.clj).
- [PAT commands](https://github.com/penpot/penpot/blob/2.17.2/backend/src/app/rpc/commands/access_token.clj).
- [File creation](https://github.com/penpot/penpot/blob/2.17.2/backend/src/app/rpc/commands/files_create.clj) and [update-file schema and batching](https://github.com/penpot/penpot/blob/2.17.2/backend/src/app/rpc/commands/files_update.clj).
- [Board, flow and component change schemas](https://github.com/penpot/penpot/blob/2.17.2/common/src/app/common/files/changes.cljc).
- [Saved-version commands](https://github.com/penpot/penpot/blob/2.17.2/backend/src/app/rpc/commands/files_snapshot.clj).
- [Webhook configuration and HEAD validation](https://github.com/penpot/penpot/blob/2.17.2/backend/src/app/rpc/commands/webhooks.clj), [native sender and accepted statuses](https://github.com/penpot/penpot/blob/2.17.2/backend/src/app/loggers/webhooks.clj), and [exact-host SSRF allowlist](https://github.com/penpot/penpot/blob/2.17.2/backend/src/app/util/ssrf.clj).

The inspected tag resolved to source commit `1d2c37e52c733f74017d90b0fd1ae2d074a5c33d`.

## Assertions

`scripts/penpot-acceptance.mjs` fails on any failed assertion and prints credential-free `PASS` checkpoints.

- Runs the existing `packages/penpot/src/penpot.integration.test.ts` with real `PENPOT_TEST_URL`, `PENPOT_TEST_TOKEN`, and `PENPOT_TEST_FILE_ID`. This checks the actual profile, current revision, saved-version list, and stable repeated historical reads. The environment guard cannot silently skip the test because all three variables are supplied.
- Checks all four imported object kinds, their exact external IDs, and source links against the provisioned design.
- Runs `createApp` with the real provider, PostgreSQL, production request logging, and a real listener. Admin operations use its inject interface. Penpot HEAD and POST requests traverse the Docker network into that listener.
- Requires native Java HEAD validation and a native `penpot/` POST user agent. Wrong callback secrets return 401 for both methods. Successful native deliveries return 204 and leave Penpot's webhook error count at zero. Penpot accepts only 200 and 204, not 202.
- Verifies that native POST bytes are durably stored with their SHA-256 checksum, mark the source stale, and create outbox work. Reposting the identical bytes twice returns 204 without another delivery or job. Processing the same delivery twice queues exactly one synchronization job.
- Calls the exported production synchronization handler with the persisted outbox payload and job ID. The real provider imports current and saved revisions. No fake provider or substituted document is used.
- Uses `createPenpotDocumentStorage` against the local artifact directory. Reads back imported objects and checks document byte counts and SHA-256 checksums. Attempts to overwrite an existing key with different content, then confirms the original bytes remain unchanged.
- Disables the native hook and changes Penpot again, then marks the source poll-due in the isolated database and calls the production reconciliation handler. This checks recovery when the notification is missed without waiting for the normal polling interval.
- Directs import writes beneath an existing regular file to force a filesystem error. The first two attempts reject with `penpot_storage_unavailable`; the third reaches `failed`. All three retain the prior current snapshot and original evidence checksums. Admin-requested retry through the API then imports the new revision into the working artifact directory and returns to `current`.
- Checks production logs for the absence of the PAT and callback bearer secret, and audit rows for the absence of the callback secret.

The callback URL is a bearer credential, not a signed payload. Native Penpot supplies neither a signature nor a stable delivery-ID header. Concord authenticates the URL and deduplicates exact payload bytes; polling and revision-aware imports reconcile notifications with different payloads.

This runner qualifies the API, durable outbox records, provider, exported worker handlers and real object storage together. It intentionally invokes worker handlers directly to control retry attempts. It does **not** claim to test pg-boss dispatch timing, process-crash recovery, the normal compose stack, browser UI, or every database-fixture test case. Those remain separate suites.

## Local artifact storage verification

On 2026-12-03 the disposable stack ran on rootless Podman with a local artifact volume. Two imported snapshots matched their recorded sizes and SHA-256 checksums, and a duplicate write preserved the original bytes. A native webhook arrived after 128036 ms. All three failed filesystem writes retained the prior snapshot, and an owner retry imported the new revision.

## Recorded evidence (before local artifact storage)

On 2026-09-06 UTC, two consecutive fresh-deployment runs completed successfully after correcting the runner's SQL column name and explicitly activating the Penpot webhook. The second run also enabled and verified production log redaction and consumed persisted outbox payloads.

Final command: `bash scripts/penpot-acceptance.sh`, exit status 0.

```text
PASS real RPC user/PAT/file/board/flow/component/saved-version provisioned
packages/penpot/src/penpot.integration.test.ts: 1 test passed, 75ms
PASS native create-webhook HEAD and invalid-secret rejection
PASS real worker import and MinIO checksum/bytes/conditional-write qualification: 2 snapshots
PASS native delayed POST, durable intake, duplicate POST/job idempotency: delayMs 128326
PASS missed-webhook polling, real storage failure x3, terminal failed state, retained evidence, owner retry recovery
PASS callback/PAT log redaction and credential-free audit events
PASS disposable live Penpot 2.17.2 acceptance
```

The final disposable file was `b9a78466-d5eb-8106-8008-984d08c8e95c`. The preceding successful run observed a native delivery delay of 128334ms. No Concord provider changes were needed. No integration failure remains in this runner.

Pulled image digests during qualification:

| Image                                      | Digest                                                                    |
| ------------------------------------------ | ------------------------------------------------------------------------- |
| `penpotapp/backend:2.17.2`                 | `sha256:770b55f6e51bfcee49152b30858ca6a47143256de8d43953a50b952b5c60bb55` |
| `penpotapp/frontend:2.17.2`                | `sha256:94fa2864d8fc0cd62245af95c03cca89306a7fd23c206a98a3e9dc9a376ea27e` |
| `penpotapp/exporter:2.17.2`                | `sha256:72a8061e88069b9baf0767bc11fbf3310d2527bb5964ca084cf8c844d84306c8` |
| `minio/minio:RELEASE.2025-04-22T22-12-26Z` | `sha256:a1ea29fa28355559ef137d71fc570e508a214ec84ff8083e39bc5428980b015e` |

The final run removed all acceptance services, five project volumes and the project network. A subsequent `docker ps` still listed the original `concord-penpot-test-db` and unrelated `backend-*` containers. Images remain cached for the next run.

### Final implementation qualification

After the review fixes and consolidated migration, `pnpm test:penpot` passed again on 2026-09-06. The live provider test passed in 70ms; native delivery took 129335ms. The fresh file ID was `f29aa3b5-c7b1-8078-8008-9856f048c359`. This run uses lazy S3 initialization, renewable import leases, and separate source and credential generations. Separate provider fixtures verify stable historical checksums after a current-file rename. The failure fixture now writes and deletes a probe object before removing its bucket, so it still tests actual failed uploads after lazy initialization.

The normal production-stack acceptance also passed on the final code: 46 browser tests, 68 API tests, 110 worker tests, and five live Forgejo tests, without retries. That run additionally checks callback-path redaction through the bundled Nginx proxy and includes all 20 Penpot browser cases. It uses deterministic Penpot browser fixtures; the live Penpot service is qualified separately by the runner above.

Both acceptance projects cleaned up their containers, networks, and volumes. The separate `concord-penpot-test-db` development-test container and its anonymous volume were also removed after verification. The full `pnpm test`, `pnpm check`, and `pnpm build` commands passed. All environment-gated suites skipped by the ordinary unit command ran in the two acceptance commands.
