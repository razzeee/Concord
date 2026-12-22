# 03: Edit owners by Handle

**What to build:** Let editors identify artifact owners consistently in Werkli and Git while preserving older owner names. Follow the [universal handles spec](../../universal-handles/spec.md).

**Blocked by:** 02: Upgrade existing accounts

**Classification:** local-acceptance

**Status:** ready-for-agent

- [ ] Select owners by full personal Handle on Stories, Features, Requirements and documents. Quote addresses in YAML and display the same owners after publication and reindexing.
- [ ] Preserve legacy and unresolved entries through unrelated edits. Offer explicit mapping without changing other owners or rewriting other artifacts.
- [ ] Reject a Workspace identity as a person. Never resolve ambiguous entries by display name or local part alone. Retain owner validation and authorization.
- [ ] Exercise mixed owner formats through parsing, editing, publication and reload. Verify that changing ownership grants no workspace access.
