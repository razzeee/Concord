# Hosted Concord with full self-hosted functionality

Status: ready-for-agent

## Problem Statement

A team that wants to write its first Story or review a design should not have to operate Concord, move its repositories or give every contributor a Git account. On a shared installation, that team needs to know who can read private material, whose machine will run code and what happens if access changes mid-task.

An operator already running Concord needs to upgrade without opening registration, granting new access, losing pending work or becoming dependent on the hosted service. The maintainers need to run a free pilot within a small budget and know when to stop admitting new work.

## Solution

Offer one edition of Concord. Start the hosted service with an invitation-only pilot on a single Linux host. Teams bring their Git and Penpot connections, execution resources and inference. People can browse, write, propose and review changes in a browser without operating a Runner. A workspace can belong to a person or a Concord organization. Maintainers decide which revisions to publish and which contributions to accept.

Ship each change through the existing self-hosted deployment as well as hosted staging. Keep the current installation working throughout. Open public signup only after the pilot produces the required evidence and an operator opts in.

## User Stories

### Installation and access

1. As an existing operator, I want to upgrade with my current configuration and volumes, so that accounts, permissions, integrations and in-flight work survive.
2. As a self-hosted operator, I want every capability with resources I control, so that losing access to the hosted service cannot lock me out.
3. As an operator, I want to keep registration closed while retaining administrator provisioning and configured OIDC, so that upgrades preserve my admission policy.
4. As an instance administrator, I want to choose closed, invitation-only or public registration, so that I can control growth independently of workspace visibility.
5. As an inviter, I want to revoke a single-use invitation bound to an email address, so that I can correct a mistake before someone joins.
6. As an invited person, I want to see exactly what I am joining, so that accepting one invitation grants no unrelated access.
7. As a new user, I want to verify my email and choose a supported sign-in method, so that I can participate without granting access to my repositories.
8. As an existing user, I want to link another sign-in method explicitly, so that an email match cannot merge my account with someone else's.
9. As an operator, I want to stop signups and invitations independently, so that I can interrupt abuse without interrupting existing users.

### Ownership and collaboration

10. As a person, I want to create and collaborate in a personal workspace, so that I do not have to create an organization first.
11. As a team, I want to create workspaces and invite people without seat or workspace quotas, so that project structure reflects our work.
12. As an organization Member, I want to read the organization's workspaces, so that I can find shared work within my repository permissions.
13. As an organization Admin, I want to manage memberships and shared resources, so that I can support teams without taking ownership.
14. As an organization Owner, I want to set review, visibility, provider and contributor policies, so that workspaces can tighten but never weaken them.
15. As an Outside collaborator, I want access to my assigned workspace alone, so that I can contribute without joining the whole organization.
16. As a workspace administrator, I want to see where a permission comes from, so that I can distinguish Inherited access from a Direct assignment.
17. As a resource owner, I want to see which workspaces and Schedules depend on a grant, so that I can revoke it and understand what needs repair.
18. As a collaborator, I want live updates with actor attribution and conflict resolution, so that simultaneous edits do not erase anyone's draft.
19. As an organization Owner, I want protection against removing the last human Owner, so that the organization remains recoverable.

### Starting and connecting a project

20. As a newcomer, I want to join an existing project, try disposable sample content or start without code, so that I can evaluate Concord before connecting Git.
21. As a Workspace owner, I want editable project details and multiple application repositories across hosts, so that each Story can target the correct repository.
22. As a maintainer, I want a new application repository to be completely blank, so that I control its first commit.
23. As a product author, I want a separate context repository or an embedded context directory, so that I can follow my team's publication model.
24. As a maintainer, I want optional starter guidance and removable skills in a new separate context repository, so that the team can adapt the workflow.
25. As a repository owner, I want to compare the credential's actual permissions with Concord's selection, so that I can judge what I am authorizing.
26. As a repository member, I want private indexed data to follow my current Git host access, so that a shared connection cannot disclose another team's code.
27. As an administrator, I want to preview optional membership synchronization, so that a provider group cannot silently grant ownership.
28. As a maintainer, I want discovery progress, partial results and safe retries, so that interrupted setup never overwrites existing work.
29. As an author, I want to review source-backed suggestions one at a time, so that inferred product knowledge cannot become authoritative without review.
30. As a project lead, I want to bring in Forge issues and historical evidence without duplicates, so that I can connect existing work to Stories.
31. As a maintainer, I want to recover from a rename, provider outage or disconnected repository, so that independent drafts and historical references survive.

### Public workspaces and contributions

32. As a maintainer, I want a private default and an anonymous preview, so that I can inspect exactly what a visitor will see before going public.
33. As a maintainer, I want to select a Public revision independently of repository visibility, so that I can publish progress without exposing implementation details.
34. As a visitor, I want readable, stable public links without sign-in, tracking cookies or JavaScript, so that I can follow a project from any browser.
35. As a visitor, I want to find projects by topic and recent public activity, so that I can discover relevant work.
36. As a maintainer, I want separate controls for search engines and Explore, so that making a page readable need not list it everywhere.
37. As a reviewer, I want to redact and publish selected evidence separately, so that a public Story does not expose a private conversation or design.
38. As a maintainer, I want Withdrawal to cover attachments, search and pending notifications, so that a direct link cannot bypass it.
39. As a participant, I want to follow a project, Feature or Story and express interest, so that I can stay informed without changing its priority.
40. As a maintainer, I want participation and moderation rules per contribution type, so that I can accept feedback at a manageable pace.
41. As a contributor without Git access, I want to suggest a document or design change from a Public revision, so that I can participate without learning forks.
42. As a designer, I want to compare an isolated proposal with the original, so that review cannot alter the live Penpot design.
43. As a contributor, I want to revise or withdraw my Contribution proposal, so that feedback and changes to the original do not discard my work.
44. As a reviewer, I want to accept a proposal separately from publication, so that the project keeps its publication policy and contributor credit.
45. As a developer, I want to inspect the branch, base revision, fork and destination before an external write, so that I control where my work goes.
46. As a contributor working elsewhere, I want to reference upstream public acceptance criteria, so that my workspace need not maintain a second copy.

### Execution and recovery

47. As a browser user, I want to see which actions require a Runner, so that I can keep working when none is available.
48. As a Runner owner, I want to pair several devices and grant selected people or workspaces access, so that membership alone never grants machine access.
49. As an organization Owner, I want an Organization runner to outlive its registrant's membership, so that shared work does not depend on one person.
50. As an operator, I want existing configured runners to appear as Instance runners, so that upgrades do not require pairing or discard grants and journals.
51. As an operator, I want to scope Runner pools and their allowances, so that compute limits cannot halt indexing or publication.
52. As a participant, I want to see ownership, capability, availability and potential costs before selecting a Runner, so that work stays on an appropriate machine.
53. As a Runner owner, I want limits, pause controls, signed releases and version pinning, so that I control resource use and when I upgrade.
54. As a developer, I want an isolated worktree from a local repository, so that a Workbench thread preserves my uncommitted changes.
55. As a model user, I want direct provider calls or local inference, so that my device credentials stay on my machine.
56. As a self-hosted operator, I want my team to work offline after provisioning, so that local Git, models and execution need no hosted connection.
57. As an approver, I want to inspect the command, captured revision and requested access, so that I can authorize only the intended work.
58. As a teammate, I want temporary, revocable access to an isolated preview, so that I can test an interaction without access to the host network.
59. As a Schedule owner, I want to see missed Runs and unavailable dependencies, so that unattended work never bypasses approval.
60. As a participant, I want synchronized history while the Runner is disconnected, so that I can distinguish completed work from an unknown outcome.
61. As a reviewer, I want separate review and recheck histories in AgentsView, so that retries cannot inflate token usage or cost.
62. As a participant, I want to resume a Structured question after a verified handover, so that the conversation continues without repeating a command.

### Workspace transfer and account lifecycle

63. As a Workspace owner, I want to offer a transfer while the team keeps working, so that a pending offer does not interrupt collaboration.
64. As a recipient, I want to review changes to access, policies and resources before acceptance, so that I understand who will see the workspace.
65. As a transfer participant on either side, I want to cancel before ownership changes, so that I can stop a handover without leaving two owners.
66. As a participant, I want to see why a transfer is waiting and who can resolve it, so that I know whether an offline machine matters.
67. As an administrator, I want to reconcile an interrupted transfer locally, so that recovery needs neither hosted coordination nor access to private content.
68. As a new Workspace owner, I want a list of paused Schedules and resources to reconnect, so that I can resume work under valid permissions.
69. As a participant, I want to report abuse privately, so that moderators can respond without exposing my report.
70. As a moderator, I want to restrict the affected person, workspace or organization, so that unrelated participants can continue working.
71. As a suspended user, I want my existing contributions to retain my usual name, so that suspension does not look like deletion.
72. As an account holder, I want to delete my account after resolving ownership duties, so that I can leave without orphaning an organization.
73. As a reader, I want public contributions from deleted accounts to remain in place under Ghost, so that discussions stay understandable.
74. As a visitor who encounters a missing page or server error, I want a memorable explanation and a safe way back, so that I can recover without repeating a write.

### Operating the service

75. As a Workspace owner, I want to see storage use and warnings without a hard cutoff, so that I can act before capacity becomes a problem.
76. As a participant, I want ordinary collaboration to take priority over heavy background work, so that another owner's workload does not crowd me out.
77. As an operator, I want application health and usage signals without private content, so that I can monitor Concord with my existing tools.
78. As an owner, I want time to restore a deleted workspace, so that a mistake does not permanently erase the team's work.
79. As an operator, I want to know what state to preserve and how to resume after a restore, so that I can recover pending work without repeating external actions.
80. As a hosted user, I want advance notice of a voluntary shutdown, so that I have time to secure my work and arrange continued access.

## Implementation Decisions

### Scope of implementation tickets

Before proposing a new subsystem, identify the Concord workflow that needs it now, explain why existing components or standard protocols cannot cover it and show how self-hosters can supply any required service independently. Put operator-only work in operational checks. Defer proposals without a current need.

- Keep administration focused on accounts, registration, organizations, workspaces, Runners and moderation. Concord enforces authorization, application rate limits and resource fairness and retains audit history.
- Concord generates transactional mail for operator-provided SMTP and shows configurable links to operator-published legal information. Use configured identity providers for enterprise authentication policy and workforce provisioning. Keep account linking and Concord access decisions local.
- Use Git host controls for repository administration, permissions, branch protection and advanced fork management. Concord checks those permissions and coordinates approved contributions and reviews.
- Keep execution history and usage accounting in Concord. Send sanitized events to AgentsView for specialized session analytics. Leave host diagnostics and historical resource graphs to the Runner owner's tools.

### Delivery and state ownership

- Start with regression coverage for the deployed workflows and architecture checks before substantial hosted changes. Deliver independently usable increments. Each ticket names existing behavior at risk, regression coverage, on-premises verification, migration needs, stop conditions and any recovery work.
- Use the same images and migrations everywhere. Retain React, Fastify, shared PostgreSQL, pg-boss, filesystem artifacts and Linux Compose. Keep public API schemas in shared contracts and regenerate the OpenAPI definition and web client together. Use relative API calls. Keep provider implementations behind the existing adapters.
- Git owns published canonical context and application source. PostgreSQL owns accounts, memberships, grants, transfer progress, drafts, jobs, audit events and thread metadata. Artifact storage holds retained snapshots, captures and large outputs. Preserve the journal that owns each resumable execution. A synchronized transcript alone cannot restore a pending tool call.
- Add compatible structures first, backfill and verify before switching behavior, then remove obsolete structures in a later release. Preserve existing identities, access, instance administration, configured integrations, optional profiles and pending work. Require no organization creation, cloud credentials, new mandatory settings or pairing. Drain affected services when versions cannot safely coexist.
- Separate activation from deployment where necessary. Test the previous release first. Keep its images for ordinary reversions. Check schema compatibility and back up before risking persistent data. Document and verify recovery for destructive or irreversible steps, including writes since the backup. Reconcile uncertain external actions before reopening execution.

### Admission, policy and shared work

- Default to closed on fresh installs and upgrades. Missing, invalid or unreadable policy fails closed. Deployment configuration can enforce a mode. Otherwise instance administrators select it. Hide signup when closed or unknown. Check the server policy before starting and completing registration, including stale pages, pending verification and identity callbacks. Preserve administrator bootstrap, account creation, existing sign-in and explicit OIDC provisioning with domain restrictions.
- Allow passwords, GitHub, GitLab and configured OIDC. Public signup needs verified email from a trusted provider or direct verification. Require authenticated, explicit linking. Issue protected, revocable, email-bound invitations that expire after seven days or first use. Initially only instance administrators invite unregistered people. Allow explicit delegation later. Existing workspace invitations remain available to registered people. Create no sample resources, privileged roles or implicit memberships.
- Each workspace has one person or Concord organization as owner. Preserve personal workspace functionality. Allow unlimited organizations, workspaces and seats by default. Self-hosters may restrict creation. Combine direct roles and inherited rights within server-enforced core, product, design and delivery capabilities. Apply the strictest applicable policy. Reading grants neither write nor execution rights.
- Members read all organization workspaces subject to repository permissions and personal privacy. Admins also manage resources and membership. Owners control transfers and organization deletion. Administrative authority adds no content rights. Audit self-grants. On departure revoke inherited rights and direct assignments unless explicitly retained as an Outside collaborator. Revoke active sessions' affected access, tokens, streams and Runner grants immediately. Recheck before delivering results.
- Keep at least one active human Owner and recommend two. If all Owners become unavailable, require verified identity, an audited reason and notification for instance administrator recovery. Inactivity never transfers ownership. Resolve personal workspaces and last-owner responsibilities before account deletion. Transfer or explicitly delete all workspaces before deleting an organization.
- Scope private records, jobs, caches, artifacts, indexes and AI results to the workspace even for identical source revisions. Share only explicitly trusted immutable public resources. Record the actor or Schedule for each job and check authority at execution and delivery. Keep collaborators up to date without losing focus, unsaved edits or scroll position. Detect conflicting edits and offer reconciliation.

### Connections and product knowledge

- Support GitHub Apps, GitLab, Forgejo and generic Git according to verified host capabilities. Preserve existing provisioning. Start read-only, allow anonymous public reads where supported and request additional permissions for the chosen operation. Prefer installation or service credentials for shared operations. Personal credentials remain individually revocable.
- Require both Concord permission and current individual provider authorization for private repository content, including cached indexes and derived results. Withhold protected data when access cannot be verified. Stop dependent work on revocation. Keep independent drafts, attribution and permitted published material available. Never expose private details through unavailable references.
- Keep provider organizations separate from Concord organizations. Preview optional membership synchronization. Grant Member at most, remove synchronized rights on departure and preserve independent grants subject to policy. Reconcile periodically when webhooks are unavailable.
- Confirm destination owner, name and visibility before creating a repository. Default to private. Create application repositories without an initial commit, README, license or scaffolding. Initialize separate context only on request, with editable guidance and optional skills. For embedded context enforce document paths server-side. Block authoring changes to code, instructions and executable configuration. Durable canonical context requires Git.
- Discover existing context, documentation, planning records, reviews, instructions, design guidance, skills and lockfiles in the background. Show provenance, conflicts, progress and retries. Promote skills only on request. Optional analysis proposes Features, Stories, Requirements, decisions, personas and journeys with citations and explicit inferences. Support individual edits, exclusions, regeneration and review before publication.
- Import issues from GitHub, GitLab, Forgejo and Jira by stable source identity. Preserve relationships, status and attribution. Offer closed issues and merged requests separately and archive completed work by default. Resume setup at verified steps. Check for existing repositories before retrying creation. Follow renames only with unchanged identity and authorization. Preview and confirm remapping for replacements.

### Publication and participation

- Private workspaces expose nothing anonymously. Public workspace visibility is independent of Git. Show published product artifacts from public context by default with individual exclusions. Require explicit selection from private context. Never publish drafts. Public application repositories can expose indexed code and public delivery activity. Hide private repository identity, paths, symbols and activity. Allow separate publication of delivery status.
- Show the exact anonymous view before exposure. Block detected secrets and flag personal information and private references. Publish reviewed design snapshots, tests, Browser checks, screenshots, shared conversations, findings, plans and impact reviews separately. Redact transcripts first. Show display names and avatars without email, private activity, permissions or audit events. Label generated findings separately from accepted decisions.
- Serve only Public revisions and comparisons between them. Omit hidden relationships, including counts. Check attachment and parent access on each request. Apply the same rules to direct links, search, snippets, caches, feeds and the rate-limited public read API. Withdrawal immediately removes access and queued notifications. Require confirmation to restore publication. Explain that copies in public Git or elsewhere remain outside Concord's control.
- Provide stable public identities and URLs independent of ownership, metadata and sitemaps. Support project discovery by name, description, topic and recent public activity. Respect independent indexing and directory opt-outs. Preserve publication and Withdrawal history for future federation without enabling it.
- Allow following and notification preferences. Configure comments, suggested edits, proposed Stories and interest independently. Support disabled participation, first-post review, review of every external contribution or immediate posting. Permit hiding, locking, blocking and private reports. Posting never bypasses publication review.
- Start **Suggest a change** from a Public revision. Let a registered nonmember edit, preview and submit without a Git account. Track Draft, Submitted, Changes requested, Accepted, Declined and Withdrawn. Record publication separately. Preserve the submitted version and base, compare intervening changes and distinguish contributor, reviewer and publisher. Use an isolated copy or proposed Penpot snapshot where supported. Show visual differences and rationale without modifying the original.
- Keep technical details optional. Confirm branch, base, destination and external writes. Reuse an authorized fork or obtain consent to create one. Show divergence before synchronization, preserve local changes and apply review fixes to the same branch. Respect branch protection. Default application changes to pull requests and allow direct context publication only by policy. Attribute the person or identify the bot and record the actor. Never inherit upstream secrets or privileged execution for external forks.

### Runners and Workbench

- The current deployment shares a configured command endpoint. Workbench and worker processes still host agent work. Move agent execution, file operations and direct model calls onto authorized Runners incrementally. Preserve bundled operation, existing journals and command approvals throughout. Do not treat endpoint discovery as proof that a thread can move.
- Use one execution protocol for Personal, Organization and Instance runners. Preserve configured endpoints without re-registration. Support installation-wide or scoped grants, capability-based pools and explicit machine preferences. Check access, trust, architecture, resources and capacity before dispatch. Never silently downgrade trust. Show connectivity, capabilities, versions, grants, limits, usage, active work and recent failures. Support CPU, memory, disk, concurrency, hours and pause controls. Publish signed releases for manual upgrades with compatibility checks and version pinning.
- Start with signed Linux desktop and headless clients. Pair new devices by short-lived browser confirmation and device-bound credentials. Use authenticated outbound connections, prefer WebSockets with HTTPS fallback and reject superseded connections. Recheck grants on reconnect. Keep local credentials in operating-system storage where available. Support personal keys, provider-permitted subscription authentication and local models without proxying inference through Concord.
- Use isolated worktrees, reviewed captures and fresh pinned x86-64 Linux QEMU/KVM guests. Disable unqualified command, editing, preview and sensitive grant capabilities. Never execute on the host as fallback. Retain eligible inference and collaboration. Restrict networking by default. Require scoped grants and sealed one-use secrets. Review environment declarations before use. Reject host hooks, arbitrary mounts and privilege overrides.
- Enforce read-only, per-command, matching thread grants and administrator-approved policies without overriding denial. Schedules use existing grants. Preserve scoped ACP access through the Workbench API, never direct journal access or client-side execution. Keep Pi Durable review and Recheck runs separate. Relay isolated guest-browser frames and approved inputs with expiring participant grants. Revoke before sending another frame.
- Concord retains authorized source indexes, sanitized history, diffs, outputs and status. Runners retain working copies, dependencies and journals. Buffer sanitized events with stable IDs until durable acknowledgement. Deduplicate delivery. Record provider attempts before dispatch and replace cumulative counts only with newer revisions. Preserve unknown totals. Include model, provider, input, output, cache usage, reported cost, timing and actor, workspace and Runner attribution. Build optional AgentsView indexes from accepted events without adding checkpoints to totals.
- On loss of connectivity, show last synchronized state and block uncertain execution. Reconcile operation IDs, Pi Durable state, both command journals and receipts before continuing. To move a thread, verify the old executor stopped and transfer only authorized worktree state, journals and pending questions. Invalidate approvals and reauthorize resources. Never copy another workspace's records from shared runner storage.

### Workspace transfer

- Persist progress in PostgreSQL. Offers expire after seven days and leave the workspace usable. Show changes to membership, previous owner access, visibility, policies and resources. Keep visibility unchanged. Resolve incompatible policies and obtain renewed confirmation for material changes at acceptance or finalization.
- On acceptance pause Schedules, new agent work and external writes. Allow authorized reads, prevent conflicting changes at finalization and continue enforcing security revocations. Either party can cancel before ownership changes. Reconcile in-flight work before resuming. Commit ownership, membership and applicable policies atomically. Reversal requires a new transfer.
- Resume safe steps after interruption. An idle offline Runner does not block transfer. A timeout never proves execution stopped. For lost machines independently establish that execution cannot continue, revoke credentials, reconcile external effects and require acknowledgement of possible unsynchronized loss. Audited local recovery cannot bypass consent. Without the necessary journal, retain readable history and offer a new thread instead of fabricating a continuation.
- Keep identifiers, URLs, drafts, shared history, pending questions and attribution. Keep personal conversations private. Remove previous inherited access and preserve permitted direct roles. Retain Git and Penpot references without transferring external ownership. Verify repository and design access. Require fresh grants for credentials and Runners. Invalidate approvals, retain Schedule history and require authorized resumption without replaying missed Runs. Show blockers, missing resources and repair actions. Audit all transitions.

### Operations and moderation

- The maintainers fund the pilot. Use EUR 50 per month as an internal planning target excluding user resources. Show per-workspace artifact usage excluding Git. Warn near and above 1 GB without disabling uploads. Review excess manually. Neither threshold is a hard cutoff. Keep ordinary operations independent of optional compute allowances.
- Schedule fairly by owner. Prioritize interactive work, publication and recovery. Slow expensive jobs first. Preserve drafts and show dependency failures without bypassing authorization.
- Expose application health, latency, error, queue and usage signals without recording content or secrets. Product analytics are optional. Self-hosted telemetry defaults off. Keep routine hosted administration separate from content access. Require explicit, audited, time-limited exceptions and disclose infrastructure operators' control of storage.
- Rate-limit signup, authentication, verification, invitations and expensive operations. Avoid account enumeration. Restrict reports to authorized moderators. Record actor, reason, time and effect. Automate only temporary restrictions. Suspend at the narrowest applicable scope. Revoke suspended users' sessions and block activity without deleting data or changing display names. Only account deletion substitutes Ghost. Keep public links and discussions intact without the former profile, name, avatar or handle. Never expose private or withdrawn material.
- Retain authored work, conversations and evidence indefinitely until explicit deletion. Reclaim only reproducible caches, rebuildable indexes and temporary environments. Preserve recovery journals. Revoke ordinary access and stop execution on workspace deletion. Show the deletion date and allow owner recovery for 30 days. Apply deletion records before reopening a restored installation. Give at least 90 days' notice before voluntary shutdown and preserve access and existing exit options.
- Document which databases, volumes, keys and journals must agree at the recovery point, including separately operated Git, Penpot and Runner state. Preserve the existing procedure for stopping writes. After restoration, reconcile pending jobs and both command journals before resuming execution. Never retry an uncertain external action as a new operation.
- Give missing pages and server failures distinct illustrated scenes. A goose steals the zero from 404 and reappears tangled in server cables on 500. Keep plain explanations, complete codes and safe navigation usable without an API response. Never disclose a private resource, expose internal errors or retry a write. Preserve API error behavior.

## Testing Decisions

Assert what an actor can observe or change, including the absence of forbidden effects. Exercise the same operation as an authorized participant, an unrelated user and a participant whose grant disappears mid-operation. Check persisted outcomes after restart. A hidden button, successful response or passing simulation alone cannot establish isolation.

### Local evidence

- **Architecture.** Extend Oxlint's direct import checks and use Vitest with TypeScript resolution for indirect paths. Cover aliases, re-exports, dynamic imports and type references. Protect browser/server, policy/infrastructure, package/application, provider and Runner boundaries. Allow legitimate role types, registry wiring and local journals. Start with current paths and block regressions. Add hosted-specific rules only when actual entry points exist.
- **API and worker.** Prefer Fastify requests and real jobs against disposable PostgreSQL, following existing scoped ACP, workspace import and approval coverage. Verify permission matrices, invitation replay, callback shutdown, cross-workspace IDs, concurrent publication, stale writes, withdrawal, cached reads and transfer interruption. Assert no unintended account, email, membership, job, provider write or duplicate command. Exercise configured capability restrictions directly.
- **Browser.** Extend existing Playwright workspace, Story review, Schedule, Workbench question and live activity flows on desktop and narrow screens. Use independent sessions. Check direct URLs, menus, shortcuts, reverse actions, keyboard focus, light and dark themes and reduced motion. Verify anonymous pages without JavaScript. Check suspension versus deletion and both illustrated error states.
- **Runner and providers.** Extend existing command replay, mirror isolation and forge adapter fixtures. Inject delayed replies, disconnection, duplicate events, reordered usage revisions, revoked credentials, stale previews and lost journals. Verify one external effect, distinct unknown usage and no replay after ownership changes. Simulate dependency failures without claiming live compatibility.
- **Deployment.** Use disposable Compose fixtures with an administrator, member, draft, private repository, pending question, Schedule and configured Runner. Establish previous-release behavior, then test upgrade and fresh setup with Concord-operated endpoints unreachable. Exercise hosted configuration separately. Compare the same workflow and denied requests, including when a hosted pool is exhausted.

## Qualification and approval

Record the candidate revision, image digests, environment, applicable profiles, baseline, observations, redacted evidence and responsible operator for each check. Missing access, fixtures, hardware, approval or results block the affected promotion. The following are requirements, not completed checks. Simulations and historical results cannot substitute for candidate evidence.

### Operator responsibilities

Operators use their own tools for database and volume backups, encryption, off-site storage, retention, monitoring, restoration and verification. Use existing infrastructure for TLS termination, reverse proxies and server monitoring where practical. Self-hosters choose their own policies. Record the following hosted requirements as operational checks rather than application features.

Operators provision infrastructure, update hosts, maintain databases, protect against network attacks and configure storage alerts. Concord emits structured logs without secrets or private content. Operators manage log aggregation and retention, financial reporting and any public status page.

- The hosted operator targets at most 24 hours of disaster data loss and 24 hours to restore on a best-effort basis. Back up daily, keep two independent off-host copies and protect recovery keys separately. Retain seven daily and four weekly backups plus the last verified pre-upgrade backup. Document maximum retention. Test restores monthly and before significant storage changes or migrations.
- Monitor host and database health, capacity and cost. Validate provisional disk thresholds against measured headroom. At 70% investigate growth and reclaim reproducible caches, at 80% slow storage-intensive jobs, at 90% pause registration and large imports, and at 95% restrict nonessential writes. Pause enrollment earlier if reliability requires it. Restore capacity before reopening.

### Live checks

1. **Release compatibility.** The release operator needs isolated Linux Compose environments, previous and candidate images, representative volumes, keys and hosted staging access. Verify image identities, capacity and prior-release health first. Run the same candidate on fresh and upgraded on-premises installations and hosted staging. Record sign-in, registration defaults and opt-in, permission comparisons, repository synchronization, publication, job completion, a question answered once and existing runner operation. Exercise supported intermediate combinations and any required recovery.
2. **Identity and external services.** Integration maintainers need disposable accounts, verified mail delivery, configured identity callbacks, test organizations, protected repositories, forks and controlled webhook endpoints. Confirm access with a test delivery and capability reads for each supported provider. Record callback cancellation, revocation, actual scope, blank repository creation, conflict handling and single external writes. Verify configured Jira issue import separately. For Penpot use the disposable 2.19.5 environment, confirm webhook activation and record snapshot integrity, failed-write recovery and isolation from the original design.
3. **Execution.** The runner operator needs non-root x86-64 Linux KVM access, trusted image digests, adequate disk, disposable PostgreSQL, two isolated workspaces, supported proxy paths and permitted model endpoints. Confirm hardware access, image identity, storage reservations and device pairing. Run pinned isolation and full Compose acceptance. Record denial without prerequisites, tenant separation, cleanup, secret redaction, preview revocation, disconnect recovery, handover and usage reconciliation. Check local inference with hosted services blocked. Before distribution, verify the release signature and record a manual upgrade, rejection of an incompatible version and preservation of a pinned version.
4. **Existing production.** The installation owner needs a protected disposable copy and authorized deployment access. Verify the baseline, backup availability and candidate identity. Rehearse on the copy first. After authorized deployment compare real accounts, workspace access, connections, existing Runners, pending work and core workflows. Preserve evidence without copying private data into the tracker.
5. **Before external invitations.** The backup operator needs an independent restore host, matched images, backup bundles and separately held keys. Verify checksums and access before restoring with external writers disabled. Record elapsed time, recovery point, accounts, drafts, workspaces, attachments, conversations, pending work, deletion records and journal reconciliation. Verify uncertain actions cannot restart automatically.
6. **Before public signup.** On intended hosting infrastructure, operators need approved test traffic, service metrics, invitation-only participants and control of admission. Verify telemetry excludes content, emergency controls work and the test can stop safely. Record real onboarding and collaboration feedback, load, queue delay, disk headroom, latency, failure rates, recovery and estimated costs. Exercise pending requests while closing registration and invitations independently.

### Human decisions

- The release maintainer reviews candidate checks and compatibility evidence before promotion. Publishing an image does not qualify it. Stop for failed or skipped required checks, lost access, unexpected permissions, exposure, data loss or corruption, duplicate effects, hosted lockout, broken integrations, failed health checks, substantial slowdown or sustained job failures. Verify recovery before continuing.
- The hosted operator reviews the restore and production upgrade evidence before inviting external users. Begin with administrator invitations. Keep enrollment limited while evidence is incomplete.
- An independent security reviewer assesses authentication, authorization, tenant isolation, repository permissions, credential handling, Runner communication, abuse controls and public exposure. The release maintainer requires documented resolution and retesting of critical and high-severity findings before public signup.
- The hosted operator reviews pilot outcomes, load and cost evidence, isolation tests, monitoring, restoration, moderation and stop controls. Publish privacy and acceptable-use policies, terms, an abuse contact and an imprint where applicable. Only an explicit operator decision opens signup. No deadline or automatic transition applies. Self-hosters need no external approval, certificate or hosted account.
- Before relicensing or making source public, maintainers must verify rights, contributor terms, dependencies, assets, images, downloads, sensitive history and corresponding source availability. This spec grants no permission to publish or relicense.

## Out of Scope

- Automatic Runner updates during the pilot. Evaluate existing distribution mechanisms before considering a dedicated updater.
- In-app backup management, scheduling, storage configuration, retention controls, disaster recovery orchestration and infrastructure monitoring. Existing recovery tooling and application compatibility checks remain in scope.
- Workspace export, import and cross-installation moves. Repository onboarding, issue import and same-installation Workspace transfer remain in scope.
- Federation delivery, remote participation and anonymous MCP access during the pilot. Preserve compatible identities and publication boundaries. Existing installations stay disconnected.
- Managed user compute, subsidized inference, public Git or Penpot hosting, donations, sponsorships, billing, advertising, data sales and commercial plans. No product entitlement checks. Never train on private content without explicit consent.
- Private execution mode, encrypted private multiplayer, unqualified native command execution on other platforms and general Dev Container support.
- Teams, extra workspace visibility tiers, new storage backends, mandatory cloud providers, speculative infrastructure, database row-level security without a demonstrated need and a dedicated architecture testing dependency.
- Applying a license, opening the repository, deploying to production or enabling public registration as part of specification work.

## Further Notes

The [Wayfinder map](../hosted-concord/map.md) records 18 resolved questions and one scope deferral. It links the nine research reports. Use the [reviewed Concord-context revision](https://github.com/razzeee/Concord-context/tree/449e8a101d98bd3684c43442f84c30d36978dd2a) for product decisions, rollout requirements, the private upgrade Story and the error-page Story. Keep product intent, application candidate and deployed revision distinct.

The licensing target is AGPL-3.0-or-later for one edition, with independently licensed Apache-2.0 integration materials where appropriate. Contributors retain copyright under the project license with a Developer Certificate of Origin. Permit commercial forks, address branding separately and preserve users' rights in their content. Future funding remains undecided.

Keep delivery tickets separate from the decision record. Distinguish locally demonstrable work from live qualification and human approval. A ready specification does not certify production readiness.
