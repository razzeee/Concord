# 08: Share exploratory evidence

**What to build:** A tester can share screenshots and short recordings from exploratory previews so a teammate can compare a defect with its fix.

**Blocked by:** 06: Open an isolated exploratory preview

**Status:** ready-for-agent

**External prerequisites:** Confirm that the dedicated runner can open a preview and store test artifacts for a synthetic account.

- [ ] Identify the capture, revision, viewport, theme and author for each item. Label it as exploratory evidence wherever it appears.
- [ ] Bound recording duration and size. Stop recording when the session closes and clean up incomplete output.
- [ ] Capture a defect and its fix on separate revisions. Verify that authorized teammates can reopen both items and revoked viewers cannot.
- [ ] Confirm that exploratory evidence cannot satisfy a Story criterion. A separately confirmed Browser check retains its own evidence.
