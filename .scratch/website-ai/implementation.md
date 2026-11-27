# Website AI implementation status

2026-09-18. Partial implementation, not end-user acceptance.

The user approved the design and requested implementation. During implementation,
they chose an existing managed model endpoint, then chose Configure later when
asked for its non-secret URL, protocol and vision-capable model ID. No personal
Pi Durable configuration or provider credentials were reused.

## Implemented foundation

- `packages/agents/src/pi-durable.ts`: authenticated Pi Durable 1.6.1 SDK driver,
  persisted request/message identities, compare-and-swap dispatch claims, remote
  session metadata checks and reconciliation after missing acknowledgements.
  Uncertain creates/prompts are not automatically sent again. Cancellation intent
  survives uncertain creation. An abort acknowledgement remains cancelling until
  the runtime owner confirms quiescence. Response bodies are capped before decoding.
- `apps/worker/src/pi-durable-journal.ts`: PostgreSQL checkpoint implementation,
  scoped to workspace, existing analysis session and operation. A compound foreign
  key prevents cross-workspace session binding. Migration 0025 adds the table.
- `packages/agents/src/pi-durable-analysis.ts`: implementation of the existing
  analysis-adapter interface. It requires an authorized runtime binding and a
  durable unfinished-operation handoff. It maps model reports into validated
  findings, rejects invented evidence, assigns high uncertainty to uncited
  observations, and resumes uncertain responses through the same driver operation.
- The shared coverage contract now permits partial coverage even when both source
  types are available. Availability does not prove comprehensive inspection.
- `packages/penpot/src/authoring.ts`: Streamable HTTP MCP client and a bounded
  native-board program using Penpot's plugin API. The initial program supports
  editable boards, rectangles and text. It binds file/page/operation identities,
  records partial object IDs, refuses automatic partial-write replay and detects
  changes to the properties it authored. Model text is encoded as JSON data.
  Preview exports are raster PNG with transport and decoded-output bounds.

The Penpot result's `requestChecksum` identifies the requested plan, not an
observed design snapshot. Plugin markers and returned shape IDs do not prove
server persistence. Snapshot retention and server-side verification still need
implementation before Keep this version can be offered.

## Verification

- `pnpm check` and `pnpm build` passed.
- Final serialized workspace suite: 660 passed, nine optional integration skips.
- Root suites: 37 host-script, 15 supervisor, 174 setup Node and 68 distinct setup
  Rust tests passed. Repeated Rust selections and nested test helpers are not
  double-counted. Combined total: **954 distinct tests passed**.
- New coverage includes 12 driver tests, eight analysis-bridge tests, two real
  PostgreSQL checkpoint tests, ten Penpot program tests and one installed-binary
  Pi Durable API test. The coverage-contract regression extends an existing test.
- The installed Pi Durable 1.6.1 test exercised health, session creation, metadata,
  list/reload, empty message history and abort using a fresh temporary HOME/config
  and denied tools. It sent no model prompts. This is API compatibility evidence,
  not a real AI run or proof of qualified isolation.
- Penpot program tests execute generated code against plugin doubles. There was
  no live Penpot creation, export or reopen. They do not satisfy design acceptance.
- Standards/correctness and spec reviews ran independently. Reported essential
  defects were corrected and rechecked. The final reviews found no remaining
  essential defects in the reviewed foundation, conditional on the future runtime
  owner fulfilling its binding and recovery contracts.

Final suite wrappers were `concord-po-final-checks.mjs workspace` with
`CONCORD_PI_DURABLE_TEST` set to the installed executable, and
`concord-po-final-checks.mjs root`. Logs are in `/tmp/concord/`:

- `concord-po-final-workspace-1789747502054.log`
- `concord-po-final-root-1789747502195.log`

Database tests used owned disposable UUID databases through
`concord-story-tests.mjs`. The new migration was tested there and has not been
applied to the retained demo. Existing web/UI changes remain in the worktree.

## Remaining implementation

1. Complete the existing runtime/access dependencies and implement the qualified
   Pi Durable runtime binder. It must own allocations, serialize turns, maintain
   durable leases, settle uncertain operations and confirm cancellation. A
   callback type and a checkpoint are not this coordinator.
2. Configure the selected managed endpoint centrally, with its protocol, model,
   vision support and private credentials. The user deferred this configuration.
3. Set up a supported Penpot deployment and restricted authoring identity. Pin the
   tested Penpot/MCP/plugin/browser combination. Implement proposal-file creation,
   managed browser startup/login, plugin connection, target selection and recovery.
4. Prove the actual create -> preview -> revise -> reopen loop with Pi Durable and
   editable Penpot objects. Refuse to report acceptance based on a screenshot alone.
5. Add capability-specific API entry points, saved-story input binding, persisted
   follow-up turns and the website session UI. Add selected-suggestion application,
   design review, retained iterations, Keep this version and story linkage.
6. Run live PO/designer browser acceptance, including reload, interruption, source
   movement and permission revocation. Developer implementation is a later slice.

Observed deployment prerequisites: all five runner settings
`RUNNER_ROOTLESS_SOCKET`, `RUNNER_POOL_CONFIG`, `RUNNER_WORKSPACE_ROOT`,
`RUNNER_SOURCE_ROOT` and `RUNNER_COMMAND_IMAGE` are absent in the demo runner.
The retained Compose stack has no Penpot service. No host provisioning or runtime
qualification was performed in this implementation pass.

The production worker still selects the deterministic adapter. There are no new
website AI controls or claims that users can create designs through Concord yet.
