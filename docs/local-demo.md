# Local demo

The retained local deployment is at http://localhost:4180. It uses the
`concord-demo` Compose project and `.env.local` in the repository root.

## Accounts

| Email                 | Role                                                 |
| --------------------- | ---------------------------------------------------- |
| `admin@demo.local`    | Global administrator and workspace admin             |
| `po@demo.local`       | Product owner, can edit and publish product context  |
| `reviewer@demo.local` | Engineer, can review another user's command requests |

Passwords are the `DEMO_ADMIN_PASSWORD`, `DEMO_PO_PASSWORD`, and
`DEMO_REVIEWER_PASSWORD` values in the gitignored, mode-600 `.env.local`.
Temporary credential receipts were lost on host reboot. Read credentials
privately from `.env.local`; do not paste them into logs or browser commands.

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
`concord-demo_artifact-data`, and `concord-demo_runner-cache`. The stop command
preserves these volumes. Keep `.env.local` with them because it contains the
repository encryption key.

All published ports bind to loopback:

| Service    | URL or port            |
| ---------- | ---------------------- |
| Web        | http://localhost:4180  |
| API        | http://127.0.0.1:14100 |
| Forgejo    | http://127.0.0.1:13000 |
| PostgreSQL | `127.0.0.1:15432`      |

## Verified workflow and current limit

### Product story authoring, 2026-09-18 UTC

Use the [product owner guide](product-owner-guide.md) for creating, resuming,
finding, revising, and publishing stories.

- [Product stories](http://localhost:4180/workspaces/d3a6e45b-6333-448f-801f-ff940b8fb73c/modules/product)
  uses direct publication. `po@demo.local` is the product owner.
- [Unlinked story revision receipt](http://localhost:4180/workspaces/d3a6e45b-6333-448f-801f-ff940b8fb73c/drafts/5931b8c9-6ab3-400f-a917-ffe4a3e291be).
- [Linked story revision receipt](http://localhost:4180/workspaces/d3a6e45b-6333-448f-801f-ff940b8fb73c/drafts/aec0b8ad-db21-4d75-a330-82407b1a7c84),
  linked to the Retained receipts feature.
- [Continue defining receipt recovery](http://localhost:4180/workspaces/d3a6e45b-6333-448f-801f-ff940b8fb73c/drafts/3e5ad8ca-de80-4f4b-884d-90af317fdd88)
  is a saved, incomplete draft ready for further authoring.
- [Fresh ticket 03 Forgejo review, PR #9](http://localhost:4180/workspaces/22b0e68e-750e-4bc9-9916-363644da4ebc/drafts/9dd01ce9-7c1a-47ac-8788-b686dbf0389d)
  belongs to the separate Story review acceptance workspace. The Product browser
  journey created and revised an owned story; a real Forgejo API merge accepted
  revision `e8f92c3b6294484e237f257bef6392474d61435f`. Its receipt matched exact Git
  bytes. This was a fresh merge, not reuse of ticket 02's PR #7.
- [Latest reviewed revision, PR #10](http://localhost:4180/workspaces/22b0e68e-750e-4bc9-9916-363644da4ebc/drafts/d2bec969-e2d0-47ab-8017-c06ff3711d9a)
  verifies the subsequent merge-authority corrections on the rebuilt worker.
  Receipt, source, index, and live Git head agree at
  `ea65ddb7eebc868d25ba64eab6729ddbe7517e6c`.

Manual agent-browser journeys and the opt-in Playwright test passed with real
API, worker, database, and Forgejo services. Desktop and narrow tests each created
and revised linked and unlinked stories, preserved human-authored Markdown,
compared exact Git bytes, checked errors and permissions, and retained a draft.
A [source reconciliation follow-up](../.scratch/po-story-authoring/03-acceptance.md#source-reconciliation-follow-up-2026-09-18-utc)
replaced commit-time ordering with live selected-branch resolution and transactional
source checks. Merge receipts require the reconciled source to match the merge
revision; historical notifications cannot advance the current source. Regressions
run on owned disposable databases. Parent review of the follow-up remains pending.
See [ticket 03 evidence](../.scratch/po-story-authoring/03-acceptance.md) for commands,
revisions, screenshots, and earlier failed runs.

#### Repeat the live browser check

`tests/e2e/po-story.spec.ts` skips unless `PO_STORY_TEST=1`. It adds distinct stories
and retains them. Run only that file against the demo. It requires explicit
credentials, workspace, feature, and a read-only Git location. The default suite
does not silently count it as passed.

This invocation reads credentials without printing them. The test disables
traces and uses the existing product owner and engineer roles. It performs no
database setup or cleanup:

```sh
node --input-type=module <<'NODE'
import { spawnSync } from 'node:child_process';
process.loadEnvFile('.env.local');
const result = spawnSync('pnpm', ['exec', 'playwright', 'test',
  'tests/e2e/po-story.spec.ts', '--output=/tmp/concord/po03-repeat'], {
  stdio: 'inherit', env: { ...process.env,
    PO_STORY_TEST: '1', PLAYWRIGHT_BASE_URL: 'http://localhost:4180',
    PO_STORY_WORKSPACE_ID: 'd3a6e45b-6333-448f-801f-ff940b8fb73c',
    PO_STORY_FEATURE_ID: 'po03-retained-receipts',
    PO_STORY_EMAIL: process.env.DEMO_PO_EMAIL,
    PO_STORY_PASSWORD: process.env.DEMO_PO_PASSWORD,
    PO_STORY_DENIED_EMAIL: process.env.DEMO_REVIEWER_EMAIL,
    PO_STORY_DENIED_PASSWORD: process.env.DEMO_REVIEWER_PASSWORD,
    PO_STORY_GIT_CONTAINER: 'concord-demo-forgejo-1',
    PO_STORY_GIT_DIR: '/data/git/repositories/demo-provider/demo-context.git',
  },
});
process.exit(result.status ?? 1);
NODE
```

For another environment, supply its own values. Omit `PO_STORY_GIT_CONTAINER`
to read a local Git repository instead. The test requires direct publication;
the real review-mode evidence is recorded separately.

Real AI validation is unavailable. Deterministic checks are not AI evidence.
[Ticket 04](../.scratch/po-story-authoring/issues/04-ai-story-validation.md) remains
open, so completion of authoring does not close the overall effort.

### Earlier deployment verification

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

Fresh screenshots are `/tmp/concord/concord-demo-reviewer-evidence-fixed.png`
and `/tmp/concord/concord-demo-reviewer-evidence-error.png`.

Screenshots are `/tmp/concord/concord-demo-browser.png` for the completed review
and `/tmp/concord/concord-demo-browser-narrow.png` for the published receipt.
An initial screenshot write reported a disk quota error; the retry succeeded.

Final checks passed: repository typechecking/build, host and native setup tests,
and workspace tests with PostgreSQL/MinIO integration enabled. The recursive
test command hit the tool timeout during the last package; its remaining worker
files passed in a separate serialized run. Nine optional live-provider/native
probe tests skipped. All 72 API-package tests passed. Test fixtures used only
disposable databases and owned storage resources; the retained demo stayed
healthy and its data was not used as a reset-capable test target.
