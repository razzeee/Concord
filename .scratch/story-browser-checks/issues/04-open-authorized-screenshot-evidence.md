# 04: Open screenshot evidence with current access

**What to build:** A reviewer opens the screenshot belonging to a particular browser check from the story. If capture is unavailable, the result tells the reviewer whether the check still reached a conclusion.

**Blocked by:** 03: Run a confirmed check and show what happened.

**Status:** ready-for-agent

- [ ] Store the captured screenshot as private evidence owned by the attempt. Show it alongside that attempt's observation and viewport without requiring Workbench thread membership.
- [ ] Recheck story and evidence permissions when serving both the result and the image bytes. Test a copied screenshot link as an authorized reviewer, a reader from another workspace, and a reader whose access was revoked.
- [ ] If capture fails after a conclusive nonvisual observation, retain the result with **Screenshot unavailable**. If the required visual evidence could not be captured, report **Blocked** and explain why.
- [ ] Verify image capture on the qualified disposable preview, authorized viewing from the story, and both missing-image outcomes. Capturing a screenshot does not publish an artifact.
