# What evidence permits public registration?

Type: grilling
Status: claimed
Blocked by: 05, 06, 11

## Question

Before the first external invitation, what recovery checks should replace or extend the single-user rollout rules?

How do we verify at every rollout stage that on-premises operators can enable the same signup flow while existing private installations stay closed by default?

Define invitation and verification policy, tenant isolation tests, abuse response, independent review and the operator's stop switch. What must fail closed on an upgrade, a stale signup form or an unfinished identity callback?

## Confirmed so far

Offer closed, invitation-only and public registration on every installation. Default to closed. Let instance administrators select a mode in Concord unless deployment configuration enforces one. Preserve administrator-created accounts, existing sign-in and explicitly configured OIDC provisioning.

Only instance administrators invite new users during the pilot. Operators can later delegate invitations to workspace and organization administrators. Existing users can still join workspaces by invitation. Bind each invitation to an email address, protect its token, allow revocation and expire it after one use or seven days.

Require a verified email for public signup. Accept trusted provider verification or verify the address directly. Support passwords, GitHub, GitLab and configured OIDC. Link sign-in methods only through an explicit authenticated action. Matching addresses never merge accounts or grant repository access.

Create no workspaces, repositories or memberships automatically. Apply only explicitly accepted invitation grants. Recheck registration policy before account creation, including pending verification links and identity callbacks. Closing public signup must not disable existing accounts. Self-hosters can use their own infrastructure throughout.
