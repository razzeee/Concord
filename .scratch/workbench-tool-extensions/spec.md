# Give Workbench agents approved tools across providers

Status: ready-for-agent

## Problem Statement

I can ask an agent to investigate a Story, change code and open a pull request. When it needs current documentation or data from a service my team uses, I have to look it up and paste it into the Workbench thread. A teammate using a different client cannot tell which tools the agent can use or what information leaves the workspace.

I also have to carry results between threads, answer routine questions from delegated work and keep checking the forge after CI passes. A change to the pull request can make an earlier answer obsolete. I need to know what the agent checked, which revision it checked and what still needs my decision.

## Solution

Let a workspace administrator connect approved external tools once. Let participants inspect and narrow the tools available to a Workbench thread. Give agents a way to search public documentation, cite sources and return results in a form another thread can check. Apply the same rules when a participant uses the web app, connects through ACP or starts a Schedule.

For example, an engineer asks whether a library upgrade affects a Story. The agent checks the authoritative revision, looks up the release notes and delegates a compatibility check. The child returns affected files and evidence. The engineer previews what to bring back, then asks the agent to follow the resulting pull request. If the head changes, the agent identifies which findings need a Recheck. A new review can wake the thread after CI passes. The reviewer still decides whether to merge.

## User Stories

### Choose and control tools

1. As a workspace administrator, I want to test a connection to an external Model Context Protocol server before enabling it, so that I can inspect the tools it offers without sharing them with agents.
2. As a workspace administrator, I want to approve named operations and their input schemas, so that a server update cannot silently expand access.
3. As a workspace administrator, I want to restrict a connection to selected repositories and agent profiles, so that another team cannot use our service account.
4. As a profile owner, I want to choose a subset of approved tools and skills, so that my reviewer can use different sources than my implementation agent.
5. As a participant, I want to see the effective tools, their source and any restrictions before sending a message, so that I understand what the agent can do.
6. As a participant, I want to disable a tool for one Workbench thread and restore the inherited setting later, so that a temporary restriction does not change my other work.
7. As a participant, I want to see a teammate's changes to the thread's tools, so that my next message uses the settings I expect.
8. As an administrator, I want to rotate a credential or disable a connection during a Run, so that an existing session cannot keep using an old grant.
9. As an auditor, I want to trace an external call to the initiating user, thread and operation without reading credentials or private payloads, so that I can investigate unexpected activity.
10. As an ACP user, I want to see the same allowed operations and failures as a web participant with the same permissions, so that changing clients cannot grant more access.

### Research and verify a change

11. As an engineer, I want to search public documentation by query and domain, so that I can find the release notes for the version in use.
12. As an engineer, I want to fetch a specific public page without a search account, so that I can verify a linked claim directly.
13. As a reviewer, I want each citation to include the final URL, retrieval time and supporting excerpt, so that I can distinguish a source the agent read from a search result.
14. As a participant, I want to know when a page was truncated, unavailable or blocked, so that I can judge what remains unverified.
15. As a Story owner, I want external evidence distinguished from the authoritative revision, so that a vendor recommendation cannot change an approved Requirement.
16. As an engineer, I want revision-specific definitions, references and diagnostics when a code intelligence service is available, so that I can check the effect of a change without guessing from text matches.

### Coordinate work

17. As a delegating engineer, I want to specify the fields a child must return, so that I can compare results from several Workbench threads.
18. As a participant, I want a rejected result to identify the invalid fields, so that the child can correct its answer without repeating the investigation.
19. As a participant, I want to see which tasks are running, waiting for input, blocked or complete, so that I can find the part of a request that needs attention.
20. As a delegating engineer, I want a parent agent to answer an eligible child question from evidence I supplied, so that I do not have to repeat a routine instruction.
21. As a reviewer, I want decisions reserved for people to remain pending until an eligible person answers, so that an agent cannot authorize itself.
22. As a participant, I want to preview selected findings from a related thread and bring them back with their sources, so that I can use the result without importing its entire conversation or changing files.
23. As an engineer, I want to follow a long-running approved command after I close the tab, so that I can cancel it or inspect its outcome without launching it again.
24. As a returning participant, I want to see who answered a question or cancelled a task while I was away, so that I can resume from the recorded outcome.

### React to external events

25. As a Schedule owner, I want a verified event from an approved service to start a Run, so that the agent can respond when work arrives.
26. As a Schedule owner, I want to preview which event fields reach the agent, so that I can exclude private fields and keep the instructions under my control.
27. As an operator, I want duplicate deliveries to identify the same Run, so that a sender retry cannot start another agent.
28. As a Schedule owner, I want to pause the trigger, rotate its signing key and inspect rejected deliveries, so that I can recover from a configuration mistake.
29. As an integration owner, I want to subscribe to permitted thread and Run milestones and resume after a disconnect, so that my service can follow progress without accessing conversation history.

### Follow delivery

30. As an engineer, I want to link an ordered set of pull requests to a Workbench thread, so that reviewers can follow dependent changes in order.
31. As a reviewer, I want a review guide tied to the current head of each pull request, so that I can inspect risky changes first and recognize an outdated guide.
32. As an engineer, I want to choose whether a watch ends after checks finish or follows the pull request until closure, so that a late review does not go unnoticed.
33. As an engineer, I want to see new comments, conflicts, review decisions and head changes once each, so that I can respond without sorting through duplicate messages.
34. As a maintainer, I want to preview changes to labels, reviewers, draft status and open state, so that I can confirm the exact forge operation.
35. As a reviewer, I want to preview a reply, line review or resolution against the current head, so that the agent posts only what I authorized.
36. As a reviewer, I want a clear distinction between an internal PR code-review finding and a published forge review, so that recording a finding cannot imply approval.
37. As a participant, I want a direct forge link and a reason when the provider cannot perform an operation, so that I can finish the work manually.

## Implementation Decisions

### Delivery order and ownership

- Ship the tool policy, one remote connection and web research first. The first usable outcome is a cited answer in a Workbench thread, followed by a denied call after an administrator revokes the connection. Verify that outcome before adding more integrations.
- Next deliver delegated results, questions and command progress. Add event-triggered Schedules and subscriptions after the permission and recovery checks pass. Deliver forge follow-up independently through the existing forge adapters. An unavailable optional service must not prevent ordinary Workbench use.
- Extend the existing Workbench tool registry and dispatcher. Give each operation one stable identity, input contract, source, permission requirement and retry policy. Use the same authorization for discovery, direct calls, `tool_search` and `codemode`. Keep provider-specific translation in adapters. Report unsupported operations explicitly.
- Keep Pi Durable embedded per Workbench thread. Retain the scoped ACP bridge and the Pi Durable reviewer under ADR-0001 and ADR-0002. Consuming external MCP tools does not publish them through Concord's external MCP server. An external connection cannot approve commands or use a participant's ACP token.
- Keep workspace configuration, versions, delivery identities, audit metadata and task projections in PostgreSQL. Keep conversation history, parked calls and answers in the execution journal. Store large evidence in protected artifact storage. Git retains published context and application source. Never reconstruct a pending call from its database projection alone.

### Connections and access

- Add workspace settings for remote MCP connections over HTTPS. Show the endpoint origin, status, last check, approved operations and affected profiles. Start disabled. A connection test discovers metadata without invoking business operations. Require explicit selection before enabling tools. Distinguish unreachable, unauthenticated, changed and disabled connections.
- Namespace external tools by stable connection identity. Reject collisions with built-in names. Pin the reviewed operation description and input and output contracts. A new or changed operation requires fresh review. Disable removed operations immediately. Treat remote descriptions, annotations and results as untrusted data.
- Initially admit only reviewed read operations on services with read-only credentials or public access. A server's read-only hint alone is insufficient. Use dedicated Concord actions for writes. Keep credentials in the server's secret store and expose only a reference and rotation status. Never forward workspace cookies, user tokens or command secrets.
- Compute access as the intersection of current workspace membership, role, capability, archive status, token scope, repository binding, profile ownership, connection grants and thread restrictions. A profile or thread can narrow inherited access but cannot expand it. Apply restrictions to skills as well as tools. Keep existing built-in defaults for upgraded workspaces. Start external access disabled.
- Check the initiating actor at discovery, dispatch and result delivery. A child or Run cannot inherit broader access than its initiating authority. Suppress results after revocation and cancel outstanding requests where possible. Do not claim that cancellation retracts data already sent. Show authorized users which restriction applies without disclosing inaccessible resources.
- Use versioned updates and reject stale edits. Publish changes through the existing event stream. Record the actor, workspace, thread or Run, connection version, operation, timing and outcome. Exclude credentials, request bodies, raw results and private URLs from audit events and logs.

### Research and code intelligence

- Provide separate web search and fetch operations. Search uses an administrator-selected provider. Fetch accepts a public HTTPS URL independently. Send only the explicit query or URL. Never attach conversation history, source files or credentials automatically. Show the destination and outbound fields before the first use of a connection in a thread. Require a participant to authorize that disclosure or a Schedule owner to approve a fixed template.
- Enforce administrator destination rules at the outbound connection boundary. Validate resolved addresses and each redirect. Reject private, loopback, link-local and metadata destinations, embedded credentials and non-HTTPS redirects. Bind credentials to the approved origin. Apply finite time, redirect, response size and request limits. Do not execute scripts or download arbitrary binaries.
- Return bounded text, source title, final public URL, retrieval time, truncation status and source identity. Mark search snippets separately from fetched excerpts. Report rate limits and access failures without inventing evidence. Keep external text separate from instructions. Propose product changes through a Context draft.
- Expose definition, reference and diagnostic queries through an approved read-only adapter when it can identify the repository and revision. Report a stale index instead of substituting a result for another revision. Use existing code search as an explicitly labelled fallback. Never start a language server on the application host.

### Delegation and recovery

- Allow a caller to request a bounded JSON result with a fixed schema when starting a child or Run. Reject unsupported schema features and remote references before launch. Validate submissions against the original schema. Return field errors without completing the task. Accept one final result per invocation and make repeated identical submissions idempotent. Keep ordinary text results available when no schema was requested.
- Display a shared task list derived from existing child, command, watch and Run identities. Include owner, current state, last update and link to evidence. Keep cancellation of a watch distinct from cancellation of its target. A parent must report unresolved work before it can claim completion.
- Keep Structured questions human-only by default. Allow an initiating participant to delegate a bounded factual clarification to the parent for a specific child. Record the parent agent, initiating participant and cited source separately. If evidence is insufficient, leave the question open. Never delegate private input, permissions, acceptance, publication or merge decisions. Accept only the first authorized answer and show it to concurrent responders.
- Preview selected messages and findings from related threads in the same workspace. Recheck access for the target audience, source revisions and selection digest on import. Append an attributed summary with protected source links. Exclude private inputs, command grants, parked calls and inaccessible attachments. Do not splice journals or apply worktree changes. A retry must not append a second copy.
- Follow approved commands by their existing operation identity and both runner journals. Use fresh pinned QEMU/KVM guests. Surface unavailable prerequisites and uncertain outcomes. Never relaunch an uncertain operation. Restore waits with their execution journal and report missing journals as recovery blockers.

### Schedules and external subscribers

- Add a webhook trigger alongside recurring and one-off Schedules. Bind one signing key to one workspace and Schedule. Require a signed timestamp, delivery ID and body. Reject invalid, expired or oversized requests before enqueueing work. Rotate and revoke keys without displaying old values. Do not reuse Penpot callbacks or their bearer URLs.
- Store one receipt per Schedule and delivery ID with a payload digest. A matching retry returns the prior outcome. Reject conflicting reuse. Reserve the Run and enqueue through the existing durable job mechanism. Apply pause, overlap, owner access and capability checks at receipt and execution. Record skipped deliveries without silently replaying them after resume.
- Treat selected event fields as bounded data. The Schedule fixes the prompt, profile, repository and tool restrictions. A sender cannot override them. Show a redacted sample and the resulting input before enabling the trigger.
- Offer scoped external subscribers a resumable read-only milestone feed for authorized Workbench threads and Runs. Include event ID, resource identity, state and time. Exclude prompts, answers, tool payloads and private links. Support cursor replay, duplicate suppression and explicit expiry with resynchronization. Recheck access on connection and each delivery. Keep subscriptions separate from inbound Schedule triggers.

### Pull requests

- Extend the forge capability registry for ordered links, metadata updates, review replies, resolution, reopening and review submission. Keep thread links distinct from forge mutations. Generate a review guide on request, keyed by repository, base and head. Mark it stale on revision change. Do not resolve findings or perform a Recheck as a side effect.
- Extend existing watches with an explicit end condition. Preserve the current default for existing watches. For lifecycle watches, deduplicate provider events, reconcile missed changes after restart and retain the watch after each notification until merge, closure, cancellation, expiry or access loss. Report the terminal reason. Never treat passing checks as merge authorization.
- Require a separate authorized confirmation for each external write. Bind the preview to the actor, repository, pull request, current head, relevant metadata or comment version and exact action. Reject stale confirmation. Reconcile a lost response before another attempt. If the forge cannot support the required check, offer a manual link. Keep merge decisions in Delivery.

## Testing Decisions

- Use the existing database-backed Workbench API integration tests as the primary boundary. Drive real workspace settings, thread requests, tool discovery, execution and shared events with deterministic agent responses and controlled external services. Assert what users can see, what crossed the service boundary and how many external actions occurred. Avoid assertions about registry order, internal helper calls or generated prompts.
- Follow the existing Workbench command grant, forge, handoff and watch tests for two participants, conflicting edits, lost responses and restart recovery. Use the Schedule tests for duplicate triggers and overlap. Exercise signed delivery and subscriber requests at their public HTTP boundaries because an internal tool call cannot prove external authentication.
- Prove locally that a disabled tool disappears and a previously discovered call fails. Repeat through direct invocation, code composition, a child, a Run and scoped ACP. Test cross-workspace access, profile changes, schema drift, revoked access during delivery and an archived workspace. Check that external MCP clients cannot invoke thread-only tools.
- Use controlled search, fetch and MCP endpoints to verify exact outbound data, redirect rejection, truncation, timeouts, hostile content and redaction. Include a search snippet with an unreachable source. The answer must distinguish what it actually read.
- Exercise rejected and corrected structured results, simultaneous question answers, a stale import preview, missing journals, duplicate deliveries, changed PR heads and interrupted writes. Verify one observable outcome per operation and no duplicate external effects.
- Extend the existing browser flows for Workbench questions, waits, live activity and settings. Use two participants. Check desktop and narrow layouts, supported color schemes, keyboard access, reduced motion and restoration after disabling and re-enabling a tool. Check that a stale tab cannot overwrite a newer choice.
- Local tests establish the contract with controlled peers. They cannot establish compatibility with a deployed provider, live network policy, forge delivery or runner isolation.

## Qualification and approval

Record the candidate revision, environment, enabled capabilities, sanitized evidence and outcome for each applicable check. Record a missing prerequisite as a blocker for that capability. A simulated result cannot replace a live check.

| Environment and access                                                                                                                                       | Availability check                                                                                 | Evidence required on the candidate revision                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Staging Concord workspace with an administrator, two participants with different permissions, a second workspace, a configured agent and a scoped ACP client | Sign in, open a shared thread, list permitted profiles and connect through ACP                     | Compare web and ACP discovery and denial. Capture concurrent settings changes, child results and revocation during a call. Verify that a second workspace sees no data.                                                    |
| Approved remote MCP service with a read-only account, search provider and controlled public HTTPS pages                                                      | Discover the remote catalog, check provider quota and fetch a known page through deployment egress | Record a cited result, approved outbound fields, denied destination, credential rotation and disabled operation. Inspect redacted service and Concord logs. Qualify code intelligence against a known revision if offered. |
| Staging worker, disposable database and journal storage, signed event sender and scoped subscriber                                                           | Confirm worker health, signing key setup and subscriber access to a test Run                       | Deliver the same event twice, restart during processing, resume the feed and revoke access. Record one Run, one terminal outcome and the rejected deliveries.                                                              |
| Disposable repository for each supported forge with separate author and reviewer accounts and working CI                                                     | Check advertised permissions, create a test pull request and observe a completed check             | Record a late review after green CI, a changed head, a rejected stale write, a confirmed reply and terminal closure. Capture an explicit unavailable result for unsupported operations.                                    |
| Dedicated non-root runner with KVM, pinned guest image, disposable worktree and access to both journals                                                      | Verify runner readiness and run an approved harmless command                                       | Reconnect during execution, cancel a wait and reconcile a restart. Record the operation identity, terminal status and evidence of a single guest launch.                                                                   |

The workspace administrator reviews the service owner, destination, credentials, data disclosure and operation contracts before enabling a connection. The Schedule owner approves the event mapping and tool restrictions before activating a webhook. The authorized forge actor reviews the exact action and head before posting. The Delivery reviewer retains the merge decision. A failed or missing decision leaves the corresponding action pending or disabled.

## Out of Scope

- Replacing Pi Durable, exposing its storage, importing personal machine configuration automatically or launching arbitrary local MCP processes.
- General write access through third-party tools, remote machine administration, device automation and a general workflow programming system.
- Replacing the existing Story Browser check flow, exploratory browser work, private command input, report sharing or worktree handoff.
- Automatically publishing Context drafts, accepting Stories, approving commands or merging pull requests.
- Replicating another product's tool names, desktop settings or tool count.

## Further Notes

The existing Workbench production readiness effort owns exploratory previews, private command responses and baseline recovery. Reuse those behaviors. This work adds the permissions and operations needed to use external evidence and coordinate follow-up across providers. Measure completion by whether a participant can trace a cited claim, a delegated result and a forge action to their source and authority.
