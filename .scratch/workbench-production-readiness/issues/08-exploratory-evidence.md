# 08: Share exploratory evidence

**What to build:** A tester can share screenshots and short recordings from exploratory previews so a teammate can compare a defect with its fix.

**Blocked by:** 06: Open an isolated exploratory preview

**Status:** completed

**External prerequisites:** Confirm that the dedicated runner can open a preview and store test artifacts for a synthetic account.

- [x] Identify the capture, revision, viewport, theme and author for each item. Label it as exploratory evidence wherever it appears.
- [x] Bound recording duration and size. Stop recording when the session closes and clean up incomplete output.
- [x] Capture a defect and its fix on separate revisions. Verify that authorized teammates can reopen both items and revoked viewers cannot.
- [x] Confirm that exploratory evidence cannot satisfy a Story criterion. A separately confirmed Browser check retains its own evidence.

## Comments

The KVM preview test shared a screenshot and a timed sequence of steps on different revisions. A teammate reopened both items and lost access to both after a role change. Discarding a recording or closing the session left no extra items. Neither preview created a Browser check.

At `74c22e7b`, the separately confirmed Browser check ran in a signed KVM guest. It found the submitted draft after reload and reopened its own screenshot. The API denied access to the screenshot after revocation.

Desktop and narrow browser tests covered sharing, discarding and playback in both themes with simulated frames. Recordings include preview steps up to 15 seconds or 12 MiB.
