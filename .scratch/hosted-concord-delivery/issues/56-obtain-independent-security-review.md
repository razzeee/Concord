# 56: Obtain independent security review

**What to build:** Review the exposed candidate across identity, tenancy, Git, Runner traffic, public content and abuse paths. Require fixes and independent retests for critical or high findings.

**Blocked by:** 33: Qualify remote execution; 48: Qualify anonymous access; 51: Qualify sign-in and shutdown

**Classification:** human-decision

**Status:** ready-for-human

**External prerequisites:** Independent reviewer: confirm authorized scope, staging access and test identities. Release maintainer verifies closure evidence.

Public registration | [Human decision](../spec.md#human-decisions)

- [ ] The independent reviewer records the authorized scope, candidate revision and findings across authentication, authorization, tenant boundaries, repository access, Runner communication, publication and abuse controls.
- [ ] Track fixes for critical and high findings and obtain independent retest evidence against the corrected candidate.
- [ ] The release maintainer verifies closure. Keep public registration blocked while required evidence or remediation is missing.
- [ ] Record the responsible person, date, candidate revision, evidence and decision. Leave unmet conditions open.
