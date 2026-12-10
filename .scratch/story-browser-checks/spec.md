# Browser checks for story acceptance criteria

Status: ready-for-agent

The story confirmation, run results, screenshot access, and retry history shipped in [PR #117](https://github.com/razzeee/Concord/pull/117). [Issue #01](issues/01-qualify-a-disposable-preview.md) tracks the remaining qualification on the designated rootless runner.

## Problem Statement

A reviewer needs to know whether a contributor can submit a draft on mobile. A screenshot of the filled-in form shows that the form rendered, but says nothing about whether submission worked. A report in a Workbench thread is hard for another reviewer to find and may describe different code or an earlier version of the story. The reviewer needs the observed result, its limits, and the revisions it applies to.

## Solution

Let a person select one acceptance criterion on a story, edit the proposed viewport and expected outcome, and confirm the check before the browser acts. Run it against a disposable preview of a pinned application revision. Attach the attempt to the story so reviewers can compare the observation with the criterion and inspect the screenshot when available. Start with one qualified application preview.

## User Stories

1. As a contributor, I want to select one acceptance criterion, so that each check answers a specific question about the story.
2. As the person starting the check, I want to correct the proposed action and expected outcome before execution, so that the browser tests what I meant without requiring me to write a script.
3. As a reviewer, I want to see the viewport used, so that I can tell whether a mobile observation applies to my criterion.
4. As a workspace member, I want the browser to act only on a sandboxed preview with disposable data, so that submitting a form cannot affect live accounts or records.
5. As a reviewer, I want to see what the browser observed after the action, so that I can distinguish a working submission from a form that merely rendered.
6. As a contributor, I want a mismatch distinguished from a missing prerequisite, so that I know whether to investigate the application or its preview setup.
7. As a reviewer, I want screenshots identified as available or unavailable, so that I can judge what evidence supports the result.
8. As a contributor, I want to retry without replacing the earlier attempt, so that a reviewer can compare outcomes and tested revisions.
9. As a story owner, I want each result bound to the exact criterion wording and story revision, so that editing or reordering criteria cannot transfer an old pass to new wording.
10. As a reviewer, I want the tested application revision alongside the story revision, so that I can distinguish a code change from a change in expectations.
11. As an authorized reviewer, I want to inspect all outcomes from the story without joining the originating Workbench thread or needing execution permission, so that I can review evidence directly.
12. As a workspace member, I want evidence links to check current access, so that forwarding an old link does not grant access to results or screenshots.
13. As a reviewer, I want evidence to remain available with archived story history, so that a later investigation can establish what was tested at the time.
14. As a story owner, I want a browser result to remain evidence for human review, so that running a check does not accept a criterion, publish an artifact, or change story status.

## Implementation Decisions

- Require workspace permission for sandboxed execution to start or retry a check. Show an editable proposal with the action, viewport, and observable expected outcome. No browser action runs until a person confirms it. Preserve the confirmed expectation and who confirmed it with the attempt.
- Pin the application revision and the story's context revision separately. Identify the story and selected passage within that revision and preserve its exact wording. Criteria currently share one Markdown section; list position alone is not an identity. Label historical evidence “Tested an earlier story revision” when applicable and keep the original passage readable.
- Use `specpi-browser-qa` and a pinned Chromium inside the qualified rootless runner. Start the selected application's preview and disposable fixtures inside the isolation boundary. Confirm readiness before interacting. No configured preview, missing account, or unavailable runner means **Blocked**, with the reason. Never substitute a live URL or run the browser in the API process.
- Classify the attempt against the confirmed expectation. **Passed** means the expected outcome was observed. **Failed** means the application was exercised and the observation contradicted that expectation. **Blocked** means the check could not make the required observation. Report the last relevant observation or missing prerequisite in plain language.
- Keep viewport, revisions, observation, outcome, and screenshot when available for each attempt. If capture fails after a conclusive nonvisual observation, retain the result and explain that the screenshot is unavailable. If required visual evidence could not be captured, report **Blocked**. Use disposable fixtures rather than real credentials or customer data in captures.
- Retrying creates a separate attempt; it never replaces the earlier result or image. Keep the attempt with the story history, including after archival. Give each screenshot an evidence owner and an authorized read path. Recheck story and evidence access when serving results and image bytes; a Workbench thread membership check or possession of a link is insufficient.
- Capturing an attempt does not edit the story's acceptance criteria, change its status, or publish canonical acceptance evidence. The reviewer decides whether the evidence is sufficient.

## Testing Decisions

Test what the contributor and reviewer can observe, using two boundaries. A mocked browser result can verify the review flow but cannot establish that the real runner supports Chromium or the preview.

1. **Story-to-evidence flow:** Follow the existing Playwright story and Workbench journeys and the HTTP authorization and private-artifact tests. Show that editing the proposal changes what is confirmed, and that no execution starts before confirmation. Exercise separate attempts, unavailable screenshots, changed and reordered criteria, and archived evidence. As a reader without execution permission, open permitted evidence but fail to start or retry a check. After access is revoked, verify that copied result and screenshot links no longer serve the content. Verify that even a pass leaves the story and publication state unchanged.
2. **Real runner qualification:** Extend the existing rootless isolation and command acceptance coverage on a configured runner host. Run `specpi-browser-qa` with pinned Chromium, one pinned disposable app, synthetic contributor data, and a 390 × 844 viewport. Submit a named draft and reload: persistence is **Passed**, disappearance is **Failed**, and a missing contributor fixture is **Blocked**. Check the recorded revisions, viewport, observation, and screenshot where available. Exercise missing preview configuration without contacting a live target. Verify that browser actions remain inside the runner boundary. A dependency readiness probe alone does not qualify the flow.

## Out of Scope

Arbitrary live URLs, real accounts, automatic preview provisioning for every app, unattended checks across all story criteria, and automatic acceptance or publication. A browser check is not story validation, which assesses feasibility, gaps, and risks rather than observing delivered behavior.

## Further Notes

The [SpecPi Browser QA package](https://github.com/TannerMidd/SpecPi/tree/main/packages/browser-qa) supplies browser interaction and capture tools. The disposable preview fixtures and private screenshot read path are in place. [PR #117](https://github.com/razzeee/Concord/pull/117) records a local Bubblewrap run and a fixture-backed API test. The designated runner did not pass host preflight, so the real-runner qualification remains a delivery requirement.
