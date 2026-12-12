# 07: Explore responsive interactions

**What to build:** A tester can inspect an accessibility snapshot, interact with controls and compare layouts without restarting the preview or losing the current page.

**Blocked by:** 06: Open an isolated exploratory preview

**Status:** completed

**External prerequisites:** Confirm that the dedicated runner can open a disposable preview for the test capture.

- [x] Use the current snapshot to click, type, select and wait for a control that appears after an interaction.
- [x] Switch between desktop and narrow viewports and between light and dark themes. Verify that the session and capture stay the same.
- [x] Report stale controls and timed-out waits without acting on another control. Reject actions after expiry, cancellation or loss of access.
- [x] Exercise the flow in a browser and verify that exploration neither creates a Browser check nor changes a Story's acceptance.

## Comments

The pinned KVM preview kept the draft and selection across layout changes. A stale click left the draft untouched. The tester submitted it once, waited for the new button and saw a timeout for a missing button. A teammate replayed the switch from narrow dark mode to desktop light mode. The Story's criteria and empty Browser check history stayed the same.

The runner rejected steps after disconnect and expiry. The API denied access after a role change. Desktop and narrow browser tests covered both themes with a simulated stream backed by a second browser page.
