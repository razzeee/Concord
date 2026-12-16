# Product owner guide

Open **Stories** in a workspace with the Product capability. You need a product owner or admin role to edit. The story's **Owner** records who answers for its product intent. It grants no permissions.

## Write a story

1. Choose **New story**. Concord assigns a stable ID and repository path.
2. Enter a title and description. Write acceptance criteria that someone can check, such as "The receipt remains available after reload." The description and acceptance criteria accept Markdown.
3. Set the owner and artifact status. Select a parent feature or leave the story **Unlinked**.
4. Wait for **Saved** before leaving. Concord saves changes automatically, even if the story is incomplete. Other workspace editors can open the story from **Stories** and continue editing. If another editor changes the same story, compare the two versions before choosing what to keep.

If a save fails, choose **Retry** or use **Restore unsaved edits** on the same device after leaving the editor. **Discard changes** removes unpublished changes for everyone and permanently deletes your unsaved edits. To restore the last saved version, open **Discarded changes** in the story list, select the story and choose **Restore changes**.

A story describes a user outcome. A feature groups related stories. A requirement records a constraint that can apply to several features or stories. New stories start as `proposed`. The story list shows the published status for existing stories. If Concord can't find the published version in the results, it shows **Unavailable**.

## Preview and publish

```mermaid
flowchart TD
    draft[Story edits] --> check["Check proposed changes"]
    check -->|Direct publication| publish[Publish story]
    check -->|Review required| review[Request review]
    review --> merge[Merge on the Git host]
    publish --> revision[Published Git revision]
    merge --> revision
```

Choose the publication action to run checks. Read the proposal and expand **Exact Git diff** to inspect the patch. Confirm to submit it. You can return to editing without submitting.

Choose **Publish story** or **Request review**, according to workspace policy. For review, follow the link to the pull request or merge request on your Git host. Someone with merge permission must merge it. Approval alone leaves the authoritative revision unchanged.

Wait for **Changes published**. The receipt identifies the published revision. After indexing finishes, find the story in **Stories**.

## Find and revise a published story

In **Stories**, enter a search term and press Enter. Selecting a status or feature applies the filter immediately. When the feature filter is available, choose **No feature** to find stories without a parent. The URL keeps your filters across reloads.

Open the published story and choose its edit action to revise it under the same ID and path. The form preserves content outside the description and acceptance criteria. Use **Edit full Markdown** to change notes, reference definitions, or ambiguous headings. Keep one `## Description` and one `## Acceptance criteria` heading. Check the diff before publishing.

On a published story, open **Story validation** to start a validation or read past findings. **Pinned sources** lists the revisions used. Expand **Used sources** on a finding to see its evidence references. Use **Validation history** to inspect an earlier run. The story header shows the latest validation for this revision.

## Resolve a stale draft or review

Concord checks the context branch after Git rejects a publication and about every 15 minutes in active workspaces. If the branch moved, update the draft and review the changes before publishing again. If the branch still matches, the draft stays editable and shows why publication failed. If Concord cannot reach Git, select **Retry branch check** to check again without publishing.

| What you see                                                  | What to do                                                                                                                                                                                                                                          |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The source changed after you saved                            | Reload and choose **Update draft to latest version**. Check the new preview. For overlapping edits, compare **Base**, **Your draft**, and **Current source**, then submit your resolution. Restore a deleted story explicitly if you still want it. |
| The review is closed or stale                                 | Choose **Revise changes** to start with the earlier wording. Concord keeps the earlier review and receipt.                                                                                                                                          |
| The review is unavailable                                     | Check the workspace's connection to its Git host. Concord cannot verify the merge.                                                                                                                                                                  |
| Merge processing exhausted its retries after the branch moved | Moving the branch back does not restart processing. Start a new draft if Concord cannot reconcile the review after another notification from the Git host.                                                                                          |
| The preview failed                                            | Retry the publication action after a network error. If the submission outcome is uncertain, choose **Check submission status**.                                                                                                                     |

## Review a proposal with AI

For a saved story draft, open **AI story review** and choose **Review with AI**. The review opens with the feasibility summary. Findings appear beside their cited passages. Choose **Edit passage** to return to the quote in the editor.

For unsaved edits, choose **Review inputs for AI**, then **Review with AI**. This reviews a snapshot of your edits. To reopen it, choose **View snapshot review**. You need an enabled agent profile with Product access. Workspace admins can change an individual contributor's **AI validation** permission under **Members**. Turning it off prevents new reviews and retries. The contributor can still edit and save drafts.

Read **Review inputs** to see the proposal, context commit, and indexed revisions the model used. For a linked story, check the parent feature excerpt. Concord reports a parent it cannot resolve. **Evidence coverage** lists sources the profile cannot read, including application code for a Product-only profile.

Use the evidence beside each finding:

- **Acceptance criteria gap.** Choose **Add to acceptance criteria** or **Add to description** to copy a recommendation into the editor. Edit or remove it, save, and check the Git diff.
- **Affected symbols.** Select a symbol to open its declaration at the application commit used for the review.
- **Design conflict.** Compare the quoted story with the object in the accepted Penpot snapshot. The finding records the model's interpretation. Only the human-confirmed mapping records an accepted design link.
- **Risks** quotes the passage behind a concern. **What remains unknown** identifies the missing evidence.

You can close the draft while a review runs. **Cancel review** stops that session. If the provider fails, the last successful report stays available. **Retry review** reuses the original inputs. To include later edits, save and start a new review. Applying a finding changes the draft; publish it under the usual workspace policy.

## Review a feature proposal

Open a feature draft under `context/product/features/`. In **Relationships**, select the relationship type and target document, then choose **Link**. If the editor shows **Target artifact ID** instead of a document picker, enter the target's ID. For example, link a refund feature to `decision-refund-policy` with `depends-on`, or to `journey-return-purchase` with `implements`.

Personas belong under `context/product/personas/` and journeys under `context/product/journeys/`. Check **Sources for this review** for the saved hash, model, revisions, excerpts, and available Penpot snapshots. Missing optional sources do not block review. If the draft or evidence changes before you start, Concord asks you to check the sources again.

For a revision of a published feature, **Change impact** compares the proposal with its base revision. It uses accepted Penpot mappings and flags newer snapshots separately. Inspect the excerpt behind a finding before choosing **Add to proposal**.

For a suggested design file, choose **Add design link to draft** to link its repository path. For a suggested Penpot object, choose **Add Penpot object to draft** to link that object in the reviewed snapshot. You can remove either relationship before saving. To require independent approval before merge, configure the target branch on your Git host.

## Compare requirements and designs

**For a published requirement**, open **Requirement impact** and select the before and after context revisions. **Changed meaning** cites both passages and flags wording that needs human interpretation. Follow the relationship beside a result to see why it appears. The report follows incoming and outgoing links and records former relationships for deleted artifacts.

Features can cite application evidence in Markdown. `[remaining balance](app:src/refund.ts#remainingBalance)` identifies a symbol. `[refund tests](app:tests/refund.test.ts)` identifies a file, without claiming the test ran. Open a citation to inspect the pinned excerpt. The report marks missing files and ambiguous symbols as unresolved. If the source has advanced, **Coverage and uncertainty** names the source head and the indexed commit used for evidence.

**For a published feature with a Penpot mapping**, open **Snapshot history**. Select the before and after snapshots and choose **Compare design snapshots**. Check the object's name, kind, page, and presence at each revision. The comparison preserves the accepted mapping. If Penpot is unavailable, you can compare retained snapshots, but the report marks current design impact as unknown.

With Delivery editing access, choose **Save impact report as draft** for either comparison. The draft keeps the displayed excerpts, revision pins, and coverage notes. Reloading does not rerun it. Choose the publication action to check and submit the report.

See the [local demo](local-demo.md) for retained examples and the [story validation acceptance record](../.scratch/po-story-authoring/issues/04-ai-story-validation.md) for the model, session IDs, and Git revisions used in the live provider check.
