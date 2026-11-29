# Product owner guide

Open your workspace and choose **Stories**. The Overview offers **Write a story**,
**Continue a draft**, and **Browse stories**. You need its Product capability and
a product-contributor or owner role. The Owner field records responsibility for
the story; changing it does not grant workspace permissions.

## Create and resume

1. Choose **New story**. Concord generates the stable ID and repository path.
2. Enter Title, Description, Acceptance criteria, Owner, and Artifact status.
   Description and criteria accept Markdown. Write observable criteria, such as
   "The receipt remains available after reload."
3. Select a feature or leave the story **Unlinked**. Available features come
   from the draft's pinned context revision.
4. Choose **Save draft**. Incomplete work can be saved. Save before navigating
   away or reloading; unsaved changes exist only in the current form.
5. Return to Stories and open the entry under **Drafts needing attention** to resume.
   Pending reviews have a separate section. Published and abandoned drafts are
   retained under **Completed draft history**.

## Preview and publish

Choose **Check changes** after saving. Correct field errors, then use **Read saved
story preview** to read the description and acceptance criteria. Expand
**Technical details: checks, Git diff and Markdown** for the exact source and diff.
Use **Back to publication actions** to continue. Editing or saving invalidates
the previous preview. Save and check again before publishing.

The publication notice explains your workspace's policy:

- **Publish story** writes the checked story directly to Git. Wait for **Changes
  published**, then choose **View published story** or **Back to stories**.
- **Request review** creates a branch and pull request. Open the linked PR in
  Forgejo. A reviewer with merge permission must merge it before publication.
  Approval alone is not publication. Concord then confirms **Changes published**.

Expand the publication receipt and keep its revision when referring to an accepted
version. A draft, preview, queued publication, or open/approved PR is not current
canonical context. **Published stories** includes expandable **Source version** details;
wait for indexing to become current after publication.

## Find and revise

Use Search stories, Owner filter, Artifact status filter, and Feature filter,
then choose **Apply filters**. Filters survive reload and apply to indexed
stories, not saved drafts. Feature filter includes **Unlinked stories**.

Open a published story and choose **Edit draft**. The revision keeps the story's
identity and path. Edit, save, preview, and publish again. Follow the feature link
to see the larger capability and its incoming story relationships.

The form preserves content outside its Description and Acceptance criteria
sections. Use **Edit full Markdown** for notes, reference definitions, or an
explicit repair of ambiguous headings. Keep one `## Description` and one
`## Acceptance criteria` heading. Inspect the diff before publishing repairs.

## Stale work and errors

If the repository changes, the saved proposal remains available. Reload after a
stale-publication error, then choose **Update draft to latest version**. Review the resulting
preview. If changes overlap, compare Base, Your draft, and Current source and
submit an explicit resolution. Deleted stories require explicit restoration.
Abandon only when you want to keep the history without publishing that proposal.

For a closed or stale review, choose **Start new draft from current context**.
The earlier PR and receipt stay in history. An unavailable review means Concord
cannot currently verify Forgejo; it does not mean the change merged.

If merge processing exhausts its retries while the selected branch no longer
contains that merge as its current head, the review remains stale. Moving the
branch back does not restart a failed delivery automatically. A new Forgejo PR
delivery can reconcile it, or you can start a new draft from current context.

Retry **Check changes** after a network error. If access is denied, the editor and cached
preview are cleared. Ask a workspace owner to restore the appropriate role,
then reload.

## Story, feature, requirement, and status

A **story** describes a deliverable user outcome and its acceptance criteria.
A **feature** describes a larger capability that can contain stories. A
**requirement** describes a constraint the solution must satisfy.

Artifact statuses are proposed, active, approved, deprecated, superseded, and
archived. They describe the artifact's standing. They are independent of draft
states such as draft, stale, publishing, reviewing, published, and abandoned,
and review states such as open, approved, merged, closed, stale, or unavailable.
An artifact marked approved can still be an unpublished draft.

## AI availability

For a feature proposal, create or open a **feature** draft under
`context/product/features/`. Enter confirmed relationships in **Relationships**.
Use one `type: target` per line. For example, `depends-on: decision-refund-policy`,
`depends-on: persona-shopper`, and `implements: journey-return-purchase` link
to the stable IDs of existing Product artifacts. Personas belong under
`context/product/personas/` and journeys under `context/product/journeys/`.
Before starting a review, read **Sources for this review**. It shows the saved
feature hash, model, repository revisions, excerpt counts, and any Penpot
snapshots the selected profile can read. Missing optional evidence does not
prevent review. If the saved draft or evidence changes before you start,
Concord refreshes the sources and asks you to review them again.

When revising a published feature, choose **Change impact** to compare the
saved proposal with the feature at its base revision. Both validation and
impact review use the accepted Penpot mappings. If a newer snapshot exists,
the report flags it without using its contents as evidence.

On a published requirement, **Requirement impact** compares two recorded
context revisions. Choose **Before revision** and **After revision** to see
the requirement text at each commit. **Changed meaning** explains simple
changes in limit scope and cites the before and after passages by file and
commit. When the wording needs human interpretation, the report says so.
Saving a draft retains the explanation and its citations. The report follows relationships in
both directions through accessible features, decisions, plans and acceptance
evidence in the after revision. Each artifact appears once with its Git
revision and the relationship that led to it. A feature can identify
application evidence in its Markdown:
`[remaining balance](app:src/refund.ts#remainingBalance)` refers to an indexed
symbol, and `[refund tests](app:tests/refund.test.ts)` refers to a test file.
Expand a citation to inspect its source excerpt. Missing files and ambiguous
symbols are reported as unresolved. A linked test is not a test execution.
Follow the citation beside a claim to inspect the recorded properties and
text, the artifact declaring a relationship, or the cited implementation
or test line. These links use the cited revisions even after the source
advances. Design comparisons link to the specific object in each retained
snapshot. Saved impact reports keep the same evidence links.
A feature or other connected artifact deleted between the two revisions is
listed with its former relationship and both commit IDs. If the context
source has advanced beyond its index, **Coverage and uncertainty** names
the indexed commit and the source head. The comparison does not use the
unindexed contents.

With Delivery editing access, choose **Save impact report as draft** to
keep the displayed requirement comparison, including its source excerpts,
revision pins and coverage notes. Reloading the draft does not recompute
the comparison. **Save and preview** shows what will be written to Git.
In a workspace that requires Forgejo review, the report reaches `main`
only when the approved pull request is merged.

For a published feature with a linked Penpot object, open **Snapshot history**
on that mapping. Select **Before snapshot** and **After snapshot**, then
**Compare design snapshots**. The report cites both snapshots, compares the
object's recorded name, kind, page and presence, and identifies the feature
and Git revision where the mapping was accepted. Comparing does not re-pin it.
If the Penpot source is unavailable, you can still compare retained snapshots.
The report and any draft saved from it mark current design impact as unknown.
With Delivery editing access, **Save impact report as draft** retains those
citations and the comparison as shown. The draft uses the same preview and
human publication workflow as a requirement impact report.
Choose **Review with AI** on the saved draft. Expand **Review inputs** to
inspect the pinned requirement excerpts, and **Inspect reviewed excerpt** to
read the code behind a finding. **Add to proposal** inserts a recommendation in
the Markdown body. Edit or remove it before **Save and preview**, then publish
or send the previewed draft for review under the workspace's publication policy.

If the review suggests a design, **Add design link to draft** inserts a
`represented-by` relationship to the pinned screen, flow, or component in
**Relationships**. You can remove it before saving. With Forgejo review
enabled, approval alone leaves the canonical feature unchanged. Merge the
reviewed draft to publish the relationship. To enforce independent approval,
configure the target branch in Forgejo to require a reviewer.

With an enabled agent profile that allows Product, open the saved draft and choose **Review with AI**.

Workspace owners can turn **AI validation** off or on for an individual
contributor under **Members**. When it is off, the contributor can still
edit and save Product drafts. New validations and retries are denied.
For a linked story, **Review inputs** shows the parent feature selected in
the saved draft, the context commit, and the parent excerpt supplied to the
model. If the parent cannot be resolved in the authorized index, the review
records the saved target and marks the feature unavailable.
With a Product-only agent profile, **Evidence coverage** explains that the
profile cannot read application code, even if the workspace has an index.
You can still edit and save the story. Saving marks the previous review
as applying to an older draft.
For a story with a confirmed Penpot mapping, a **Design conflict** quotes
the saved story and links to the specific object in the accepted snapshot.
Opening that link still shows the reviewed object after the source advances.
Under **Affected symbols**, select a symbol to open its declaration line
in the application commit used by the review.
On an **Acceptance criteria gap**, **Add to acceptance criteria** copies
the finding into your editable story. Revise its wording as needed, then
choose **Save draft** and **Check changes** to inspect the Git diff. In a
review-protected workspace, **Request review** proposes that diff; the
canonical story changes only when the approved pull request is merged.
**Risks** quotes the saved story to show why a proposed behavior could
cause a problem. **What remains unknown** lists questions the available
sources cannot answer and identifies the missing evidence for each one.
If the model provider fails, you can still edit and save the story. When
the provider is available again, **Retry review** uses the original saved
inputs. Choose **Review with AI** instead to review your latest edits.
Use **Cancel review** to stop waiting for an active review. The cancelled
session stays visible after reload, and you can keep editing the draft.
Save first if the review should include your latest edits. You can close the
draft while the review is queued or running. **Cancel review** stops that session;
**Retry review**, when available, uses the same saved inputs. Reopen the draft to
read the last successful report. **Review inputs** shows the saved content hash,
base revision, indexed revisions and session ID. A failed review leaves the last
successful report available. Choose **Add to acceptance criteria** or **Add to
description** on a recommendation to insert it in the editor. You can revise or
remove it before saving. Save and follow the normal preview and publication steps.

In the verified local-provider workflow, Gemma identified a missing email
receipt criterion. The contributor applied the finding, previewed the change,
and requested review. The protected branch changed only after an independent
reviewer approved the proposed commit and it was merged.

A **Design conflict · AI finding** is the model's interpretation. The
**Human-confirmed mapping** beside it identifies the previously accepted
object; the finding does not create or change that mapping. The design test
used a retained board title, which is evidence of the title, not proof of
screen behavior. Session finding relationships also show whether they were
human-confirmed or agent-discovered.

The [acceptance record](../.scratch/po-story-authoring/issues/04-ai-story-validation.md)
lists the provider, session IDs and Git revisions. The retained demo without a
configured provider supports deterministic preview checks only.

See [Local demo](local-demo.md) for accounts and retained examples.
