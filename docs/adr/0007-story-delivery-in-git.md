# Keep Story delivery status and Assignees editable in Git

Teams need to update Stories from an editor as well as from Werkli. The authoritative Story revision owns [Delivery status and Assignees](../delivery/GLOSSARY.md#language) in optional `delivery` frontmatter. PostgreSQL indexes those fields and owns shared board ordering, Delivery history, operational evidence and personal view preferences.

## Consequences

Manual actions and automatic transitions follow the same publication rules. Attribute manual changes to the acting user. Allow direct delivery edits only when workspace policy and branch protection permit them. When review is required, submit the change for review and display it as pending until it reaches the authoritative revision.

If Git is unavailable, keep the last indexed state readable, disable writes and offer retry. Combine independent edits against the latest revision. Ask for conflict resolution when edits disagree on the same information. A refresh must preserve a manual decision until a new event warrants a transition.

Keep implementation evidence tied to the specification. Changes to delivery, owners or artifact status alone do not invalidate that evidence. A merge can update delivery without changing artifact status or appending a merge record to the Story body. Preserve existing records.

Anyone with repository access can read delivery changes in Git history. Public Werkli pages omit delivery information by default. Moving a card within a column changes only shared ordering, so it requires no Git commit.
