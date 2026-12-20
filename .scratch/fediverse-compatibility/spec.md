# Follow workspaces and discuss Stories across the Fediverse

Status: ready-for-agent

## Problem Statement

I can read a project's public Story from another installation, but I need an account on that project's Concord installation to join the discussion. I cannot follow the workspace from Mastodon or my own Concord installation and get an answer in the same conversation.

As a maintainer, I want to invite that discussion without sending every public page, old comment or future edit to other servers. As a contributor, I want to decide when people can connect my activity across projects. Once another server has a copy, the project cannot guarantee its removal.

## Solution

After the hosted pilot, an operator and a workspace maintainer can both opt in to direct federation. Someone on Mastodon or another Concord installation follows the workspace by handle. When a maintainer shares a Story, followers receive its approved title, summary and a link to the exact Public revision.

The follower replies from home. Once the reply passes moderation, it appears under the Story with its author's identity. A Concord user can answer under their own Personal identity. The follower sees that answer beneath their reply. The workspace speaks for the project and each person speaks for themselves.

## User Stories

1. As an operator, I want fresh and upgraded installations to stay disconnected by default, so that installing Concord never starts federation.
2. As an operator, I want to configure the public domain and verify discovery before enabling traffic, so that other servers reach the right installation.
3. As a maintainer, I want separate controls for public visibility, directory listing and federation, so that making a project discoverable never distributes its content by accident.
4. As a maintainer, I want to reserve a workspace handle, so that followers can recognize the project after a rename or Workspace transfer.
5. As a contributor, I want to choose whether to create a Personal identity, so that joining a workspace never exposes my membership.
6. As a contributor, I want to choose where to use my handle and see how it links my participation across projects, so that I understand what others can infer.
7. As a follower, I want retired handles to stay reserved, so that an old mention cannot point me to an unrelated person or project.
8. As a Mastodon user, I want to find and follow a workspace from my home server, so that I can participate without another account.
9. As a Concord user, I want to find a remote workspace by handle or URL and confirm its identity before following, so that I follow the right project.
10. As a Concord user, I want a personal list of followed workspaces and their new Story posts, so that I can read them separately from my own project's canonical context.
11. As a follower, I want to unfollow and follow again without receiving a backlog, so that I control future deliveries.
12. As a maintainer, I want to preview the exact title, summary and revision link before sharing, so that I can see what other servers may retain.
13. As a maintainer, I want to select each Story separately, so that enabling federation leaves existing public work untouched.
14. As a reader, I want the link to open the revision described by the post, so that I can understand what the discussion refers to.
15. As a maintainer, I want to approve each update to a shared post, so that publishing a newer revision locally never changes the remote summary by itself.
16. As a participant, I want approved updates to preserve the original conversation, so that replies stay together.
17. As a maintainer, I want to enable remote replies separately, so that I can announce Stories before I am ready to moderate contributions.
18. As a Remote participant, I want to reply publicly to a Story or a visible Federated reply, so that my comment appears under the correct parent.
19. As a Remote participant, I want restricted messages excluded from public discussions, so that a narrower audience stays private.
20. As a local commenter, I want to keep a comment in Concord even when I have a Personal identity, so that I choose what leaves my installation.
21. As a local commenter, I want to see the sending identity and public audience before sending each Federated reply, so that I can avoid disclosing a local conversation.
22. As a participant, I want answers and mentions delivered in the original thread, so that I can respond from home without receiving every comment on every Story I follow.
23. As a moderator, I want first-post review for each remote author by default, so that I can welcome new contributors safely.
24. As a moderator, I want to review every remote reply, allow immediate posting or disable remote replies, so that I can adjust participation as the project grows.
25. As a moderator, I want edited replies hidden pending renewed review in either review mode, so that an approved author cannot substitute abusive text.
26. As a participant, I want to report abuse privately, so that I can ask for help without amplifying it.
27. As a moderator, I want to hide replies, lock a Story and block actors or domains, so that abusive traffic cannot bypass local rules.
28. As an operator, I want installation blocks to override workspace settings, so that a workspace cannot reopen a blocked route.
29. As an author, I want a verified deletion to remove my reply from Concord promptly, so that readers no longer see the text or quotes in parent previews.
30. As a reader, I want visible answers to remain readable after a parent disappears, so that I can still follow the rest of the discussion.
31. As a contributor, I want to leave a workspace or revoke my consent without losing attribution, so that previous contributions remain understandable.
32. As an author, I want to withdraw my own replies separately, so that I can request removal of prior contributions after opting out.
33. As a maintainer, I want to pause federation without deleting existing posts, so that I can stop new interactions while assessing a problem.
34. As a maintainer, I want to request removal of earlier posts while keeping a public page available, so that I can end distribution independently of public access.
35. As a maintainer, I want Withdrawal to cancel pending sends and request deletion even during a pause, so that queued copies cannot reappear after an outage.
36. As a maintainer, I want to see failed removal requests separately from local removal and retry them, so that I know which servers still need a request.
37. As a participant, I want a withdrawn Story shared again to start a fresh conversation, so that old replies cannot appear under a newly approved post.
38. As an operator, I want a restart to preserve delivery and moderation decisions, so that recovery neither duplicates replies nor loses removal requests.

## Implementation Decisions

### Authority and identity

- Use Fedify with Fastify for direct ActivityPub and WebFinger. No central relay or hosted account is required. The operator owns DNS, HTTPS, the external origin, trusted proxy settings and secure recovery of signing keys. Concord owns discovery, signing, verification, authorization and delivery state. Peers control their own copies and presentation.
- Keep federation off during the pilot and by default on fresh installs and upgrades. Require operator permission and explicit workspace enablement before sharing. A person following a remote workspace from Concord uses their Personal identity on an enabled installation. Following requires no local workspace membership. Never expose private accounts or automatically enroll users.
- Give each workspace a stable identity independent of owner, title and Git path. Allow one optional Personal identity per person per installation. Require consent in each participating workspace and explain cross-project linkability. Use one handle namespace per domain for both kinds of identity. Reserve retired handles permanently. Keep display names editable.
- Resolve handles to stable actor URLs and verify reverse discovery. Preserve identity and links across Workspace transfer. Recheck grants and pending work at transfer. Never transfer a person's consent or signing authority to another user.
- Enforce permissions and Product capability checks on the server. Reuse workspace administration for sharing and moderation. Enforce installation restrictions above workspace policy. Record the responsible user or verified remote author, affected identity, decision and time. Keep private audit details out of public responses.

### Follow and publish

- Accept eligible workspace follows immediately. Support lookup by handle or URL, follow, unfollow and a personal list with threaded reading and replies. Verify the destination before following. Deliver new shares to current followers. Never backfill on enablement, follow, refollow or resume. Stop future follower deliveries on unfollow. Keep existing local Story revision notifications independent.
- Use the existing Public revision access checks and anonymous preview. Before approval show the exact outgoing fields, author, audience and remote retention warning. Reject stale approvals. Exclude attachments, hidden relationships, drafts, private metadata, local comments and past discussions. A Git publication or directory listing grants no permission to send.
- Represent a shared Story as a public Note from the Workspace identity. Store the approved fields, authorizing user, revision, revision permalink, audience and originating object URI independently of Git history. Keep one active post per shared Story. An approved update replaces its public representation under the same ID. Until then keep the previous approved link only while its revision remains public.
- Preserve the existing single discussion per Story. Distinguish the revision advertised by the post from the latest local revision. Keep remote content out of canonical context. A remote interaction grants no membership, editorial authority or publication approval.

### Replies and moderation

- Use the existing discussion, reporting and moderation workflows. Keep remote intake disabled until separately enabled. Default to first-post review per verified actor within the workspace. Reuse the local rule for prior approval on a still-visible contribution. Allow review of every reply or immediate posting. Apply locks, hidden parents and actor or domain blocks before display or forwarding. Record moderator actions and reject stale decisions.
- Require a verified author and an explicitly public reply to an active shared Story or visible Federated reply. Match the immediate parent by its full originating URI. Exclude unlisted, followers-only, direct and unrelated messages from public discussions. Preserve attribution and nesting on both installations.
- Keep a local comment local unless its author explicitly selects a public send under an enabled Personal identity. Never export a local-only parent. Address the immediate author and relevant participants with in-thread mentions. Do not broadcast the discussion to the workspace follower list. Show approved changes to other viewers through existing shared-view updates.
- Verify ownership on edits and deletions. Hide edited remote replies pending fresh approval in either review mode. Recheck safety in immediate mode. Honor verified deletions even when ordinary posting is closed. Remove parent links and quoted previews while retaining independently visible replies. A moderator controls local display and forwarding, not publication on the author's server.
- Leaving or opting out stops new sends under that consent. Preserve existing attribution and allow separate withdrawal of the author's posts. Apply existing account deletion and Ghost attribution rules locally. Warn that copies elsewhere can still identify the author.

### Delivery and recovery

- Keep durable federation state in PostgreSQL. Run asynchronous delivery in the existing worker with one retry owner per activity. Preserve activity IDs across retries, recipient outcomes, follow state and retired object IDs across restarts. Deduplicate incoming activities and objects. Reject stale updates and repeated or reordered deliveries that would restore hidden or removed content.
- Check signatures against the configured external origin. Restrict remote fetches and redirects to safe destinations, exclude private networks, bound request size and rate, and sanitize remote content. Keep signing keys, credentials and restricted messages out of logs, receipts and public errors.
- Recheck visibility, consent, current grants, blocks and recipient eligibility on fetch, enqueue and retry. A Federation pause stops new sharing and interactions. Preserve prior posts and offer separate removal. Allow necessary withdrawal and deletion processing during a pause. Never replay skipped publications on resume.
- On loss of public access, immediately apply existing Withdrawal rules to public reads and derived views. Cancel pending sends and retire the federated post permanently. Send deletion requests to known recipients, including those reached before an outage. Retain the delivery records needed to retry failures. Show local removal and remote request outcomes separately. A successful request cannot prove remote erasure.
- Keep the Story permalink on republication. Require fresh approval, assign a new federated post ID and reject late replies to the retired post. Never copy earlier replies into the new federated conversation.
- Extend the existing API contracts and generated web client for local controls, followed workspaces, moderation and delivery status. Keep protocol traffic separate from signed-in application calls. Provide visible pending, failed and restored states for reversible actions and safe retries.

## Testing Decisions

Assert what each participant can see, receive or change through public interfaces. Check forbidden effects as well as successful responses. A test passes when the resulting public page, thread, moderation decision and deliveries agree after retries and restarts. Avoid assertions about Fedify internals or private queue structure.

### Local acceptance

- Exercise Fastify, disposable PostgreSQL and the worker together with a controlled ActivityPub peer. Follow the existing public Story publication, discussion moderation, follow notification and Withdrawal tests. Observe signed requests at the peer and read back public and authenticated views. Use controlled failures to test timeouts, duplicate delivery, reordering and restart.
- Check fresh and upgraded installations with federation disabled. Assert no discovery leaks, unsolicited outbound traffic or changes to local publication and comments. Exercise operator, maintainer, member, unrelated user and revoked access. Test handle collisions, retired handles, transfer, consent withdrawal and concurrent approvals.
- Test lookup, follow, unfollow and refollow. Assert no backlog, a single approved post, the precise revision link, unchanged content before approval and a stable ID on update. Inspect outgoing content for private fields, past comments and hidden links.
- Test both directions of nested replies and mention delivery. Verify public-only intake, parent visibility, first-post trust across Stories, review of edits, reports, locks, actor and domain blocks, deleted parents and account deletion. Check invalid signatures, forged authorship, unsafe fetch destinations, malformed content and replay without exposing private data.
- Interrupt delivery before and after peer receipt. Pause, revoke access, block a sender or withdraw while work is pending. Restart and verify cancellation, visible failures, removal retries, permanent retirement and fresh sharing without stale replies. Distinguish duplicate network attempts from duplicate visible posts.
- Extend Playwright publication preview and discussion journeys with separate maintainer, moderator and participant sessions. Cover identity consent, lookup, follows, sharing, replies, review, pause, recovery and withdrawal. Verify direct URLs, keyboard access, reverse actions, concurrent updates, desktop and narrow layouts, light and dark themes and reduced motion. Check the linked public revision without sign-in or JavaScript.

These tests establish local behavior against a controlled peer. Only the live checks below establish interoperability.

## Qualification and approval

Use the same candidate revision for each check. Record the revision, image digests, peer versions, environment, operator, time, redacted post and thread links, observed delivery outcomes and cleanup. Missing access, fixtures, connectivity or evidence blocks the affected check and release. No live result is claimed here.

1. **Mastodon.** The integration maintainer needs a disposable Mastodon server, a test account, a candidate Concord installation, workspace administration and access to redacted delivery evidence. Verify independent HTTPS reachability, WebFinger resolution, actor discovery and a signed follow before posting. Share one Story and capture one readable status with its revision link. Reply from Mastodon without a local Concord account. Record pending and approved visibility, then capture the Concord answer beneath that reply on Mastodon. Verify an approved edit retains the thread.
2. **Concord peers.** The integration maintainer needs two independently hosted candidate installations on distinct HTTPS origins, operator access on both, a maintainer on one and a participant on the other. Verify discovery by handle and URL, independent accounts and functioning workers. Repeat the conversation in both directions. Capture the personal list, correct parentage, moderation, update and unfollow behavior. Verify neither project acquires the other's members or canonical context.
3. **Moderation and recovery on both peer types.** The test operator needs isolated control of delivery interruptions, worker restarts and test moderation settings. Confirm a baseline delivery and the ability to interrupt and restore only test traffic. Reproduce duplicate delivery, review an edited reply, block a sender and withdraw during an outage. Record immediate local removal, pending and retried requests, peer observations after recovery and rejection of late replies. Reshare and capture the new post ID and unchanged Story permalink. Record any retained remote copies explicitly.
4. **Release decision.** The release maintainer reviews local results and all candidate evidence, including privacy failures, retry behavior and discrepancies on either peer. Keep federation out of the hosted pilot. Withhold compatibility claims and release approval until both peers pass and any failures are resolved and retested. Release approval leaves each operator's and maintainer's opt-in decisions intact.

## Out of Scope

- Federation traffic during the hosted pilot, automatic enrollment, historical backfill or a mandatory relay.
- Federated contribution proposals, suggested edits to another author's Story, expressions of interest and reaction counts. Favourites and boosts remain on remote services.
- Personal follows, personal feeds, standalone social posts, private messaging, unlisted discussions and distribution of attachments or local-only conversations.
- Cross-domain identity migration, guaranteed remote deletion and compatibility claims for untested applications.

## Further Notes

The product baseline is the [public workspace decision at Concord-context revision 449e8a101d98bd3684c43442f84c30d36978dd2a](https://github.com/razzeee/Concord-context/blob/449e8a101d98bd3684c43442f84c30d36978dd2a/context/product/decisions/public-workspaces.md#federation-after-the-pilot). The first release narrows that longer-term scope to conversations. The local decisions on identity and consent, Fedify and Story conversations, and retirement of withdrawn posts govern this release. Library selection is settled. Live qualification remains outstanding.
