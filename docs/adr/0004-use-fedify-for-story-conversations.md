# Use Fedify for Story conversations after the hosted pilot

Concord will use Fedify for direct ActivityPub delivery and WebFinger discovery. Its Fastify integration and PostgreSQL support fit Concord's existing services and let self-hosted installations communicate without a central relay. This choice supersedes the [research recommendation to defer library selection](../research/2026-12-13-hosted-federation.md). Pilot installations stay disconnected.

## What followers receive

People can look up a workspace by handle or URL from their own installation. Concord accepts unblocked follows immediately. A personal list of followed workspaces shows newly shared Stories. Following sends no backlog and adds nothing to the follower's canonical context.

The [Workspace identity](0003-separate-workspace-and-personal-identities.md) shares the approved title, summary and link to a specific Public revision. A newer Public revision leaves the post unchanged until a maintainer approves an update. The update keeps the same post and conversation.

## Who can reply

Remote participants can reply from their home installation without a second account. A reply must be explicitly public and address the shared Story or a visible federated reply. Replies to local comments stay local. Concord sends replies to conversation participants and people addressed in the thread. Workspace followers do not receive every comment.

Maintainers enable remote replies separately. The default on enablement is first-post review for each remote author in that workspace. Maintainers can require review of every reply or allow immediate posting. Discussion locks and workspace or instance blocks take precedence.

In either review mode, Concord hides an edited remote reply until a moderator approves the change. Concord honors verified author deletions immediately. Visible replies to a removed parent remain visible without quotes or links to the parent. Moderation controls what Concord displays and forwards. The author's server may already have published the reply.

The first release limits mentions to Story conversations. Favourites and boosts stay on remote servers. Personal feeds, personal follows, standalone posts, expressions of interest and contribution proposals across installations are outside this release.

## Release checks

Use a live Mastodon server and a second self-hosted Concord installation. On each, resolve a workspace, follow it, receive one Story, reply through moderation and receive a Concord reply in the same thread. Verify edits, blocks, duplicate delivery and [Withdrawal during a delivery outage](0005-retire-withdrawn-federated-posts.md). These checks remain outstanding.
