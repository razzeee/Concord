# 21: Workspace isolation

**What to build:** Verify access and shared activity in staging with different participants across web and ACP.

**Blocked by:** 11: Thread import; 13: Shared tasks

**Status:** ready-for-agent

**External prerequisites:** Sign in to staging with an administrator and two participants with different permissions. Open a shared thread, list profiles, connect a scoped ACP client and verify a configured agent, approved test service and second workspace.

- [ ] Compare allowed operations and denials. Capture conflicting settings edits, child results and revocation during a call.
- [ ] Verify that the second workspace cannot read the thread, imported evidence or results.
- [ ] Record the candidate revision, environment, enabled capabilities, sanitized evidence and outcome. Leave missing access or approvals open with the reason. Use live observations for each claim.

## Comments

At `b84b1b7f`, we lacked access to both staging workspaces, an administrator account, two participant accounts with different permissions and a scoped ACP client. We could not compare web and ACP access or verify workspace isolation in staging.
