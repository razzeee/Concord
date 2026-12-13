# What access can each Git host delegate?

Type: research
Status: resolved

## Question

For GitHub, GitLab and Forgejo, which supported permissions separate sign-in, repository selection, creation of a private context repository and optional group membership synchronization? Identify revocation signals and limits for hosted and self-managed providers.

## Answer

GitHub Apps support selected repositories, separate creation and membership permissions, and distinct revocation events. Standard GitLab OAuth spans accessible projects. Creating a private project needs `api`, and membership events depend on the subscription tier. Forgejo 17 supports selected repositories with personal tokens. Its OAuth provider does not guarantee identity-only access.

The [provider comparison](https://github.com/razzeee/Concord/blob/ef7dde8037c5c3275971af341ead151d72466185/docs/research/2026-12-13-hosted-forge-access.md) covers version limits and revocation checks. [How does a team connect its Git account?](06-connection.md) must distinguish which repositories Concord uses from which repositories the credential can access.
