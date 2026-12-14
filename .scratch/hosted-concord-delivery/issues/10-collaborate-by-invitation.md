# 10: Collaborate by invitation

**What to build:** Invite a registered user into a specific workspace. Show grants before acceptance and resolve competing edits without losing drafts or attribution.

**Blocked by:** 06: Enforce inherited and direct access; 08: Invite a verified user

**Status:** completed

Private pilot | [Local acceptance](../spec.md#testing-decisions)

- [x] Invite a registered user, preview the exact workspace role and require acceptance. Reject a stale invitation after inviter authority is lost.
- [x] In independent browser sessions, edit the same Story. Show the other actor's update without losing unsent text or focus. Reconcile conflicting versions explicitly.
- [x] Remove the assignment and verify the user cannot reopen the draft through a direct link unless an independent grant still applies.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Local evidence

At `8ead6198`, 18 focused Fastify and OpenAPI tests passed on Linux with disposable PostgreSQL 17.11 under rootless Podman. The image digest was `sha256:aa90e97ee862e558111d34cfb8b2c4bec768c2b039fb791341686928560263b3`. API and web type checks passed. Regenerating the API after merging `5b300175` produced no changes.

```sh
pnpm exec vitest run --testTimeout=30000 --hookTimeout=30000 --no-file-parallelism apps/api/src/{app,openapi,invitations}.test.ts -t 'only the invited|owners manage members|final admin|organization|deactivat|stale draft|OpenAPI|Account invitations|private repository'
pnpm test:e2e workspace-invitations.spec.ts --retries=0
```

Set `TEST_DATABASE_URL` to a disposable database for Vitest. For Playwright, set `STORY_INVITATION_WORKSPACE` to a disposable Product workspace with synchronized context and an administrator who can manage members. Local Fastify and Vite used password accounts and an empty Git snapshot fixture without hosted credentials.

The invitation endpoint first returned 404. Restoring the inviter's admin role then revived an old invitation. A later check found that the instance pause still allowed workspace invitations. The tests now verify wrong-account denial, revocation, expiry, lost authority, pause and concurrent acceptance. Only one request granted the role.

Desktop and narrow sessions showed the workspace and Product owner role before acceptance. The recipient could not read the draft before accepting or after removal. Two editors changed the same title. The second editor kept focus and unsent text, saw the first editor's email and changes, combined both titles and retained the other description. The first editor saw the result and who saved it. The direct link returned a missing page after removal.

## Upgrade and recovery

Apply `0050_workspace_invitations` after `0049_invitation_policy`. The new table starts empty. Existing memberships, drafts and registration settings need no backfill. Add member still grants access immediately. Invite member requires acceptance on the Workspaces page within seven days.

Drain older API processes before sending invitations. They cannot invalidate invitations when authority changes. Stop on lost drafts, changed access or lockout. Pause invitations, revoke outstanding offers by email and check accepted assignments before reverting. The previous API ignores the new table. Ticket 01 covers the installation upgrade. Live qualification remains separate.
