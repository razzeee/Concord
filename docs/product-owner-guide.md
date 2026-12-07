# Product owner guide

Open **Stories** in a workspace with the Product capability. You need a product owner or admin role to edit. The story's **Owner** records who answers for its product intent. It grants no permissions.

## Write and save a story

1. Choose **New story**. Concord assigns a stable ID and repository path.
2. Enter a title and description. Write acceptance criteria that someone can check, such as "The receipt remains available after reload." Both text fields accept Markdown.
3. Set the owner and artifact status. Select a parent feature from the draft's context revision, or leave the story **Unlinked**.
4. Choose **Save draft** before leaving the form. You can save incomplete work. To resume, look under **Drafts needing attention**. Stories lists pending reviews separately and keeps published and abandoned drafts under **Completed draft history**.

A story describes a user outcome. A feature groups related stories. A requirement records a constraint that can apply to several features or stories. Artifact status describes the content: for example, a draft can propose the status `approved` before anyone publishes it.

## Preview and publish

```mermaid
flowchart TD
    draft[Saved draft] --> check[Check changes]
    check -->|Direct publication| publish[Publish story]
    check -->|Review required| review[Request review in Forgejo]
    review --> merge[Merge the pull request]
    publish --> revision[Published Git revision]
    merge --> revision
```

Choose **Check changes**. Fix any field errors and read the saved story preview. Expand **Technical details: checks, Git diff and Markdown** to inspect the exact changes. If you edit the story, save and check it again.

Under **Back to publication actions**, choose **Publish story** or **Request review**, according to workspace policy. For review, open the linked pull request in Forgejo. A reviewer with merge permission must merge it. Approval alone leaves the authoritative revision unchanged.

Wait for **Changes published**. The receipt identifies the published revision. After indexing finishes, **Published stories** shows it under **Source version**.

## Find and revise a published story

Search by text or filter by owner, artifact status, or feature. Choose **Unlinked stories** to find stories without a parent. **Apply filters** saves the filters across reloads. They apply only to indexed stories.

Choose **Edit draft** to revise a published story under the same ID and path. The form preserves content outside the description and acceptance criteria. Use **Edit full Markdown** to change notes, reference definitions, or ambiguous headings. Keep one `## Description` and one `## Acceptance criteria` heading. Check the diff before publishing.

## Resolve a stale draft or review

| What you see                                                  | What to do                                                                                                                                                                                                                                          |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The source changed after you saved                            | Reload and choose **Update draft to latest version**. Check the new preview. For overlapping edits, compare **Base**, **Your draft**, and **Current source**, then submit your resolution. Restore a deleted story explicitly if you still want it. |
| The review is closed or stale                                 | Choose **Start new draft from current context**. Concord keeps the earlier pull request and receipt. Abandon a proposal to keep its history without publishing it.                                                                                  |
| The review is unavailable                                     | Check Forgejo access. Concord cannot verify the merge.                                                                                                                                                                                              |
| Merge processing exhausted its retries after the branch moved | Moving the branch back does not restart processing. A new Forgejo pull request delivery can reconcile the review, or you can start a new draft.                                                                                                     |
| The preview failed                                            | Retry **Check changes** after a network error. If you lost access, Concord clears the editor and cached preview. Ask a workspace admin to restore your role, then reload.                                                                           |

## Review a saved draft with AI

Save your edits and choose **Review with AI**. You need an enabled agent profile with Product access. Workspace admins can change an individual contributor's **AI validation** permission under **Members**. Turning it off prevents new reviews and retries. The contributor can still edit and save drafts.

Read **Review inputs** to see which saved draft, context commit, and indexed revisions the model used. For a linked story, check the parent feature excerpt. Concord reports a parent it cannot resolve. **Evidence coverage** lists sources the profile cannot read, including application code for a Product-only profile.

Use the evidence beside each finding:

- **Acceptance criteria gap.** Choose **Add to acceptance criteria** or **Add to description** to copy a recommendation into the editor. Edit or remove it, save, and check the Git diff.
- **Affected symbols.** Select a symbol to open its declaration at the application commit used for the review.
- **Design conflict.** Compare the quoted story with the object in the accepted Penpot snapshot. The finding records the model's interpretation. Only the human-confirmed mapping records an accepted design link.
- **Risks** quotes the passage behind a concern. **What remains unknown** identifies the missing evidence.

You can close the draft while a review runs. **Cancel review** stops that session. If the provider fails, the last successful report stays available. **Retry review** reuses the original inputs. To include later edits, save and start a new review. Applying a finding changes the draft; publish it under the usual workspace policy.

## Review a feature proposal

Open a feature draft under `context/product/features/`. In **Relationships**, enter one `type: target` per line using existing artifact IDs. For example:

```text
depends-on: decision-refund-policy
depends-on: persona-shopper
implements: journey-return-purchase
```

Personas belong under `context/product/personas/` and journeys under `context/product/journeys/`. Check **Sources for this review** for the saved hash, model, revisions, excerpts, and available Penpot snapshots. Missing optional sources do not block review. If the draft or evidence changes before you start, Concord asks you to check the sources again.

For a revision of a published feature, **Change impact** compares the proposal with its base revision. It uses accepted Penpot mappings and flags newer snapshots separately. Inspect the excerpt behind a finding before choosing **Add to proposal**. **Add design link to draft** proposes a `represented-by` relationship to a pinned object. You can remove it before saving. To require independent approval before merge, configure the target branch in Forgejo.

## Compare requirements and designs

**For a published requirement**, open **Requirement impact** and select the before and after context revisions. **Changed meaning** cites both passages and flags wording that needs human interpretation. Follow the relationship beside a result to see why it appears. The report follows incoming and outgoing links and records former relationships for deleted artifacts.

Features can cite application evidence in Markdown. `[remaining balance](app:src/refund.ts#remainingBalance)` identifies a symbol. `[refund tests](app:tests/refund.test.ts)` identifies a file, without claiming the test ran. Open a citation to inspect the pinned excerpt. The report marks missing files and ambiguous symbols as unresolved. If the source has advanced, **Coverage and uncertainty** names the source head and the indexed commit used for evidence.

**For a published feature with a Penpot mapping**, open **Snapshot history**. Select the before and after snapshots and choose **Compare design snapshots**. Check the object's name, kind, page, and presence at each revision. The comparison preserves the accepted mapping. If Penpot is unavailable, you can compare retained snapshots, but the report marks current design impact as unknown.

With Delivery editing access, choose **Save impact report as draft** for either comparison. The draft keeps the displayed excerpts, revision pins, and coverage notes. Reloading does not rerun it. Choose **Save and preview**, then publish or request review.

See the [local demo](local-demo.md) for retained examples and the [story validation acceptance record](../.scratch/po-story-authoring/issues/04-ai-story-validation.md) for the model, session IDs, and Git revisions used in the live provider check.
