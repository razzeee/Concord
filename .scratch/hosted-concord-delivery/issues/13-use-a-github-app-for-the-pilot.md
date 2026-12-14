# 13: Use a GitHub App for the pilot

**What to build:** Connect a selected repository, verify individual access and submit a protected change for review. Keep sign-in separate and handle retries without duplicate writes.

**Blocked by:** 12: Enforce private repository access

**Status:** completed

Private pilot | [Local acceptance](../spec.md#testing-decisions)

- [x] With a simulated GitHub installation, show the selected repository and granted scopes. Signing in alone grants no repository access.
- [x] Confirm the destination and base, respect protected branches and attribute the responsible person. Reconcile a lost response without creating another branch or request.
- [x] Revoke individual access and verify denial before the next write. Preserve existing Forgejo behavior. Reserve external writes for live qualification.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Local checks on 2026-12-14

The first selection test accepted the wrong installation. The first Git test advanced an existing branch instead of requiring a new one. An invalid confirmation initially obtained a write token. The fixes reject all three cases.

At `333a030f`, the local run used Node 24.22.0, disposable PostgreSQL 17 Alpine under Podman, local Git repositories, a generated test key and simulated provider responses. The database image digest was `sha256:b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24`. With `TEST_DATABASE_URL` set to the disposable database, 42 API and worker tests passed. Another 102 tests covered the adapters, Workbench Git operations and architecture.

```sh
pnpm exec vitest run --no-file-parallelism apps/api/src/{app,bearer-workbench-write}.test.ts apps/worker/src/service.test.ts -t 'GitHub App|writes a new pull request|private source reads|shared Git access|Forgejo|repository synchronization|project setup|publication stops|application indexing'
pnpm exec vitest run --no-file-parallelism packages/git/src/{github,gitlab,forgejo}.test.ts apps/api/src/interactive-workbench.test.ts scripts/architecture.test.mjs
```

Sign-in alone failed to open the private preview. The engineer linked an individual account and reviewed the selected repository, installation permissions, topic branch, protected base and revision. The local commit named the engineer. Revoking write access after the push stopped pull request creation. After access returned, the test lost the creation reply. Repeating the confirmed request found the original pull request with read access. The branch stayed at the same commit and the provider received one creation request. The Forgejo tests ran without pilot configuration.

## Pilot setup and recovery

No database migration is required. Leave `CONCORD_GITHUB_APP` unset on existing installations. To opt in, set it on the API to a JSON object with `workspaceId`, numeric `appId`, `installationId` and `repositoryId`, and `keyPath` pointing to the mounted private key. Use one GitHub.com application repository. Keep the existing shared connection for discovery and synchronization. It needs read access. Each participant links a separate account through `PUT /api/workspaces/:workspaceId/git-forge/personal`. Select the application through `POST /api/workspaces/:workspaceId/git-forge/repositories`. The pilot verifies the installation instead of creating a repository webhook.

From a signed-in session, send `commitMessage`, `prTitle` and `prBody` to `POST /api/workspaces/:workspaceId/workbench/threads/:threadId/push-pr/preview`. Check the patch and destination. Send the same fields and the returned digest as `applyDigest` to `POST` on `push-pr`. Only submission requests Contents and Pull requests write permissions for the selected repository.

After an uncertain reply, retry with the same actor and digest. Keep the original thread and request record. If the branch exists but no request was sent, restore access and preview again. Stop if the repository identity, permissions or result cannot be verified. Resolve pending submissions before removing the pilot settings. Live GitHub writes, webhook delivery and deployment qualification remain separate.
