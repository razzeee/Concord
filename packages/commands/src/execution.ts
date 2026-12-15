import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { verifyRepositoryAccess } from "@concord/auth";
import {
  commandAccessPolicies,
  commandSourceTargets,
  commandSourceDeliveries,
} from "@concord/database";
import {
  commandPreparationVerificationSchema,
  commandSourceDescriptorSchema,
  digestCommandSourceDescriptor,
  type CommandPreparationVerification,
} from "@concord/contracts";
import {
  analysisSessionAttempts,
  analysisSessionEvents,
  analysisSessions,
  auditEvents,
  commandExecutions,
  commandPolicyDecisions,
  commandRequests,
  commandReviews,
  interactiveThreads,
  privateCommandResponses,
  type createDatabase,
  jobOutbox,
  repositoryConnections,
  workspaceMemberships,
  workspaces,
  workspaceAvailable,
} from "@concord/database";
import {
  commandExecutionRequestSchema,
  commandJobSchema,
  commandNotStartedSchema,
  commandObjectPrefix,
  commandPolicyDecisionSchema,
  commandRequestSchema,
  commandResultSchema,
  workbenchExecutionRequestSchema,
  type Capability,
  type CommandJob,
  type CommandNotStarted,
  type CommandResult,
} from "@concord/contracts";
import { decideCommand, decideWorkspaceAction } from "@concord/policy";
import { matchesRecordedRequest } from "./workbench-capture.js";
import { matchingThreadGrant } from "./grants.js";
import {
  collectBrowserCheck,
  blockBrowserCheckOnTransition,
} from "./browser-check.js";
import { createCommandArtifactStore } from "./artifact-store.js";
import { storyBrowserChecks } from "@concord/database";
import { commandBodyDigest } from "./protocol.js";
import {
  freezeCommandSources,
  commandPreparationVerificationDigest,
} from "./source-preparation.js";
import { hasOtherCommandReviewer } from "./review-access.js";
import {
  canDeliverPrivateResponse,
  openResponse,
  responseKey,
} from "./private-response.js";

type Database = Omit<ReturnType<typeof createDatabase>["db"], "$client">;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
async function load(tx: Transaction, operationId: string, lock: boolean) {
  const query = tx
    .select({
      execution: commandExecutions,
      command: commandRequests,
      decision: commandPolicyDecisions,
      session: analysisSessions,
      attempt: analysisSessionAttempts,
    })
    .from(commandExecutions)
    .innerJoin(
      commandRequests,
      eq(commandRequests.id, commandExecutions.commandId),
    )
    .innerJoin(
      commandPolicyDecisions,
      eq(commandPolicyDecisions.id, commandExecutions.policyDecisionId),
    )
    .innerJoin(
      analysisSessions,
      eq(analysisSessions.id, commandExecutions.analysisSessionId),
    )
    .innerJoin(
      analysisSessionAttempts,
      eq(analysisSessionAttempts.id, commandExecutions.attemptId),
    )
    .where(eq(commandExecutions.operationId, operationId));
  return (await (lock ? query.for("update") : query))[0];
}
type Loaded = NonNullable<Awaited<ReturnType<typeof load>>>;
function isBrowserCheckCommand(command: typeof commandRequests.$inferSelect) {
  return command.agentEventIdentity === `browser-check:${command.id}`;
}

async function authority(
  tx: Transaction,
  row: Loaded,
  checkAccess = true,
  lockAccess = false,
  checkAttempt = true,
) {
  const { command, decision, execution, session, attempt } = row;
  if (
    (command.requestedSecretName && command.requestedDestination) ||
    ((command.privateRequest ||
      command.requestedSecretName ||
      command.requestedDestination) &&
      (!execution.reviewId || command.workbenchCapture))
  )
    return null;
  const parsed = commandRequestSchema.safeParse(command.request);
  if (
    !parsed.success ||
    parsed.data.commandRequestId !== command.id ||
    parsed.data.workspaceId !== command.workspaceId ||
    parsed.data.analysisSessionId !== command.analysisSessionId ||
    parsed.data.attemptId !== command.attemptId ||
    parsed.data.generation !== command.generation ||
    command.requestedByUserId !== session.requestedByUserId ||
    !(await matchesRecordedRequest(command, parsed.data)) ||
    execution.commandDigest !== command.digest ||
    decision.commandDigest !== command.digest ||
    (checkAttempt && attempt.attemptNumber !== session.attemptCount)
  )
    return null;
  const policy = commandPolicyDecisionSchema.safeParse({
    outcome: decision.outcome,
    policyVersion: decision.policyVersion,
    ruleId: decision.ruleId,
    reason: decision.reason,
    limits: decision.limits,
  });
  if (
    !policy.success ||
    JSON.stringify(policy.data) !== JSON.stringify(decideCommand(parsed.data))
  )
    return null;
  const workspaceQuery = tx
    .select()
    .from(workspaces)
    .where(
      and(
        eq(workspaces.id, session.workspaceId),
        checkAccess ? workspaceAvailable(workspaces.id) : undefined,
      ),
    );
  const requesterQuery = tx
    .select()
    .from(workspaceMemberships)
    .where(
      and(
        eq(workspaceMemberships.workspaceId, session.workspaceId),
        eq(workspaceMemberships.userId, session.requestedByUserId),
      ),
    );
  const [workspace] = await (lockAccess
    ? workspaceQuery.for("share")
    : workspaceQuery);
  const [requester] = await (lockAccess
    ? requesterQuery.for("share")
    : requesterQuery);
  if (
    checkAccess &&
    (!workspace ||
      !(await verifyRepositoryAccess(
        tx,
        session.requestedByUserId,
        session.workspaceId,
      )) ||
      !session.capabilities.every((capability) =>
        workspace.capabilities.includes(capability),
      ) ||
      decideWorkspaceAction(
        requester?.roles ?? null,
        workspace.capabilities as Capability[],
        "engineering.use",
        workspace.archivedAt !== null,
      ).outcome !== "allow")
  )
    return null;
  const capture = command.workbenchCapture;
  if (capture && checkAccess) {
    const query = tx
      .select()
      .from(interactiveThreads)
      .where(
        and(
          eq(interactiveThreads.id, capture.threadId),
          eq(interactiveThreads.workspaceId, command.workspaceId),
          eq(interactiveThreads.status, "active"),
        ),
      );
    const [thread] = await (lockAccess ? query.for("share") : query);
    if (!thread || thread.personalRunnerId) return null;
    if (execution.reviewId) {
      const [approval] = await tx
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.workspaceId, command.workspaceId),
            eq(auditEvents.targetId, command.id),
            eq(auditEvents.action, "command.review_approved"),
            sql`${auditEvents.metadata}->>'reviewId' = ${execution.reviewId}`,
          ),
        );
      if (!approval || approval.metadata.commandDigest !== command.digest)
        return null;
      if (approval.metadata.autoApproved) {
        if (approval.metadata.permissionMode === "full_access") {
          if (thread.permissionMode !== "full_access") return null;
        } else {
          const grantId = approval.metadata.grantId;
          if (
            typeof grantId !== "string" ||
            !(await matchingThreadGrant(
              tx,
              command.workspaceId,
              capture,
              parsed.data.command,
              grantId,
            ))
          )
            return null;
        }
      }
    }
  }
  if (execution.reviewId) {
    const [review] = await tx
      .select()
      .from(commandReviews)
      .where(eq(commandReviews.id, execution.reviewId));
    if (
      !review ||
      review.outcome !== "approved" ||
      review.commandId !== command.id ||
      review.policyDecisionId !== decision.id ||
      review.commandDigest !== command.digest ||
      review.consumingOperationId !== execution.operationId ||
      !review.consumedAt ||
      !decision.expiresAt ||
      review.decidedAt >= decision.expiresAt ||
      review.consumedAt.getTime() !== review.decidedAt.getTime()
    )
      return null;
    if (checkAccess && review.reviewerUserId !== session.requestedByUserId) {
      const query = tx
        .select()
        .from(workspaceMemberships)
        .where(
          and(
            eq(workspaceMemberships.workspaceId, command.workspaceId),
            eq(workspaceMemberships.userId, review.reviewerUserId),
          ),
        );
      const [reviewer] = await (lockAccess ? query.for("share") : query);
      if (
        !workspace ||
        decideWorkspaceAction(
          reviewer?.roles ?? null,
          workspace.capabilities as Capability[],
          "reviews.manage",
          workspace.archivedAt !== null,
        ).outcome !== "allow" ||
        !(await verifyRepositoryAccess(
          tx,
          review.reviewerUserId,
          command.workspaceId,
        ))
      )
        return null;
    }
    if (
      command.privateRequest &&
      checkAccess &&
      (session.staleAt ||
        execution.cancellationOperationId ||
        decision.expiresAt.getTime() <= Date.now() ||
        !(await canDeliverPrivateResponse(
          tx,
          command,
          review.reviewerUserId,
          lockAccess,
        )))
    )
      return null;
    const requiresCrossUserReview = Boolean(
      command.requestedDestination || command.requestedSecretName,
    );
    if (
      requiresCrossUserReview &&
      review.reviewerUserId === session.requestedByUserId
    ) {
      if (
        await hasOtherCommandReviewer(
          tx,
          session.workspaceId,
          session.requestedByUserId,
        )
      )
        return null;
    }
  }
  const fields = {
    requestOperationId: execution.operationId,
    executionOperationId: execution.operationId,
    executionId: execution.id,
    command: parsed.data,
    commandDigest: command.digest,
    policyDecisionId: decision.id,
    policy: policy.data,
    reviewId: execution.reviewId,
    objectPrefix: commandObjectPrefix(
      command.workspaceId,
      command.analysisSessionId,
      command.id,
      execution.id,
    ),
  };
  if (command.workbenchCapture) {
    const { reviewDiff: _diff, ...capture } = command.workbenchCapture;
    return workbenchExecutionRequestSchema.parse({
      version: "workbench-execution-v1",
      requestedByUserId: command.requestedByUserId,
      ...fields,
      capture,
    });
  }
  if (
    command.privateRequest ||
    command.requestedDestination ||
    command.requestedSecretName
  ) {
    if (checkAccess && !command.privateRequest) {
      const query = tx
        .select()
        .from(commandAccessPolicies)
        .where(eq(commandAccessPolicies.workspaceId, command.workspaceId));
      const [policy] = await (lockAccess ? query.for("share") : query);
      if (
        !policy ||
        (command.requestedDestination &&
          !policy.destinations.includes(command.requestedDestination)) ||
        (command.requestedSecretName &&
          !policy.secretNames.includes(command.requestedSecretName)) ||
        !decision.expiresAt ||
        decision.expiresAt.getTime() <= Date.now()
      )
        return null;
    }
    const [approval] = await tx
      .select({ metadata: auditEvents.metadata })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.workspaceId, command.workspaceId),
          eq(auditEvents.targetId, command.id),
          eq(auditEvents.action, "command.review_approved"),
          sql`${auditEvents.metadata}->>'reviewId' = ${execution.reviewId}`,
        ),
      );
    if (
      !approval ||
      (approval.metadata.destination ?? null) !==
        command.requestedDestination ||
      (approval.metadata.secretName ?? null) !== command.requestedSecretName ||
      approval.metadata.commandDigest !== command.digest ||
      approval.metadata.operationId !== execution.operationId ||
      !decision.expiresAt
    )
      return null;
    const grant = {
      commandDigest: command.digest,
      reviewId: execution.reviewId,
      operationId: execution.operationId,
      expiresAt: decision.expiresAt.toISOString(),
    };
    return commandExecutionRequestSchema.parse({
      version: "command-execution-v1",
      ...fields,
      ...(command.privateRequest || command.requestedSecretName
        ? {
            secretGrant: {
              ...grant,
              name: command.requestedSecretName,
              executionId: execution.id,
            },
          }
        : {
            destinationGrant: {
              ...grant,
              origin: command.requestedDestination,
            },
          }),
    });
  }
  return commandExecutionRequestSchema.parse({
    version: "command-execution-v1",
    ...fields,
  });
}

async function transition(
  tx: Transaction,
  row: Loaded,
  action: string,
  metadata: Record<string, unknown> = {},
) {
  const { command, execution } = row;
  if (isBrowserCheckCommand(command))
    await blockBrowserCheckOnTransition(tx, command, action);
  const [last] = await tx
    .select({
      sequence: sql<number>`coalesce(max(${analysisSessionEvents.sequence}), 0) + 1`,
    })
    .from(analysisSessionEvents)
    .where(
      eq(analysisSessionEvents.analysisSessionId, command.analysisSessionId),
    );
  await tx.insert(analysisSessionEvents).values({
    workspaceId: command.workspaceId,
    analysisSessionId: command.analysisSessionId,
    attemptId: command.attemptId,
    sequence: last!.sequence,
    type: "progress",
    idempotencyKey: `${execution.operationId}:${action}`,
    payload: {
      type: "progress",
      message: `Command ${command.id}: ${action.replaceAll("_", " ")}`,
    },
  });
  await tx.insert(auditEvents).values({
    workspaceId: command.workspaceId,
    actorId: command.requestedByUserId,
    action: `command.${action}`,
    targetType: "command",
    targetId: command.id,
    requestId: execution.operationId,
    outcome: "succeeded",
    metadata: {
      commandDigest: command.digest,
      operationId: execution.operationId,
      ...metadata,
    },
  });
}

export async function prepareCommandExecution(
  db: Database,
  input: CommandJob,
  options: {
    workbenchUnavailable?: boolean;
    workbenchStartOnly?: boolean;
  } = {},
) {
  const job = commandJobSchema.parse(input);
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`analysis-session:${job.analysisSessionId}`}))`,
    );
    // Repository triggers write the session. Take repository rows first to avoid
    // deadlocking against a source movement that is waiting for the session row.
    await tx
      .select({ id: repositoryConnections.id })
      .from(repositoryConnections)
      .where(eq(repositoryConnections.workspaceId, job.workspaceId))
      .orderBy(asc(repositoryConnections.id))
      .for("share");
    const row = await load(tx, job.operationId, true);
    if (
      !row ||
      row.command.workspaceId !== job.workspaceId ||
      row.command.analysisSessionId !== job.analysisSessionId ||
      row.command.attemptId !== job.attemptId ||
      row.command.id !== job.commandId ||
      row.decision.id !== job.policyDecisionId ||
      !["queued", "running"].includes(row.execution.state)
    )
      return null;
    if (options.workbenchStartOnly && row.execution.state !== "queued")
      return null;
    const body = await authority(
      tx,
      row,
      row.execution.state === "queued",
      row.execution.state === "queued",
    );
    if (row.session.cancellationRequestedAt && row.execution.state === "queued")
      return null;
    const unavailable =
      row.execution.state === "queued" &&
      body?.version === "workbench-execution-v1" &&
      options.workbenchUnavailable;
    if (
      (row.execution.state === "queued" && row.session.staleAt) ||
      !body ||
      unavailable
    ) {
      const now = new Date(),
        stale = Boolean(row.session.staleAt);
      await tx
        .update(commandRequests)
        .set({
          status: stale ? "stale" : "failed",
          completedAt: now,
          updatedAt: now,
        })
        .where(eq(commandRequests.id, row.command.id));
      await tx
        .update(commandExecutions)
        .set({ state: "failed", stale, completedAt: now })
        .where(eq(commandExecutions.id, row.execution.id));
      const { action, ...reason } = stale
        ? {
            action: "stale",
            errorCode: "analysis_sources_stale",
            errorMessage: "Analysis sources changed",
          }
        : unavailable
          ? {
              action: "runner_unavailable",
              errorCode: "command_runtime_unavailable",
              errorMessage:
                "Workbench command execution is unavailable. The command did not run.",
            }
          : {
              action: "authority_rejected",
              errorCode: "command_authority_invalid",
              errorMessage: "Command authority is no longer valid",
            };
      const failure = {
        status: "failed" as const,
        completedAt: now,
        updatedAt: now,
        ...reason,
        errorRetryable: false,
      };
      await tx
        .update(analysisSessions)
        .set(failure)
        .where(eq(analysisSessions.id, row.session.id));
      await tx
        .update(analysisSessionAttempts)
        .set(failure)
        .where(eq(analysisSessionAttempts.id, row.attempt.id));
      await transition(tx, row, action);
      return null;
    }
    const digest = commandBodyDigest(JSON.stringify(body));
    if (row.execution.state === "running")
      return row.execution.signedBodyDigest === digest ? body : null;
    if (
      row.session.status !== "queued" ||
      row.attempt.status !== "queued" ||
      row.command.status !== "execution_queued"
    )
      return null;
    const clock = await tx.execute<{ now: string }>(
      sql`select clock_timestamp() as now`,
    );
    const now = new Date(clock.rows[0]!.now);
    try {
      if (body.version === "command-execution-v1")
        await freezeCommandSources(tx, body, now);
    } catch (error) {
      if (
        !(error instanceof Error) ||
        (error.message !== "source_provenance_invalid" &&
          error.name !== "ZodError")
      )
        throw error;
      await tx
        .update(commandExecutions)
        .set({ state: "failed", completedAt: now })
        .where(eq(commandExecutions.id, row.execution.id));
      await tx
        .update(commandRequests)
        .set({ status: "failed", completedAt: now, updatedAt: now })
        .where(eq(commandRequests.id, row.command.id));
      const failure = {
        status: "failed" as const,
        completedAt: now,
        updatedAt: now,
        errorCode: "source_provenance_invalid",
        errorMessage:
          "Recorded command source provenance is unavailable or inconsistent",
        errorRetryable: false,
      };
      await tx
        .update(analysisSessions)
        .set(failure)
        .where(eq(analysisSessions.id, row.session.id));
      await tx
        .update(analysisSessionAttempts)
        .set(failure)
        .where(eq(analysisSessionAttempts.id, row.attempt.id));
      await transition(tx, row, "source_provenance_invalid", {
        reason: "source_provenance_invalid",
      });
      return null;
    }
    await tx
      .update(commandExecutions)
      .set({ state: "running", signedBodyDigest: digest, startedAt: now })
      .where(eq(commandExecutions.id, row.execution.id));
    await tx
      .update(commandRequests)
      .set({ status: "running", updatedAt: now })
      .where(eq(commandRequests.id, row.command.id));
    await tx
      .update(analysisSessions)
      .set({ status: "running", updatedAt: now })
      .where(eq(analysisSessions.id, row.session.id));
    await tx
      .update(analysisSessionAttempts)
      .set({ status: "running", updatedAt: now })
      .where(eq(analysisSessionAttempts.id, row.attempt.id));
    await transition(tx, row, "started", {
      signedBodyDigest: digest,
      limits: body.policy.limits,
    });
    return body;
  });
}

export async function recordWorkbenchRecoveryBlocker(
  db: Database,
  job: CommandJob,
  action: "operation_missing" | "journal_unavailable" | "dispatch_unconfirmed",
) {
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`analysis-session:${job.analysisSessionId}`}))`,
    );
    const row = await load(tx, job.operationId, true);
    if (!row?.command.workbenchCapture || row.execution.state !== "running")
      return;
    const [existing] = await tx
      .select({ id: analysisSessionEvents.id })
      .from(analysisSessionEvents)
      .where(
        and(
          eq(analysisSessionEvents.analysisSessionId, job.analysisSessionId),
          eq(
            analysisSessionEvents.idempotencyKey,
            `${job.operationId}:${action}`,
          ),
        ),
      );
    if (!existing) await transition(tx, row, action);
  });
}

export async function consumePrivateResponse(
  db: Database,
  decisionId: string,
  operationId: string,
  signedBodyDigest: string,
  encryptionKey: string,
) {
  return db.transaction(async (tx) => {
    const [execution] = await tx
      .select()
      .from(commandExecutions)
      .where(eq(commandExecutions.operationId, operationId));
    if (!execution) return null;
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`analysis-session:${execution.analysisSessionId}`}))`,
    );
    const row = await load(tx, operationId, true);
    if (
      !row?.command.privateRequest ||
      row.decision.id !== decisionId ||
      row.execution.state !== "running" ||
      row.command.status !== "running" ||
      row.session.status !== "running" ||
      row.session.cancellationRequestedAt ||
      row.execution.signedBodyDigest !== signedBodyDigest
    )
      return null;
    const body = await authority(tx, row, true, true);
    if (!body) {
      await tx
        .delete(privateCommandResponses)
        .where(eq(privateCommandResponses.commandId, row.command.id));
      return null;
    }
    if (
      body.version !== "command-execution-v1" ||
      body.secretGrant?.name !== null ||
      commandBodyDigest(JSON.stringify(body)) !== signedBodyDigest
    )
      return null;
    const [target] = await tx
      .select()
      .from(commandSourceTargets)
      .where(eq(commandSourceTargets.executionOperationId, operationId))
      .for("share");
    if (target?.state !== "prepared") return null;
    const [review] = await tx
      .select()
      .from(commandReviews)
      .where(eq(commandReviews.id, body.secretGrant.reviewId))
      .for("share");
    if (!review) return null;
    const [response] = await tx
      .delete(privateCommandResponses)
      .where(
        and(
          eq(privateCommandResponses.commandId, row.command.id),
          sql`clock_timestamp() < ${body.secretGrant.expiresAt}::timestamptz`,
        ),
      )
      .returning();
    if (!response) return null;
    const value = openResponse(
      responseKey(encryptionKey, row.command, review, row.decision.expiresAt!),
      response.ciphertext,
    );
    await transition(tx, row, "private_response_consumed", {
      reviewId: review.id,
      policyDecisionId: decisionId,
    });
    return value;
  });
}

export async function verifyExecutionAuthority(
  db: Database,
  decisionId: string,
  operationId: string,
  signedBodyDigest: string,
  claimWorkbench = false,
) {
  return db.transaction(async (tx) => {
    if (!claimWorkbench) await tx.execute(sql`set transaction read only`);
    if (claimWorkbench) {
      const [execution] = await tx
        .select({ sessionId: commandExecutions.analysisSessionId })
        .from(commandExecutions)
        .where(eq(commandExecutions.operationId, operationId));
      if (!execution) return null;
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`analysis-session:${execution.sessionId}`}))`,
      );
    }
    const row = await load(tx, operationId, claimWorkbench);
    if (
      !row ||
      row.decision.id !== decisionId ||
      row.execution.state !== "running" ||
      row.command.status !== "running" ||
      row.session.status !== "running" ||
      row.session.cancellationRequestedAt ||
      (row.command.workbenchCapture && row.session.staleAt) ||
      row.execution.signedBodyDigest !== signedBodyDigest
    )
      return null;
    const body = await authority(tx, row, true, claimWorkbench);
    if (
      !body ||
      (body.version === "workbench-execution-v1") !== claimWorkbench ||
      commandBodyDigest(JSON.stringify(body)) !== signedBodyDigest
    )
      return null;
    const [target] = await tx
      .select()
      .from(commandSourceTargets)
      .where(eq(commandSourceTargets.executionOperationId, operationId));
    if (target?.state === "failed") return null;
    if (body.version === "workbench-execution-v1") {
      if (row.execution.workbenchDispatchedAt) return null;
      await tx
        .update(commandExecutions)
        .set({ workbenchDispatchedAt: new Date() })
        .where(eq(commandExecutions.id, row.execution.id));
      await transition(tx, row, "workbench_dispatched");
    }
    return {
      verified: true as const,
      verificationDigest: commandBodyDigest(
        `command-verification-v1\n${decisionId}\n${operationId}\n${signedBodyDigest}`,
      ),
    };
  });
}

export async function readCommandExecutionForRecovery(
  db: Database,
  job: CommandJob,
) {
  return db.transaction(async (tx) => {
    const row = await load(tx, job.operationId, false);
    if (
      !row ||
      row.execution.workspaceId !== job.workspaceId ||
      row.execution.commandId !== job.commandId ||
      row.execution.analysisSessionId !== job.analysisSessionId ||
      row.execution.attemptId !== job.attemptId ||
      row.execution.policyDecisionId !== job.policyDecisionId
    )
      return null;
    const body = await authority(tx, row, false, false, false);
    return body?.version === "command-execution-v1" &&
      commandBodyDigest(JSON.stringify(body)) === row.execution.signedBodyDigest
      ? body
      : null;
  });
}

export async function verifyCommandPreparationAuthority(
  db: Database,
  decisionId: string,
  input: CommandPreparationVerification,
) {
  const parsed = commandPreparationVerificationSchema.safeParse(input);
  if (!parsed.success) return null;
  const request = parsed.data;
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`set transaction isolation level repeatable read, read only`,
    );
    const row = await load(tx, request.executionOperationId, false);
    if (
      !row ||
      row.decision.id !== decisionId ||
      request.policyDecisionId !== decisionId ||
      row.execution.state !== "running" ||
      row.command.status !== "running" ||
      row.session.status !== "running" ||
      row.session.cancellationRequestedAt ||
      row.execution.signedBodyDigest !== request.executionBodyDigest ||
      row.command.digest !== request.commandDigest
    )
      return null;
    const body = await authority(tx, row);
    if (
      !body ||
      commandBodyDigest(JSON.stringify(body)) !== request.executionBodyDigest
    )
      return null;
    const [target] = await tx
      .select()
      .from(commandSourceTargets)
      .where(
        eq(
          commandSourceTargets.executionOperationId,
          request.executionOperationId,
        ),
      );
    const [delivery] = await tx
      .select()
      .from(commandSourceDeliveries)
      .where(
        eq(
          commandSourceDeliveries.requestOperationId,
          request.requestOperationId,
        ),
      );
    if (
      !target ||
      target.state === "failed" ||
      target.descriptorDigest !== request.descriptorDigest ||
      target.workspaceId !== row.command.workspaceId ||
      !delivery ||
      delivery.action !== "prepare" ||
      delivery.workspaceId !== target.workspaceId ||
      delivery.executionOperationId !== target.executionOperationId ||
      delivery.descriptorDigest !== target.descriptorDigest ||
      delivery.bodyDigest !== request.preparationBodyDigest
    )
      return null;
    const descriptor = commandSourceDescriptorSchema.safeParse(
      target.descriptor,
    );
    if (
      !descriptor.success ||
      (await digestCommandSourceDescriptor(descriptor.data)) !==
        target.descriptorDigest ||
      descriptor.data.executionId !== body.executionId ||
      descriptor.data.executionOperationId !== body.executionOperationId ||
      descriptor.data.workspaceId !== body.command.workspaceId ||
      descriptor.data.analysisSessionId !== body.command.analysisSessionId ||
      descriptor.data.attemptId !== body.command.attemptId ||
      descriptor.data.commandRequestId !== body.command.commandRequestId ||
      descriptor.data.sources.some(
        ({ url: _url, ...pin }) =>
          JSON.stringify(pin) !==
          JSON.stringify(
            body.command.sources.find((source) => source.kind === pin.kind),
          ),
      )
    )
      return null;
    const clock = await tx.execute<{ now: string }>(
      sql`select clock_timestamp() as now`,
    );
    const now = new Date(clock.rows[0]!.now);
    if (
      target.state !== "prepared" &&
      (now! >= target.deadlineAt || target.attempts === 0)
    )
      return null;
    return {
      verified: true as const,
      verificationDigest: commandPreparationVerificationDigest(request),
    };
  });
}

export async function finishCommandExecution(
  db: Database,
  job: CommandJob,
  input: CommandResult,
  artifactStore = createCommandArtifactStore(),
) {
  const result = commandResultSchema.parse(input);
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`analysis-session:${job.analysisSessionId}`}))`,
    );
    const row = await load(tx, job.operationId, true);
    if (
      !row ||
      row.execution.state !== "running" ||
      row.command.id !== job.commandId ||
      row.command.workspaceId !== job.workspaceId ||
      row.command.analysisSessionId !== job.analysisSessionId ||
      row.command.attemptId !== job.attemptId ||
      row.decision.id !== job.policyDecisionId
    )
      return false;
    const expectedVerification = commandBodyDigest(
      `command-verification-v1\n${row.decision.id}\n${job.operationId}\n${row.execution.signedBodyDigest}`,
    );
    if (row.command.workbenchCapture && !row.execution.workbenchDispatchedAt)
      throw new Error("command_not_dispatched");
    if (
      result.executionOperationId !== job.operationId ||
      result.commandDigest !== row.command.digest ||
      result.verificationDigest !== expectedVerification
    )
      throw new Error("command_result_identity_invalid");
    if (
      Boolean(result.outputWithheld) !==
      Boolean(row.command.requestedSecretName || row.command.privateRequest)
    )
      throw new Error("command_result_disclosure_invalid");
    const prefix = commandObjectPrefix(
      job.workspaceId,
      job.analysisSessionId,
      job.commandId,
      row.execution.id,
    );
    for (const artifact of [
      result.stdout.artifact,
      result.stderr.artifact,
      result.diff,
    ])
      if (artifact && !artifact.key.startsWith(`${prefix}/`))
        throw new Error("command_result_artifact_invalid");
    const now = new Date(),
      stale = Boolean(row.session.staleAt),
      cancelled = Boolean(row.session.cancellationRequestedAt);
    const terminal =
      cancelled && result.cleanup === "completed"
        ? {
            ...result,
            state: "cancelled" as const,
            reason: "cancelled" as const,
          }
        : result;
    await tx
      .update(commandExecutions)
      .set({ state: terminal.state, result: terminal, stale, completedAt: now })
      .where(eq(commandExecutions.id, row.execution.id));
    await tx
      .update(commandSourceTargets)
      .set({
        runtimeState: "existing",
        sourceCleanup: terminal.sourceCleanup ?? "pending",
        reconciliation:
          terminal.sourceCleanup === "completed" ? "completed" : "pending",
      })
      .where(eq(commandSourceTargets.executionOperationId, job.operationId));
    await tx
      .update(commandRequests)
      .set({ status: terminal.state, completedAt: now, updatedAt: now })
      .where(eq(commandRequests.id, row.command.id));
    const [check] = isBrowserCheckCommand(row.command)
      ? await tx
          .select()
          .from(storyBrowserChecks)
          .where(
            and(
              eq(storyBrowserChecks.id, row.command.id),
              eq(storyBrowserChecks.workspaceId, job.workspaceId),
            ),
          )
          .for("update")
      : [];
    if (check && check.outcome === "Pending") {
      const evidence = await collectBrowserCheck(
        check,
        terminal,
        check.requireScreenshot,
        artifactStore,
      );
      await tx
        .update(storyBrowserChecks)
        .set(evidence)
        .where(eq(storyBrowserChecks.id, check.id));
    }
    const standalone = Boolean(row.command.workbenchCapture || check);
    const failure = stale
      ? {
          errorCode: "analysis_sources_stale",
          errorMessage: "Analysis sources changed",
          errorRetryable: false,
        }
      : standalone && terminal.state !== "completed"
        ? {
            errorCode: terminal.reason,
            errorMessage: `${check ? "Browser check" : "Workbench command"}: ${terminal.reason.replaceAll("_", " ")}`,
            errorRetryable: false,
          }
        : undefined;
    const lifecycle = {
      status: cancelled
        ? ("cancelled" as const)
        : failure
          ? ("failed" as const)
          : standalone
            ? ("completed" as const)
            : ("queued" as const),
      completedAt: cancelled || stale || standalone ? now : null,
      updatedAt: now,
      ...(cancelled ? {} : failure),
    };
    await tx
      .update(analysisSessions)
      .set(lifecycle)
      .where(eq(analysisSessions.id, row.session.id));
    await tx
      .update(analysisSessionAttempts)
      .set(lifecycle)
      .where(eq(analysisSessionAttempts.id, row.attempt.id));
    await transition(tx, row, "finished", {
      state: terminal.state,
      reason: terminal.reason,
      exitCode: terminal.exitCode,
      cleanup: terminal.cleanup,
      stale,
      checksums: [
        terminal.stdout.artifact?.checksum,
        terminal.stderr.artifact?.checksum,
        terminal.diff?.checksum,
      ],
    });
    if (!cancelled && !stale && !standalone) {
      const operationId = crypto.randomUUID();
      await tx.insert(jobOutbox).values({
        id: operationId,
        queue: "analysis-command-resume",
        payload: { ...job, operationId },
      });
    }
    return true;
  });
}

export async function requestCommandCancellation(
  tx: Transaction,
  workspaceId: string,
  sessionId: string,
  actorId?: string,
) {
  const [execution] = await tx
    .select()
    .from(commandExecutions)
    .where(
      and(
        eq(commandExecutions.workspaceId, workspaceId),
        eq(commandExecutions.analysisSessionId, sessionId),
        eq(commandExecutions.state, "running"),
      ),
    )
    .for("update");
  if (!execution || execution.cancellationOperationId) return;
  const requestOperationId = crypto.randomUUID();
  if (actorId)
    await tx.insert(auditEvents).values({
      workspaceId,
      actorId,
      action: "command.cancellation_requested",
      targetType: "command",
      targetId: execution.commandId,
      requestId: requestOperationId,
      outcome: "succeeded",
      metadata: { operationId: execution.operationId },
    });
  await tx
    .update(commandExecutions)
    .set({ cancellationOperationId: requestOperationId })
    .where(eq(commandExecutions.id, execution.id));
  await tx.insert(jobOutbox).values({
    id: requestOperationId,
    queue: "command-cancel",
    payload: {
      workspaceId,
      analysisSessionId: sessionId,
      attemptId: execution.attemptId,
      commandId: execution.commandId,
      policyDecisionId: execution.policyDecisionId,
      operationId: execution.operationId,
    },
  });
}

export async function finishUnstartedCommandCancellation(
  db: Database,
  job: CommandJob,
) {
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`analysis-session:${job.analysisSessionId}`}))`,
    );
    const row = await load(tx, job.operationId, true);
    if (
      !row ||
      row.command.workspaceId !== job.workspaceId ||
      row.command.analysisSessionId !== job.analysisSessionId ||
      row.command.id !== job.commandId ||
      row.command.attemptId !== job.attemptId ||
      row.decision.id !== job.policyDecisionId ||
      row.execution.state !== "running" ||
      !row.session.cancellationRequestedAt ||
      !row.execution.cancellationOperationId
    )
      return;
    const now = new Date();
    await tx
      .update(commandExecutions)
      .set({ state: "cancelled", completedAt: now })
      .where(eq(commandExecutions.id, row.execution.id));
    await tx
      .update(commandRequests)
      .set({ status: "cancelled", completedAt: now, updatedAt: now })
      .where(eq(commandRequests.id, row.command.id));
    await tx
      .update(analysisSessions)
      .set({ status: "cancelled", completedAt: now, updatedAt: now })
      .where(eq(analysisSessions.id, row.session.id));
    await tx
      .update(analysisSessionAttempts)
      .set({ status: "cancelled", completedAt: now, updatedAt: now })
      .where(eq(analysisSessionAttempts.id, row.attempt.id));
    await transition(tx, row, "cancelled_before_sandbox", {
      cancellationOperationId: row.execution.cancellationOperationId,
    });
  });
}

export async function finishUnstartedCommandExecution(
  db: Database,
  job: CommandJob,
  input: CommandNotStarted,
) {
  const rejected = commandNotStartedSchema.parse(input);
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`analysis-session:${job.analysisSessionId}`}))`,
    );
    const row = await load(tx, job.operationId, true);
    if (
      !row ||
      row.command.workspaceId !== job.workspaceId ||
      row.command.analysisSessionId !== job.analysisSessionId ||
      row.command.id !== job.commandId ||
      row.command.attemptId !== job.attemptId ||
      row.decision.id !== job.policyDecisionId ||
      row.execution.state !== "running"
    )
      return;
    if (
      rejected.executionOperationId !== job.operationId ||
      rejected.commandDigest !== row.command.digest ||
      rejected.signedBodyDigest !== row.execution.signedBodyDigest
    )
      throw new Error("command_not_started_identity_invalid");
    if (rejected.reason.startsWith("source_")) {
      const [target] = await tx
        .select()
        .from(commandSourceTargets)
        .where(eq(commandSourceTargets.executionOperationId, job.operationId))
        .for("update");
      if (
        !target ||
        target.state !== "failed" ||
        target.descriptorDigest !== rejected.descriptorDigest ||
        target.reason !== rejected.reason
      )
        throw new Error("command_not_started_identity_invalid");
      const now = new Date(),
        cancelled = Boolean(row.session.cancellationRequestedAt),
        stale = Boolean(row.session.staleAt);
      await tx
        .update(commandSourceTargets)
        .set({
          sourceCleanup: rejected.sourceCleanup!,
          runtimeState: "not_started",
          reconciliation:
            rejected.sourceCleanup === "completed" ? "completed" : "pending",
        })
        .where(eq(commandSourceTargets.executionOperationId, job.operationId));
      await tx
        .update(commandExecutions)
        .set({
          state: cancelled ? "cancelled" : "failed",
          completedAt: now,
          stale,
        })
        .where(eq(commandExecutions.id, row.execution.id));
      await tx
        .update(commandRequests)
        .set({
          status: cancelled ? "cancelled" : "failed",
          completedAt: now,
          updatedAt: now,
        })
        .where(eq(commandRequests.id, row.command.id));
      const browserCheck = isBrowserCheckCommand(row.command);
      const lifecycle = {
        status: cancelled
          ? ("cancelled" as const)
          : stale || browserCheck
            ? ("failed" as const)
            : ("queued" as const),
        completedAt: cancelled || stale || browserCheck ? now : null,
        updatedAt: now,
        ...(stale && !cancelled
          ? {
              errorCode: "analysis_sources_stale",
              errorMessage: "Analysis sources changed",
              errorRetryable: false,
            }
          : {}),
      };
      await tx
        .update(analysisSessions)
        .set(lifecycle)
        .where(eq(analysisSessions.id, row.session.id));
      await tx
        .update(analysisSessionAttempts)
        .set(lifecycle)
        .where(eq(analysisSessionAttempts.id, row.attempt.id));
      await transition(tx, row, "source_preparation_failed", {
        reason: rejected.reason,
        sourceCleanup: rejected.sourceCleanup,
        stale,
      });
      if (!cancelled && !stale && !browserCheck) {
        const operationId = crypto.randomUUID();
        await tx.insert(jobOutbox).values({
          id: operationId,
          queue: "analysis-command-resume",
          payload: { ...job, operationId },
        });
      }
      return;
    }
    const now = new Date(),
      cancelled = Boolean(row.session.cancellationRequestedAt);
    const status = cancelled ? ("cancelled" as const) : ("failed" as const);
    const code =
      rejected.reason === "verification_denied"
        ? "command_verification_denied"
        : "command_execution_not_started";
    await tx
      .update(commandExecutions)
      .set({
        state: status,
        completedAt: now,
        stale: Boolean(row.session.staleAt),
      })
      .where(eq(commandExecutions.id, row.execution.id));
    await tx
      .update(commandRequests)
      .set({ status, completedAt: now, updatedAt: now })
      .where(eq(commandRequests.id, row.command.id));
    const lifecycle = {
      status,
      completedAt: now,
      updatedAt: now,
      ...(!cancelled
        ? {
            errorCode: code,
            errorMessage:
              "Command did not start because execution authority was rejected",
            errorRetryable: false,
          }
        : {}),
    };
    await tx
      .update(analysisSessions)
      .set(lifecycle)
      .where(eq(analysisSessions.id, row.session.id));
    await tx
      .update(analysisSessionAttempts)
      .set(lifecycle)
      .where(eq(analysisSessionAttempts.id, row.attempt.id));
    await transition(
      tx,
      row,
      cancelled ? "cancelled_before_sandbox" : "verification_denied",
      { code, reason: rejected.reason },
    );
  });
}

export async function expireQueuedBrowserChecks(db: Database) {
  const pending = await db
    .select({
      id: storyBrowserChecks.id,
      operationId: commandExecutions.operationId,
    })
    .from(storyBrowserChecks)
    .innerJoin(
      commandExecutions,
      eq(commandExecutions.commandId, storyBrowserChecks.id),
    )
    .where(
      and(
        eq(storyBrowserChecks.outcome, "Pending"),
        sql`${storyBrowserChecks.confirmedAt} < now() - interval '15 minutes'`,
        eq(commandExecutions.state, "queued"),
      ),
    )
    .limit(20);
  for (const candidate of pending)
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`analysis-session:${candidate.id}`}))`,
      );
      const row = await load(tx, candidate.operationId, true);
      if (
        !row ||
        row.execution.state !== "queued" ||
        !isBrowserCheckCommand(row.command)
      )
        return;
      const now = new Date();
      const lifecycle = {
        status: "failed" as const,
        completedAt: now,
        updatedAt: now,
        errorCode: "command_runtime_unavailable",
        errorMessage: "No runner started this check within 15 minutes.",
        errorRetryable: false,
      };
      await tx
        .update(commandExecutions)
        .set({ state: "failed", completedAt: now })
        .where(eq(commandExecutions.id, row.execution.id));
      await tx
        .update(commandRequests)
        .set({ status: "failed", completedAt: now, updatedAt: now })
        .where(eq(commandRequests.id, candidate.id));
      await tx
        .update(analysisSessions)
        .set(lifecycle)
        .where(eq(analysisSessions.id, row.session.id));
      await tx
        .update(analysisSessionAttempts)
        .set(lifecycle)
        .where(eq(analysisSessionAttempts.id, row.attempt.id));
      await transition(tx, row, "runner_unavailable");
    });
}

export async function reconcileStaleCommands(db: Database) {
  const candidates = await db
    .select({
      id: commandRequests.id,
      sessionId: commandRequests.analysisSessionId,
    })
    .from(commandRequests)
    .innerJoin(
      analysisSessions,
      eq(analysisSessions.id, commandRequests.analysisSessionId),
    )
    .where(
      and(
        isNotNull(analysisSessions.staleAt),
        inArray(commandRequests.status, [
          "waiting_for_approval",
          "execution_queued",
        ]),
      ),
    )
    .limit(100);
  for (const candidate of candidates)
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`analysis-session:${candidate.sessionId}`}))`,
      );
      const [session] = await tx
        .select()
        .from(analysisSessions)
        .where(eq(analysisSessions.id, candidate.sessionId))
        .for("update");
      const [command] = await tx
        .select()
        .from(commandRequests)
        .where(eq(commandRequests.id, candidate.id))
        .for("update");
      if (
        !session?.staleAt ||
        session.cancellationRequestedAt ||
        !command ||
        !["waiting_for_approval", "execution_queued"].includes(command.status)
      )
        return;
      const now = new Date();
      await tx
        .update(commandRequests)
        .set({ status: "stale", completedAt: now, updatedAt: now })
        .where(eq(commandRequests.id, command.id));
      await tx
        .update(commandExecutions)
        .set({ state: "failed", stale: true, completedAt: now })
        .where(
          and(
            eq(commandExecutions.commandId, command.id),
            eq(commandExecutions.state, "queued"),
          ),
        );
      const failure = {
        status: "failed" as const,
        errorCode: "analysis_sources_stale",
        errorMessage: "Analysis sources changed",
        errorRetryable: false,
        completedAt: now,
        updatedAt: now,
      };
      if (isBrowserCheckCommand(command))
        await blockBrowserCheckOnTransition(tx, command, "stale");
      await tx
        .update(analysisSessions)
        .set(failure)
        .where(eq(analysisSessions.id, session.id));
      await tx
        .update(analysisSessionAttempts)
        .set(failure)
        .where(eq(analysisSessionAttempts.id, command.attemptId));
      const [last] = await tx
        .select({
          sequence: sql<number>`coalesce(max(${analysisSessionEvents.sequence}), 0) + 1`,
        })
        .from(analysisSessionEvents)
        .where(eq(analysisSessionEvents.analysisSessionId, session.id));
      await tx.insert(analysisSessionEvents).values({
        workspaceId: session.workspaceId,
        analysisSessionId: session.id,
        attemptId: command.attemptId,
        sequence: last!.sequence,
        type: "failure",
        idempotencyKey: `${command.id}:stale`,
        payload: {
          type: "failure",
          code: failure.errorCode,
          message: failure.errorMessage,
          retryable: false,
        },
      });
      await tx.insert(auditEvents).values({
        workspaceId: session.workspaceId,
        actorId: session.requestedByUserId,
        action: "command.stale",
        targetType: "command",
        targetId: command.id,
        requestId: command.id,
        outcome: "denied",
        metadata: { commandDigest: command.digest },
      });
    });
}
