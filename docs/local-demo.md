# Local demo

The retained local deployment is at http://localhost:4180. It uses the
`concord-demo` Compose project and `.env.local` in the repository root.

## Accounts

| Email | Role |
| --- | --- |
| `admin@demo.local` | Global administrator and workspace owner |
| `po@demo.local` | Product contributor, can edit and publish product context |
| `reviewer@demo.local` | Reviewer, can review another user's command requests |

Passwords are the `DEMO_ADMIN_PASSWORD`, `DEMO_PO_PASSWORD`, and
`DEMO_REVIEWER_PASSWORD` values in the gitignored, mode-600 `.env.local`.
A readable credential receipt also lives in
`/tmp/opencode/concord-demo-credentials.json`, mode 600.

The **Concord demo** workspace has private Forgejo repositories
`demo-provider/demo-context` and `demo-provider/demo-application`. Both are
synchronized and indexed. The context fixture includes a checkout requirement,
a payments feature with unresolved links, and an intentionally malformed design
record so validation states are visible. The application fixture includes
`src/receipt.ts`.

## Start, stop, and inspect

Run from the repository root:

```sh
docker compose --env-file .env.local -p concord-demo up -d
docker compose --env-file .env.local -p concord-demo ps
docker compose --env-file .env.local -p concord-demo stop
```

To rebuild after a source change:

```sh
docker compose --env-file .env.local -p concord-demo up -d --build
```

Data lives in `concord-demo_postgres-data`, `concord-demo_forgejo-data`,
`concord-demo_minio-data`, and `concord-demo_runner-cache`. The stop command
preserves these volumes. Keep `.env.local` with them because it contains the
repository encryption key.

All published ports bind to loopback:

| Service | URL or port |
| --- | --- |
| Web | http://localhost:4180 |
| API | http://127.0.0.1:14100 |
| Forgejo | http://127.0.0.1:13000 |
| MinIO API | http://127.0.0.1:19000 |
| MinIO console | http://127.0.0.1:19001 |
| PostgreSQL | `127.0.0.1:15432` |

## Verified workflow and current limit

API checks verified all three logins, workspace membership, private repository
synchronization, artifact browsing, and product-contributor draft creation,
editing, preview, and publication back to Forgejo. Automatic workspace
provisioning reached `ready`.

The normal worker uses deterministic demo analysis. It requests a command and
pauses for approval. Self-approval returns `command_self_review`; a separate
reviewer can approve. This deployment has no isolated command runtime, so an
approved command remains queued and does not execute. This deployment does not
provide live model analysis or command-result evidence.

### Browser verification, 2026-09-15

Actual browser checks against the retained deployment passed:

- `po@demo.local` signed in as the product contributor, browsed artifacts, and
  followed the checkout requirement's relationship to Reliable payments.
- Created `Browser-verified demo`, edited its Markdown, saved and previewed the
  exact Git diff, then published. Reload retained the published receipt and the
  worker's read-back content. Artifact path:
  `context/product/features/browser-verified-demo.md`. Draft:
  `5ea8a084-3774-4008-8ce8-c6e9be901bf8`. Forgejo revision:
  `33eb404a360aebfaaeb4d872f1aab3d66f8ab6dc`.
- The product contributor had no Sessions navigation and the sessions API
  returned HTTP 403 with `role_forbidden`.
- In separate authenticated browsers, the requesting administrator had no
  approve/deny controls, while `reviewer@demo.local` had both controls for
  `demo-browser-review`, session `6f9972d2-351f-4045-bd3c-adc5fc77cabf`.
  The reviewer denied the waiting request with a note. The worker resumed from
  `review_denied` and completed deterministic analysis with one finding and five
  evidence references. Reload retained the completed result. No command ran.
- The published receipt at a 390-pixel viewport had document scroll width 390.
  Browser page-error checks returned no errors.

After the evidence-read authorization fix, `reviewer@demo.local` clicked
`src/receipt.ts:1:1-1:32` from the completed finding and opened the pinned
`src/receipt.ts` content at revision
`1e337cb674bacb0cf07642fc8df8c8871ba5fecd`. The authenticated evidence request
returned HTTP 200 with no loading message or error. A real missing-reference
request showed `analysis_evidence_not_found` without leaving the loading message
visible. Browser page-error checks returned no errors.

Targeted API regression tests also verified reviewer access to pinned code and
context after sources move, viewer and nonmember denial without disclosing
session existence, cross-workspace rejection, and session capability filtering.
These ran only on the disposable `concord_demo_evidence_test` database at
`localhost:15432`, which was dropped afterward.

Fresh screenshots are `/tmp/opencode/concord-demo-reviewer-evidence-fixed.png`
and `/tmp/opencode/concord-demo-reviewer-evidence-error.png`.

Screenshots are `/tmp/opencode/concord-demo-browser.png` for the completed review
and `/tmp/opencode/concord-demo-browser-narrow.png` for the published receipt.
An initial screenshot write reported a disk quota error; the retry succeeded.

Final checks passed: repository typechecking/build, host and native setup tests,
and workspace tests with PostgreSQL/MinIO integration enabled. The recursive
test command hit the tool timeout during the last package; its remaining worker
files passed in a separate serialized run. Nine optional live-provider/native
probe tests skipped. All 72 API-package tests passed. Test fixtures used only
disposable databases and owned storage resources; the retained demo stayed
healthy and its data was not used as a reset-capable test target.
