# 01: Qualify one disposable app on the real runner

**What to build:** On a configured rootless runner, exercise a pinned application preview with `specpi-browser-qa`, pinned Chromium, and disposable local fixtures. Demonstrate that the browser can distinguish an application failure from an unavailable prerequisite.

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

- [ ] Start one pinned preview and browser inside the runner boundary. Confirm readiness before interacting. Use a synthetic contributor account, with no live credentials or external target.
- [ ] At 390 × 844, submit a named draft and reload. Record **Passed** when it persists and **Failed** when the application loses it. Record the observed state, tested revision, viewport, and screenshot from the disposable preview.
- [ ] Exercise the missing contributor fixture and missing preview configuration. Record **Blocked** with a reason; neither case contacts a live URL or launches the browser in the API process.
- [ ] Extend the existing real-runner acceptance and isolation coverage. Record a successful qualification on the configured host; a mocked browser or dependency readiness probe alone does not qualify the preview.
