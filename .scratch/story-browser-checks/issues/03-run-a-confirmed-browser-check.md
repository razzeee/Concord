# 03: Run a confirmed check and show what happened

**What to build:** Run a confirmed browser check against the qualified disposable preview. A reviewer can open the result on the story and compare the actual observation with the expectation the contributor confirmed.

**Blocked by:** 01: Qualify one disposable app on the real runner; 02: Confirm a criterion and record a blocked attempt.

**Status:** ready-for-agent

- [ ] Execute the confirmed action at the chosen viewport on the pinned application revision using disposable fixtures. Show the observation, confirmed expectation, viewport, and both revisions on the correct attempt.
- [ ] Report **Passed** for an observed expected outcome, **Failed** for an observed contradiction, and **Blocked** when a required observation cannot be made. Give a concrete reason for a missing contributor fixture, unavailable runner, or unavailable preview.
- [ ] Exercise a check from story selection through confirmation to review, including the draft surviving reload, disappearing after reload, and the missing fixture. Cover the user journey in the story UI and verify execution on the qualified runner.
- [ ] A result can be read under story and evidence permissions regardless of thread membership. Even a pass leaves acceptance, story status, and publication unchanged.
