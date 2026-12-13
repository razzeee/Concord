import { and, eq, sql } from "drizzle-orm";
import { Agent, fetch as runnerFetch } from "undici";
import {
  analysisSessions,
  commandExecutions,
  type createDatabase,
} from "@concord/database";
import {
  commandCancellationRequestSchema,
  commandCancellationResponseSchema,
  commandExecutionResponseSchema,
  commandJobSchema,
  type CommandCancellationRequest,
  type CommandExecutionRequest,
  type CommandExecutionResponse,
} from "@concord/contracts";
import {
  prepareCommandExecution,
  recordWorkbenchRecoveryBlocker,
  finishCommandExecution,
  finishUnstartedCommandCancellation,
  finishUnstartedCommandExecution,
} from "@concord/commands/execution";
import {
  signCommandRequest,
  verifyWorkbenchReceipt,
  readRunnerCapabilities,
  type CommandSigningKey,
} from "@concord/commands/protocol";
import { commandBodyDigest } from "@concord/commands/protocol";
import {
  commandSourcePreparationResponseSchema,
  commandSourceFailureResultSchema,
  type CommandSourcePreparation,
  type CommandSourcePreparationResponse,
  type CommandSourceFailure,
  type CommandSourceFailureResult,
} from "@concord/contracts";
import {
  readCommandSourceTarget,
  selectCommandSourceCredentials,
  recordCommandSourceDelivery,
  finishCommandSourceDelivery,
  retryCommandSourceDelivery,
  failCommandSources,
  recordCommandSourceReconciliation,
  queueCommandSourceRetry,
  commandSourceAttemptActive,
  CommandSourceCredentialError,
} from "@concord/commands/source-preparation";
import { readCommandExecutionForRecovery } from "@concord/commands/execution";
import { decryptRepositoryCredential } from "@concord/git";
import {
  commandResultSchema,
  commandNotStartedSchema,
  type CommandNotStarted,
  type WorkbenchExecutionRequest,
  type CommandResult,
} from "@concord/contracts";
import { commandRequests } from "@concord/database";

type Database = Omit<ReturnType<typeof createDatabase>["db"], "$client">;
export interface CommandRunnerClient {
  workbenchAvailable?(): Promise<boolean>;
  executeWorkbench?(
    body: WorkbenchExecutionRequest,
  ): Promise<CommandResult | CommandNotStarted>;
  recoverWorkbench?(
    body: WorkbenchExecutionRequest,
  ): Promise<CommandResult | CommandNotStarted>;
  available(): Promise<boolean>;
  execute(body: CommandExecutionRequest): Promise<CommandExecutionResponse>;
  cancel(body: CommandCancellationRequest): Promise<{ started: boolean }>;
  prepare(
    body: CommandSourcePreparation,
  ): Promise<CommandSourcePreparationResponse>;
  failPreparation(
    body: CommandSourceFailure,
  ): Promise<CommandSourceFailureResult>;
}

const executionTimeout = 360_000;
const runnerDispatcher = new Agent({ headersTimeout: executionTimeout });

export function createCommandRunnerClient(
  url: string,
  token: string,
  key?: CommandSigningKey,
): CommandRunnerClient {
  async function send(
    route: string,
    input:
      | CommandExecutionRequest
      | WorkbenchExecutionRequest
      | CommandCancellationRequest
      | CommandSourcePreparation
      | CommandSourceFailure,
  ) {
    if (!key) throw new Error("command_signing_unavailable");
    const body = JSON.stringify(input);
    const preparation =
      input.version === "command-source-preparation-v1" ||
      input.version === "command-source-failure-v1";
    const response = await runnerFetch(new URL(route, url), {
      dispatcher: runnerDispatcher,
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        ...signCommandRequest({ ...input, method: "POST", route, body }, key),
      },
      body,
      signal: AbortSignal.timeout(
        preparation
          ? input.version === "command-source-failure-v1"
            ? 30_000
            : 250_000
          : executionTimeout,
      ),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      if (route === "/commands/workbench-executions/recover") {
        if (response.status === 404)
          throw new Error("workbench_operation_missing");
        if (response.status === 424)
          throw new Error("workbench_journal_unavailable");
      }
      throw new Error("command_runner_unavailable");
    }
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.byteLength;
      if (bytes > (preparation ? 65_536 : 96 * 1024 * 1024))
        throw new Error("command_result_too_large");
      chunks.push(chunk);
    }
    const text = Buffer.concat(chunks).toString("utf8");
    if (input.version === "workbench-execution-v1")
      verifyWorkbenchReceipt(
        key.key,
        commandBodyDigest(body),
        text,
        response.headers.get("x-concord-receipt"),
      );
    return JSON.parse(text) as unknown;
  }
  return {
    workbenchAvailable: async () => {
      if (!key) return false;
      const capabilities = await readRunnerCapabilities(url, token, 10000);
      if (!capabilities) throw new Error("command_runner_unavailable");
      return capabilities.workbenchExecution === true;
    },
    executeWorkbench: async (body) =>
      commandResultSchema
        .or(commandNotStartedSchema)
        .parse(await send("/commands/workbench-executions", body)),
    recoverWorkbench: async (body) =>
      commandResultSchema
        .or(commandNotStartedSchema)
        .parse(await send("/commands/workbench-executions/recover", body)),
    available: async () => {
      if (!key) return false;
      try {
        return (
          (await readRunnerCapabilities(url, token, 10000))?.execution === true
        );
      } catch {
        return false;
      }
    },
    execute: async (body) =>
      commandExecutionResponseSchema.parse(
        await send("/commands/executions", body),
      ),
    prepare: async (body) =>
      commandSourcePreparationResponseSchema.parse(
        await send(
          `/commands/executions/${body.executionOperationId}/prepare`,
          body,
        ),
      ),
    failPreparation: async (body) =>
      commandSourceFailureResultSchema.parse(
        await send(
          `/commands/executions/${body.executionOperationId}/prepare/fail`,
          body,
        ),
      ),
    cancel: async (body) => {
      const response = commandCancellationResponseSchema.parse(
        await send(
          `/commands/executions/${body.executionOperationId}/cancel`,
          body,
        ),
      );
      return { started: response.started };
    },
  };
}

export type WorkbenchCommandNotifier = (commandId: string) => Promise<void>;

export async function notifyWorkbenchCommandBestEffort(
  notifyWorkbenchCommand: WorkbenchCommandNotifier | undefined,
  commandId: string,
  contextLabel: string,
): Promise<void> {
  if (!notifyWorkbenchCommand) return;
  await notifyWorkbenchCommand(commandId).catch((error) => {
    console.warn(
      `Failed to notify API for ${contextLabel} Workbench command ${commandId}:`,
      error instanceof Error ? error.message : String(error),
    );
  });
}

export function createHttpWorkbenchCommandNotifier(
  apiBaseUrl: string,
  internalToken: string,
): WorkbenchCommandNotifier {
  const base = apiBaseUrl.replace(/\/+$/, "");
  return async (commandId: string) => {
    const response = await fetch(
      `${base}/api/internal/workbench/commands/${commandId}/notify`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${internalToken}`,
          "Content-Type": "application/json",
        },
        body: "{}",
        signal: AbortSignal.timeout(30_000),
      },
    );
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(
        `API Workbench command notify failed (${response.status}): ${text.slice(0, 200)}`,
      );
    }
  };
}

export async function processCommandExecution(
  db: Database,
  input: unknown,
  runner: CommandRunnerClient | undefined,
  encryptionKey?: string,
  notifyWorkbenchCommand?: WorkbenchCommandNotifier,
  retryCount = 0,
) {
  const job = commandJobSchema.parse(input);
  const [execution] = await db
    .select({
      state: commandExecutions.state,
      workbench: sql<boolean>`${commandRequests.workbenchCapture} is not null`,
    })
    .from(commandExecutions)
    .innerJoin(
      commandRequests,
      eq(commandRequests.id, commandExecutions.commandId),
    )
    .where(
      and(
        eq(commandExecutions.operationId, job.operationId),
        eq(commandExecutions.workspaceId, job.workspaceId),
        eq(commandExecutions.analysisSessionId, job.analysisSessionId),
        eq(commandExecutions.attemptId, job.attemptId),
        eq(commandExecutions.commandId, job.commandId),
        eq(commandExecutions.policyDecisionId, job.policyDecisionId),
      ),
    );
  if (!execution) return;
  if (!["queued", "running"].includes(execution.state)) {
    if (execution.workbench) await notifyWorkbenchCommand?.(job.commandId);
    return;
  }
  // Readiness gates new starts, not recovery of an already durable operation.
  // The runner can return a cached terminal receipt while its runtime is down.
  if (
    execution.state === "queued" &&
    !execution.workbench &&
    !(await runner?.available())
  )
    throw new Error("command_runtime_unavailable");
  const unavailable =
    execution.workbench &&
    execution.state === "queued" &&
    !(
      runner?.executeWorkbench &&
      (await runner.workbenchAvailable?.().catch((error: unknown) => {
        if (retryCount < 3) throw error;
        return false;
      }))
    );
  const body = await prepareCommandExecution(db, job, {
    workbenchUnavailable: unavailable,
    workbenchStartOnly: execution.workbench && execution.state === "queued",
  });
  if (!body) {
    if (execution.workbench) await notifyWorkbenchCommand?.(job.commandId);
    return;
  }
  if (!runner) throw new Error("command_runner_unavailable");
  if (body.version === "workbench-execution-v1") {
    const request =
      execution.state === "queued"
        ? runner.executeWorkbench
        : runner.recoverWorkbench;
    if (!request) throw new Error("command_runtime_unavailable");
    const result = await request(body).catch(async (error: unknown) => {
      const code = error instanceof Error ? error.message : "";
      await recordWorkbenchRecoveryBlocker(
        db,
        job,
        code === "workbench_operation_missing"
          ? "operation_missing"
          : code === "workbench_journal_unavailable"
            ? "journal_unavailable"
            : "dispatch_unconfirmed",
      );
      throw error;
    });
    if (result.version === "command-not-started-v1") {
      await finishUnstartedCommandExecution(db, job, result);
      await notifyWorkbenchCommand?.(job.commandId);
      return;
    }
    const finished = await finishCommandExecution(db, job, result);
    if (finished) await notifyWorkbenchCommand?.(job.commandId);
    return;
  }
  const target = await readCommandSourceTarget(db, job);
  if (target?.target.state === "failed") {
    await processCommandSourceReconciliation(db, job, runner);
    return;
  }
  let result = commandExecutionResponseSchema.parse(await runner.execute(body));
  if (result.version === "command-preparation-required-v1") {
    if (
      result.executionOperationId !== body.executionOperationId ||
      result.commandDigest !== body.commandDigest ||
      result.signedBodyDigest !== commandBodyDigest(JSON.stringify(body))
    )
      throw new Error("command_preparation_identity_invalid");
    if (!target) throw new Error("source_provenance_invalid");
    const expired = Date.now() >= target.target.deadlineAt.getTime();
    if (!expired && commandSourceAttemptActive(target.target)) return;
    if (
      target.target.descriptor.sources[1]!.availability !== "available" ||
      expired ||
      target.target.attempts >= target.target.attemptLimit
    ) {
      await failCommandSources(
        db,
        job,
        target.target.descriptor.sources[1]!.availability !== "available"
          ? "source_unavailable"
          : expired
            ? "source_deadline_exceeded"
            : "source_attempts_exhausted",
      );
      await processCommandSourceReconciliation(db, job, runner);
      return;
    }
    let preparation: CommandSourcePreparation | null;
    for (let selection = 0; ; selection++) {
      try {
        const selected = await selectCommandSourceCredentials(db, job);
        if (!selected) return;
        const credentials = selected.flatMap((source) => {
          if (!source.credentialEncrypted) return [];
          if (!encryptionKey)
            throw new CommandSourceCredentialError("unavailable");
          try {
            return [
              {
                kind: source.kind,
                connectionId: source.connectionId,
                credential: decryptRepositoryCredential(
                  source.credentialEncrypted,
                  encryptionKey,
                ),
              },
            ];
          } catch {
            throw new CommandSourceCredentialError("unavailable");
          }
        });
        preparation = await recordCommandSourceDelivery(
          db,
          job,
          credentials,
          selected,
        );
        break;
      } catch (error) {
        if (
          error instanceof CommandSourceCredentialError &&
          error.reason === "changed" &&
          selection < 2
        )
          continue;
        if (
          !(error instanceof CommandSourceCredentialError) ||
          error.reason !== "unavailable"
        )
          throw new Error("command_source_selection_unavailable");
        await failCommandSources(db, job, "source_credentials_unavailable");
        await processCommandSourceReconciliation(db, job, runner);
        return;
      }
    }
    if (!preparation) return;
    let response: CommandSourcePreparationResponse;
    try {
      response = commandSourcePreparationResponseSchema.parse(
        await runner.prepare(preparation),
      );
    } catch {
      throw new Error("command_source_delivery_unavailable");
    }
    if (
      response.requestOperationId !== preparation.requestOperationId ||
      response.executionOperationId !== preparation.executionOperationId ||
      response.commandDigest !== preparation.commandDigest ||
      response.executionBodyDigest !== preparation.executionBodyDigest ||
      response.descriptorDigest !== preparation.descriptorDigest ||
      response.policyDecisionId !== preparation.policyDecisionId ||
      response.preparationBodyDigest !==
        commandBodyDigest(JSON.stringify(preparation))
    )
      throw new Error("source_receipt_invalid");
    if (response.version === "command-source-delivery-failure-v1") {
      if (response.retryable)
        await retryCommandSourceDelivery(
          db,
          job,
          preparation.requestOperationId,
        );
      else
        await failCommandSources(
          db,
          job,
          response.reason,
          preparation.requestOperationId,
        );
      return;
    }
    if (!(await finishCommandSourceDelivery(db, job, preparation, response)))
      return;
    result = commandExecutionResponseSchema.parse(await runner.execute(body));
    if (result.version === "command-preparation-required-v1")
      throw new Error("command_source_publication_unresolved");
  }
  const latest = await readCommandSourceTarget(db, job);
  if (
    latest?.target.state === "failed" &&
    result.version === "command-not-started-v1" &&
    !result.reason.startsWith("source_")
  ) {
    await processCommandSourceReconciliation(db, job, runner);
    return;
  }
  if (result.version === "command-not-started-v1")
    await finishUnstartedCommandExecution(db, job, result);
  else await finishCommandExecution(db, job, result);
}

export async function processCommandSourceReconciliation(
  db: Database,
  input: unknown,
  runner: CommandRunnerClient,
) {
  const job = commandJobSchema.parse(input);
  const row = await readCommandSourceTarget(db, job);
  if (!row || row.target.reconciliation === "completed") return;
  const { target, execution } = row;
  if (target.state === "failed" && target.runtimeState !== "existing") {
    const failure = await failCommandSources(db, job, target.reason!);
    if (!failure) return;
    const result = commandSourceFailureResultSchema.parse(
      await runner.failPreparation(failure),
    );
    if (
      result.requestOperationId !== failure.requestOperationId ||
      result.executionOperationId !== failure.executionOperationId ||
      result.policyDecisionId !== failure.policyDecisionId ||
      result.commandDigest !== failure.commandDigest ||
      result.executionBodyDigest !== failure.executionBodyDigest ||
      result.descriptorDigest !== failure.descriptorDigest ||
      result.reason !== failure.reason ||
      result.failureBodyDigest !== commandBodyDigest(JSON.stringify(failure))
    )
      throw new Error("command_source_failure_identity_invalid");
    if (result.state === "not_started")
      await finishUnstartedCommandExecution(db, job, {
        version: "command-not-started-v1",
        executionOperationId: job.operationId,
        commandDigest: failure.commandDigest,
        signedBodyDigest: failure.executionBodyDigest,
        descriptorDigest: failure.descriptorDigest,
        reason: failure.reason,
        sourceCleanup: result.sourceCleanup,
      });
    await recordCommandSourceReconciliation(db, job, {
      runtimeState: result.state === "pending" ? "unknown" : result.state,
      sourceCleanup: result.sourceCleanup,
    });
    return;
  }
  const body = await readCommandExecutionForRecovery(db, job);
  if (!body) {
    await recordCommandSourceReconciliation(db, job);
    return;
  }
  let result: CommandExecutionResponse;
  try {
    result = commandExecutionResponseSchema.parse(await runner.execute(body));
  } catch {
    if (
      target.state !== "prepared" &&
      target.state !== "failed" &&
      (Date.now() >= target.deadlineAt.getTime() ||
        (target.attempts >= target.attemptLimit &&
          !commandSourceAttemptActive(target)))
    )
      await failCommandSources(
        db,
        job,
        Date.now() >= target.deadlineAt.getTime()
          ? "source_deadline_exceeded"
          : "source_attempts_exhausted",
      );
    await recordCommandSourceReconciliation(db, job);
    return;
  }
  if (result.version === "command-result-v1") {
    if (execution.state === "running")
      await finishCommandExecution(db, job, result);
    else if (
      result.executionOperationId !== job.operationId ||
      result.commandDigest !== execution.commandDigest ||
      result.verificationDigest !==
        commandBodyDigest(
          `command-verification-v1\n${job.policyDecisionId}\n${job.operationId}\n${execution.signedBodyDigest}`,
        )
    )
      throw new Error("command_result_identity_invalid");
    await recordCommandSourceReconciliation(db, job, {
      runtimeState: "existing",
      sourceCleanup: result.sourceCleanup ?? "pending",
    });
  } else if (result.version === "command-not-started-v1") {
    if (target.state === "failed" && !result.reason.startsWith("source_")) {
      await recordCommandSourceReconciliation(db, job);
      return;
    }
    await finishUnstartedCommandExecution(db, job, result);
    await recordCommandSourceReconciliation(db, job, {
      runtimeState: "not_started",
      sourceCleanup: result.sourceCleanup ?? "pending",
    });
  } else {
    if (
      result.executionOperationId !== job.operationId ||
      result.commandDigest !== execution.commandDigest ||
      result.signedBodyDigest !== execution.signedBodyDigest
    )
      throw new Error("command_preparation_identity_invalid");
    if (
      target.state !== "prepared" &&
      (Date.now() >= target.deadlineAt.getTime() ||
        (target.attempts >= target.attemptLimit &&
          !commandSourceAttemptActive(target)))
    )
      await failCommandSources(
        db,
        job,
        Date.now() >= target.deadlineAt.getTime()
          ? "source_deadline_exceeded"
          : "source_attempts_exhausted",
      );
    else if (!commandSourceAttemptActive(target))
      await queueCommandSourceRetry(db, job);
    await recordCommandSourceReconciliation(db, job);
  }
}

export async function processCommandCancellation(
  db: Database,
  input: unknown,
  runner: CommandRunnerClient,
  notifyWorkbenchCommand?: WorkbenchCommandNotifier,
) {
  const job = commandJobSchema.parse(input);
  const [execution] = await db
    .select({
      execution: commandExecutions,
      workbench: sql<boolean>`${commandRequests.workbenchCapture} is not null`,
    })
    .from(commandExecutions)
    .innerJoin(
      commandRequests,
      eq(commandRequests.id, commandExecutions.commandId),
    )
    .where(
      and(
        eq(commandExecutions.operationId, job.operationId),
        eq(commandExecutions.workspaceId, job.workspaceId),
        eq(commandExecutions.analysisSessionId, job.analysisSessionId),
        eq(commandExecutions.attemptId, job.attemptId),
        eq(commandExecutions.commandId, job.commandId),
        eq(commandExecutions.policyDecisionId, job.policyDecisionId),
      ),
    );
  if (
    !execution ||
    execution.execution.state !== "running" ||
    !execution.execution.cancellationOperationId
  )
    return;
  const [session] = await db
    .select()
    .from(analysisSessions)
    .where(eq(analysisSessions.id, execution.execution.analysisSessionId));
  if (!session?.cancellationRequestedAt) return;
  const result = await runner.cancel(
    commandCancellationRequestSchema.parse({
      version: "command-cancellation-v1",
      requestOperationId: execution.execution.cancellationOperationId,
      executionOperationId: execution.execution.operationId,
      policyDecisionId: execution.execution.policyDecisionId,
      commandDigest: execution.execution.commandDigest,
    }),
  );
  if (!result.started) {
    await finishUnstartedCommandCancellation(db, job);
    if (execution.workbench) {
      await notifyWorkbenchCommandBestEffort(
        notifyWorkbenchCommand,
        job.commandId,
        "cancelled",
      );
    }
  }
}
