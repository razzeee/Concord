# Ticket 03 acceptance

Authoring acceptance verified on the retained deployment. Final parent review,
typecheck, build, and consolidated software tests passed. Ticket 04 remains open;
its separate readiness assessment does not establish AI acceptance.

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

| Manual record | Draft ID | Exact Git revision |
| --- | --- | --- |
| Unlinked creation | `cbcadda0-c6c7-4436-bf9e-2e91a486f21c` | `10c854cfb66606193ae958d6934690f835971e73` |
| Unlinked revision | `5931b8c9-6ab3-400f-a917-ffe4a3e291be` | `0f02803a56bba6a5417affdb6aa1bd31c2adc003` |
| Linked creation | `f02debbf-2edb-425d-a1fc-5665f0a40f5e` | `f5b4351587bcaa1de2d270b0778a48ace9ac254e` |
| Linked revision | `dcf47d75-e69c-47bd-8768-f445df3e89cc` | `f594195cc5265a4e05d21bc27bc2dfd83f23659d` |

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
The temporary `/tmp/opencode/po03-run.mjs` runs the same command and environment
mapping. It is not required to reproduce the test from the repository.

```sh
node /tmp/opencode/po03-run.mjs --output=/tmp/opencode/po03-results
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

| Project / story | Creation draft → revision draft | Creation Git revision → revised Git revision |
| --- | --- | --- |
| Desktop unlinked | `f731c698-6108-4ad6-a9b0-8ced939313f0` → `b426eebb-7e2e-4ca7-b364-7efec67d436a` | `f93cfcd5559a88c7ef5efe71c34d56ecceffac7f` → `fc5a1a9a5b708223416b3e5bd4d2a599a735db3f` |
| Desktop linked | `730b590e-238a-4955-93b7-62e2694aa32c` → `61047831-1bc8-4927-9631-c113da43a170` | `caad076a3fa7b1c88f7b5025dd940cd2f84ddd46` → `5b3cb6a889f4f8b2f6f33be75b9e926761181ffd` |
| Narrow unlinked | `fbc5e0d5-f90e-4939-a605-26ffbf61e053` → `620bed3d-4acf-4753-a591-972ac47e546d` | `a7a5428b6a78dee889f7809ab646dc5fa4ddea7a` → `958bec01168eebed98564827f680e4f7a1b8e639` |
| Narrow linked | `2de3dfd2-cbad-46f9-ba87-1bb332218dff` → `16624fa9-27b1-434d-8dd9-c888943233cb` | `0fa0d3f4e10a7cf760ccc74d9a8a6db72ef904bb` → `f32171a2bca11c8b2e38419788596b7711ac2fd5` |

Artifact IDs, in table order:

- `story-33f01faa-10a2-4f97-ac7f-511b3037dd08`
- `story-966cbd49-3cd4-4dc4-8c93-024ebfffed86`
- `story-87e60e2c-1a00-4e93-9dac-b949538b8cab`
- `story-f059ab0a-b97c-40b3-9067-dd20e3ad9e66`

Saved test drafts are `2e1a8c87-b7fd-4477-99ae-6a01f4553d94` and
`e35ddb0a-0fb2-41df-8cbe-225d39e0c59f`. Run identifiers were
`desktop-eedd1623-91e6-42fb-b46f-a4fc6492371d` and
`narrow-cb24b4a6-35a5-4dc2-8cd7-14a72bff6712`.

## Workflow bug found and fixed

Rapid direct publication exposed a delayed Forgejo parent-push webhook replacing
the newer accepted source revision. The browser twice showed stale after linked
publication; another run explicitly reported a move from `1d45818a...` backward
to `640c2c2f...`. Manual Rebase → Preview → Publish recovered the first retained
attempt, `fd2fece1-d8d0-408a-8650-00a47b935582`, at
`011564ad75bf9b09182bc0fdc17ee9aa38048707`.

The worker advanced `currentRevision` without advancing `sourceTimestamp`.
An older push therefore passed the existing webhook freshness comparison.
The fix stores the authored Git timestamp with the direct story revision. The
new persistence regression publishes a story, delivers its delayed parent push,
and asserts that the accepted revision, receipt, and reindex work remain current.
It failed with `bbbb...` instead of `cccc...` before the fix, then passed.

Only worker production code changed. The final two-project browser run needed no
stale recovery. The test can follow one offered Rebase flow if a real concurrent
source change occurs, requiring identical proposed Git bytes before publication.

Earlier test-authoring failures required top-level `test.use` for trace/video
configuration and an alert selector that distinguishes transport errors from the
publication-policy notice. Both were corrected before the final run. All content
from failed attempts remains retained. Those runs are not counted as passes.

## Other publication mode and imported preservation

Reuse [ticket 02's actual Forgejo browser merge](02-acceptance.md#retained-browser-acceptance),
performed in the review workspace above, including imported metadata, unrelated
relationships, multi-owner preservation, conflict repair, and PR #7. Ticket 03
did not create or merge another PR. It reopened the real merged receipt with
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

| Command | Result |
| --- | --- |
| `node /tmp/opencode/concord-story-tests.mjs --filter @concord/worker exec vitest run src/service.test.ts -t 'a delayed push cannot roll back'` | Red before fix, 1 failed, 124 unselected |
| `node /tmp/opencode/concord-story-tests.mjs --filter @concord/worker exec vitest run src/service.test.ts -t 'a delayed push cannot roll back\|a delayed Forgejo push\|draft publication records one runner\|merged Forgejo review' --reporter=dot` | 6 passed, 119 unselected |
| `pnpm --filter @concord/worker check` | Passed |
| `docker compose --env-file .env.local -p concord-demo up -d --build --no-deps --wait worker` | Build passed, worker healthy; image build also compiled workspace packages |
| `node /tmp/opencode/po03-run.mjs --output=/tmp/opencode/po03-results` | 2 live browser tests passed |
| `node /tmp/opencode/po03-readback.mjs` | 5 exact Git/receipt comparisons passed; both environments' canonical indexes checked |
| `pnpm exec playwright test tests/e2e/po-story.spec.ts` | 2 skipped, opt-in unset; not counted as passes |
| `pnpm exec tsc --noEmit --target ES2023 --module ESNext --moduleResolution Bundler --strict --skipLibCheck --types node tests/e2e/po-story.spec.ts` | Passed |
| `git diff --check` | Passed |
| `docker compose --env-file .env.local -p concord-demo ps` | All 7 healthy |

The database helper creates a UUID-named disposable database on port 15432 and
drops only that database. No reset-capable test ran against the retained demo DB.
The initial browser acceptance did not run the full suite. The final parent
verification below ran consolidated software tests on fresh databases.

Screenshots are in `/tmp/opencode/po03-results/`, one directory per project,
with `linked-preview.png`, `linked-receipt.png`, `unlinked-preview.png`,
`unlinked-receipt.png`, `retained-incomplete.png`, and `permission-denied.png`.
Manual screenshots:

- `/tmp/opencode/po03-manual-revised-desktop.png`
- `/tmp/opencode/po03-manual-linked-preview-narrow.png`
- `/tmp/opencode/po03-manual-linked-receipt-narrow.png`
- `/tmp/opencode/po03-resume-draft-narrow.png`
- `/tmp/opencode/po03-review02-retained.png`

Temporary screenshots can disappear on reboot. Receipt URLs, Git revisions,
and the checks recorded here are the durable evidence.

## Final parent verification, 2026-09-17 UTC

The host date was September 18. Node was v22.17.1. Production source and tests
were unchanged during this verification, after the worker fix was deployed.
The two successful live E2E projects above were not repeated.

`/tmp/opencode/concord-final-verification.mjs` loaded storage credentials privately
from `.env.local` and invoked the existing `concord-story-tests.mjs` helper. Each
invocation created and dropped only its own UUID database on port 15432, with
`TEST_DATABASE_URL` and `CONCORD_BOOTSTRAP_TEST_DATABASE_URL` pointing to that same
database. Root tests and the workspace run used separate fresh databases.
`TEST_S3_ENDPOINT` was `http://127.0.0.1:19000`; credentials were mapped to
`TEST_S3_ACCESS_KEY_ID` and `TEST_S3_SECRET_ACCESS_KEY`. The artifact test created
and removed its own UUID bucket. `CONCORD_PODMAN_NATIVE_TEST` was unset.

After verifying `/tmp/opencode`, the existing demo container's `/usr/bin/minio`
was copied to `/tmp/opencode/minio-test-server`, with only its owner execute bit
enabled. `CONCORD_MINIO_TEST_BINARY` enabled the private IAM server fixture, which
created its own credentials, directory, and port and removed them on completion.
No image was pulled and no host package was installed.

Commands ran sequentially, each exactly once:

| Command through the wrapper | Result |
| --- | --- |
| `pnpm check` | Passed, all 15 workspace projects |
| `pnpm build` | Passed, all 15 workspace projects |
| `pnpm test:runner-host` | 37 Node tests passed, 0 skipped |
| `pnpm test:command-supervisor` | 15 Rust tests passed |
| `pnpm test:setup` | 174 Node tests passed, 0 skipped; 61 Rust host tests passed; qualification guest runs described below |
| `pnpm -r --workspace-concurrency=1 test` | 611 passed, 9 skipped, 0 failed; 46 passing files and 3 skipped files |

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
Logs are `/tmp/opencode/concord-final-{check,build,root,workspace}.log`.

Parent review compared the current issue 03 diff with `d3d9c5d`, the story spec,
and existing worker and E2E conventions. No blocking standards or spec findings
were identified. This was a direct review; no independent subagent review ran.
The source timestamp now uses the same publication timestamp supplied to the Git
publisher and stored in revision evidence. The regression asserts the accepted
revision, ignored delayed webhook, reindex work, and publication receipt.

Final read-only cleanup checks found no `concord_story_test_*` or
`concord_split_*` databases, no `concord-command-test-*` buckets, and no private
`/tmp/concord-minio-*` directories. The private IAM process exited and its data
directory was removed. The retained Concord database was never a test target.
No existing service was stopped, started, or reconfigured during verification.

`docker compose -p concord-demo --env-file .env.local ps` showed all 7 services
healthy. Web `/health/live` on port 4180, API `/health/ready` on 14100, Forgejo
`/api/healthz` on 13000, and MinIO `/minio/health/live` on 19000 each returned
HTTP 200. `git diff --check` passed.

## Scope remaining

The [product owner guide](../../docs/product-owner-guide.md) covers creation,
resume, discovery, revision, preview, publication, stale work, and status terms.
Real AI validation is unavailable. Deterministic preview and analysis are not
live-model evidence. [Ticket 04](issues/04-ai-story-validation.md) remains open;
authoring acceptance does not close the overall effort or provision its runtime.
