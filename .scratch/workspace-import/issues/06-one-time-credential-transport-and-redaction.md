# 06: One-time credential transport and redaction

Type: grilling
Status: resolved
Blocked by: 03, 04

## Question

How should user-supplied one-time credentials (HTTPS Git tokens, Jira email + API token / DC PAT, GitHub PAT, GitLab PAT) travel safely from the HTTP API request to asynchronous `pg-boss` worker jobs (and `apps/runner` for Code import), and be wiped/expired on terminal completion, failure, or timeout without ever leaking into `job_outbox`, `pg-boss` job JSON, logs, `session_events`, or `audit_events`?

Decisions to settle:

1. **Storage & transport mechanism**: Encrypted one-shot column on the import run table (using `encryptRepositoryCredential` / existing encryption key) vs. separate ephemeral secret table, strictly excluding raw or encrypted tokens from `job_outbox.payload` and `pg-boss` payloads.
2. **Wipe & TTL guarantees**: Immediate nullification on every terminal outcome (succeeded, failed, cancelled) plus a sweep/TTL guarantee for crashed or abandoned jobs.
3. **Retry interaction**: Since one-time credentials are wiped on terminal failure, how manual retry works (user re-enters credentials on retry vs. keeping encrypted credentials only during automatic transient retries before terminal failure).
4. **Redaction boundaries**: Concrete invariants across Fastify logs, worker logs, runner `stderr`, error responses, and `audit_events`.

## Answer

### 1. Encrypted One-Shot Storage & Transport

- Store user-supplied credentials in a nullable `credentialEncrypted` column on `workspace_imports`, encrypted at rest via Concord's existing `encryptRepositoryCredential` (`AES-256-GCM` with `REPOSITORY_ENCRYPTION_KEY`) using `{ username?: string, token: string }` (supporting Git `username`+`token`, Jira Cloud `email`+`apiToken`, Jira DC/GitHub/GitLab `token`, or `null` for public Git repos).
- `job_outbox.payload` and `pg-boss` job JSON carry **only** `{ workspaceId, importId }`—never raw or encrypted credentials. The worker reads and decrypts `credentialEncrypted` from `workspace_imports` by `importId`.

### 2. Wipe & TTL Crash-Safety Guarantees

- **Immediate terminal wipe:** Null `credentialEncrypted` atomically inside the same DB update that transitions `workspace_imports.status` to `succeeded`, `failed`, or `cancelled` (plus a worker `finally` guard on unhandled terminal errors).
- **TTL safety net:** Store `credentialExpiresAt` (`createdAt + 30 minutes`, strictly beyond the 12-minute `pg-boss` expiry). The worker refuses to decrypt an expired credential (marking the run `failed` with `credential_expired` and nulling `credentialEncrypted`), and a lightweight worker startup/periodic sweep nulls any non-null `credentialEncrypted` where `credentialExpiresAt < now()` or `status` is terminal (covering OOM/crash kills).

### 3. Retry Lifecycle

- Retain `credentialEncrypted` only across bounded in-flight `pg-boss` transient retries (e.g. `retryLimit: 1`, before `credentialExpiresAt` and before any terminal state).
- Wipe immediately once the run reaches a terminal state; manual UI retries always create a new `workspace_imports` run with freshly entered credentials.

### 4. Redaction & Client-Cache Boundaries

- **Web client:** Keep one-time tokens out of React Query cache, URLs, and `localStorage`; clear token form state on submit/unmount (using generated Orval request functions/mutations that never cache request credentials).
- **API / Worker / Runner:** Reject `user:pass@` embedded URLs at Zod validation; never emit credentials or `Authorization` / `PRIVATE-TOKEN` headers into Fastify logs, `audit_events`, `session_events`, `workspace_imports.errorMessage`, `warnings`, or `summary`; zero runner `git` `stderr` buffers in `finally` and map failures to fixed error codes only.
