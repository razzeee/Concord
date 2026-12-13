# 52: Show operator legal and abuse links

**What to build:** Display configurable policy and contact links in signup and public entry points without building a legal CMS.

**Blocked by:** 49: Allow explicit public signup

**Status:** ready-for-agent

Public registration | [Local acceptance](../spec.md#testing-decisions)

- [ ] Expose operator-configured privacy, terms, acceptable-use, abuse contact and applicable imprint links on signup and public entry points.
- [ ] Verify links on desktop and narrow screens without authentication. Handle absent optional values without broken links or default hosted URLs.
- [ ] Keep private upgrades usable with no new mandatory settings and no new document editor.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
