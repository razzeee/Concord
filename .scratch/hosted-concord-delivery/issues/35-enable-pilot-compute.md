# 35: Enable pilot compute

**What to build:** Release only qualified Runner capabilities for invited teams. Check emergency revocation and updated release evidence.

**Blocked by:** 33: Qualify remote execution; 34: Qualify bundled execution

**Classification:** human-decision

**Status:** ready-for-human

**External prerequisites:** Hosted operator: inspect guest, provider, replay and upgrade evidence for the same candidate before activation.

Runner pilot | [Human decision](../spec.md#human-decisions)

- [ ] Compare the bundled and remote qualification records against the proposed release. Confirm revocation and no fallback to untrusted machines.
- [ ] The operator records which capabilities may be exposed or holds activation. Teams provide their own compute and inference.
- [ ] After approval verify an eligible invited user can run work and an unauthorized user cannot. Stop dispatch on revocation without disabling collaboration.
- [ ] Record the responsible person, date, candidate revision, evidence and decision. Leave unmet conditions open.
