# 43: Review and publish a proposal

**What to build:** Compare changed bases, request edits, accept or decline. Publish separately through normal review and preserve contributor, reviewer and publisher credit.

**Blocked by:** 42: Suggest a document change

**Status:** completed

Public collaboration | [Local acceptance](../spec.md#testing-decisions)

- [x] Request changes, review a revised submission and distinguish acceptance, decline and publication. Show a comparison when the original has moved.
- [x] Require authorized publication against the reviewed version. Reconcile a lost response without a second external write.
- [x] Preserve contributor, reviewer and publisher separately. Verify a nonmember cannot use review or publication to access private source.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Local checks on 2026-12-14

The review route was missing. A submission without its suggestion ID could use the reserved publication ID. The public preview credited the publisher instead of the contributor. The contributor could not see publication status. The regression tests cover these failures, simultaneous decisions, revised and withdrawn submissions, a new Public revision, disabled suggestions and loss of repository access during preview.

On `f5e94a15` plus this change, 36 focused API, authorization, OpenAPI and Runner tests passed. The API and web type checks and UI lint passed. The Playwright publication preview tests used local responses on desktop and narrow screens. The publisher lost the submission response and the page read the existing status.

In a separate disposable check, the worker took the single publication job from the API test. A local adapter mapped the fixture repository and base to a bare Git repository. The loopback Runner advanced `main` and the adapter dropped the response. Recovery and another replay kept the same head, one new commit and the reviewed file contents. The worker recorded publication. The check used fixture permissions and no hosted credentials or live provider.

## Upgrade and recovery

Run `pnpm db:migrate` before starting the API and worker. Migration `0079_suggestion_review` gives each existing version an ID and leaves its decision and publication fields empty. Treat accepted changes as private source in backups.

On disposable PostgreSQL 17, a fresh setup and an upgrade from `0078_scope_suspension` reached timestamp `1797349333232`. Repeating the upgrade preserved all three accounts, ownership, membership, posting policy, the Public revision and all five suggestion versions. The contributor remained a nonmember.

After a lost response, reopen **Review suggestions** and check publication status. Recover the existing operation with its draft, submission receipt, outbox and Git refs. Do not start a new publication to resolve an uncertain write. Keep the new columns on rollback. Stop if review access, proposal text or publication history differs after restore.
