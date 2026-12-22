# Permanent personal handles for Werkli accounts

Status: ready-for-agent

## Problem Statement

An editor working in Git needs to name the same person that teammates see in Werkli. Display names can change or collide. Today a person can register without a Handle, and claiming one depends on federation setup. A team that keeps its work private still needs durable references for artifact owners and Story Assignees.

## Solution

Give each person one permanent Handle per installation. Use the full ActivityPub address in Markdown. Keep federation optional. Preserve existing addresses and migrate accounts without one once, without interrupting sign-in.

## User Stories

1. As a new user, I want an available Handle suggested during registration so that I can choose a lasting name.
2. As a new user, I want to see the full address and learn where it can appear before committing so that I understand the privacy implications.
3. As a registrant, I want a useful error if another person claims my suggestion so that I can finish registration with another name.
4. As a member of a private installation, I want a Handle with federation disabled so that I can collaborate through Git.
5. As an existing user, I want my claimed Handle preserved even if I paused federation so that old references still work.
6. As an existing user without a Handle, I want the upgrade to assign one automatically so that I can keep signing in without a setup prompt.
7. As an account holder, I want to see my full Handle in account settings so that I can share it with collaborators.
8. As an account holder, I want email and display name changes to leave my Handle intact so that teammates can still find me.
9. As a former member, I want my retired Handle to stay reserved so that nobody else inherits my attribution.
10. As a workspace maintainer, I want people and workspaces to share one collision check so that an address identifies exactly one identity.
11. As a contributor, I want to choose where to federate replies so that being named in Git never opts me into posting.
12. As a product editor, I want to identify owners by full Handle across Stories, Features, Requirements and documents so that ownership remains clear outside Werkli.
13. As a maintainer, I want old owner references to remain readable so that my team can adopt Handles without rewriting its repository.
14. As a reviewer, I want to resolve ambiguous names explicitly so that an import cannot silently attribute someone else's work to me.
15. As an administrator, I want a repeatable upgrade that preserves reservations so that a restart cannot change identity assignments.

## Implementation Decisions

- Follow ADR-0006 and retain the separate Workspace identity and Personal identity in ADR-0003. Reuse the existing identity registry, permanent reservations and installation domain. Use the full address, including the leading at sign and domain, in canonical context. Quote addresses when writing YAML.
- Decouple local identity allocation from federation availability. Validate the existing lowercase letter, digit and underscore rules and the 30-character limit on the server. Check availability again when creating the account. Concurrent claims must have one winner and leave no partial account.
- Cover every supported account creation path. Show the complete permanent address, explain visibility to repository readers and handle unavailable suggestions. A Handle alone exposes no new public profile, enables no federation and grants no permissions. Preserve operator settings, workspace approvals, author consent and withdrawal behavior.
- Run a one-time migration for existing accounts missing Handles. Normalize the email local part, use a valid fallback for an empty result and reserve room for numeric suffixes. Resolve collisions in a stable order across personal, workspace and retired names. Preserve existing claims, including disabled identities. A retry or later email change must not reassign anyone.
- Explain before rollout that generated Handles can expose part of an email address and connect activity across projects. Keep full emails out of generated references and migration diagnostics. Do not rewrite existing Git history or automatically commit owner changes.
- Preserve legacy strings and unknown addresses through editing, publication and indexing. Offer explicit mapping to a Personal identity. Never match on display name or local part alone, or treat a Workspace identity as a person. Keep current owner validation and access checks. Use existing contracts and regenerate clients for changed APIs.

## Testing Decisions

- Extend the existing Personal identity browser flow and registration coverage. Verify suggestions, validation, a lost claim race, sign-in after upgrade, immutable addresses, consent controls and disabled federation on desktop and narrow screens.
- Use the existing API integration suite with disposable PostgreSQL. Replace the optional-handle expectation while retaining uniqueness, deletion and retirement checks. Upgrade a pre-change fixture with duplicate local parts, punctuation, non-ASCII input, long names, existing suffixes, disabled identities and reserved names. Repeat the upgrade and compare account-to-Handle mappings. Exercise concurrent account and workspace claims.
- Exercise the existing context parser, editor and publication behavior with mixed legacy owners, full addresses and unresolved references. Round-trip unrelated edits and verify that explicit owner changes leave other fields intact. Check that assigning ownership grants no workspace access.
- Use the existing federation approval and withdrawal scenarios to verify that migration alone creates no sends or public exposure. Assert results visible to users and API clients. Local fixtures establish application behavior only.

## Qualification and approval

For federated interoperability, use a disposable HTTPS installation with a trusted proxy and a controlled peer. The operator verifies the configured origin, existing actor lookup, peer connectivity and authority to enable federation on test accounts. On the candidate revision, compare existing actor addresses before and after upgrade. Verify that an account with federation disabled makes no unsolicited post, then exercise an explicitly approved reply and withdrawal. Record the revision, redacted actor lookups and peer observations. Missing operator access or peer connectivity blocks this live check. Local simulations alone cannot establish peer behavior.

## Out of Scope

Handle renaming or reuse, automatic federation enrollment, repository-wide owner rewrites, remote account provisioning and Story delivery controls.

## Further Notes

This is the identity prerequisite for Story delivery. The earlier product guidance about public visibility and consent comes from Werkli-context revision `449e8a101d98bd3684c43442f84c30d36978dd2a`. The local Handle requirement extends that guidance.
