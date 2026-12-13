# 16: Milestone feed

**What to build:** Let a scoped external subscriber resume read-only updates for authorized Workbench threads and Runs.

**Blocked by:** 13: Shared tasks

**Status:** ready-for-agent

- [ ] Return only event ID, resource identity, state and time. Exclude prompts, answers, tool payloads and private links. Keep subscription access separate from webhook delivery.
- [ ] Recheck access on connection and each delivery. Test cross-workspace denial and mid-stream revocation through the public HTTP boundary.
- [ ] Exercise reconnect, cursor replay and duplicate suppression. Explain how to resynchronize after cursor expiry.
