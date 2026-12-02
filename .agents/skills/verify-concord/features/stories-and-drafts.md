# Stories & Drafts

Browsing published product stories, drafting and previewing new stories, publishing to the context repository, and running inline AI validation.

## Sub-features

- `stories.browse`: Any workspace member can view published stories under `/workspaces/$workspaceId/modules/product`.
- `stories.draft`: Product contributors and owners can create a draft, edit Description and Acceptance criteria, and see live preview + diff.
- `stories.hub`: Opening a published story shows its lifecycle status, linked design boards, AI validation card, and role-aware next action.

## How to get to it (user POV)

- Sidebar → **Stories** (`/workspaces/$workspaceId/modules/product`).
- Overview → **New story** button or **Stories** pipeline card.

## Driving it with Playwright

Preconditions: Signed in to a workspace with the `product` capability enabled and a synced context repository.

- **Browse stories**: Click sidebar link `Stories`; assert `Published` tab is visible and `0` `pageerror`s occur.
- **Create draft (owner / product_contributor)**: Click `New story`; assert navigation to `/workspaces/$workspaceId/drafts/$draftId` and Description/Acceptance criteria inputs render.
- **Open story hub**: Click any published story card; assert breadcrumb, markdown body, and `AI validation` section render cleanly.

## Gotchas

- Non-`product.use` roles (e.g. `engineer`, `viewer`) can view published stories but intentionally do not see the `Drafts` tab or `New story` button.
- `GET /api/workspaces/:workspaceId/analysis-sessions` returns `{ sessions: [...] }` (not a bare array); verify Overview and Story detail load with `0` runtime errors.
