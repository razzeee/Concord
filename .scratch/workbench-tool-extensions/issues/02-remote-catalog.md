# 02: Remote catalog

**What to build:** Let a workspace administrator test a disabled HTTPS MCP connection and review the read operations it offers.

**Blocked by:** None

**Status:** ready-for-agent

- [ ] Show origin, last check, status, approved operations and affected profiles. Discover metadata without business calls. Distinguish disabled, unreachable, unauthenticated and changed connections.
- [ ] Require explicit review of public or read-only access. Reject reliance on server hints. Namespace by stable connection identity, reject collisions and pin descriptions and input and output contracts.
- [ ] Test additions, changes and removals with a controlled server. Withdraw missing or changed operations immediately and require review before use. Treat remote metadata as untrusted.
- [ ] Enforce destination rules and bounded requests at the connection boundary. Keep credentials in the secret store, show only rotation status and a reference, and reject concurrent stale edits.
