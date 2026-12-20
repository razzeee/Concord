# 18: Qualify two Concord installations

**What to build:** Verify the complete conversation in both directions, including the personal list and unfollow.

**Blocked by:** 08: Update a shared Story; 13: Answer from a local Story; 14: Discuss a Story from home

**Classification:** live-qualification

**Status:** ready-for-human

**External prerequisites:** The integration maintainer verifies two independent candidate HTTPS origins, operator access, separate participant and maintainer accounts, working workers, discovery and signed follows in both directions.

- [ ] Follow by handle and URL, confirm personal list visibility and one Story with its approved revision link. Repeat with the installations exchanging roles.
- [ ] Capture moderated public replies, answers and mentions under the correct parent, an in-place update and no unintended membership or canonical context changes.
- [ ] Verify unfollow stops future deliveries and refollow sends no backlog. Record observations independently for each direction.
- [ ] Attach redacted candidate evidence with revision, image digests, peer versions, environment, operator, time, links, delivery outcomes and cleanup. Missing access or results block qualification. Simulations cannot substitute for live checks.
