# Local demo

Use this guide on the host that already has the `concord-demo` Compose project, its volumes, and `.env.local`. For a new installation, use [Run with Compose](../README.md#run-with-compose).

Open <http://localhost:4180> to inspect published stories and saved drafts. This demo uses deterministic analysis. It has no live model provider or isolated command runtime. An approved Workbench command reports that execution is unavailable and releases the waiting thread.

## Accounts

| Email                 | Role                                                 |
| --------------------- | ---------------------------------------------------- |
| `admin@demo.local`    | Global administrator and workspace admin             |
| `po@demo.local`       | Product owner, can edit and publish product context  |
| `reviewer@demo.local` | Engineer, can review another user's command requests |

Passwords are the `DEMO_ADMIN_PASSWORD`, `DEMO_PO_PASSWORD`, and
`DEMO_REVIEWER_PASSWORD` values in the gitignored, mode-600 `.env.local`.
Read credentials privately from `.env.local`. Keep them out of logs and browser commands.

The **Werkli demo** workspace has private Forgejo repositories
`demo-provider/demo-context` and `demo-provider/demo-application`. Both are
synchronized and indexed. The context fixture includes a checkout requirement,
a payments feature with unresolved links, and an intentionally malformed design
record so validation states are visible. The application fixture includes
`src/receipt.ts`.

## Start, stop, and inspect

Before rebuilding an existing demo that mounts `/var/lib/concord-runner`, set `WERKLI_STORAGE_PREFIX=concord` in `.env.local` to preserve absolute paths. If the database still uses the `concord` role, complete the [Concord cutover](reference-recovery.md#concord-cutover) first.

Set `COMPOSE_FILE=compose.yaml:compose.build.yaml` in `.env.local` to keep using local builds. Run from the repository root:

```sh
docker compose --env-file .env.local -p concord-demo up -d
docker compose --env-file .env.local -p concord-demo ps
docker compose --env-file .env.local -p concord-demo stop
```

To rebuild after a source change:

```sh
WERKLI_BUILD_COMMIT="$(git rev-parse HEAD)" \
  docker compose --env-file .env.local -p concord-demo up -d --build
```

Data lives in `concord-demo_postgres-data`, `concord-demo_forgejo-data`,
`concord-demo_artifact-data`, `concord-demo_worktree-data` and `concord-demo_runner-cache`. The stop command
preserves these volumes. Keep `.env.local` with them because it contains the
repository encryption key.

All published ports bind to loopback:

| Service    | URL or port            |
| ---------- | ---------------------- |
| Web        | http://localhost:4180  |
| API        | http://127.0.0.1:14100 |
| Forgejo    | http://127.0.0.1:13000 |
| PostgreSQL | `127.0.0.1:15432`      |

## Retained examples

### Product story authoring, 2026-09-18 UTC

Use the [product owner guide](product-owner-guide.md) for creating, resuming,
finding, revising, and publishing stories.

- Open **Stories** in the Werkli demo workspace for direct publication.
  `po@demo.local` is the product owner.
- The demo retained revision receipts for a standalone story and a story linked to
  **Retained receipts**, plus the incomplete **Continue defining receipt recovery** draft.
- In the Story review acceptance workspace, Forgejo recorded the merge at
  `e8f92c3b6294484e237f257bef6392474d61435f`. The receipt matched the Git bytes.
- After the worker rebuild, the receipt, source, index, and Git head for the next merge
  all recorded `ea65ddb7eebc868d25ba64eab6729ddbe7517e6c`.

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

#### Historical browser check for the retained demo

This command targets the September 2026 demo. Its test expects a separate **Check changes** button. The current editor checks the proposal when you choose **Publish story** or **Request review**.

`tests/e2e/po-story.spec.ts` skips unless `PO_STORY_TEST=1`. Run it only against the matching demo. It requires credentials, a workspace, a feature, and a read-only Git location. It leaves the stories it creates in that workspace.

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

For live AI validation evidence from a separate provider run, see the [story validation record](../.scratch/po-story-authoring/issues/04-ai-story-validation.md).

### Earlier deployment verification

API checks verified all three logins, workspace membership, private repository
synchronization, artifact browsing, and product-contributor draft creation,
editing, preview, and publication back to Forgejo. Automatic workspace
provisioning reached `ready`.

In the recorded command review, the worker paused for approval. Attempting to approve your own request returned `command_self_review`.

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
