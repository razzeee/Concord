# Ticket 03 acceptance

The source-ordering blocker is fixed, with fresh direct and Forgejo review/merge
evidence below. Parent review of the uncommitted follow-up remains pending. Prior
full-suite results are historical evidence, not a full-suite run of these changes.
Ticket 04 remains open.

## Environment

- Verification ran on 2026-09-17 UTC, finishing after 23:44 UTC. The host's local
  date was September 18. Timestamps below use UTC.
- Web `http://localhost:4180`, API `http://127.0.0.1:14100`, Forgejo
  `http://127.0.0.1:13000`, Compose project `concord-demo`.
- API and web were already on ticket 02 commit `d3d9c5d`. Worker was rebuilt
  during this acceptance with the direct-publication timestamp fix below.
- Primary workspace `d3a6e45b-6333-448f-801f-ff940b8fb73c`, Concord demo, uses
  direct publication and `demo-provider/demo-context.git` on `main`.
- Review workspace `22b0e68e-750e-4bc9-9916-363644da4ebc`, Story review acceptance,
  uses Forgejo review. This is the established acceptance infrastructure, not
  another run of the primary direct-publication journey.
- `po@demo.local` has the product-contributor role in these contexts.
  `reviewer@demo.local` supplied the actual denied Product-access check.
  Ownership metadata did not change permissions. No roles were changed.
- Credentials came privately from `.env.local` and the existing
  `concord-story-po` browser authentication vault. No credential receipt from
  before the reboot was needed. Mode 600 was checked and the vault was refreshed
  from the parsed file through `--password-stdin`, without printing credentials.
  Tests disable trace/video capture around login.
- All seven services were healthy at the final service check. Existing records,
  including every incomplete or failed acceptance attempt, remain retained.

## Manual browser checks

`agent-browser` drove Product → New Story → all fields → Save → reload → Preview
→ Publish → reload → find → Edit draft → save/preview/publish for an unlinked
story and a feature-linked story. The linked journey used a 390 × 844 viewport;
the unlinked journey used the desktop browser. Keyboard Enter activated Publish.
The narrow receipt had `innerWidth = scrollWidth = 390`.

The unlinked journey used Edit full Markdown to add an editorial preamble, Notes,
and a reference definition. Changing Description through the form retained those
unowned sections. The automated journeys assert this preservation too.

All following primary draft IDs can be opened under
`http://localhost:4180/workspaces/d3a6e45b-6333-448f-801f-ff940b8fb73c/drafts/`.

| Manual record     | Draft ID                               | Exact Git revision                         |
| ----------------- | -------------------------------------- | ------------------------------------------ |
| Unlinked creation | `cbcadda0-c6c7-4436-bf9e-2e91a486f21c` | `10c854cfb66606193ae958d6934690f835971e73` |
| Unlinked revision | `5931b8c9-6ab3-400f-a917-ffe4a3e291be` | `0f02803a56bba6a5417affdb6aa1bd31c2adc003` |
| Linked creation   | `f02debbf-2edb-425d-a1fc-5665f0a40f5e` | `f5b4351587bcaa1de2d270b0778a48ace9ac254e` |
| Linked revision   | `dcf47d75-e69c-47bd-8768-f445df3e89cc` | `f594195cc5265a4e05d21bc27bc2dfd83f23659d` |

The unlinked artifact is `story-3a6257b2-ba81-469e-932f-a8c48de8a3f6`; the linked
artifact is `story-7a38d36d-2c63-4355-8451-abd51f45ab6e`. Their paths are
`context/product/stories/<artifact-id>.md`. Final revised byte SHA-256 values are
`d3a9ac27282a4985b52a97fbcf115e2745f54d1a6ae3e0acd1a4ef6ab3f643ff` and
`455540998a5ccba385390474e1d4f145bf65ea67b98b30c05907aee8ea09b5ff`, respectively.

[Continue defining receipt recovery](http://localhost:4180/workspaces/d3a6e45b-6333-448f-801f-ff940b8fb73c/drafts/3e5ad8ca-de80-4f4b-884d-90af317fdd88)
is a final saved, incomplete, reload-verified draft at the current base. Earlier
saved drafts may require rebase after later publications.
[Product](http://localhost:4180/workspaces/d3a6e45b-6333-448f-801f-ff940b8fb73c/modules/product)
lists current canonical stories and saved draft history.

The primary workspace initially had no authoritative selectable feature. A
distinct `po03-retained-receipts` feature was authored through the generic draft
API, receipt `9ef4860a-9658-46b1-b9b5-5b655fef0434`, branch revision
`797a7a792de069ed04e5c8bf1a4fdc0eb900d85c`. Generic feature publication retains a
branch rather than advancing `main`. The same bytes were added through Forgejo's
normal repository contents API, commit `99f65b224d58f23980f12163274f50e8aafb4610`,
then synchronized through the normal source API as the existing workspace owner.
Two attempted local Git pushes were rejected by ownership and Forgejo hooks and
made no changes. No admin-specific Forgejo endpoint, bootstrap rewrite, fixture
reset, or destructive cleanup was used.

## Reproducible Playwright run

`tests/e2e/po-story.spec.ts` is opt-in with `PO_STORY_TEST=1`. Its required
environment variables and a credential-private invocation are in
[Local demo](../../docs/local-demo.md#repeat-the-live-browser-check).
The temporary `/tmp/concord/po03-run.mjs` runs the same command and environment
mapping. It is not required to reproduce the test from the repository.

```sh
node /tmp/concord/po03-run.mjs --output=/tmp/concord/po03-results
```

Final result: **2 passed in 47.7 seconds**, desktop 1440 × 900 and narrow Pixel 7.
Each project completed linked and unlinked creation and revision, checked every
saved field, generated identity/path, parent, discovery, URL filters, canonical
revision links, exact preview/receipt/Git bytes, preservation of unowned Markdown,
keyboard focus, field error labels, no horizontal overflow, dirty-preview
invalidation, and a changed preview token after a same-byte save. Each retained
an incomplete draft. A request abort affected only that owned draft's Preview;
the UI showed the transport error, retained values, and succeeded on real retry.
A separate real reviewer login received HTTP 403 and the cleared-editor denial
screen. There were no page errors. No successful network response or AI result
was mocked.

| Project / story  | Creation draft → revision draft                                                 | Creation Git revision → revised Git revision                                            |
| ---------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Desktop unlinked | `f731c698-6108-4ad6-a9b0-8ced939313f0` → `b426eebb-7e2e-4ca7-b364-7efec67d436a` | `f93cfcd5559a88c7ef5efe71c34d56ecceffac7f` → `fc5a1a9a5b708223416b3e5bd4d2a599a735db3f` |
| Desktop linked   | `730b590e-238a-4955-93b7-62e2694aa32c` → `61047831-1bc8-4927-9631-c113da43a170` | `caad076a3fa7b1c88f7b5025dd940cd2f84ddd46` → `5b3cb6a889f4f8b2f6f33be75b9e926761181ffd` |
| Narrow unlinked  | `fbc5e0d5-f90e-4939-a605-26ffbf61e053` → `620bed3d-4acf-4753-a591-972ac47e546d` | `a7a5428b6a78dee889f7809ab646dc5fa4ddea7a` → `958bec01168eebed98564827f680e4f7a1b8e639` |
| Narrow linked    | `2de3dfd2-cbad-46f9-ba87-1bb332218dff` → `16624fa9-27b1-434d-8dd9-c888943233cb` | `0fa0d3f4e10a7cf760ccc74d9a8a6db72ef904bb` → `f32171a2bca11c8b2e38419788596b7711ac2fd5` |

Artifact IDs, in table order:

- `story-33f01faa-10a2-4f97-ac7f-511b3037dd08`
- `story-966cbd49-3cd4-4dc4-8c93-024ebfffed86`
- `story-87e60e2c-1a00-4e93-9dac-b949538b8cab`
- `story-f059ab0a-b97c-40b3-9067-dd20e3ad9e66`

Saved test drafts are `2e1a8c87-b7fd-4477-99ae-6a01f4553d94` and
`e35ddb0a-0fb2-41df-8cbe-225d39e0c59f`. Run identifiers were
`desktop-eedd1623-91e6-42fb-b46f-a4fc6492371d` and
`narrow-cb24b4a6-35a5-4dc2-8cd7-14a72bff6712`.

## Initial workflow fix, superseded after spec review

Rapid direct publication exposed a delayed Forgejo parent-push webhook replacing
the newer accepted source revision. The browser twice showed stale after linked
publication; another run explicitly reported a move from `1d45818a...` backward
to `640c2c2f...`. Manual Rebase → Preview → Publish recovered the first retained
attempt, `fd2fece1-d8d0-408a-8650-00a47b935582`, at
`011564ad75bf9b09182bc0fdc17ee9aa38048707`.

The worker advanced `currentRevision` without advancing `sourceTimestamp`.
An older push therefore passed the existing webhook freshness comparison.
The initial fix stores the authored Git timestamp with the direct story revision. The
new persistence regression publishes a story, delivers its delayed parent push,
and asserts that the accepted revision, receipt, and reindex work remain current.
It failed with `bbbb...` instead of `cccc...` before the fix, then passed. This was
insufficient: a delayed parent with a later commit timestamp still rolls back the
accepted revision, and a legitimate descendant can have an earlier timestamp.

Only worker production code changed. The final two-project browser run needed no
stale recovery. The test can follow one offered Rebase flow if a real concurrent
source change occurs, requiring identical proposed Git bytes before publication.

Earlier test-authoring failures required top-level `test.use` for trace/video
configuration and an alert selector that distinguishes transport errors from the
publication-policy notice. Both were corrected before the final run. All content
from failed attempts remains retained. Those runs are not counted as passes.

## Other publication mode and imported preservation

The initial verification reused [ticket 02's actual Forgejo browser merge](02-acceptance.md#retained-browser-acceptance),
performed in the review workspace above, including imported metadata, unrelated
relationships, multi-owner preservation, conflict repair, and PR #7. Ticket 03
initially did not create or merge another PR. It reopened the real merged receipt with
agent-browser and independently compared retained Markdown to exact Git bytes
on 2026-09-17 at 23:44:43 UTC:

- [Receipt](http://localhost:4180/workspaces/22b0e68e-750e-4bc9-9916-363644da4ebc/drafts/38e247df-28e5-4301-9b0e-d30873e1372a)
- Artifact `story-review-seven-52af8fe4`
- Git and index revision `9e85e462f59d46cccaf0303ad8959be6bc910c9a`
- SHA-256 `cc4ee944eaf7b8e7817b73748edc77ee6a3b06614b151002d9c44390804b838f`

The read-back command also verified all four manual direct-publication receipts
and both manual artifacts in the current primary index. Exact-byte comparisons
use `git --git-dir <repository> show <receipt-revision>:<artifact-path>`, not a
rendered DOM comparison. Playwright uses this same Git read directly.

## Commands and results

| Command                                                                                                                                                                                                                                           | Result                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `node /tmp/concord/concord-story-tests.mjs --filter @concord/worker exec vitest run src/service.test.ts -t 'a delayed push cannot roll back'`                                                                                                     | Red before fix, 1 failed, 124 unselected                                             |
| `node /tmp/concord/concord-story-tests.mjs --filter @concord/worker exec vitest run src/service.test.ts -t 'a delayed push cannot roll back\|a delayed Forgejo push\|draft publication records one runner\|merged Forgejo review' --reporter=dot` | 6 passed, 119 unselected                                                             |
| `pnpm --filter @concord/worker check`                                                                                                                                                                                                             | Passed                                                                               |
| `docker compose --env-file .env.local -p concord-demo up -d --build --no-deps --wait worker`                                                                                                                                                      | Build passed, worker healthy; image build also compiled workspace packages           |
| `node /tmp/concord/po03-run.mjs --output=/tmp/concord/po03-results`                                                                                                                                                                               | 2 live browser tests passed                                                          |
| `node /tmp/concord/po03-readback.mjs`                                                                                                                                                                                                             | 5 exact Git/receipt comparisons passed; both environments' canonical indexes checked |
| `pnpm exec playwright test tests/e2e/po-story.spec.ts`                                                                                                                                                                                            | 2 skipped, opt-in unset; not counted as passes                                       |
| `pnpm exec tsc --noEmit --target ES2023 --module ESNext --moduleResolution Bundler --strict --skipLibCheck --types node tests/e2e/po-story.spec.ts`                                                                                               | Passed                                                                               |
| `git diff --check`                                                                                                                                                                                                                                | Passed                                                                               |
| `docker compose --env-file .env.local -p concord-demo ps`                                                                                                                                                                                         | All 7 healthy                                                                        |

The database helper creates a UUID-named disposable database on port 15432 and
drops only that database. No reset-capable test ran against the retained demo DB.
The initial browser acceptance did not run the full suite. The final parent
verification below ran consolidated software tests on fresh databases.

Screenshots are in `/tmp/concord/po03-results/`, one directory per project,
with `linked-preview.png`, `linked-receipt.png`, `unlinked-preview.png`,
`unlinked-receipt.png`, `retained-incomplete.png`, and `permission-denied.png`.
Manual screenshots:

- `/tmp/concord/po03-manual-revised-desktop.png`
- `/tmp/concord/po03-manual-linked-preview-narrow.png`
- `/tmp/concord/po03-manual-linked-receipt-narrow.png`
- `/tmp/concord/po03-resume-draft-narrow.png`
- `/tmp/concord/po03-review02-retained.png`

Temporary screenshots can disappear on reboot. Receipt URLs, Git revisions,
and the checks recorded here are the durable evidence.

## Final parent verification, 2026-09-17 UTC

The host date was September 18. Node was v22.17.1. Production source and tests
were unchanged during this verification, after the worker fix was deployed.
The two successful live E2E projects above were not repeated.

`/tmp/concord/concord-final-verification.mjs` loaded storage credentials privately
from `.env.local` and invoked the existing `concord-story-tests.mjs` helper. Each
invocation created and dropped only its own UUID database on port 15432, with
`TEST_DATABASE_URL` and `CONCORD_BOOTSTRAP_TEST_DATABASE_URL` pointing to that same
database. Root tests and the workspace run used separate fresh databases.
`TEST_S3_ENDPOINT` was `http://127.0.0.1:19000`; credentials were mapped to
`TEST_S3_ACCESS_KEY_ID` and `TEST_S3_SECRET_ACCESS_KEY`. The artifact test created
and removed its own UUID bucket. `CONCORD_PODMAN_NATIVE_TEST` was unset.

After verifying `/tmp/concord`, the existing demo container's `/usr/bin/minio`
was copied to `/tmp/concord/minio-test-server`, with only its owner execute bit
enabled. `CONCORD_MINIO_TEST_BINARY` enabled the private IAM server fixture, which
created its own credentials, directory, and port and removed them on completion.
No image was pulled and no host package was installed.

Commands ran sequentially, each exactly once:

| Command through the wrapper              | Result                                                                                                |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `pnpm check`                             | Passed, all 15 workspace projects                                                                     |
| `pnpm build`                             | Passed, all 15 workspace projects                                                                     |
| `pnpm test:runner-host`                  | 37 Node tests passed, 0 skipped                                                                       |
| `pnpm test:command-supervisor`           | 15 Rust tests passed                                                                                  |
| `pnpm test:setup`                        | 174 Node tests passed, 0 skipped; 61 Rust host tests passed; qualification guest runs described below |
| `pnpm -r --workspace-concurrency=1 test` | 611 passed, 9 skipped, 0 failed; 46 passing files and 3 skipped files                                 |

`test:setup` included the current qualification Node tests and invoked
`test:qualification-guest`. Guest-authority passed 5 tests, boot-measurement passed
1, and boot-lifecycle passed 2. One boot-lifecycle test also ran in the 61-test
host set, so these add 7 distinct tests, not 8. The host output also contains a
nested one-test `handoff_writer_process` run, already represented in the 61-test
set. It is not another distinct test. Overall, these commands passed 905 distinct
software tests, with 9 optional skips. The earlier 2 live E2E passes are separate.
No actual VM, host apply, physical qualification, or isolation gate ran.

Workspace breakdown: contracts 42; Penpot 52; agents 9; context 43; Git 65;
index 15; web 2; auth 1; policy 19; commands 28; API 81; runner 105; worker 149.
Database and audit packages contain no test files. Skips were the optional live
Penpot test, 5 optional live Forgejo tests, and 3 native Podman tests. The real
PostgreSQL bootstrap, inspection, maintenance, API, runner, and worker tests ran,
as did real MinIO artifact storage and private IAM tests.

Warnings were Node's experimental SQLite notice, two third-party Zod comments
whose purity annotations Rollup removed, and the web bundle's 822.28 kB chunk
exceeding Vite's 500 kB advisory threshold. All commands exited 0.
Logs are `/tmp/concord/concord-final-{check,build,root,workspace}.log`.

The earlier review's no-blocking-findings conclusion is withdrawn. Subsequent
parent spec review identified clock-skew rollback, stale asynchronous source
updates, and missing fresh ticket 03 review/merge acceptance. The passing tests
above did not cover those cases. Commit timestamps remain provenance only.

Final read-only cleanup checks found no `concord_story_test_*` or
`concord_split_*` databases, no `concord-command-test-*` buckets, and no private
`/tmp/concord-minio-*` directories. The private IAM process exited and its data
directory was removed. The retained Concord database was never a test target.
No existing service was stopped, started, or reconfigured during verification.

`docker compose -p concord-demo --env-file .env.local ps` showed all 7 services
healthy. Web `/health/live` on port 4180, API `/health/ready` on 14100, Forgejo
`/api/healthz` on 13000, and MinIO `/minio/health/live` on 19000 each returned
HTTP 200. `git diff --check` passed.

## Source reconciliation follow-up, 2026-09-18 UTC

Parent spec review rejected commit-time ordering. The new regression reproduces
a parent B dated 12:00 arriving after a direct publication C dated 11:00. It
failed with B replacing C. Webhooks now prompt the existing RepositoryResolver
to resolve the configured branch head. Their `after` revision and commit date do
not decide which revision becomes authoritative.

Both webhook completion and manual synchronization compare the observed source
under a repository row lock before writing. The comparison covers revision,
status, generation, source generation, URL/ref, credentials, pending selection,
and update time. Provider checks precede repository writes, using provider then
repository row-lock order. A changed observation retries through the durable
queue and resolves the branch again. Webhook races retain their attempt count,
audit, and pending status, then record terminal failure after three attempts.
They do not silently consume a legitimate hint or overwrite the winner.

Create, push, and delete notifications all reconcile the live selected ref. A
delayed delete therefore cannot mark a recreated branch stale. If resolution
fails, the existing bounded unavailable/retry path preserves the last revision.
RepositoryResolver does not distinguish missing branches from unavailable Git,
so a deletion hint alone no longer establishes `repository_branch_deleted`.
The selected ref may differ from the provider's default branch.

Manual synchronization also fences failed reads. A failed merge snapshot checks
the observed repository before marking a review unavailable. Existing merge
correlation, pending-merge redispatch, deduplication, reindexing, and audit paths
remain covered by the selected worker tests. Signed delivery admission stays at
the existing API boundary; this follow-up changes worker reconciliation only.

### Regression chronology

All worker tests below used the existing UUID-database helper on port 15432.
Each invocation created and dropped only its own database. Times are UTC; Vitest
printed local time two hours ahead.

Command prefix: `node /tmp/concord/concord-story-tests.mjs --filter @concord/worker test src/service.test.ts`.

| Time        | Selection and result                                                                                                                                                                                                                                                                                                             |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 00:03       | `-t 'clock-skewed delayed parent'`: 1 failed with B instead of C; 1 passed after live-head resolution                                                                                                                                                                                                                            |
| 00:11–00:12 | `-t 'clock-skewed' --reporter=dot`: 4 failed and 1 passed before snapshot fencing; all 5 passed after it                                                                                                                                                                                                                         |
| 00:13       | `-t 'delayed branch deletion' --reporter=dot`: 1 failed because no resolution occurred; 1 passed after reconciling deletion hints                                                                                                                                                                                                |
| 00:16       | `-t 'Forgejo\|clock-skewed\|synchronization\|source races\|reordered descendant\|target push\|merge\|provisioning retry rotates\|publication waiting' --reporter=dot`: 42 passed, 89 unselected                                                                                                                                  |
| 00:26       | `-t 'selected ref rather' --reporter=dot`: 1 failed because the selected release branch was ignored; branch matching was corrected                                                                                                                                                                                               |
| 00:28       | `-t 'Forgejo\|clock-skewed\|synchronization\|source races\|reordered descendant\|selected ref rather\|deletion\|target push\|merge\|provisioning retry rotates\|publication waiting' --reporter=dot`: 45 passed, 2 fixture failures, 88 unselected. The two new merge tests omitted a required PR URL; the fixture was corrected |
| 00:28       | `-t 'merge snapshot cannot' --reporter=dot`: with the new snapshot-error guard temporarily removed, success-path protection passed and failure-path protection failed with `unavailable` instead of `stale`. Restoring the guard gave 2 passed, 133 unselected                                                                   |

The final targeted coverage totals 47 distinct passing tests across the last
45-test result and the corrected two-test rerun. It includes six direct-story
race cases, a reordered descendant with an older commit date, selected-ref
reconciliation, recreated-branch deletion, bounded race exhaustion, and merge
read-back success/failure racing a newer push. No full suite ran in this follow-up.

`pnpm --filter @concord/worker check` and `git diff --check` passed. The worker-only
Compose rebuild ran twice as the follow-up developed, using:

```sh
docker compose --env-file .env.local -p concord-demo up -d --build --no-deps --wait worker
```

That follow-up's image was `sha256:93b0854b1054ee616ff0880ef816363fa48d90a5e047886ac0ba421e4bfe8879`.
Its image build compiled all workspace packages. Only the worker service was
recreated. All seven services were healthy at 00:32 UTC.

### Fresh retained browser and Git evidence

`agent-browser` session `po03-reconcile` logged in using the existing private
`concord-story-po` vault entry. It created a new unlinked review story and a new
feature-linked direct story, saved/reloaded both forms, previewed exact Markdown,
and published through the normal Product UI. It then found each canonical story
through Product search, opened Edit draft, revised acceptance criteria, saved,
reloaded, previewed, and published the owned revision.

PRs #8 and #9 were real Forgejo pull requests created by the worker. Their merges
used Forgejo's normal authenticated merge API with the existing private token,
not the Forgejo web UI. Before each merge, the helper asserted that the selected
head and current index still matched the draft's base and had not accepted its
proposed bytes. Concord's browser receipt then changed from reviewing to
published and showed `Merged and authoritative`. PR #9 ran after the final
worker rebuild. No webhook, successful response, source revision, or receipt was
fabricated in the retained environment.

| Journey                | Draft ID                               | Git revision                               |
| ---------------------- | -------------------------------------- | ------------------------------------------ |
| Review creation, PR #8 | `d266069f-aecb-443b-8039-204542f3244c` | `53c90148415a1b1279c2cca492efc3f44937192c` |
| Review revision, PR #9 | `9dd01ce9-7c1a-47ac-8788-b686dbf0389d` | `e8f92c3b6294484e237f257bef6392474d61435f` |
| Linked direct creation | `784b4b82-d129-4645-9581-c67c5fd4c149` | `7b8da2bc04bca38d8681a608cc23e49617880dd7` |
| Linked direct revision | `aec0b8ad-db21-4d75-a330-82407b1a7c84` | `aba87311c343b22c07e0b4e7c4ebba9e72a7f9d9` |

- [Latest reviewed receipt](http://localhost:4180/workspaces/22b0e68e-750e-4bc9-9916-363644da4ebc/drafts/9dd01ce9-7c1a-47ac-8788-b686dbf0389d)
- [Latest direct receipt](http://localhost:4180/workspaces/d3a6e45b-6333-448f-801f-ff940b8fb73c/drafts/aec0b8ad-db21-4d75-a330-82407b1a7c84)
- Review artifact `story-09aab33d-f687-423b-8cf3-34804269d841`, unlinked.
- Direct artifact `story-84f991d4-cb43-40ae-b14e-fee8cad650ab`, parent `po03-retained-receipts`.
- Both paths are `context/product/stories/<artifact-id>.md`.
- PR #8 merged at 00:22:02 UTC; exact read-back passed at 00:23:22.
- PR #9 merged at 00:30:58 UTC; exact read-back passed at 00:31:30.
- Direct creation read-back passed at 00:24:46; revision read-back at 00:26:50.
- At 00:31, `po03-owner` used the existing owner vault and clicked the context
  source's Synchronize button. At 00:32:30 the latest direct receipt, current
  source, canonical index, and live Git head still agreed. The browser showed
  Current after reload.

Final byte SHA-256 values are
`d4f26198b658aca7ffb89eaac9591d7014927d5c51c2d01e48c3a51c3be9844a`
for the reviewed revision and
`43f0bbea0a474084e84af21748fd4409a3b88c35c628153d5c3007ecc4b9532c`
for the direct revision. Read-back compares exact `git show` bytes with both the
saved Markdown and publication receipt, and checks source/index/live-head equality.

The temporary credential-private helper invocation is:

```sh
node /tmp/concord/po03-reconciliation-receipt.mjs <workspace-id> <draft-id> verify
```

The same helper's `merge` action made the two real merge requests. Screenshots
are `/tmp/concord/po03-reconciliation-review.png`,
`/tmp/concord/po03-reconciliation-review-revised.png`, and
`/tmp/concord/po03-reconciliation-direct.png`.

Some browser waits used labels the UI does not expose and timed out; snapshots
confirmed the actual saved or published state before continuing. The read-back
helper initially referred to the repository DTO's revision as `currentRevision`;
correcting it to `revision` made the source/index assertion pass. These helper
mistakes are not counted as product failures or successful checks.

Parent review and any parent-directed final checks remain pending. These changes
are uncommitted. Ticket 04's existing parent-authored changes were preserved.

## Merge authority re-review, 2026-09-18 UTC

The next parent review found two P1 gaps in the reconciliation follow-up:

1. A processed historical B→M push now means the selected branch was reconciled,
   not that M was accepted. If the branch had reset to B, merge finalization still
   allowed B as the original target and could write M back over it.
2. A failed snapshot could preserve `stale` on its first attempt, then treat a
   freshly observed newer head as eligible on retry and change the review to
   `unavailable`.

The worker now checks merge eligibility at preparation, error handling, and final
receipt persistence. The selected source must be current at M, on the reviewed
target branch and provider. Existing provider/repository/review generation and
observed-source checks still apply. Merge receipt handling no longer writes the
repository source or its timestamps at all. Only source reconciliation establishes
the accepted head.

An ineligible merge stays stale, skips historical snapshot reads, and retries via
the durable queue. The third attempt records a terminal delivery failure without
changing the source or marking the review unavailable. A later eligible merge can
complete if a new Forgejo PR delivery arrives. Failed or ignored deliveries do not
automatically restart when the branch becomes eligible again. A merge notification
arriving before its push retains the existing pending-delivery and redispatch
behavior while that delivery remains pending.

### Tests and deployment

All commands used owned UUID databases through `/tmp/concord/concord-story-tests.mjs`.

| UTC   | Command suffix after `--filter @concord/worker test src/service.test.ts`                                                                    | Result                                                                 |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 00:42 | `-t 'historical merge push\|merge snapshot cannot' --reporter=dot`                                                                          | 3 failed, 1 passed; retry changed stale to unavailable                 |
| 00:42 | `-t 'historical merge push' --reporter=dot`                                                                                                 | 2 failed; the stronger assertion explicitly observed B replaced by M   |
| 00:43 | `-t 'historical merge push\|merge snapshot cannot\|merged Forgejo review\|pending merge webhook\|exhausted merge read-back' --reporter=dot` | 10 passed after the fix                                                |
| 00:45 | `--reporter=dot`                                                                                                                            | All 141 tests in `service.test.ts` passed, zero skipped, 28.68 seconds |

The final file run includes reset-to-target and reset-to-other before preparation
and during snapshot read-back; successful and failed reads; all three stale retry
attempts; later eligible completion before exhaustion and after a new PR delivery
following exhaustion; and normal
push-first/merge-first delivery for stories and features. The valid exhausted-read
test now reconciles a real test push through the worker instead of fabricating a
processed push as proof that its `after` revision is current.

Worker typecheck and `git diff --check` passed. The worker-only Compose build and
deployment passed after the tests. Its image is
`sha256:166ebf2f7c9922c0948b9ec809871050397363d89fc63d5af468a8a3a4ab9174`.
This was the worker service-file suite, not the repository-wide full suite.
Parent review and the parent-directed final broad verification remain pending.

### Fresh PR #10 on the corrected worker

The Product browser journey found the owned review story, opened Edit draft,
added an acceptance criterion, saved, reloaded, previewed, and published. Concord
created a fresh real PR #10 and showed its open review receipt. Before merge,
the helper confirmed the live source/index remained at the previous accepted
revision and had not accepted the proposed bytes.

- Workspace `22b0e68e-750e-4bc9-9916-363644da4ebc`.
- [Draft receipt](http://localhost:4180/workspaces/22b0e68e-750e-4bc9-9916-363644da4ebc/drafts/d2bec969-e2d0-47ab-8017-c06ff3711d9a).
- Artifact `story-09aab33d-f687-423b-8cf3-34804269d841`.
- Target revision `e8f92c3b6294484e237f257bef6392474d61435f`.
- Review head `76b2cfc3212089b26bad8db569971c4918b8b48b`.
- Forgejo API merge returned HTTP 200 at `2026-09-18T00:47:46.032Z`.
- Accepted revision `ea65ddb7eebc868d25ba64eab6729ddbe7517e6c`.
- At `2026-09-18T00:48:50.610Z`, exact Git bytes matched saved Markdown and the
  publication receipt. Source, canonical index, and live selected head all matched
  that revision. SHA-256 was
  `bcbf940adeee34888fe0654324133560d22c5c264bbb1859cd3a21b5a1e4b5e0`.
- The reloaded browser showed `published`, `merged`, and `Merged and authoritative`.
  Screenshot: `/tmp/concord/po03-merge-authority-pr10.png`.

The merge used the existing private Forgejo token and normal merge API. Browser
authoring used agent-browser and the existing Product contributor session. No
retained source was reset or fabricated for the regressions.
The final Compose check showed all seven services healthy. HEAD remains `5cda62c`
on the existing branch, with the follow-up uncommitted and ticket 04's parent work
preserved.

## Final corrected-code verification, 2026-09-18 UTC

After the final merge-authority correction, `pnpm check` and `pnpm build` passed.
The serialized workspace suite ran against an owned UUID database and passed all
627 tests. Root suites passed 37 host-script tests, 15 supervisor tests, 174 setup
Node tests and 68 distinct setup Rust tests across the default/guest selections.
The combined software total is **921 passed**, with nine optional skips: five
Forgejo integrations, one Penpot integration and three native Podman probes.
Repeated guest selections and nested helper executions are not double-counted.

The first root run found an intermittent fixture failure in
`physical-handoff.test.mjs`: its recovery process published the gate directly,
allowing the waiter to read an incomplete JSON file. The fixture now publishes
through a private temporary file and atomic rename, matching production. The
targeted test and the complete root suites passed after correction. The passing
workspace run needed no retry and production behavior was unchanged by this test
fixture fix.

Commands used `/tmp/concord/concord-po-final-checks.mjs` with `root` and
`workspace`, wrapping `concord-story-tests.mjs` for isolated databases. Passing
logs are `/tmp/concord/concord-po-final-root-1789716369675.log` and
`/tmp/concord/concord-po-final-workspace-1789716156561.log`. Private credentials
were read from `.env.local`, never passed as command arguments. These temporary
logs are supplementary; the counts, commands and retained revision evidence here
are the durable record.

Independent standards/spec reviews closed the blocking reconciliation findings.
The final documentation makes clear that failed or ignored merge deliveries do
not automatically resume; later reconciliation needs a new eligible PR delivery,
or the user can create a new draft from current context. No infinite-retry or
automatic post-exhaustion recovery claim is made.

All seven demo services remained healthy. The web liveness and API readiness
endpoints returned HTTP 200. Existing Zod annotation, JavaScript bundle-size and
experimental SQLite warnings remain. No runtime/VM qualification was attempted.

## AI scope remaining

The [product owner guide](../../docs/product-owner-guide.md) covers creation,
resume, discovery, revision, preview, publication, stale work, and status terms.
Real AI validation is unavailable. Deterministic preview and analysis are not
live-model evidence. [Ticket 04](issues/04-ai-story-validation.md) remains open;
authoring acceptance does not close the overall effort or provision its runtime.
