# Product owner guide

Open your workspace and choose **Product**. You need its Product capability and
a product-contributor or owner role. The Owner field records responsibility for
the story; changing it does not grant workspace permissions.

## Create and resume

1. Choose **New Story**. Concord generates the stable ID and repository path.
2. Enter Title, Description, Acceptance criteria, Owner, and Artifact status.
   Description and criteria accept Markdown. Write observable criteria, such as
   "The receipt remains available after reload."
3. Select a feature or leave the story **Unlinked**. Available features come
   from the draft's pinned context revision.
4. Choose **Save draft**. Incomplete work can be saved. Save before navigating
   away or reloading; unsaved changes exist only in the current form.
5. Return to Product and open the entry under **Saved story drafts** to resume.

## Preview and publish

Choose **Preview** after saving. Correct field errors, then inspect **Exact
Markdown** and **Exact Git diff**. Editing or saving invalidates the previous
preview. Save and preview again before publishing.

The publication notice tells you what **Publish** will do:

- Direct publication writes the validated story to Git. Wait for **Published
  once** and its read-back receipt.
- Forgejo review creates a branch and pull request. Open the linked PR for review
  and merge. Approval alone is not publication. **Merged and authoritative**
  records the accepted merge revision and the bytes read from that revision.

Keep the receipt's **Authoritative revision** when referring to an accepted
version. A draft, preview, queued publication, or open/approved PR is not current
canonical context. Product's **Indexed stories** shows the indexed revision;
wait for indexing to become current after publication.

## Find and revise

Use Search stories, Owner filter, Artifact status filter, and Feature filter,
then choose **Apply filters**. Filters survive reload and apply to indexed
stories, not saved drafts. Feature filter includes **Unlinked stories**.

Open an indexed story and choose **Edit draft**. The revision keeps the story's
identity and path. Edit, save, preview, and publish again. Follow the feature link
to see the larger capability and its incoming story relationships.

The form preserves content outside its Description and Acceptance criteria
sections. Use **Edit full Markdown** for notes, reference definitions, or an
explicit repair of ambiguous headings. Keep one `## Description` and one
`## Acceptance criteria` heading. Inspect the diff before publishing repairs.

## Stale work and errors

If the repository changes, the saved proposal remains available. Reload after a
stale-publication error, then choose **Rebase draft**. Review the resulting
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

Retry Preview after a network error. If access is denied, the editor and cached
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

The retained demo does **not** provide real AI story validation. Preview performs
deterministic format, relationship, and snapshot checks. It does not prove
feasibility or use a live model. Real provider-backed validation remains tracked
in [ticket 04](../.scratch/po-story-authoring/issues/04-ai-story-validation.md).
The overall effort remains open until that work is complete.

See [Local demo](local-demo.md) for accounts and retained examples.
