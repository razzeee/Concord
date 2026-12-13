# 06: How does a team connect its Git account?

Type: grilling
Status: resolved
Blocked by: 01, 02

## Question

Which grants and consent steps cover sign-in, choosing an existing repository, creating a private seeded one and optional membership sync? Decide how to handle partial setup, missing privileges, revocation and external membership changes.

## Answer

The [Git onboarding decision](https://github.com/razzeee/Concord-context/blob/main/context/product/decisions/git-onboarding.md) separates sign-in from repository access. Require individual provider authorization for private repository content. Create only blank application repositories in the new flow. Offer optional initialization for separate context repositories. Preserve existing provisioning.

The [proposal decision](https://github.com/razzeee/Concord-context/blob/main/context/product/decisions/contribution-proposals.md) lets people suggest changes to public material without a Git account. An authorized maintainer handles publication. Keep branch and fork details optional for contributors.

[How can contributors propose document and design changes without Git access?](14-proposal-support.md) investigates the available publication and Penpot capabilities.
