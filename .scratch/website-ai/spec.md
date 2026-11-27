# AI story review and editable design creation in Concord

Date: 2026-09-18

Design status: approved for implementation by the user's "implement" instruction.
The initial integration foundation is implemented and tested; the website journeys
and managed runtime remain incomplete. See [implementation status](implementation.md).
A real provider-backed run has not occurred.

## Goal and agreed scope

Product owners and designers use AI from Concord's website. They do not install
Pi Durable, run terminals, configure personal model providers, or keep a Penpot tab
open for the agent. Pi Durable runs behind Concord's existing session system.

The first release includes story review, design review, and creation of editable
Penpot designs. Prompting, progress, previews, follow-up requests and selection of
results happen in Concord. Direct manipulation of the design canvas happens in
Penpot through an Open in Penpot link. The design output is editable objects and
components, not merely a screenshot or an HTML prototype.

Developer investigation and implementation should reuse this foundation. Editing
application code, running its tests and opening implementation pull requests are
a subsequent slice, not a requirement for the first PO/designer release.

## Current implementation

- `packages/agents/src/index.ts` defines the analysis adapter, input snapshots and
  progress/conversation/finding events. Its current interface is single-task,
  with artifact/task origins and context/code sources. Follow-up turns, design
  outputs and saved-story inputs need explicit contract extensions.
- `apps/worker/src/worker.ts` unconditionally selects deterministic analysis.
  There is no production Pi Durable adapter.
- Concord already persists analysis sessions, evidence and command workflows.
  Product/design entry points need their own authorization rather than granting
  contributors general engineering access.
- `packages/penpot/src/index.ts` reads files and historical snapshots. It has no
  authoring interface. `apps/web/src/penpot.tsx` exposes connection and import
  management, not a design creation journey.
- The existing isolated runtime and scoped access dependencies remain incomplete.
  This design does not declare the retained demo qualified to execute agents.

## User journeys

### Product owner

1. Open a story or saved story draft and choose Review with AI.
2. See which saved version, code revision and available designs will be examined.
   If the editor has unsaved changes, save first through the existing draft flow.
3. Follow a persisted session showing progress, questions and findings. A reload
   returns to the same session, without launching another run.
4. Inspect acceptance-criteria gaps, feasibility findings, conflicts and evidence.
   Missing sources and uncertain conclusions are visible.
5. Ask a follow-up or select suggestions to apply. Applying creates or updates an
   authorized draft. Check changes and the workspace publication policy still
   govern publication. Findings do not publish themselves.

### Designer

1. Choose Create design from a story or the Design area. Starting from Design can
   use a standalone brief, with an optional story link.
2. Describe the screens and states needed. Concord shows the selected project,
   relevant story version and available design-system sources.
3. Pi Durable creates a proposal file using the managed Penpot authoring session.
   Existing source designs remain reference inputs. The result includes editable
   boards, text and layout objects, with reuse of available components where the
   supported Penpot integration permits it.
4. See exported previews inside Concord. Ask for revisions in the same conversation.
   Each completed iteration retains its preview and exact Penpot identities.
5. Choose Keep this version. This records the selected iteration and retains its
   source snapshot. Linking it into canonical story context uses normal draft
   publication; keeping a proposal is not equivalent to publishing that link.
6. Open in Penpot for manual canvas editing. Later edits become a new source
   revision and do not silently replace the retained accepted snapshot.

Design review uses the same session view and examines pinned design evidence
against stories and requirements. Designers can resume, stop or retry their
authorized sessions without obtaining engineering permissions.

## Architecture

Concord website -> Concord API and durable session store -> worker -> isolated
Pi Durable runtime. Design tasks additionally use a managed browser, Penpot plugin
and MCP service. The browser client never talks directly to Pi Durable or receives
its provider credentials.

### Session orchestration and Pi Durable

Extend the existing session contracts with task kinds for story review, design
review and design creation. Bind each to workspace, requester, input identity,
source revisions and requested capability. Reauthorize reading results, adding a
turn, applying suggestions, retaining a design and accessing previews.

Use Pi Durable's headless HTTP server through a version-pinned client. The relevant
documented operations are session creation, asynchronous prompts, message/status
reads, event streams, abort and MCP connection management. Inspect the selected
runtime's OpenAPI schema when implementing; documentation URLs alone do not pin
the executable's API.

Map one Concord session to recorded Pi Durable session/runtime identities. Persist
turn requests before dispatch. Translate provider events into Concord events and
reconcile messages/status after disconnection. Concord's database, not an open
SSE connection, is the source for UI progress. Do not blindly resubmit a prompt
after an ambiguous timeout. Use stable turn identities and reconcile before
retrying, especially if tools may already have changed a design.

The interface distinguishes queued, running, waiting for input/access, completed,
failed and cancelled states, mapping them explicitly into shared contracts.
Cancellation stops owned work but does not claim external writes were undone.
Changing story content or source revisions makes an old result visibly out of
date; applying findings checks the current target version again.

Owners configure the model/provider and Penpot connection centrally. Each run
records the actual model, provider, adapter/runtime version and timestamps. Design
creation uses a vision-capable model so it can inspect its generated previews.
Credentials for real acceptance must be explicitly configured for Concord rather
than inherited from this coding agent's personal configuration.

### Managed Penpot authoring

Use Penpot's official MCP/plugin route as the first candidate. It supports design
creation and modification but requires a live connected browser plugin. It acts
on the currently focused page, so a shared uncontrolled user tab is unsuitable.

Concord owns a dedicated browser profile and authenticated Penpot identity for
the configured workspace integration. Start with one active authoring run per
identity, with a durable lease. The integration identity has access to its
designated project and reference libraries, not unrelated workspaces.

The authoring adapter owns proposal-file creation, browser/plugin startup,
connection health, file/page selection, exports and persistence verification.
Check the exact target before mutations and stop if the connection or selected
file/page changes. Restrict account and runtime access in addition to these
checks: a prompt or an MCP tool description is not an isolation boundary.

Record proposal file/page/board IDs, operation identities, source revisions and
checksums with every iteration. After a timeout, inspect the recorded proposal
before replaying any create operation. On restart, reconcile the lease and
existing work before launching another authoring session.

Retain immutable design snapshots using the existing evidence storage facilities,
plus bounded raster previews served through workspace-authorized endpoints.
Avoid rendering arbitrary generated SVG/HTML as trusted application markup.
Record exported previews separately from editable source verification.

The first milestone must establish which supported operations can create or
duplicate a proposal file, open it in the managed browser, export a board and
confirm server persistence. These are feasibility gates, not assumed APIs. Pin a
compatible Penpot/MCP/plugin/browser combination in its acceptance record.

### Runtime and access

Use the existing isolated execution and scoped network/secret policy work. Agent
execution, provider access and browser/plugin network destinations must be
represented in that model. Determine the browser image's actual runtime needs
during qualification. Do not silently weaken isolation to launch Chromium.

PO and designer actions authorize only the relevant task and output permissions.
Tool writes target owned proposals. Applying story changes and later opening code
pull requests remain separate user actions with existing publication policy.

## Chosen approach and alternatives

- Chosen: managed Pi Durable sessions and managed Penpot browser/plugin execution.
  This supports the desired website experience but requires browser lifecycle and
  persistence work. It is not yet proven in this deployment.
- User-managed Penpot tabs: simpler technically, but conflicts with the approved
  requirement that users need not keep another tool running.
- Direct Penpot backend writes: not the first candidate. The current connector
  reads data, and the reviewed docs do not establish a stable headless authoring
  contract sufficient for this workflow.

If the managed approach fails its feasibility gate, report the specific failed
operation and revisit the design. Do not substitute screenshots or require a
user-managed tab while claiming completion.

## Delivery and dependencies

1. Prove the managed design loop with an actual model and editable Penpot objects.
   Implement and qualify the necessary existing runtime/access prerequisites as
   part of reaching this milestone. Contract work and adapter tests can proceed
   before live execution is available.
2. Complete the shared website session experience, persisted follow-up turns,
   recovery and capability-specific authorization.
3. Deliver story review, selected-suggestion application and stale-input handling.
4. Deliver design review and creation with iteration history, Keep this version,
   story linkage and Open in Penpot.
5. Extend the same system to developer implementation and reviewed code changes.

Coordinate with existing parent tickets rather than build a second pipeline:
[14: isolated execution](../product-context-platform/issues/14-approve-execute-isolated-command.md),
[15: scoped access](../product-context-platform/issues/15-control-network-secret-access.md),
[16: Pi Durable](../product-context-platform/issues/16-run-pi-durable-pinned-repositories.md),
[17: proposal validation](../product-context-platform/issues/17-validate-feature-proposal.md),
and [story AI validation](../po-story-authoring/issues/04-ai-story-validation.md).
Editable design creation extends the previously specified read-only design
integration. Those existing tickets are not marked complete by this design.

## Acceptance

- A PO completes story review, reloads the session, inspects pinned evidence and
  applies a suggestion through normal draft publication.
- A designer starts in Concord, creates a board with real editable objects, sees
  its preview, revises it through a follow-up and reopens the saved result in
  Penpot. The user's personal Penpot tab can stay closed throughout generation.
- Refreshing Concord neither loses conversation/results nor duplicates a task.
- Repeated requests, worker/browser interruption and tool timeouts do not silently
  duplicate proposal files or repeat uncertain external mutations.
- Tests cover target-file changes, capability denial/revocation, cross-workspace
  access, unavailable model/Penpot, cancellation and concurrent source edits.
- Live acceptance records session URLs, model/provider, exact component versions,
  input and output identities, source checksums and retained previews. A generated
  screenshot alone does not establish editable design creation.
- Test doubles verify orchestration only. Real provider-backed runs are required
  for the claimed PO/designer functionality.

## Sources checked

Checked 2026-09-18. Upstream documentation is moving; pin versions during the
feasibility milestone and validate against the deployed services.

- [Pi Durable server](https://www.npmjs.com/package/@earendil-works/pi-durable): headless service, sessions,
  asynchronous prompts, messages/status, SSE, abort and MCP management.
- [Penpot MCP guide](https://help.penpot.app/mcp/): editable design operations,
  focused-page behavior, one active MCP tab per user and browser suspension limits.
- [Official Penpot MCP README](https://github.com/penpot/penpot/blob/main/mcp/README.md):
  plugin/WebSocket architecture, HTTP transport, exports and version compatibility.
- [Penpot integrations](https://help.penpot.app/technical-guide/integration/):
  access tokens, backend integration and webhooks. An access token alone does not
  establish a managed browser login or headless authoring capability.
