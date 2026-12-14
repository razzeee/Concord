import { and, asc, eq, sql } from "drizzle-orm";
import { verifyRepositoryAccess } from "@concord/auth";
import {
  applicationIndexRuns,
  contextIndexRuns,
  repositoryConnections,
  repositoryRevisions,
  commandSourceTargets,
  commandSourceDeliveries,
  commandExecutions,
  analysisSessions,
  analysisSessionEvents,
  auditEvents,
  jobOutbox,
  type createDatabase,
} from "@concord/database";
import {
  commandSourceDescriptorSchema,
  digestCommandSourceDescriptor,
  commandSourcePreparationSchema,
  commandPreparationVerificationSchema,
  commandSourceFailureSchema,
  commandSourcePreparationResultSchema,
  type CommandExecutionRequest,
  type CommandJob,
  type CommandSourcePreparation,
  type CommandPreparationVerification,
  type CommandPreparationFailureReason,
  type CommandSourcePreparationResult,
} from "@concord/contracts";
import { commandBodyDigest } from "./protocol.js";

type Database = Omit<ReturnType<typeof createDatabase>["db"], "$client">;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

// Called only inside authoritative start, after repository rows are locked.
export async function freezeCommandSources(
  tx: Transaction,
  body: CommandExecutionRequest,
  startedAt: Date,
) {
  const sources = [];
  for (const kind of ["context", "code"] as const) {
    const pin = body.command.sources.find((source) => source.kind === kind)!;
    if (pin.availability === "unavailable") {
      sources.push(pin);
      continue;
    }
    const [connection] = await tx
      .select()
      .from(repositoryConnections)
      .where(
        and(
          eq(repositoryConnections.id, pin.connectionId),
          eq(repositoryConnections.workspaceId, body.command.workspaceId),
        ),
      );
    if (!connection || (kind === "context") !== (connection.kind === "context"))
      throw new Error("source_provenance_invalid");
    let url: string;
    if (kind === "code") {
      const [run] = await tx
        .select()
        .from(applicationIndexRuns)
        .where(
          and(
            eq(applicationIndexRuns.id, pin.snapshotId),
            eq(applicationIndexRuns.workspaceId, body.command.workspaceId),
            eq(applicationIndexRuns.connectionId, pin.connectionId),
            eq(applicationIndexRuns.sourceGeneration, pin.sourceGeneration),
            eq(applicationIndexRuns.revision, pin.revision),
            eq(applicationIndexRuns.status, "completed"),
          ),
        );
      if (!run) throw new Error("source_provenance_invalid");
      url = run.sourceUrl;
    } else {
      const [run] = await tx
        .select()
        .from(contextIndexRuns)
        .where(
          and(
            eq(contextIndexRuns.id, pin.snapshotId),
            eq(contextIndexRuns.workspaceId, body.command.workspaceId),
            eq(contextIndexRuns.connectionId, pin.connectionId),
            eq(contextIndexRuns.revision, pin.revision),
            eq(contextIndexRuns.status, "completed"),
          ),
        );
      const revisions = await tx
        .select({ url: repositoryRevisions.url })
        .from(repositoryRevisions)
        .where(
          and(
            eq(repositoryRevisions.connectionId, pin.connectionId),
            eq(repositoryRevisions.sourceGeneration, pin.sourceGeneration),
            eq(repositoryRevisions.revision, pin.revision),
          ),
        );
      if (
        !run ||
        !revisions.length ||
        new Set(revisions.map((row) => row.url)).size !== 1
      )
        throw new Error("source_provenance_invalid");
      url = revisions[0]!.url;
    }
    if (
      connection.deletedAt ||
      connection.sourceGeneration !== pin.sourceGeneration ||
      connection.url !== url ||
      connection.currentRevision !== pin.revision
    )
      throw new Error("source_provenance_invalid");
    sources.push({ ...pin, url });
  }
  const descriptor = commandSourceDescriptorSchema.parse({
    version: "command-source-descriptor-v1",
    workspaceId: body.command.workspaceId,
    analysisSessionId: body.command.analysisSessionId,
    attemptId: body.command.attemptId,
    commandRequestId: body.command.commandRequestId,
    executionId: body.executionId,
    executionOperationId: body.executionOperationId,
    sources,
  });
  await tx.insert(commandSourceTargets).values({
    workspaceId: descriptor.workspaceId,
    executionOperationId: body.executionOperationId,
    descriptor,
    descriptorDigest: await digestCommandSourceDescriptor(descriptor),
    createdAt: startedAt,
    updatedAt: startedAt,
    nextAttemptAt: startedAt,
    reconcileAt: startedAt,
    deadlineAt: new Date(startedAt.getTime() + 900_000),
  });
}

export const commandPreparationVerificationDigest = (
  value: CommandPreparationVerification,
) =>
  commandBodyDigest(
    `command-preparation-verification-v1\n${JSON.stringify(commandPreparationVerificationSchema.parse(value))}`,
  );

async function loadTarget(tx: Transaction, job: CommandJob, lock = false) {
  if (lock) {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`analysis-session:${job.analysisSessionId}`}))`,
    );
    await tx
      .select({ id: repositoryConnections.id })
      .from(repositoryConnections)
      .where(eq(repositoryConnections.workspaceId, job.workspaceId))
      .orderBy(asc(repositoryConnections.id))
      .for("share");
  }
  const query = tx
    .select({
      target: commandSourceTargets,
      execution: commandExecutions,
      session: analysisSessions,
    })
    .from(commandSourceTargets)
    .innerJoin(
      commandExecutions,
      eq(
        commandExecutions.operationId,
        commandSourceTargets.executionOperationId,
      ),
    )
    .innerJoin(
      analysisSessions,
      eq(analysisSessions.id, commandExecutions.analysisSessionId),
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
  return (await (lock ? query.for("update") : query))[0];
}

async function sourceEvent(
  tx: Transaction,
  job: CommandJob,
  row: NonNullable<Awaited<ReturnType<typeof loadTarget>>>,
  action: "prepared" | "failure_pending" | "cleanup_updated",
  metadata: {
    reason?: CommandPreparationFailureReason;
    sourceCleanup?: "pending" | "completed" | "failed";
  } = {},
  eventKey: string = action,
) {
  const [last] = await tx
    .select({
      sequence: sql<number>`coalesce(max(${analysisSessionEvents.sequence}), 0) + 1`,
    })
    .from(analysisSessionEvents)
    .where(eq(analysisSessionEvents.analysisSessionId, job.analysisSessionId));
  const message =
    action === "failure_pending"
      ? "Command source preparation failed; execution history and source cleanup are pending reconciliation"
      : action === "prepared"
        ? "Command sources prepared"
        : `Command source cleanup ${metadata.sourceCleanup}`;
  await tx.insert(analysisSessionEvents).values({
    workspaceId: job.workspaceId,
    analysisSessionId: job.analysisSessionId,
    attemptId: job.attemptId,
    sequence: last!.sequence,
    type: "progress",
    idempotencyKey: `${job.operationId}:source_${eventKey}`,
    payload: { type: "progress", message },
  });
  await tx.insert(auditEvents).values({
    workspaceId: job.workspaceId,
    actorId: row.session.requestedByUserId,
    action: `command.source_${action}`,
    targetType: "command",
    targetId: job.commandId,
    requestId: job.operationId,
    outcome: action === "failure_pending" ? "failed" : "succeeded",
    metadata: {
      commandDigest: row.execution.commandDigest,
      operationId: job.operationId,
      ...metadata,
    },
  });
}

export async function readCommandSourceTarget(db: Database, job: CommandJob) {
  return db.transaction((tx) => loadTarget(tx, job));
}

export function commandSourceAttemptActive(
  target: Pick<
    typeof commandSourceTargets.$inferSelect,
    "state" | "activeDeliveryId" | "nextAttemptAt"
  >,
  now = Date.now(),
) {
  return (
    target.state === "preparing" &&
    target.activeDeliveryId !== null &&
    target.nextAttemptAt.getTime() > now
  );
}

export type SelectedCommandCredential = {
  kind: "context" | "code";
  connectionId: string;
  credentialEncrypted: string | null;
};
export class CommandSourceCredentialError extends Error {
  constructor(readonly reason: "unavailable" | "changed") {
    super(`source_credentials_${reason}`);
  }
}
export async function selectCommandSourceCredentials(
  db: Database,
  job: CommandJob,
) {
  return db.transaction(async (tx) => {
    const row = await loadTarget(tx, job, true);
    if (
      !row ||
      row.target.state === "failed" ||
      row.session.cancellationRequestedAt ||
      !(await verifyRepositoryAccess(
        tx,
        row.session.requestedByUserId,
        job.workspaceId,
      ))
    )
      return null;
    const selected: SelectedCommandCredential[] = [];
    for (const source of row.target.descriptor.sources) {
      if (source.availability !== "available") continue;
      const [connection] = await tx
        .select()
        .from(repositoryConnections)
        .where(
          and(
            eq(repositoryConnections.workspaceId, job.workspaceId),
            eq(repositoryConnections.id, source.connectionId!),
          ),
        );
      if (
        !connection ||
        connection.deletedAt ||
        connection.sourceGeneration !== source.sourceGeneration ||
        connection.url !== source.url
      )
        throw new CommandSourceCredentialError("unavailable");
      selected.push({
        kind: source.kind,
        connectionId: connection.id,
        credentialEncrypted: connection.credentialEncrypted,
      });
    }
    return selected;
  });
}

export async function recordCommandSourceDelivery(
  db: Database,
  job: CommandJob,
  credentials: CommandSourcePreparation["credentials"],
  selected: SelectedCommandCredential[] = [],
) {
  return db.transaction(async (tx) => {
    const row = await loadTarget(tx, job, true);
    if (
      !row ||
      row.target.state === "failed" ||
      row.session.cancellationRequestedAt ||
      row.execution.state !== "running" ||
      !(await verifyRepositoryAccess(
        tx,
        row.session.requestedByUserId,
        job.workspaceId,
      ))
    )
      return null;
    const { target, execution } = row;
    for (const source of target.descriptor.sources.filter(
      (source) => source.availability === "available",
    )) {
      const choice = selected.find(
        (item) =>
          item.kind === source.kind &&
          item.connectionId === source.connectionId,
      );
      const [connection] = await tx
        .select()
        .from(repositoryConnections)
        .where(
          and(
            eq(repositoryConnections.workspaceId, job.workspaceId),
            eq(repositoryConnections.id, source.connectionId!),
          ),
        );
      if (
        !choice ||
        !connection ||
        connection.deletedAt ||
        connection.url !== source.url ||
        connection.sourceGeneration !== source.sourceGeneration
      )
        throw new CommandSourceCredentialError("unavailable");
      if (choice.credentialEncrypted !== connection.credentialEncrypted)
        throw new CommandSourceCredentialError("changed");
    }
    const bodyFor = (requestOperationId: string) =>
      commandSourcePreparationSchema.parse({
        version: "command-source-preparation-v1",
        requestOperationId,
        executionOperationId: job.operationId,
        policyDecisionId: job.policyDecisionId,
        commandDigest: execution.commandDigest,
        executionBodyDigest: execution.signedBodyDigest,
        descriptor: target.descriptor,
        descriptorDigest: target.descriptorDigest,
        credentials,
      });
    const deliveries = await tx
      .select()
      .from(commandSourceDeliveries)
      .where(
        and(
          eq(commandSourceDeliveries.executionOperationId, job.operationId),
          eq(commandSourceDeliveries.action, "prepare"),
        ),
      );
    const prior = deliveries.find(
      (delivery) =>
        ["in_flight", "prepared"].includes(delivery.state) &&
        commandBodyDigest(
          JSON.stringify(bodyFor(delivery.requestOperationId)),
        ) === delivery.bodyDigest,
    );
    const clock = await tx.execute<{ now: string }>(
      sql`select clock_timestamp() as now`,
    );
    const now = new Date(clock.rows[0]!.now);
    if (target.state === "prepared" && prior)
      return bodyFor(prior.requestOperationId);
    if (
      prior &&
      prior.requestOperationId === target.activeDeliveryId &&
      prior.state === "in_flight" &&
      now! < target.nextAttemptAt
    )
      return bodyFor(prior.requestOperationId);
    if (now! >= target.deadlineAt || target.attempts >= target.attemptLimit)
      return null;
    if (
      target.attempts > 0 &&
      now.getTime() - target.updatedAt.getTime() < 10_000 &&
      target.state === "preparing"
    )
      return null;
    if (now! < target.nextAttemptAt && target.state !== "preparing")
      return null;
    const body = bodyFor(prior?.requestOperationId ?? crypto.randomUUID());
    if (!prior)
      await tx.insert(commandSourceDeliveries).values({
        requestOperationId: body.requestOperationId,
        workspaceId: job.workspaceId,
        executionOperationId: job.operationId,
        descriptorDigest: target.descriptorDigest,
        bodyDigest: commandBodyDigest(JSON.stringify(body)),
        action: "prepare",
      });
    else
      await tx
        .update(commandSourceDeliveries)
        .set({ state: "in_flight", updatedAt: now })
        .where(
          eq(
            commandSourceDeliveries.requestOperationId,
            prior.requestOperationId,
          ),
        );
    await tx
      .update(commandSourceTargets)
      .set({
        state: "preparing",
        activeDeliveryId: body.requestOperationId,
        attempts: target.attempts + 1,
        nextAttemptAt: sql`clock_timestamp() + interval '250 seconds'`,
        updatedAt: now,
      })
      .where(eq(commandSourceTargets.executionOperationId, job.operationId));
    return body;
  });
}

export async function finishCommandSourceDelivery(
  db: Database,
  job: CommandJob,
  body: CommandSourcePreparation,
  input: CommandSourcePreparationResult,
) {
  const receipt = commandSourcePreparationResultSchema.parse(input);
  const verification = {
    requestOperationId: body.requestOperationId,
    executionOperationId: body.executionOperationId,
    policyDecisionId: body.policyDecisionId,
    commandDigest: body.commandDigest,
    executionBodyDigest: body.executionBodyDigest,
    descriptorDigest: body.descriptorDigest,
    preparationBodyDigest: commandBodyDigest(JSON.stringify(body)),
  };
  if (
    Object.entries(verification).some(
      ([key, value]) => receipt[key as keyof typeof verification] !== value,
    ) ||
    receipt.verificationDigest !==
      commandPreparationVerificationDigest(verification) ||
    JSON.stringify(receipt.sources) !==
      JSON.stringify(
        body.descriptor.sources.map(({ url: _url, ...source }) => source),
      )
  )
    throw new Error("source_receipt_invalid");
  return db.transaction(async (tx) => {
    const row = await loadTarget(tx, job, true);
    if (
      !row ||
      row.target.state === "failed" ||
      row.session.cancellationRequestedAt
    )
      return false;
    const [delivery] = await tx
      .select()
      .from(commandSourceDeliveries)
      .where(
        eq(commandSourceDeliveries.requestOperationId, body.requestOperationId),
      );
    if (
      !delivery ||
      delivery.executionOperationId !== job.operationId ||
      delivery.bodyDigest !== verification.preparationBodyDigest ||
      row.target.descriptorDigest !== receipt.descriptorDigest
    )
      throw new Error("source_receipt_invalid");
    await tx
      .update(commandSourceTargets)
      .set({ state: "prepared", receipt, updatedAt: new Date() })
      .where(eq(commandSourceTargets.executionOperationId, job.operationId));
    await tx
      .update(commandSourceDeliveries)
      .set({ state: "prepared", updatedAt: new Date() })
      .where(
        eq(commandSourceDeliveries.requestOperationId, body.requestOperationId),
      );
    if (row.target.state !== "prepared")
      await sourceEvent(tx, job, row, "prepared");
    return true;
  });
}

export async function retryCommandSourceDelivery(
  db: Database,
  job: CommandJob,
  requestOperationId: string,
) {
  await db.transaction(async (tx) => {
    const row = await loadTarget(tx, job, true);
    if (
      !row ||
      row.target.state !== "preparing" ||
      row.target.activeDeliveryId !== requestOperationId
    )
      return;
    await tx
      .update(commandSourceTargets)
      .set({
        state: "pending",
        nextAttemptAt: sql`clock_timestamp() + interval '10 seconds'`,
      })
      .where(eq(commandSourceTargets.executionOperationId, job.operationId));
    await tx
      .update(commandSourceDeliveries)
      .set({ state: "retryable_failure" })
      .where(
        eq(commandSourceDeliveries.requestOperationId, requestOperationId),
      );
  });
}

export async function failCommandSources(
  db: Database,
  job: CommandJob,
  reason: CommandPreparationFailureReason,
  deliveryId?: string,
) {
  return db.transaction(async (tx) => {
    const row = await loadTarget(tx, job, true);
    if (
      !row ||
      row.target.state === "prepared" ||
      (deliveryId && row.target.activeDeliveryId !== deliveryId)
    )
      return null;
    const { target, execution } = row;
    if (target.state !== "failed" && execution.state !== "running") return null;
    const clock = await tx.execute<{ now: string }>(
      sql`select clock_timestamp() as now`,
    );
    const now = new Date(clock.rows[0]!.now);
    if (
      target.state !== "failed" &&
      ((reason === "source_deadline_exceeded" && now < target.deadlineAt) ||
        (reason === "source_attempts_exhausted" &&
          (target.attempts < target.attemptLimit ||
            commandSourceAttemptActive(target, now.getTime()))))
    )
      return null;
    const body = commandSourceFailureSchema.parse({
      version: "command-source-failure-v1",
      requestOperationId: target.failureOperationId ?? crypto.randomUUID(),
      executionOperationId: job.operationId,
      policyDecisionId: job.policyDecisionId,
      commandDigest: execution.commandDigest,
      executionBodyDigest: execution.signedBodyDigest,
      descriptorDigest: target.descriptorDigest,
      reason: target.reason ?? reason,
    });
    if (target.state === "failed") return body;
    await tx
      .update(commandSourceTargets)
      .set({
        state: "failed",
        reason,
        failureOperationId: body.requestOperationId,
        reconciliation: "pending",
        reconcileAt: sql`clock_timestamp()`,
        updatedAt: new Date(),
      })
      .where(eq(commandSourceTargets.executionOperationId, job.operationId));
    await tx.insert(commandSourceDeliveries).values({
      requestOperationId: body.requestOperationId,
      workspaceId: job.workspaceId,
      executionOperationId: job.operationId,
      descriptorDigest: target.descriptorDigest,
      bodyDigest: commandBodyDigest(JSON.stringify(body)),
      action: "fail",
    });
    await tx
      .insert(jobOutbox)
      .values({ queue: "command-source-reconcile", payload: job });
    await sourceEvent(tx, job, row, "failure_pending", {
      reason,
      sourceCleanup: "pending",
    });
    return body;
  });
}

export async function queueCommandSourceRetry(db: Database, job: CommandJob) {
  await db.transaction(async (tx) => {
    const row = await loadTarget(tx, job, true);
    if (
      !row ||
      row.target.state === "failed" ||
      row.execution.state !== "running"
    )
      return;
    await tx.insert(jobOutbox).values({
      queue: "command-execute",
      payload: job,
      availableAt: row.target.nextAttemptAt,
    });
  });
}

export async function sweepCommandSourceReconciliation(db: Database) {
  return db.transaction(async (tx) => {
    const due = await tx
      .select({ target: commandSourceTargets, execution: commandExecutions })
      .from(commandSourceTargets)
      .innerJoin(
        commandExecutions,
        eq(
          commandExecutions.operationId,
          commandSourceTargets.executionOperationId,
        ),
      )
      .where(
        sql`${commandSourceTargets.reconciliation} = 'pending' and ${commandSourceTargets.reconcileAt} <= clock_timestamp() and (${commandSourceTargets.reconcileLeaseUntil} is null or ${commandSourceTargets.reconcileLeaseUntil} <= clock_timestamp())`,
      )
      .orderBy(asc(commandSourceTargets.reconcileAt))
      .limit(100)
      .for("update", { of: commandSourceTargets, skipLocked: true });
    for (const { target, execution } of due) {
      await tx
        .update(commandSourceTargets)
        .set({
          reconcileLeaseUntil: sql`clock_timestamp() + interval '7 minutes'`,
          reconcileGeneration: target.reconcileGeneration + 1,
        })
        .where(
          eq(
            commandSourceTargets.executionOperationId,
            target.executionOperationId,
          ),
        );
      await tx.insert(jobOutbox).values({
        queue: "command-source-reconcile",
        payload: {
          workspaceId: execution.workspaceId,
          analysisSessionId: execution.analysisSessionId,
          attemptId: execution.attemptId,
          commandId: execution.commandId,
          policyDecisionId: execution.policyDecisionId,
          operationId: execution.operationId,
        },
      });
    }
    return due.length;
  });
}

export async function recordCommandSourceReconciliation(
  db: Database,
  job: CommandJob,
  outcome?: {
    runtimeState: "unknown" | "existing" | "not_started";
    sourceCleanup: "pending" | "completed" | "failed";
  },
) {
  await db.transaction(async (tx) => {
    const row = await loadTarget(tx, job, true);
    if (!row || row.target.reconciliation === "completed") return;
    const attempts = row.target.reconciliationAttempts + 1;
    const cleanupAttempts =
      row.target.cleanupAttempts +
      (outcome?.sourceCleanup === "failed" ? 1 : 0);
    const slow =
      outcome?.sourceCleanup === "failed"
        ? cleanupAttempts >= 5
        : attempts >= 5;
    const completed =
      outcome?.sourceCleanup === "completed" &&
      !["queued", "running"].includes(row.execution.state);
    await tx
      .update(commandSourceTargets)
      .set({
        ...outcome,
        ...(outcome?.runtimeState === "unknown" &&
        row.target.runtimeState !== "unknown"
          ? { runtimeState: row.target.runtimeState }
          : {}),
        reconciliation: completed ? "completed" : "pending",
        reconciliationAttempts: attempts,
        cleanupAttempts,
        reconcileLeaseUntil: null,
        reconcileAt: sql`clock_timestamp() + ${slow ? 300 : 30} * interval '1 second'`,
      })
      .where(eq(commandSourceTargets.executionOperationId, job.operationId));
    if (outcome && outcome.sourceCleanup !== row.target.sourceCleanup)
      await sourceEvent(
        tx,
        job,
        row,
        "cleanup_updated",
        { sourceCleanup: outcome.sourceCleanup },
        `cleanup:${attempts}`,
      );
  });
}
