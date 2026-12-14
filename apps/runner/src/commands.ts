import { reportException } from "@concord/reporting/node";
import { openCommandStore } from "./command-store.js";
import { type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import {
  commandCancellationRequestSchema,
  commandExecutionRequestSchema,
  commandExecutionResponseSchema,
  commandNotStartedSchema,
  commandResultSchema,
  commandVerificationOutcomeSchema,
  digestCommandRequest,
  type CommandCancellationRequest,
  type CommandExecutionRequest,
  type CommandNotStarted,
  type CommandResult,
} from "@concord/contracts";
import {
  signWorkbenchReceipt,
  verifyCommandSignature,
} from "@concord/commands/protocol";
import {
  commandSourcePreparationSchema,
  commandSourceFailureSchema,
  commandSourceFailureResultSchema,
  commandSourcePreparationResultSchema,
  commandSourceDeliveryFailureSchema,
  commandPreparationRequiredSchema,
  commandPreparationLimits,
  digestCommandSourceDescriptor,
  type CommandPreparationVerification,
  type CommandSourceFailure,
} from "@concord/contracts";
import {
  createCommandSources,
  CommandSourceError,
  type CommandSources,
  type PreparedCommandSources,
} from "./command-sources.js";
import { acquireCommandLock, withCommandLock } from "./command-source-lock.js";
import { CommandSourceDeadline } from "./command-source-deadline.js";
import {
  createCommandAdmission,
  openRuntimeJournal,
  type CommandAdmission,
  type ExecutionIdentity,
} from "./command-admission.js";
import {
  workbenchExecutionRequestSchema,
  type WorkbenchExecutionRequest,
} from "@concord/contracts";

// Runtime implementations must reconcile by executionOperationId after a crash.
// Resolving execute means artifacts and cleanup are complete, not just process exit.
export interface CommandRuntime {
  available(): Promise<boolean>;
  // Inspect durable history under the launch lock, without fencing or allocating.
  reconcile(
    request: CommandExecutionRequest,
  ): Promise<{ state: "existing" | "safe_to_create" | "unknown" }>;
  // Collection owns mounted-source release. A provider may report sourceCleanup
  // completed after cleaning through the shared source store, even when its
  // original workspace cleanup failed. A null result proves neither release nor absence.
  recover(
    request: CommandExecutionRequest,
    verificationDigest: string,
  ): Promise<CommandResult | null>;
  // Call launch around historical recheck and allocation only, not collection.
  execute(
    request: CommandExecutionRequest,
    verificationDigest: string,
    sources: PreparedCommandSources,
    launch: <T>(create: () => Promise<T>) => Promise<T>,
  ): Promise<CommandResult>;
  // Reconcile a denied re-verification under the runtime's launch lock. Fence
  // future creation, but leave an existing sandbox available for collection.
  // not_started has the same authoritative meaning as for cancel below.
  fenceStart(
    request: CommandExecutionRequest | CommandSourceFailure,
  ): Promise<{ state: "not_started" | "started" | "unknown" }>;
  // not_started is an authoritative, durable fence: no sandbox was ever
  // created, no launch is in flight, and future same-operation launch is barred.
  // unknown is retryable and must never be interpreted as absence of a sandbox.
  cancel(
    request: CommandCancellationRequest,
  ): Promise<{ state: "not_started" | "started" | "unknown" }>;
}
export interface WorkbenchRuntime {
  available(): Promise<boolean>;
  reconcile(): Promise<void>;
  execute(
    body: WorkbenchExecutionRequest,
    claim: () => Promise<string | null>,
    checkpoint: (receipt: CommandResult) => void,
    leaseFd: number,
  ): Promise<void>;
  cancel(
    body: CommandCancellationRequest,
  ): ReturnType<CommandRuntime["cancel"]>;
}
export type CommandRunnerOptions = {
  signingKeys: Record<string, string>;
  runtime?: CommandRuntime | undefined;
  workbench?: WorkbenchRuntime;
  claimWorkbench?: (
    decisionId: string,
    operationId: string,
    signedBodyDigest: string,
  ) => Promise<unknown>;
  admission?: CommandAdmission;
  verifyDecision?: (
    decisionId: string,
    operationId: string,
    signedBodyDigest: string,
  ) => Promise<unknown>;
  verifyPreparation?: (
    decisionId: string,
    request: CommandPreparationVerification,
    signal: AbortSignal,
  ) => Promise<unknown>;
  sources?: Pick<
    CommandSources,
    "prepare" | "recoverExecution" | "fence" | "cleanup" | "lock"
  >;
  trustedHttpOrigins?: string[] | undefined;
  preparationDeadline?: () => CommandSourceDeadline;
};

async function reconciliationWindow<T>(
  work: Promise<T>,
  pending: T,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(pending), 10_000);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function registerCommandRoutes(
  app: FastifyInstance,
  root: string,
  options?: CommandRunnerOptions,
) {
  const state = await openCommandStore(root);
  const workbenchOperation = (id: string) =>
    state
      .prepare(
        "SELECT action,verification_digest,result,workbench_dispatch.id AS dispatched FROM operations LEFT JOIN workbench_dispatch USING(id) WHERE id=? AND action IN ('workbench','workbench_guest')",
      )
      .get(id);
  const stopped = (id: string) =>
    state
      .prepare(
        "SELECT id FROM operations WHERE execution_id=? AND action IN ('cancel','revoke')",
      )
      .get(id);
  function publishWorkbenchResults() {
    state.exec(`UPDATE operations SET result = (
      SELECT pending_result FROM workbench_dispatch WHERE id=operations.id
    ) WHERE action IN ('workbench','workbench_guest') AND result IS NULL AND id IN (
      SELECT id FROM workbench_dispatch WHERE pending_result IS NOT NULL
    );
    DELETE FROM workbench_dispatch WHERE pending_result IS NOT NULL AND id IN (
      SELECT id FROM operations WHERE action IN ('workbench','workbench_guest') AND result IS NOT NULL
    )`);
  }
  async function reconcileWorkbench(runtime: WorkbenchRuntime) {
    await runtime.reconcile();
    publishWorkbenchResults();
  }
  const workbench = options?.workbench;
  if (workbench)
    await withCommandLock(
      root,
      "workbench-slot",
      () => reconcileWorkbench(workbench),
      100,
    ).catch(() => {});
  const ownedSources = options?.sources
    ? undefined
    : await createCommandSources(join(root, "command-sources"), {
        trustedHttpOrigins: options?.trustedHttpOrigins,
      });
  const sources = options?.sources ?? ownedSources!;
  app.addHook("onClose", async () => ownedSources?.close());
  app.addHook("onClose", async () => {
    state.close();
  });
  const active = new Map<string, Promise<unknown>>();
  const admission = options?.admission ?? createCommandAdmission(root);
  async function admit(
    identity: ExecutionIdentity,
    nonce: string,
    work: () => void,
  ) {
    const action = () => {
      state.prepare("INSERT INTO nonces(nonce) VALUES (?)").run(nonce);
      work();
    };
    await admission.admit(state, identity, action);
  }
  async function collectSourceCleanup(input: CommandResult) {
    const execution = state
      .prepare("SELECT body FROM operations WHERE id=? AND action='execute'")
      .get(input.executionOperationId) as { body: string } | undefined;
    if (!execution) throw new Error("command_operation_not_admitted");
    await admission.assert(
      commandExecutionRequestSchema.parse(JSON.parse(execution.body)),
    );
    if (input.cleanup !== "completed")
      return {
        ...input,
        sourceCleanup: input.sourceCleanup ?? ("pending" as const),
      };
    await sources.fence(input.executionOperationId);
    return {
      ...input,
      sourceCleanup: await sources.cleanup(input.executionOperationId, true),
    };
  }
  function runtimeReceipt(
    body: CommandExecutionRequest | WorkbenchExecutionRequest,
    verificationDigest: string,
    input: unknown,
  ) {
    const receipt = commandResultSchema.parse(input);
    if (
      Boolean(receipt.outputWithheld) !==
      (body.version === "command-execution-v1" && Boolean(body.secretGrant))
    )
      throw new Error("invalid_command_runtime_receipt");
    if (
      receipt.executionOperationId !== body.executionOperationId ||
      receipt.commandDigest !== body.commandDigest ||
      receipt.verificationDigest !== verificationDigest
    )
      throw new Error("invalid_result");
    for (const artifact of [
      receipt.stdout.artifact,
      receipt.stderr.artifact,
      receipt.diff,
    ])
      if (artifact && !artifact.key.startsWith(`${body.objectPrefix}/`))
        throw new Error("invalid_artifact");
    return receipt;
  }
  async function recordNotStarted(
    executionOperationId: string,
    reason: "cancelled",
  ) {
    const execution = state
      .prepare(
        "SELECT body, digest FROM operations WHERE id = ? AND action = 'execute'",
      )
      .get(executionOperationId) as
      { body: string; digest: string } | undefined;
    if (!execution) return;
    const original = commandExecutionRequestSchema.parse(
      JSON.parse(execution.body),
    );
    const result = commandNotStartedSchema.parse({
      version: "command-not-started-v1",
      executionOperationId,
      commandDigest: original.commandDigest,
      signedBodyDigest: execution.digest,
      reason,
      sourceCleanup: await sources.cleanup(executionOperationId, true),
    });
    state
      .prepare(
        "UPDATE operations SET result = ? WHERE id = ? AND result IS NULL",
      )
      .run(JSON.stringify(result), executionOperationId);
  }
  const available = async () =>
    Boolean(
      options?.verifyDecision &&
      options.runtime &&
      Object.keys(options.signingKeys).length &&
      (await options.runtime.available().catch(() => false)),
    );
  app.get("/capabilities", async () => {
    const execution = await available();
    return {
      execution,
      ...(options?.workbench && options.claimWorkbench
        ? {
            workbenchExecution: Boolean(
              Object.keys(options.signingKeys).length &&
              (await options.workbench.available()),
            ),
          }
        : {}),
      reason: execution
        ? "ready"
        : options?.runtime
          ? "runtime_unavailable"
          : "runtime_not_provisioned",
    };
  });
  await app.register(async (commands) => {
    commands.removeContentTypeParser("application/json");
    commands.addContentTypeParser(
      "application/json",
      { parseAs: "string" },
      (_request, body, done) => done(null, body),
    );
    const recoveryRoute = "/commands/workbench-executions/recover";
    commands.post("/commands/workbench-executions", workbenchExecution);
    commands.post(recoveryRoute, workbenchExecution);
    async function workbenchExecution(
      request: FastifyRequest,
      reply: FastifyReply,
    ) {
      const recovering = request.routeOptions.url === recoveryRoute;
      const raw = request.body;
      if (typeof raw !== "string") return reply.code(400).send();
      let body: WorkbenchExecutionRequest;
      try {
        body = workbenchExecutionRequestSchema.parse(JSON.parse(raw));
      } catch {
        return reply.code(400).send();
      }
      const runtime = options?.workbench,
        claim = options?.claimWorkbench;
      if (!runtime || !claim) return reply.code(503).send();
      let auth: ReturnType<typeof verifyCommandSignature>;
      try {
        auth = verifyCommandSignature(
          { ...body, body: raw, method: request.method, route: request.url },
          request.headers,
          options.signingKeys,
        );
      } catch {
        return reply.code(401).send();
      }
      const identity = { ...body, executionBodyDigest: auth.bodyDigest };
      if (recovering) {
        if (!workbenchOperation(body.requestOperationId))
          return reply
            .code(404)
            .send({ error: { code: "workbench_operation_missing" } });
        try {
          await admission.assert(identity);
        } catch {
          return reply
            .code(424)
            .send({ error: { code: "workbench_journal_unavailable" } });
        }
      }
      const signed = (receipt: CommandResult | CommandNotStarted) => {
        const bytes = JSON.stringify(receipt);
        reply.header(
          "x-concord-receipt",
          signWorkbenchReceipt(
            options.signingKeys[auth.keyId]!,
            auth.bodyDigest,
            bytes,
          ),
        );
        return reply.type("application/json").send(bytes);
      };
      try {
        await admit(identity, auth.nonce, () => {
          if (
            state
              .prepare("SELECT id FROM preparation_actions WHERE id=?")
              .get(body.requestOperationId)
          )
            throw Error("command_operation_conflict");
          if (!recovering)
            state
              .prepare(
                "INSERT OR IGNORE INTO operations(id,execution_id,action,digest,body) VALUES(?,?,'workbench',?,?)",
              )
              .run(
                body.requestOperationId,
                body.executionOperationId,
                auth.bodyDigest,
                raw,
              );
          const row = state
            .prepare("SELECT action,digest FROM operations WHERE id=?")
            .get(body.requestOperationId);
          if (
            (row?.action !== "workbench" &&
              row?.action !== "workbench_guest") ||
            row.digest !== auth.bodyDigest
          )
            throw Error("command_operation_conflict");
        });
      } catch {
        return reply.code(409).send();
      }
      return withCommandLock(root, "workbench-slot", async (lease) => {
        try {
          await reconcileWorkbench(runtime);
        } catch {
          return reply.code(503).send();
        }
        const row = workbenchOperation(body.requestOperationId)!;
        using journal = await openRuntimeJournal(root, state);
        const run = () =>
          journal
            .prepare("SELECT started,result FROM guest_runs WHERE id=?")
            .get(body.executionOperationId);
        const parseReceipt = commandResultSchema.or(commandNotStartedSchema);
        const deliver = (saved: typeof row) => {
          if (typeof saved.result !== "string")
            throw Error("command_checkpoint_missing");
          const guest = run();
          if (
            saved.action === "workbench_guest"
              ? guest?.started !== 1 || guest.result !== saved.result
              : guest
          )
            return reply
              .code(424)
              .send({ error: { code: "workbench_journal_unavailable" } });
          const receipt = parseReceipt.parse(JSON.parse(saved.result));
          if (receipt.version === "command-result-v1") {
            if (typeof saved.verification_digest !== "string")
              throw Error("command_verification_missing");
            return signed(
              runtimeReceipt(body, saved.verification_digest, receipt),
            );
          }
          if (
            saved.verification_digest ||
            receipt.signedBodyDigest !== auth.bodyDigest ||
            receipt.executionOperationId !== body.executionOperationId ||
            receipt.commandDigest !== body.commandDigest
          )
            throw Error("invalid_result");
          return signed(receipt);
        };
        if (typeof row.result === "string") return deliver(row);
        if (recovering || row.dispatched || row.verification_digest || run())
          return reply
            .code(409)
            .send({ error: { code: "workbench_dispatch_unconfirmed" } });
        let verificationDigest: string | undefined;
        if (stopped(body.executionOperationId)) return reply.code(409).send();
        function checkpoint(receipt: CommandResult | CommandNotStarted) {
          if (
            receipt.version === "command-result-v1" &&
            journal
              .prepare(
                "UPDATE guest_runs SET result=? WHERE id=? AND started=1 AND result IS NULL",
              )
              .run(JSON.stringify(receipt), body.executionOperationId)
              .changes !== 1
          )
            throw Error("command_checkpoint_conflict");
          const saved = state
            .prepare(
              "UPDATE workbench_dispatch SET pending_result=? WHERE id=? AND pending_result IS NULL",
            )
            .run(JSON.stringify(receipt), body.requestOperationId);
          if (saved.changes !== 1) throw Error("command_checkpoint_conflict");
        }
        await runtime.execute(
          body,
          () =>
            withCommandLock(
              root,
              `workbench-launch:${body.executionOperationId}`,
              async () => {
                await admission.assert(identity);
                if (stopped(body.executionOperationId))
                  throw Error("command_verification_denied");
                state
                  .prepare("INSERT INTO workbench_dispatch(id) VALUES(?)")
                  .run(body.requestOperationId);
                const decision = commandVerificationOutcomeSchema.parse(
                  await claim(
                    body.policyDecisionId,
                    body.executionOperationId,
                    auth.bodyDigest,
                  ),
                );
                if (!decision.verified) {
                  checkpoint(
                    commandNotStartedSchema.parse({
                      version: "command-not-started-v1",
                      executionOperationId: body.executionOperationId,
                      commandDigest: body.commandDigest,
                      signedBodyDigest: auth.bodyDigest,
                      reason: "verification_denied",
                    }),
                  );
                  return null;
                }
                state
                  .prepare(
                    "UPDATE operations SET action='workbench_guest',verification_digest=? WHERE id=?",
                  )
                  .run(decision.verificationDigest, body.requestOperationId);
                journal
                  .prepare("INSERT INTO guest_runs(id,started) VALUES(?,1)")
                  .run(body.executionOperationId);
                verificationDigest = decision.verificationDigest;
                return verificationDigest;
              },
            ),
          (receipt) => {
            if (!verificationDigest)
              throw Error("command_verification_missing");
            checkpoint(runtimeReceipt(body, verificationDigest, receipt));
          },
          lease.fd,
        );
        publishWorkbenchResults();
        const saved = workbenchOperation(body.requestOperationId);
        if (typeof saved?.result !== "string")
          throw Error("command_checkpoint_missing");
        return deliver(saved);
      });
    }
    for (const action of ["prepare", "fail"] as const) {
      const route = `/commands/executions/:executionOperationId/prepare${action === "fail" ? "/fail" : ""}`;
      commands.post(route, { bodyLimit: 65_536 }, async (request, reply) => {
        const deadline =
          action === "prepare"
            ? (options?.preparationDeadline?.() ??
              new CommandSourceDeadline(commandPreparationLimits.passMs))
            : undefined;
        const raw = request.body;
        if (typeof raw !== "string")
          return reply.code(400).send({ error: { code: "invalid_request" } });
        const parsed = (
          action === "prepare"
            ? commandSourcePreparationSchema
            : commandSourceFailureSchema
        ).safeParse(
          (() => {
            try {
              return JSON.parse(raw);
            } catch {
              return null;
            }
          })(),
        );
        if (!parsed.success)
          return reply.code(400).send({ error: { code: "invalid_request" } });
        const body = parsed.data;
        let auth;
        try {
          auth = verifyCommandSignature(
            { ...body, body: raw, method: request.method, route: request.url },
            request.headers,
            options?.signingKeys ?? {},
          );
        } catch {
          return reply
            .code(401)
            .send({ error: { code: "command_authentication_failed" } });
        }
        const binding = {
          requestOperationId: body.requestOperationId,
          executionOperationId: body.executionOperationId,
          policyDecisionId: body.policyDecisionId,
          commandDigest: body.commandDigest,
          executionBodyDigest: body.executionBodyDigest,
          descriptorDigest: body.descriptorDigest,
        };
        const original = state
          .prepare(
            "SELECT body, digest, result FROM operations WHERE id = ? AND action = 'execute'",
          )
          .get(body.executionOperationId) as
          { body: string; digest: string; result: string | null } | undefined;
        if (original) {
          const execution = commandExecutionRequestSchema.parse(
            JSON.parse(original.body),
          );
          if (
            execution.policyDecisionId !== body.policyDecisionId ||
            execution.commandDigest !== body.commandDigest ||
            original.digest !== body.executionBodyDigest
          )
            return reply
              .code(409)
              .send({ error: { code: "command_operation_conflict" } });
        }
        if (
          state
            .prepare("SELECT id FROM operations WHERE id = ?")
            .get(body.requestOperationId)
        )
          return reply
            .code(409)
            .send({ error: { code: "command_operation_conflict" } });
        try {
          await admit(binding, auth.nonce, () => {
            const existing = state
              .prepare(
                "SELECT digest,action FROM preparation_actions WHERE id=?",
              )
              .get(body.requestOperationId) as
              { digest: string; action: string } | undefined;
            if (
              existing &&
              (existing.digest !== auth.bodyDigest ||
                existing.action !== action)
            )
              throw new Error("command_operation_conflict");
            state
              .prepare(
                "INSERT OR IGNORE INTO preparation_actions(id, execution_id, action, digest, binding) VALUES (?, ?, ?, ?, ?)",
              )
              .run(
                body.requestOperationId,
                body.executionOperationId,
                action,
                auth.bodyDigest,
                JSON.stringify(binding),
              );
          });
        } catch {
          return reply
            .code(409)
            .send({ error: { code: "command_operation_conflict" } });
        }
        const prior = state
          .prepare(
            "SELECT digest, action, result FROM preparation_actions WHERE id = ?",
          )
          .get(body.requestOperationId) as {
          digest: string;
          action: string;
          result: string | null;
        };
        if (prior.digest !== auth.bodyDigest || prior.action !== action)
          return reply
            .code(409)
            .send({ error: { code: "command_operation_conflict" } });
        let deliveryLock: FileHandle | undefined;
        try {
          deliveryLock = await acquireCommandLock(
            root,
            `delivery:${body.requestOperationId}`,
            commandPreparationLimits.lockMs,
            deadline,
          );
          if (body.version === "command-source-failure-v1") {
            await sources.lock(body.executionOperationId, async () => {
              const existing = state
                .prepare(
                  "SELECT body FROM preparation_fences WHERE execution_id = ?",
                )
                .get(body.executionOperationId) as { body: string } | undefined;
              if (existing && existing.body !== raw)
                throw new Error("command_operation_conflict");
              state
                .prepare(
                  "INSERT OR IGNORE INTO preparation_fences(execution_id, body) VALUES (?, ?)",
                )
                .run(body.executionOperationId, raw);
            });
            await sources.fence(body.executionOperationId);
            const cached = original?.result
              ? commandExecutionResponseSchema.parse(
                  JSON.parse(original.result),
                )
              : null;
            const outcome =
              cached?.version === "command-result-v1"
                ? { state: "started" as const }
                : await reconciliationWindow(
                    options?.runtime?.fenceStart(
                      original
                        ? commandExecutionRequestSchema.parse(
                            JSON.parse(original.body),
                          )
                        : body,
                    ) ?? Promise.resolve({ state: "unknown" as const }),
                    { state: "unknown" as const },
                  );
            const sourceCleanup =
              outcome.state === "not_started"
                ? await reconciliationWindow(
                    sources.cleanup(body.executionOperationId, true),
                    "pending",
                  )
                : "pending";
            const result = commandSourceFailureResultSchema.parse({
              ...binding,
              version: "command-source-failure-result-v1",
              failureBodyDigest: auth.bodyDigest,
              reason: body.reason,
              state:
                outcome.state === "started"
                  ? "existing"
                  : outcome.state === "unknown"
                    ? "pending"
                    : "not_started",
              sourceCleanup,
            });
            if (outcome.state === "not_started" && original) {
              const receipt = commandNotStartedSchema.parse({
                version: "command-not-started-v1",
                executionOperationId: body.executionOperationId,
                commandDigest: body.commandDigest,
                signedBodyDigest: body.executionBodyDigest,
                reason: body.reason,
                descriptorDigest: body.descriptorDigest,
                sourceCleanup,
              });
              state
                .prepare(
                  "UPDATE operations SET result = ? WHERE id = ? AND result IS NULL",
                )
                .run(JSON.stringify(receipt), body.executionOperationId);
            }
            state
              .prepare("UPDATE preparation_actions SET result = ? WHERE id = ?")
              .run(JSON.stringify(result), body.requestOperationId);
            return result;
          }
          if (
            (await digestCommandSourceDescriptor(body.descriptor)) !==
            body.descriptorDigest
          )
            return reply
              .code(409)
              .send({ error: { code: "command_operation_conflict" } });
          const stopped = () =>
            Boolean(
              state
                .prepare(
                  "SELECT execution_id FROM preparation_fences WHERE execution_id = ?",
                )
                .get(body.executionOperationId) ||
              state
                .prepare(
                  "SELECT id FROM operations WHERE execution_id = ? AND action IN ('cancel', 'revoke')",
                )
                .get(body.executionOperationId),
            );
          if (stopped())
            throw new CommandSourceError("source_verification_denied");
          const retained = state
            .prepare("SELECT result FROM preparation_actions WHERE id = ?")
            .get(body.requestOperationId) as { result: string | null };
          if (retained.result) return JSON.parse(retained.result) as unknown;
          const verification = await deadline!.verify(async (signal) =>
            commandVerificationOutcomeSchema.parse(
              await options?.verifyPreparation?.(
                body.policyDecisionId,
                { ...binding, preparationBodyDigest: auth.bodyDigest },
                signal,
              ),
            ),
          );
          if (!verification.verified)
            throw new CommandSourceError("source_verification_denied");
          if (stopped())
            throw new CommandSourceError("source_verification_denied");
          const manifest = await sources.prepare(
            body,
            async (signal) => {
              let current;
              try {
                current = commandVerificationOutcomeSchema.parse(
                  await options?.verifyPreparation?.(
                    body.policyDecisionId,
                    { ...binding, preparationBodyDigest: auth.bodyDigest },
                    signal,
                  ),
                );
              } catch {
                throw new CommandSourceError(
                  "source_transport_unavailable",
                  true,
                );
              }
              if (
                !current.verified ||
                current.verificationDigest !==
                  verification.verificationDigest ||
                stopped()
              )
                throw new CommandSourceError("source_verification_denied");
            },
            deadline,
          );
          if (
            manifest.executionOperationId !== body.executionOperationId ||
            manifest.descriptorDigest !== body.descriptorDigest ||
            JSON.stringify(
              manifest.sources.map(({ kind, revision }) => ({
                kind,
                revision,
              })),
            ) !==
              JSON.stringify(
                body.descriptor.sources
                  .filter((source) => source.availability === "available")
                  .map(({ kind, revision }) => ({ kind, revision })),
              )
          )
            throw new CommandSourceError("source_unsafe");
          return await sources.lock(
            body.executionOperationId,
            async () => {
              deadline!.remaining();
              if (stopped())
                throw new CommandSourceError("source_verification_denied");
              const result = commandSourcePreparationResultSchema.parse({
                ...binding,
                version: "command-source-preparation-result-v1",
                preparationBodyDigest: auth.bodyDigest,
                verificationDigest: verification.verificationDigest,
                state: "prepared",
                sources: body.descriptor.sources.map(
                  ({ url: _url, ...pin }) => pin,
                ),
              });
              state
                .prepare(
                  "UPDATE preparation_actions SET result = ? WHERE id = ? AND result IS NULL",
                )
                .run(JSON.stringify(result), body.requestOperationId);
              return result;
            },
            deadline,
          );
        } catch (error) {
          const failure = deadline?.expired
            ? new CommandSourceError("source_deadline_exceeded", true)
            : error;
          if (
            failure instanceof CommandSourceError &&
            body.version === "command-source-preparation-v1"
          ) {
            // Delivery failures are not target authority. PostgreSQL serializes
            // them against success and sends /prepare/fail only for a committed fence.
            const result = commandSourceDeliveryFailureSchema.parse({
              ...binding,
              version: "command-source-delivery-failure-v1",
              preparationBodyDigest: auth.bodyDigest,
              reason: failure.reason,
              retryable: failure.retryable,
            });
            state
              .prepare(
                "UPDATE preparation_actions SET result = ? WHERE id = ? AND result IS NULL",
              )
              .run(JSON.stringify(result), body.requestOperationId);
            return result;
          }
          reportException(failure, {
            requestId: request.id,
            operationId: body.executionOperationId,
          });
          return reply
            .code(503)
            .send({ error: { code: "command_operation_unavailable" } });
        } finally {
          await deliveryLock?.close();
        }
      });
    }
    for (const action of ["execute", "cancel"] as const) {
      const route =
        action === "execute"
          ? "/commands/executions"
          : "/commands/executions/:executionOperationId/cancel";
      commands.post(route, async (request, reply) => {
        const raw = request.body;
        if (typeof raw !== "string")
          return reply.code(400).send({ error: { code: "invalid_request" } });
        let body: CommandExecutionRequest | CommandCancellationRequest;
        try {
          body =
            action === "execute"
              ? commandExecutionRequestSchema.parse(JSON.parse(raw))
              : commandCancellationRequestSchema.parse(JSON.parse(raw));
        } catch {
          return reply.code(400).send({ error: { code: "invalid_request" } });
        }
        let auth: ReturnType<typeof verifyCommandSignature>;
        try {
          auth = verifyCommandSignature(
            { ...body, body: raw, method: request.method, route: request.url },
            request.headers,
            options?.signingKeys ?? {},
          );
        } catch {
          return reply
            .code(401)
            .send({ error: { code: "command_authentication_failed" } });
        }
        if (action === "execute") {
          const prior = state
            .prepare("SELECT digest,action,result FROM operations WHERE id=?")
            .get(body.requestOperationId) as
            | { digest: string; action: string; result: string | null }
            | undefined;
          if (
            prior?.result &&
            prior.digest === auth.bodyDigest &&
            prior.action === action
          ) {
            const terminal = commandExecutionResponseSchema.parse(
              JSON.parse(prior.result),
            );
            if (terminal.version === "command-result-v1") {
              try {
                await admission.assertReceipt(
                  state,
                  body.executionOperationId,
                  prior.result,
                );
              } catch {
                return reply
                  .code(424)
                  .send({ error: { code: "command_journal_unavailable" } });
              }
            }
            if (
              terminal.version === "command-result-v1" ||
              terminal.version === "command-not-started-v1"
            ) {
              try {
                await admission.assert(body);
              } catch {
                try {
                  state.prepare("INSERT INTO nonces VALUES(?)").run(auth.nonce);
                } catch {
                  return reply
                    .code(409)
                    .send({ error: { code: "command_nonce_reused" } });
                }
                return terminal;
              }
            }
          }
        }
        if (
          state
            .prepare("SELECT id FROM preparation_actions WHERE id = ?")
            .get(body.requestOperationId)
        )
          return reply
            .code(409)
            .send({ error: { code: "command_operation_conflict" } });
        if (body.version === "command-cancellation-v1") {
          const execution = state
            .prepare(
              "SELECT body FROM operations WHERE id = ? AND action = 'execute'",
            )
            .get(body.executionOperationId) as { body: string } | undefined;
          const original = execution
            ? commandExecutionRequestSchema.parse(JSON.parse(execution.body))
            : null;
          if (
            original &&
            (original.commandDigest !== body.commandDigest ||
              original.policyDecisionId !== body.policyDecisionId)
          )
            return reply
              .code(409)
              .send({ error: { code: "command_operation_conflict" } });
        }
        try {
          await admit(
            {
              ...body,
              ...(body.version === "command-execution-v1"
                ? { executionBodyDigest: auth.bodyDigest }
                : {}),
            },
            auth.nonce,
            () => {
              const existing = state
                .prepare("SELECT digest,action FROM operations WHERE id=?")
                .get(body.requestOperationId) as
                { digest: string; action: string } | undefined;
              if (
                existing &&
                (existing.digest !== auth.bodyDigest ||
                  existing.action !== action)
              )
                throw new Error("command_operation_conflict");
              state
                .prepare(
                  "INSERT OR IGNORE INTO operations(id, execution_id, action, digest, body) VALUES (?, ?, ?, ?, ?)",
                )
                .run(
                  body.requestOperationId,
                  body.executionOperationId,
                  action,
                  auth.bodyDigest,
                  raw,
                );
            },
          );
        } catch {
          return reply
            .code(409)
            .send({ error: { code: "command_operation_conflict" } });
        }
        const prior = state
          .prepare("SELECT * FROM operations WHERE id = ?")
          .get(body.requestOperationId) as {
          digest: string;
          action: string;
          result: string | null;
          verification_digest: string | null;
        };
        if (prior.digest !== auth.bodyDigest || prior.action !== action)
          return reply
            .code(409)
            .send({ error: { code: "command_operation_conflict" } });
        if (body.version === "command-cancellation-v1") {
          const workbench = state
            .prepare(
              "SELECT body,result FROM operations WHERE id=? AND action IN ('workbench','workbench_guest')",
            )
            .get(body.executionOperationId);
          if (workbench && typeof workbench.body === "string") {
            const original = workbenchExecutionRequestSchema.parse(
              JSON.parse(workbench.body),
            );
            if (
              original.commandDigest !== body.commandDigest ||
              original.policyDecisionId !== body.policyDecisionId
            )
              return reply.code(409).send();
            if (prior.result) return JSON.parse(prior.result) as unknown;
            const outcome = await withCommandLock(
              root,
              `workbench-launch:${body.executionOperationId}`,
              async () => {
                const original = workbenchOperation(body.executionOperationId);
                if (original?.result)
                  return {
                    state: original.verification_digest
                      ? "started"
                      : "not_started",
                  };
                if (original?.dispatched && !original.verification_digest)
                  return { state: "unknown" };
                if (!original?.verification_digest)
                  return { state: "not_started" };
                return options?.workbench?.cancel(body);
              },
            );
            if (!outcome || outcome.state === "unknown")
              return reply.code(503).send();
            const response = {
              accepted: true,
              started: outcome.state === "started",
            };
            state
              .prepare("UPDATE operations SET result=? WHERE id=?")
              .run(JSON.stringify(response), body.requestOperationId);
            return response;
          }
        }
        if (body.version === "command-cancellation-v1")
          await sources.fence(body.executionOperationId);
        if (prior?.result) {
          let cached = JSON.parse(prior.result) as unknown;
          if (body.version === "command-execution-v1") {
            const response = commandExecutionResponseSchema.parse(cached);
            if (
              response.version === "command-result-v1" &&
              response.cleanup === "completed" &&
              response.sourceCleanup !== "completed"
            ) {
              cached = await collectSourceCleanup(response);
              state
                .prepare("UPDATE operations SET result = ? WHERE id = ?")
                .run(JSON.stringify(cached), body.requestOperationId);
            } else if (
              response.version === "command-result-v1" &&
              response.cleanup === "failed" &&
              response.sourceCleanup !== "completed" &&
              prior.verification_digest &&
              options?.runtime
            ) {
              const recovered = await options.runtime.recover(
                body,
                prior.verification_digest,
              );
              if (recovered) {
                const latest = await collectSourceCleanup(
                  runtimeReceipt(body, prior.verification_digest, recovered),
                );
                cached = { ...response, sourceCleanup: latest.sourceCleanup };
                state
                  .prepare("UPDATE operations SET result = ? WHERE id = ?")
                  .run(JSON.stringify(cached), body.requestOperationId);
              }
            } else if (
              response.version === "command-not-started-v1" &&
              response.sourceCleanup &&
              response.sourceCleanup !== "completed"
            ) {
              cached = {
                ...response,
                sourceCleanup: await sources.cleanup(
                  body.executionOperationId,
                  true,
                ),
              };
              state
                .prepare("UPDATE operations SET result = ? WHERE id = ?")
                .run(JSON.stringify(cached), body.requestOperationId);
            }
          }
          return cached;
        }
        if (body.version === "command-execution-v1") {
          const cancellation = state
            .prepare(
              "SELECT body FROM operations WHERE execution_id = ? AND action = 'cancel' AND json_extract(result, '$.started') = 0",
            )
            .get(body.executionOperationId) as { body: string } | undefined;
          if (cancellation) {
            const stop = commandCancellationRequestSchema.parse(
              JSON.parse(cancellation.body),
            );
            if (
              stop.commandDigest !== body.commandDigest ||
              stop.policyDecisionId !== body.policyDecisionId
            )
              return reply
                .code(409)
                .send({ error: { code: "command_operation_conflict" } });
            await recordNotStarted(body.executionOperationId, "cancelled");
            const terminal = state
              .prepare("SELECT result FROM operations WHERE id = ?")
              .get(body.requestOperationId) as { result: string };
            return JSON.parse(terminal.result) as unknown;
          }
        }
        if (body.version === "command-cancellation-v1") {
          const execution = state
            .prepare(
              "SELECT verification_digest, result FROM operations WHERE id = ? AND action = 'execute'",
            )
            .get(body.executionOperationId) as
            | { verification_digest: string | null; result: string | null }
            | undefined;
          if (execution?.result) {
            const terminal = commandExecutionResponseSchema.parse(
              JSON.parse(execution.result),
            );
            const result = {
              accepted: true,
              started: terminal.version === "command-result-v1",
            };
            state
              .prepare("UPDATE operations SET result = ? WHERE id = ?")
              .run(JSON.stringify(result), body.requestOperationId);
            return result;
          }
          if (!execution?.verification_digest) {
            {
              const outcome = (await options?.runtime
                ?.cancel(body)
                .catch(() => ({ state: "unknown" as const }))) ?? {
                state: "unknown" as const,
              };
              if (outcome.state === "unknown")
                return reply
                  .code(503)
                  .send({ error: { code: "command_operation_unavailable" } });
              if (outcome.state === "started") {
                const result = { accepted: true, started: true };
                state
                  .prepare("UPDATE operations SET result=? WHERE id=?")
                  .run(JSON.stringify(result), body.requestOperationId);
                return result;
              }
            }
            const result = { accepted: true, started: false };
            state
              .prepare("UPDATE operations SET result = ? WHERE id = ?")
              .run(JSON.stringify(result), body.requestOperationId);
            await recordNotStarted(body.executionOperationId, "cancelled");
            return result;
          }
        }
        const cached = state
          .prepare("SELECT result FROM operations WHERE id = ?")
          .get(body.requestOperationId) as { result: string | null };
        if (cached.result) return JSON.parse(cached.result) as unknown;
        if (!active.has(body.requestOperationId)) {
          const work = (async () => {
            let result: unknown;
            if (body.version === "command-execution-v1") {
              if (
                (await digestCommandRequest(body.command)) !==
                body.commandDigest
              )
                throw new Error("command_digest_mismatch");
              const preparationFence = state
                .prepare(
                  "SELECT body FROM preparation_fences WHERE execution_id = ?",
                )
                .get(body.executionOperationId) as { body: string } | undefined;
              if (preparationFence) {
                const failure = commandSourceFailureSchema.parse(
                  JSON.parse(preparationFence.body),
                );
                const fenced = (await options?.runtime?.fenceStart(body)) ?? {
                  state: "unknown" as const,
                };
                if (fenced.state === "not_started") {
                  const sourceCleanup = await sources.cleanup(
                    body.executionOperationId,
                    true,
                  );
                  const rejected = commandNotStartedSchema.parse({
                    version: "command-not-started-v1",
                    executionOperationId: body.executionOperationId,
                    commandDigest: body.commandDigest,
                    signedBodyDigest: auth.bodyDigest,
                    reason: failure.reason,
                    descriptorDigest: failure.descriptorDigest,
                    sourceCleanup,
                  });
                  state
                    .prepare(
                      "UPDATE operations SET result = ? WHERE id = ? AND result IS NULL",
                    )
                    .run(JSON.stringify(rejected), body.requestOperationId);
                  return rejected;
                }
                if (fenced.state !== "started" || !prior.verification_digest)
                  throw new Error("command_runtime_state_unresolved");
                const receipt = await options!.runtime!.recover(
                  body,
                  prior.verification_digest,
                );
                if (!receipt)
                  throw new Error("command_runtime_collection_pending");
                const validated = await collectSourceCleanup(
                  runtimeReceipt(body, prior.verification_digest, receipt),
                );
                state
                  .prepare(
                    "UPDATE operations SET result = ? WHERE id = ? AND result IS NULL",
                  )
                  .run(JSON.stringify(validated), body.requestOperationId);
                return validated;
              }
              // Recovery cannot create a sandbox. It may collect an existing
              // operation after cancellation or access changed during execution.
              const revocationId = `revocation:${body.executionOperationId}`;
              const revoked = state
                .prepare(
                  "SELECT id FROM operations WHERE id = ? AND action = 'revoke'",
                )
                .get(revocationId);
              let recovered = prior.verification_digest
                ? await options!.runtime!.recover(
                    body,
                    prior.verification_digest,
                  )
                : null;
              const history = recovered
                ? { state: "existing" as const }
                : await reconciliationWindow(
                    options?.runtime?.reconcile(body) ??
                      Promise.resolve({ state: "unknown" as const }),
                    { state: "unknown" as const },
                  );
              let verification = recovered
                ? {
                    verified: true as const,
                    verificationDigest: prior.verification_digest!,
                  }
                : revoked
                  ? { verified: false as const }
                  : commandVerificationOutcomeSchema.parse(
                      await options!.verifyDecision!(
                        body.policyDecisionId,
                        body.executionOperationId,
                        auth.bodyDigest,
                      ),
                    );
              if (!verification.verified) {
                // This private, non-UUID identity cannot collide with a signed
                // request. Keep the revocation across crashes and access changes.
                state
                  .prepare(
                    "INSERT OR IGNORE INTO operations(id, execution_id, action, digest, body) VALUES (?, ?, 'revoke', ?, ?)",
                  )
                  .run(
                    revocationId,
                    body.executionOperationId,
                    auth.bodyDigest,
                    raw,
                  );
                await sources.fence(body.executionOperationId);
                const rejected = commandNotStartedSchema.parse({
                  version: "command-not-started-v1",
                  executionOperationId: body.executionOperationId,
                  commandDigest: body.commandDigest,
                  signedBodyDigest: auth.bodyDigest,
                  reason: "verification_denied",
                  sourceCleanup: "pending",
                });
                // Pair authoritative absence with the journal's no-grant CAS.
                // Unknown history is never converted into a no-start receipt.
                if (history.state === "safe_to_create")
                  state
                    .prepare(
                      "UPDATE operations SET result = ? WHERE id = ? AND verification_digest IS NULL AND result IS NULL",
                    )
                    .run(JSON.stringify(rejected), body.requestOperationId);
                const terminal = state
                  .prepare(
                    "SELECT result, verification_digest FROM operations WHERE id = ?",
                  )
                  .get(body.requestOperationId) as {
                  result: string | null;
                  verification_digest: string | null;
                };
                if (terminal.result)
                  return JSON.parse(terminal.result) as unknown;
                if (!terminal.verification_digest)
                  throw new Error("command_runtime_state_unresolved");
                const fenced = await options!.runtime!.fenceStart(body);
                if (fenced.state === "not_started") {
                  state
                    .prepare(
                      "UPDATE operations SET result = ? WHERE id = ? AND result IS NULL",
                    )
                    .run(JSON.stringify(rejected), body.requestOperationId);
                  return JSON.parse(
                    (
                      state
                        .prepare("SELECT result FROM operations WHERE id = ?")
                        .get(body.requestOperationId) as { result: string }
                    ).result,
                  ) as unknown;
                }
                if (fenced.state !== "started")
                  throw new Error("command_runtime_state_unresolved");
                recovered = await options!.runtime!.recover(
                  body,
                  terminal.verification_digest,
                );
                if (!recovered)
                  throw new Error("command_runtime_collection_pending");
                // A real prior execution retains its original attestation for
                // collection only. Denial never authorizes another execute call.
                verification = {
                  verified: true,
                  verificationDigest: terminal.verification_digest,
                };
              }
              // Readiness gates allocation, not historical recovery, explicit
              // denial, or the runtime's authoritative cancellation fence.
              if (!recovered && !(await available()))
                throw new Error("runtime_unavailable");
              if (!recovered && history.state !== "safe_to_create")
                throw new Error("command_runtime_state_unresolved");
              const prepared = recovered
                ? null
                : await sources.recoverExecution(body);
              if (!recovered && !prepared)
                return commandPreparationRequiredSchema.parse({
                  version: "command-preparation-required-v1",
                  executionOperationId: body.executionOperationId,
                  commandDigest: body.commandDigest,
                  signedBodyDigest: auth.bodyDigest,
                });
              const granted = recovered
                ? null
                : state
                    .prepare(
                      "UPDATE operations SET verification_digest = ? WHERE id = ? AND result IS NULL AND NOT EXISTS (SELECT 1 FROM operations stop WHERE stop.execution_id = ? AND stop.action IN ('cancel', 'revoke'))",
                    )
                    .run(
                      verification.verificationDigest,
                      body.requestOperationId,
                      body.executionOperationId,
                    );
              if (granted && Number(granted.changes) === 0) {
                const terminal = state
                  .prepare("SELECT result FROM operations WHERE id = ?")
                  .get(body.requestOperationId) as { result: string | null };
                if (terminal.result)
                  return JSON.parse(terminal.result) as unknown;
                throw new Error("command_cancelled_before_start");
              }
              result = commandResultSchema.parse(
                recovered ??
                  (await options!.runtime!.execute(
                    body,
                    verification.verificationDigest,
                    prepared!,
                    async (create) => {
                      try {
                        return await sources.lock(
                          body.executionOperationId,
                          async () => {
                            if (!(await sources.recoverExecution(body, true)))
                              throw new Error(
                                "command_source_publication_unresolved",
                              );
                            if (
                              state
                                .prepare(
                                  "SELECT execution_id FROM preparation_fences WHERE execution_id = ?",
                                )
                                .get(body.executionOperationId) ||
                              state
                                .prepare(
                                  "SELECT id FROM operations WHERE execution_id = ? AND action IN ('cancel', 'revoke')",
                                )
                                .get(body.executionOperationId)
                            )
                              throw new Error("command_cancelled_before_start");
                            if (
                              (
                                state
                                  .prepare(
                                    "SELECT result FROM operations WHERE id = ?",
                                  )
                                  .get(body.executionOperationId) as {
                                  result: string | null;
                                }
                              ).result
                            )
                              throw new Error("command_already_finished");
                            const current =
                              commandVerificationOutcomeSchema.parse(
                                await options!.verifyDecision!(
                                  body.policyDecisionId,
                                  body.executionOperationId,
                                  auth.bodyDigest,
                                ),
                              );
                            if (
                              !current.verified ||
                              current.verificationDigest !==
                                verification.verificationDigest
                            ) {
                              state
                                .prepare(
                                  "INSERT OR IGNORE INTO operations(id, execution_id, action, digest, body) VALUES (?, ?, 'revoke', ?, ?)",
                                )
                                .run(
                                  `revocation:${body.executionOperationId}`,
                                  body.executionOperationId,
                                  auth.bodyDigest,
                                  raw,
                                );
                              throw new Error("command_authority_invalid");
                            }
                            return create();
                          },
                        );
                      } catch (error) {
                        if (
                          state
                            .prepare(
                              "SELECT id FROM operations WHERE id = ? AND action = 'revoke'",
                            )
                            .get(`revocation:${body.executionOperationId}`)
                        )
                          await sources.fence(body.executionOperationId);
                        throw error;
                      }
                    },
                  )),
              );
              result = await collectSourceCleanup(
                runtimeReceipt(body, verification.verificationDigest, result),
              );
            } else {
              const cancellation = await options!.runtime!.cancel(body);
              if (
                cancellation.state !== "not_started" &&
                cancellation.state !== "started"
              )
                throw new Error("command_runtime_state_unresolved");
              const retained = state
                .prepare(
                  "SELECT result FROM operations WHERE id = ? AND action = 'execute'",
                )
                .get(body.executionOperationId) as
                { result: string | null } | undefined;
              const hasReceipt = Boolean(
                retained?.result &&
                commandExecutionResponseSchema.parse(
                  JSON.parse(retained.result),
                ).version === "command-result-v1",
              );
              if (cancellation.state === "not_started" && !hasReceipt)
                await recordNotStarted(body.executionOperationId, "cancelled");
              result = {
                accepted: true,
                started: hasReceipt || cancellation.state === "started",
              };
            }
            state
              .prepare(
                "UPDATE operations SET result = ? WHERE id = ? AND result IS NULL",
              )
              .run(JSON.stringify(result), body.requestOperationId);
            return JSON.parse(
              (
                state
                  .prepare("SELECT result FROM operations WHERE id = ?")
                  .get(body.requestOperationId) as { result: string }
              ).result,
            ) as unknown;
          })();
          active.set(body.requestOperationId, work);
          void work
            .finally(() => active.delete(body.requestOperationId))
            .catch(() => {});
        }
        try {
          return await active.get(body.requestOperationId);
        } catch (error) {
          const terminal = state
            .prepare("SELECT result FROM operations WHERE id = ?")
            .get(body.requestOperationId) as { result: string | null };
          if (terminal.result) return JSON.parse(terminal.result) as unknown;
          reportException(error, {
            requestId: request.id,
            operationId: body.executionOperationId,
          });
          return reply
            .code(503)
            .send({ error: { code: "command_operation_unavailable" } });
        }
      });
    }
  });
}
