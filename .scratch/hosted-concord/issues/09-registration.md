# 09: What evidence permits public registration?

Type: grilling
Status: resolved
Blocked by: 05, 06, 11

## Question

Before the first external invitation, what recovery checks should replace or extend the single-user rollout rules?

How do we verify at every rollout stage that on-premises operators can enable the same signup flow while existing private installations stay closed by default?

Define invitation and verification policy, tenant isolation tests, abuse response, independent review and the operator's stop switch. What must fail closed on an upgrade, a stale signup form or an unfinished identity callback?

## Answer

The [registration and launch decision](https://github.com/razzeee/Concord-context/blob/main/context/product/decisions/registration-and-launch.md) requires a verified restore before inviting external users. Rehearse the production upgrade on a copy and check the actual installation after deployment. Keep risk-based release checks.

Use an invitation-only pilot, independent security review, automated isolation tests, realistic load tests and verified operational controls. Resolve critical and high-severity findings and publish the service policies before opening signup. The operator decides when to open. Self-hosted operators need no external approval.

Offer closed, invitation-only and public registration on every installation. Default to closed. Let instance administrators select a mode in Concord unless deployment configuration enforces one. Preserve administrator-created accounts, existing sign-in and explicitly configured OIDC provisioning.

Only instance administrators invite new users during the pilot. Operators can later delegate invitations to workspace and organization administrators. Existing users can still join workspaces by invitation. Bind each invitation to an email address, protect its token, allow revocation and expire it after one use or seven days.

Require a verified email for public signup. Accept trusted provider verification or verify the address directly. Support passwords, GitHub, GitLab and configured OIDC. Link sign-in methods only through an explicit authenticated action. Matching addresses never merge accounts or grant repository access.

Create no workspaces, repositories or memberships automatically. Apply only explicitly accepted invitation grants. Recheck registration policy before account creation, including pending verification links and identity callbacks. Closing public signup must not disable existing accounts. Self-hosters can use their own infrastructure throughout.

Rate-limit sensitive operations and expensive requests. Avoid disclosing whether an email address has an account. Start without CAPTCHA or mandatory external services. Let operators stop registration and invitations independently, including pending requests.

Limit automated enforcement to temporary restrictions. Administrators can suspend accounts, workspaces or organizations without deleting content. Invalidate suspended users' sessions and keep their usual display names on contributions. Keep abuse reports private to authorized moderators and audit each action with its reason.

Allow self-service account deletion after ownership obligations are resolved. Keep [public contributions](https://github.com/razzeee/Concord-context/blob/main/context/product/decisions/public-workspaces.md#participation-and-moderation) visible under Ghost without linking back to the deleted account.
