# 01: Qualify one disposable app on the real runner

**What to build:** On a configured rootless runner, exercise a pinned application preview with `specpi-browser-qa`, pinned Chromium, and disposable local fixtures. Demonstrate that the browser can distinguish an application failure from an unavailable prerequisite.

**Blocked by:** None for the current runner. Repeat the checks on the replacement guest in [Issue #52](../../product-context-platform/issues/52-qualify-guest-integrations.md). The Pi transport probe does not run Chromium.

**Status:** ready-for-agent

- [ ] Start one pinned preview and browser inside the runner boundary. Confirm readiness before interacting. Use a synthetic contributor account, with no live credentials or external target.
- [ ] At 390 × 844, submit a named draft and reload. Record **Passed** when it persists and **Failed** when the application loses it. Record the observed state, tested revision, viewport, and screenshot from the disposable preview.
- [ ] Exercise the missing contributor fixture and missing preview configuration. Record **Blocked** with a reason; neither case contacts a live URL or launches the browser in the API process.
- [x] Add real-runner [acceptance](../../../tests/e2e/command-runtime.acceptance.ts#L292) and [isolation](../../../tests/isolation/command-runtime.test.ts#L351) coverage.
- [ ] Run `pnpm test:isolation` and `pnpm test:acceptance` on the designated runner. Record the host, tested revision, and results, including the authorized screenshot view and the outcomes when optional or required capture fails.

## Recorded evidence

[PR #117](https://github.com/razzeee/Concord/pull/117) records Passed, Failed, and Blocked outcomes with pinned Chromium in local Bubblewrap. Its designated-runner suites stopped at host preflight because the rootless XFS test pool was unavailable. The API test used a fixture receipt. Neither result qualifies the designated runner.
