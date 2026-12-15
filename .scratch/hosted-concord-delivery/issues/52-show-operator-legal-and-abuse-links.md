# 52: Show operator legal and abuse links

**What to build:** Display configurable policy and contact links in signup and public entry points without building a legal CMS.

**Blocked by:** 49: Allow explicit public signup

**Status:** completed

Public registration | [Local acceptance](../spec.md#testing-decisions)

- [x] Expose operator-configured privacy, terms, acceptable-use, abuse contact and applicable imprint links on signup and public entry points.
- [x] Verify links on desktop and narrow screens without authentication. Handle absent optional values without broken links or default hosted URLs.
- [x] Keep private upgrades usable with no new mandatory settings and no new document editor.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Local checks

Before the change, the API had no operator link settings and Playwright could not find the privacy policy on sign-in. All 16 login and OIDC tests passed with disposable PostgreSQL 17, along with two OpenAPI tests. Anonymous login options omitted blank settings, unsafe schemes and URLs with credentials. Without settings, the response kept its previous shape.

Four desktop and narrow Playwright checks passed with local API fixtures. The first desktop navigation timed out. A rerun with a 90-second limit passed without retries. Visitors could reach all five links on sign-in, signup, email verification and invitation acceptance. Password and single sign-on controls still worked without links. Light and dark captures at 1440 and 412 pixels showed the links wrapping on narrow screens. API and web type checks, changed-file lint and UI lint passed.

## Upgrade and recovery

No migration or hosted credentials are required. Set any of the five optional public URLs in `.env.example` in the API environment and recreate the API service. Use HTTP or HTTPS, or a `mailto:` address for abuse reports. Remove a setting and recreate the service to withdraw that link. No account data or registration policy changes are needed.
