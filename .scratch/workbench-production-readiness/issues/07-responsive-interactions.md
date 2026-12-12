# 07: Explore responsive interactions

**What to build:** A tester can inspect an accessibility snapshot, interact with controls and compare layouts without restarting the preview or losing the current page.

**Blocked by:** 06: Open an isolated exploratory preview

**Status:** ready-for-agent

**External prerequisites:** Confirm that the dedicated runner can open a disposable preview for the test capture.

- [ ] Use the current snapshot to click, type, select and wait for a control that appears after an interaction.
- [ ] Switch between desktop and narrow viewports and between light and dark themes. Verify that the session and capture stay the same.
- [ ] Report stale controls and timed-out waits without acting on another control. Reject actions after expiry, cancellation or loss of access.
- [ ] Exercise the flow in a browser and verify that exploration neither creates a Browser check nor changes a Story's acceptance.
