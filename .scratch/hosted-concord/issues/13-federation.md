# Which federation choices must the pilot preserve?

Type: research
Status: resolved
Blocked by: 05

## Question

Can Fedify support direct ActivityPub federation between self-hosted Concord installations and Mastodon with Fastify, PostgreSQL and the existing job system? Identify what the pilot must decide about stable identities, public URLs and withdrawal before federation ships. Distinguish standard interactions from Concord extensions. Include a two-way Story reply test, moderation boundaries and the limits of remote deletion.

## Answer

The [federation research](https://github.com/razzeee/Concord/blob/d0a29513bb296cd908814eac28269479180e7208/docs/research/2026-12-13-hosted-federation.md) recommends stable actor and object IDs, WebFinger handles and public links independent of ownership. Record which revisions and fields were public and when maintainers withdrew them. Recheck access on delivery and retry.

Fedify supports Fastify and PostgreSQL. Its PostgreSQL queue could handle federation deliveries alongside pg-boss for Concord jobs. Defer library selection until a live trial. The report describes a two-way Mastodon reply test with standard Notes and readable fallbacks for Concord proposals. Nobody has run that test yet.

Remote deletion is best effort. Moving to a different domain can break links and reply threads even if followers migrate.
