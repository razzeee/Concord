import { createHash } from "node:crypto";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  commandLimitsSchema,
  commandRequestSchema,
  workbenchCaptureSchema,
  type WorkbenchCapture,
  type WorkbenchCommandGrant,
  type WorkbenchPermissionMode,
  type Capability,
  type NormalizedCommandRequest,
} from "@concord/contracts";
import {
  analysisSessionAttempts,
  analysisSessionEvents,
  analysisSessionSources,
  analysisSessions,
  auditEvents,
  commandAccessPolicies,
  commandExecutions,
  commandPolicyDecisions,
  commandRequests,
  commandReviews,
  privateCommandResponses,
  interactiveThreads,
  type createDatabase,
  jobOutbox,
  users,
  workbenchCommandGrants,
  workspaceMemberships,
  workspaces,
  workspaceAvailable,
} from "@concord/database";
import { decideCommand, decideWorkspaceAction } from "@concord/policy";
import {
  matchesRecordedRequest,
  recordedRequestDigest,
} from "./workbench-capture.js";
import { hasOtherCommandReviewer } from "./review-access.js";
import {
  canDeliverPrivateResponse,
  responseKey,
  sealResponse,
} from "./private-response.js";
import { deriveCommandGrantPattern, matchingThreadGrant } from "./grants.js";

export { deriveCommandGrantPattern, matchesCommandGrant } from "./grants.js";

type Database = Omit<ReturnType<typeof createDatabase>["db"], "$client">;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

const FULL_ACCESS_AUTO_APPROVE_NOTE = "Auto-approved (Full access mode)";
const IGNORED_PENDING_APPROVAL_CONFLICTS = new Set([
  "command_already_reviewed",
  "command_review_expired",
  "command_state_changed",
  "command_cancelled",
  "command_stale",
  "command_not_found",
]);

function isSandboxedCommandRequest(request: NormalizedCommandRequest): boolean {
  return request.network === "none" && request.secrets.length === 0;
}

export class CommandConflict extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

async function lockSession(
  tx: Transaction,
  workspaceId: string,
  sessionId: string,
  attemptId: string,
) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`analysis-session:${sessionId}`}))`,
  );
  const [session] = await tx
    .select()
    .from(analysisSessions)
    .where(
      and(
        eq(analysisSessions.workspaceId, workspaceId),
        eq(analysisSessions.id, sessionId),
      ),
    )
    .for("update");
  const [attempt] = await tx
    .select()
    .from(analysisSessionAttempts)
    .where(
      and(
        eq(analysisSessionAttempts.analysisSessionId, sessionId),
        eq(analysisSessionAttempts.id, attemptId),
      ),
    )
    .for("update");
  if (!session || !attempt) throw new CommandConflict("command_not_found");
  return { session, attempt };
}

async function recordTransition(
  tx: Transaction,
  command: typeof commandRequests.$inferSelect,
  action: string,
  actorId: string,
  requestId: string,
  metadata: Record<string, unknown> = {},
) {
  const [sequence] = await tx
    .select({
      value: sql<number>`coalesce(max(${analysisSessionEvents.sequence}), 0) + 1`,
    })
    .from(analysisSessionEvents)
    .where(
      eq(analysisSessionEvents.analysisSessionId, command.analysisSessionId),
    );
  await tx.insert(analysisSessionEvents).values({
    workspaceId: command.workspaceId,
    analysisSessionId: command.analysisSessionId,
    attemptId: command.attemptId,
    sequence: sequence!.value,
    type: "progress",
    idempotencyKey: `${command.id}:${action}`,
    payload: {
      type: "progress",
      message: `Command ${command.id}: ${action.replaceAll("_", " ")}`,
    },
  });
  await tx.insert(auditEvents).values({
    workspaceId: command.workspaceId,
    actorId,
    action: `command.${action}`,
    targetType: "command",
    targetId: command.id,
    requestId,
    outcome: "succeeded",
    metadata: {
      commandDigest: command.digest,
      generation: command.generation,
      analysisSessionId: command.analysisSessionId,
      attemptId: command.attemptId,
      ...metadata,
    },
  });
}

export async function recordCommandRequest(
  db: Database,
  input: NormalizedCommandRequest,
  agentEventIdentity: string,
  frozenInput?: WorkbenchCapture,
) {
  const request = commandRequestSchema.parse(input);
  const capture = frozenInput
    ? workbenchCaptureSchema.parse(frozenInput)
    : null;
  const policy = decideCommand(request);
  return db.transaction(async (tx) => {
    const { session, attempt } = await lockSession(
      tx,
      request.workspaceId,
      request.analysisSessionId,
      request.attemptId,
    );
    const digest = await recordedRequestDigest(
      request,
      capture,
      session.requestedByUserId,
    );
    if (!digest) throw new CommandConflict("command_digest_mismatch");
    const [existing] = await tx
      .select()
      .from(commandRequests)
      .where(eq(commandRequests.id, request.commandRequestId));
    if (existing) {
      if (
        existing.digest !== digest ||
        existing.agentEventIdentity !== agentEventIdentity
      )
        throw new CommandConflict("command_digest_mismatch");
      return existing;
    }
    if (session.cancellationRequestedAt)
      throw new CommandConflict("command_cancelled");
    if (session.staleAt) throw new CommandConflict("command_stale");
    let threadPermissionMode: WorkbenchPermissionMode = "supervised";
    if (capture) {
      const [thread] = await tx
        .select()
        .from(interactiveThreads)
        .where(
          and(
            eq(interactiveThreads.id, capture.threadId),
            eq(interactiveThreads.workspaceId, request.workspaceId),
            eq(interactiveThreads.status, "active"),
          ),
        )
        .for("share");
      const code = request.sources.find((source) => source.kind === "code");
      if (
        !thread ||
        code?.availability !== "available" ||
        code.revision !== thread.baseRevision ||
        (thread.applicationConnectionId &&
          code.connectionId !== thread.applicationConnectionId) ||
        (thread.applicationSourceGeneration != null &&
          code.sourceGeneration !== thread.applicationSourceGeneration)
      )
        throw new CommandConflict("command_pins_mismatch");
      threadPermissionMode = thread.permissionMode;
    }
    if (
      session.status !== "running" ||
      attempt.status !== "running" ||
      attempt.attemptNumber !== session.attemptCount
    )
      throw new CommandConflict("command_state_changed");
    const [workspace] = await tx
      .select()
      .from(workspaces)
      .where(
        and(
          eq(workspaces.id, session.workspaceId),
          workspaceAvailable(workspaces.id),
        ),
      )
      .for("share");
    const [membership] = await tx
      .select()
      .from(workspaceMemberships)
      .where(
        and(
          eq(workspaceMemberships.workspaceId, session.workspaceId),
          eq(workspaceMemberships.userId, session.requestedByUserId),
        ),
      )
      .for("share");
    if (
      !workspace ||
      decideWorkspaceAction(
        membership?.roles ?? null,
        workspace.capabilities as Capability[],
        "engineering.use",
        workspace.archivedAt !== null,
      ).outcome !== "allow"
    )
      throw new CommandConflict("command_forbidden");
    const sources = await tx
      .select()
      .from(analysisSessionSources)
      .where(eq(analysisSessionSources.analysisSessionId, session.id));
    if (
      sources.length !== 2 ||
      request.sources.some((pin) => {
        const source = sources.find((source) => source.kind === pin.kind);
        return (
          !source ||
          source.availability !== pin.availability ||
          source.connectionId !== pin.connectionId ||
          source.sourceGeneration !== pin.sourceGeneration ||
          source.revision !== pin.revision ||
          (source.contextIndexRunId ?? source.applicationIndexRunId) !==
            pin.snapshotId
        );
      })
    )
      throw new CommandConflict("command_pins_mismatch");
    const clock = await tx.execute<{ now: string }>(
      sql`select clock_timestamp() as now`,
    );
    const now = new Date(clock.rows[0]!.now);
    const isSandboxedWorkbenchApproval =
      policy.outcome === "approval_required" &&
      Boolean(capture) &&
      isSandboxedCommandRequest(request);
    const autoApproveFullAccess =
      isSandboxedWorkbenchApproval && threadPermissionMode === "full_access";
    let matchedGrant: typeof workbenchCommandGrants.$inferSelect | null = null;
    if (isSandboxedWorkbenchApproval && !autoApproveFullAccess && capture) {
      matchedGrant = await matchingThreadGrant(
        tx,
        request.workspaceId,
        capture,
        request.command,
      );
    }
    const autoApprove = autoApproveFullAccess || matchedGrant !== null;
    const [command] = await tx
      .insert(commandRequests)
      .values({
        id: request.commandRequestId,
        workspaceId: request.workspaceId,
        analysisSessionId: session.id,
        attemptId: attempt.id,
        requestedByUserId: session.requestedByUserId,
        generation: request.generation,
        agentEventIdentity,
        request,
        digest,
        workbenchCapture: capture,
        pinnedInputDigest:
          capture?.worktreeChecksum ??
          createHash("sha256")
            .update(JSON.stringify(request.sources))
            .digest("hex"),
        status:
          policy.outcome === "approval_required" && !autoApprove
            ? "waiting_for_approval"
            : policy.outcome === "deny"
              ? "policy_denied"
              : "execution_queued",
        completedAt: policy.outcome === "deny" ? now : null,
      })
      .returning();
    const expiresAt =
      policy.outcome === "approval_required"
        ? new Date(now.getTime() + 900_000)
        : null;
    const [decision] = await tx
      .insert(commandPolicyDecisions)
      .values({
        commandId: command!.id,
        commandDigest: digest,
        ...policy,
        createdAt: now,
        expiresAt,
      })
      .returning();
    await recordTransition(
      tx,
      command!,
      "requested",
      session.requestedByUserId,
      agentEventIdentity,
    );
    await recordTransition(
      tx,
      command!,
      "policy_decided",
      session.requestedByUserId,
      agentEventIdentity,
      {
        policyDecisionId: decision!.id,
        ...policy,
        sources: request.sources,
        expiresAt: expiresAt?.toISOString() ?? null,
      },
    );
    if (autoApprove) {
      const consumingOperationId = crypto.randomUUID();
      const autoReviewerUserId =
        matchedGrant?.grantedByUserId ?? session.requestedByUserId;
      const autoNote = matchedGrant
        ? `Auto-approved (Always allow: ${matchedGrant.commandPattern})`
        : FULL_ACCESS_AUTO_APPROVE_NOTE;
      const [review] = await tx
        .insert(commandReviews)
        .values({
          commandId: command!.id,
          policyDecisionId: decision!.id,
          commandDigest: digest,
          reviewerUserId: autoReviewerUserId,
          outcome: "approved",
          note: autoNote,
          decidedAt: now,
          consumedAt: now,
          consumingOperationId,
        })
        .returning();
      await recordTransition(
        tx,
        command!,
        "review_approved",
        autoReviewerUserId,
        agentEventIdentity,
        {
          policyDecisionId: decision!.id,
          reviewId: review!.id,
          note: review!.note,
          autoApproved: true,
          ...(matchedGrant
            ? {
                grantId: matchedGrant.id,
                commandPattern: matchedGrant.commandPattern,
              }
            : { permissionMode: "full_access" }),
        },
      );
      await queueCommandOutcome(tx, command!, now, decision!, review!);
    } else if (expiresAt) {
      await tx
        .update(analysisSessions)
        .set({ status: "waiting_for_approval", updatedAt: now })
        .where(eq(analysisSessions.id, session.id));
      await tx
        .update(analysisSessionAttempts)
        .set({ status: "waiting_for_approval", updatedAt: now })
        .where(eq(analysisSessionAttempts.id, attempt.id));
      await tx.insert(jobOutbox).values({
        queue: "command-review-expire",
        availableAt: expiresAt,
        payload: {
          workspaceId: session.workspaceId,
          analysisSessionId: session.id,
          attemptId: attempt.id,
          commandId: command!.id,
          policyDecisionId: decision!.id,
        },
      });
    } else {
      await queueCommandOutcome(tx, command!, now, decision!);
    }
    return command!;
  });
}

async function queueCommandOutcome(
  tx: Transaction,
  command: typeof commandRequests.$inferSelect,
  now: Date,
  decision: typeof commandPolicyDecisions.$inferSelect,
  review?: typeof commandReviews.$inferSelect,
) {
  const operationId = review?.consumingOperationId ?? crypto.randomUUID();
  const execute =
    decision.outcome === "allow" || review?.outcome === "approved";
  if (!execute && command.workbenchCapture) {
    const terminal = {
      status: "completed" as const,
      completedAt: now,
      updatedAt: now,
    };
    await tx
      .update(analysisSessions)
      .set(terminal)
      .where(eq(analysisSessions.id, command.analysisSessionId));
    await tx
      .update(analysisSessionAttempts)
      .set(terminal)
      .where(eq(analysisSessionAttempts.id, command.attemptId));
    return;
  }
  if (execute) {
    await tx.insert(commandExecutions).values({
      workspaceId: command.workspaceId,
      analysisSessionId: command.analysisSessionId,
      attemptId: command.attemptId,
      commandId: command.id,
      policyDecisionId: decision.id,
      policyOutcome:
        decision.outcome === "allow" ? "allow" : "approval_required",
      reviewId: review?.id,
      operationId,
      commandDigest: command.digest,
      appliedLimits: decision.limits,
    });
    await recordTransition(
      tx,
      command,
      "execution_queued",
      review?.reviewerUserId ?? command.requestedByUserId,
      operationId,
      {
        operationId,
        policyDecisionId: decision.id,
        reviewId: review?.id ?? null,
        limits: decision.limits,
      },
    );
  }
  await tx
    .update(analysisSessions)
    .set({ status: "queued", updatedAt: now })
    .where(eq(analysisSessions.id, command.analysisSessionId));
  await tx
    .update(analysisSessionAttempts)
    .set({ status: "queued", updatedAt: now })
    .where(eq(analysisSessionAttempts.id, command.attemptId));
  await tx.insert(jobOutbox).values({
    id: operationId,
    queue: execute ? "command-execute" : "analysis-command-resume",
    payload: {
      workspaceId: command.workspaceId,
      analysisSessionId: command.analysisSessionId,
      attemptId: command.attemptId,
      commandId: command.id,
      policyDecisionId: decision.id,
      operationId,
    },
  });
}

export async function reviewCommand(
  db: Database,
  input: {
    workspaceId: string;
    analysisSessionId: string;
    commandId: string;
    reviewerUserId: string;
    outcome: "approved" | "denied";
    expectedDigest?: string;
    expectedDestination?: string;
    expectedSecretName?: string;
    note?: string;
    alwaysAllow?: boolean;
    privateDecision?: { threadId: string } & (
      | { action: "decline" | "cancel" }
      | { action: "answer"; value: string; encryptionKey: string }
    );
    requestId: string;
  },
) {
  if (
    !["approved", "denied"].includes(input.outcome) ||
    (input.note?.length ?? 0) > 1000 ||
    (input.alwaysAllow && input.outcome !== "approved")
  )
    throw new CommandConflict("command_review_invalid");
  const result = await db.transaction(async (tx) => {
    // The workspace lock follows membership mutation's lock order. Keep the
    // membership row locked until the authority and outbox transaction commits.
    await tx.execute(
      sql`select pg_advisory_xact_lock_shared(hashtext(${input.workspaceId}))`,
    );
    const [workspace] = await tx
      .select()
      .from(workspaces)
      .where(
        and(
          eq(workspaces.id, input.workspaceId),
          workspaceAvailable(workspaces.id),
        ),
      )
      .for("share");
    const [membership] = await tx
      .select()
      .from(workspaceMemberships)
      .where(
        and(
          eq(workspaceMemberships.workspaceId, input.workspaceId),
          eq(workspaceMemberships.userId, input.reviewerUserId),
        ),
      )
      .for("share");
    if (!workspace || !membership)
      throw new CommandConflict("command_not_found");
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`analysis-session:${input.analysisSessionId}`}))`,
    );
    const [command] = await tx
      .select()
      .from(commandRequests)
      .where(
        and(
          eq(commandRequests.workspaceId, input.workspaceId),
          eq(commandRequests.analysisSessionId, input.analysisSessionId),
          eq(commandRequests.id, input.commandId),
        ),
      )
      .for("update");
    if (!command) throw new CommandConflict("command_not_found");
    const privateDecision = input.privateDecision;
    if (command.privateRequest || privateDecision) {
      if (
        !privateDecision ||
        !command.privateRequest ||
        privateDecision.threadId !== command.privateRequest.threadId ||
        command.privateRequest.expectedDigest !== command.digest ||
        command.workbenchCapture ||
        command.requestedDestination ||
        command.requestedSecretName ||
        (privateDecision.action === "answer") !== (input.outcome === "approved")
      )
        throw new CommandConflict("command_state_changed");
      if (command.requestedByUserId === input.reviewerUserId)
        throw new CommandConflict("command_forbidden");
      if (
        privateDecision.action === "answer" &&
        (!privateDecision.value ||
          Buffer.byteLength(privateDecision.value) > 8192 ||
          !(await canDeliverPrivateResponse(tx, command, input.reviewerUserId)))
      )
        throw new CommandConflict("command_forbidden");
    }
    const { session, attempt } = await lockSession(
      tx,
      input.workspaceId,
      input.analysisSessionId,
      command.attemptId,
    );
    const requiresCrossUserReview = Boolean(
      command.requestedDestination ||
      command.requestedSecretName ||
      command.privateRequest,
    );
    const canManageReviews =
      decideWorkspaceAction(
        membership.roles,
        workspace.capabilities as Capability[],
        "reviews.manage",
        workspace.archivedAt !== null,
      ).outcome === "allow";
    const canApproveOwnSandboxed =
      !requiresCrossUserReview &&
      session.requestedByUserId === input.reviewerUserId &&
      decideWorkspaceAction(
        membership.roles,
        workspace.capabilities as Capability[],
        "engineering.use",
        workspace.archivedAt !== null,
      ).outcome === "allow";
    if (!canManageReviews && !canApproveOwnSandboxed) {
      await tx.insert(auditEvents).values({
        workspaceId: input.workspaceId,
        actorId: input.reviewerUserId,
        action: "command.review_rejected",
        targetType: "command",
        targetId: input.commandId,
        requestId: input.requestId,
        outcome: "denied",
        metadata: { code: "command_forbidden" },
      });
      return { code: "command_forbidden" };
    }
    const [decision] = await tx
      .select()
      .from(commandPolicyDecisions)
      .where(eq(commandPolicyDecisions.commandId, command.id))
      .for("update");
    const [priorReview] = await tx
      .select()
      .from(commandReviews)
      .where(eq(commandReviews.commandId, command.id))
      .for("update");
    const clock = await tx.execute<{ now: string }>(
      sql`select clock_timestamp() as now`,
    );
    const now = new Date(clock.rows[0]!.now);
    let code: string | undefined;
    if (
      requiresCrossUserReview &&
      session.requestedByUserId === input.reviewerUserId
    ) {
      if (
        await hasOtherCommandReviewer(
          tx,
          input.workspaceId,
          input.reviewerUserId,
        )
      )
        code = "command_self_review";
    }
    if (!code && priorReview) code = "command_already_reviewed";
    else if (
      (command.workbenchCapture ||
        command.privateRequest ||
        command.requestedDestination ||
        command.requestedSecretName ||
        input.expectedDigest !== undefined) &&
      input.expectedDigest !== command.digest
    )
      code = "command_digest_mismatch";
    else if (
      (input.expectedDestination ?? null) !== command.requestedDestination
    )
      code = "command_destination_changed";
    else if ((input.expectedSecretName ?? null) !== command.requestedSecretName)
      code = "command_secret_changed";
    else if (session.cancellationRequestedAt) code = "command_cancelled";
    else if (session.staleAt) code = "command_stale";
    else if (!decision || decision.outcome !== "approval_required")
      code = "command_state_changed";
    else if (!decision.expiresAt || now >= decision.expiresAt)
      code = "command_review_expired";
    else if (
      command.status !== "waiting_for_approval" ||
      session.status !== "waiting_for_approval" ||
      attempt.status !== "waiting_for_approval" ||
      attempt.attemptNumber !== session.attemptCount
    )
      code = "command_state_changed";
    else {
      const parsed = commandRequestSchema.safeParse(command.request);
      const policy = parsed.success ? decideCommand(parsed.data) : null;
      if (
        !parsed.success ||
        command.requestedByUserId !== session.requestedByUserId ||
        !(await matchesRecordedRequest(command, parsed.data)) ||
        decision.commandDigest !== command.digest ||
        parsed.data.generation !== command.generation ||
        parsed.data.commandRequestId !== command.id ||
        parsed.data.workspaceId !== command.workspaceId ||
        parsed.data.analysisSessionId !== command.analysisSessionId ||
        parsed.data.attemptId !== command.attemptId ||
        policy?.outcome !== decision.outcome ||
        policy.ruleId !== decision.ruleId ||
        policy.policyVersion !== decision.policyVersion ||
        policy.reason !== decision.reason ||
        !commandLimitsSchema.safeParse(decision.limits).success
      )
        code = "command_digest_mismatch";
    }
    if (
      !code &&
      input.alwaysAllow &&
      (!command.workbenchCapture ||
        Boolean(command.requestedDestination) ||
        Boolean(command.requestedSecretName))
    ) {
      code = "command_review_invalid";
    }
    if (
      !code &&
      input.outcome === "approved" &&
      (command.requestedDestination || command.requestedSecretName)
    ) {
      const [policy] = await tx
        .select()
        .from(commandAccessPolicies)
        .where(eq(commandAccessPolicies.workspaceId, input.workspaceId))
        .for("share");
      if (
        command.requestedDestination &&
        !policy?.destinations.includes(command.requestedDestination)
      )
        code = "command_destination_denied";
      if (
        command.requestedSecretName &&
        !policy?.secretNames.includes(command.requestedSecretName)
      )
        code = "command_secret_denied";
    }
    if (code) {
      await tx.insert(auditEvents).values({
        workspaceId: input.workspaceId,
        actorId: input.reviewerUserId,
        action: "command.review_rejected",
        targetType: "command",
        targetId: command.id,
        requestId: input.requestId,
        outcome: "denied",
        metadata: { code, commandDigest: command.digest },
      });
      return { code };
    }
    const operationId =
      input.outcome === "approved" ? crypto.randomUUID() : null;
    const privateOutcomes = {
      cancel: {
        note: "Command cancelled.",
        status: "cancelled",
        transition: "cancelled",
      },
      decline: {
        note: "Private request declined.",
        status: "review_denied",
        transition: "private_request_declined",
      },
    } as const;
    const resolution =
      privateDecision && privateDecision.action !== "answer"
        ? privateOutcomes[privateDecision.action]
        : undefined;
    const [review] = await tx
      .insert(commandReviews)
      .values({
        commandId: command.id,
        policyDecisionId: decision!.id,
        commandDigest: command.digest,
        reviewerUserId: input.reviewerUserId,
        outcome: input.outcome,
        note: resolution?.note ?? input.note,
        decidedAt: now,
        consumingOperationId: operationId,
        consumedAt: operationId ? now : null,
      })
      .returning();
    if (privateDecision?.action === "answer") {
      await tx.insert(privateCommandResponses).values({
        commandId: command.id,
        ciphertext: sealResponse(
          responseKey(
            privateDecision.encryptionKey,
            command,
            review!,
            decision!.expiresAt!,
          ),
          privateDecision.value,
        ),
      });
    }
    await tx
      .update(commandRequests)
      .set({
        status:
          resolution?.status ??
          (operationId ? "execution_queued" : "review_denied"),
        completedAt: input.outcome === "denied" ? now : null,
        updatedAt: now,
      })
      .where(eq(commandRequests.id, command.id));
    let createdGrantId: string | undefined;
    if (input.alwaysAllow && command.workbenchCapture) {
      const parsedCommand = commandRequestSchema.parse(command.request);
      if (!isSandboxedCommandRequest(parsedCommand)) {
        throw new CommandConflict("command_review_invalid");
      }
      const pattern = deriveCommandGrantPattern(parsedCommand.command);
      const [existingGrant] = await tx
        .select()
        .from(workbenchCommandGrants)
        .where(
          and(
            eq(
              workbenchCommandGrants.threadId,
              command.workbenchCapture.threadId,
            ),
            eq(workbenchCommandGrants.matchKey, pattern.matchKey),
            isNull(workbenchCommandGrants.revokedAt),
          ),
        )
        .limit(1)
        .for("update");
      if (
        existingGrant &&
        (await matchingThreadGrant(
          tx,
          input.workspaceId,
          command.workbenchCapture,
          parsedCommand.command,
          existingGrant.id,
        ))
      ) {
        createdGrantId = existingGrant.id;
      } else {
        if (existingGrant)
          await revokeThreadCommandGrant(tx, {
            workspaceId: input.workspaceId,
            threadId: command.workbenchCapture.threadId,
            grantId: existingGrant.id,
            revokedByUserId: input.reviewerUserId,
            requestId: input.requestId,
          });
        const [insertedGrant] = await tx
          .insert(workbenchCommandGrants)
          .values({
            workspaceId: input.workspaceId,
            threadId: command.workbenchCapture.threadId,
            executable: pattern.executable,
            commandPrefix: pattern.commandPrefix,
            matchKey: pattern.matchKey,
            commandPattern: pattern.commandPattern,
            grantedByUserId: input.reviewerUserId,
            sourceCommandId: command.id,
            createdAt: now,
          })
          .returning();
        createdGrantId = insertedGrant!.id;
        await tx.insert(auditEvents).values({
          workspaceId: input.workspaceId,
          actorId: input.reviewerUserId,
          action: "command_grant.created",
          targetType: "workbench_command_grant",
          targetId: insertedGrant!.id,
          requestId: input.requestId,
          outcome: "succeeded",
          metadata: {
            threadId: command.workbenchCapture.threadId,
            commandId: command.id,
            executable: pattern.executable,
            commandPrefix: pattern.commandPrefix,
            commandPattern: pattern.commandPattern,
          },
        });
      }
    }
    await recordTransition(
      tx,
      command,
      resolution?.transition ??
        (operationId ? "review_approved" : "review_denied"),
      input.reviewerUserId,
      input.requestId,
      {
        reviewId: review!.id,
        policyDecisionId: decision!.id,
        operationId,
        ...(createdGrantId
          ? { grantId: createdGrantId, alwaysAllow: true }
          : {}),
        ...(command.requestedDestination
          ? { destination: command.requestedDestination }
          : {}),
        ...(command.requestedSecretName
          ? { secretName: command.requestedSecretName }
          : {}),
      },
    );
    await queueCommandOutcome(tx, command, now, decision!, review!);
    return { review: review! };
  });
  if (result.code) throw new CommandConflict(result.code);
  return result.review!;
}

export async function listThreadCommandGrants(
  db: Database,
  workspaceId: string,
  threadId: string,
): Promise<WorkbenchCommandGrant[]> {
  const rows = await db
    .select({
      id: workbenchCommandGrants.id,
      threadId: workbenchCommandGrants.threadId,
      executable: workbenchCommandGrants.executable,
      commandPrefix: workbenchCommandGrants.commandPrefix,
      commandPattern: workbenchCommandGrants.commandPattern,
      createdAt: workbenchCommandGrants.createdAt,
      grantedById: users.id,
      grantedByName: users.name,
      grantedByEmail: users.email,
    })
    .from(workbenchCommandGrants)
    .innerJoin(users, eq(workbenchCommandGrants.grantedByUserId, users.id))
    .where(
      and(
        eq(workbenchCommandGrants.workspaceId, workspaceId),
        eq(workbenchCommandGrants.threadId, threadId),
        isNull(workbenchCommandGrants.revokedAt),
      ),
    )
    .orderBy(asc(workbenchCommandGrants.createdAt));

  return rows.map((row) => ({
    id: row.id,
    threadId: row.threadId,
    executable: row.executable,
    commandPrefix: row.commandPrefix,
    commandPattern: row.commandPattern,
    grantedBy: {
      id: row.grantedById,
      name: row.grantedByName,
      email: row.grantedByEmail,
    },
    createdAt: row.createdAt.toISOString(),
  }));
}

export async function revokeThreadCommandGrant(
  db: Database,
  input: {
    workspaceId: string;
    threadId: string;
    grantId: string;
    revokedByUserId: string;
    requestId: string;
  },
): Promise<{ id: string } | null> {
  return db.transaction(async (tx) => {
    const clock = await tx.execute<{ now: string }>(
      sql`select clock_timestamp() as now`,
    );
    const now = new Date(clock.rows[0]!.now);
    const [revoked] = await tx
      .update(workbenchCommandGrants)
      .set({
        revokedAt: now,
        revokedByUserId: input.revokedByUserId,
      })
      .where(
        and(
          eq(workbenchCommandGrants.id, input.grantId),
          eq(workbenchCommandGrants.workspaceId, input.workspaceId),
          eq(workbenchCommandGrants.threadId, input.threadId),
          isNull(workbenchCommandGrants.revokedAt),
        ),
      )
      .returning();
    if (!revoked) return null;
    await tx.insert(auditEvents).values({
      workspaceId: input.workspaceId,
      actorId: input.revokedByUserId,
      action: "command_grant.revoked",
      targetType: "workbench_command_grant",
      targetId: revoked.id,
      requestId: input.requestId,
      outcome: "succeeded",
      metadata: {
        threadId: revoked.threadId,
        executable: revoked.executable,
        commandPrefix: revoked.commandPrefix,
        commandPattern: revoked.commandPattern,
        grantedByUserId: revoked.grantedByUserId,
      },
    });
    return { id: revoked.id };
  });
}

export async function approvePendingWorkbenchCommands(
  db: Database,
  input: {
    workspaceId: string;
    threadId: string;
    reviewerUserId: string;
    requestId: string;
  },
): Promise<{ approvedCount: number }> {
  const pending = await db
    .select({
      commandId: commandRequests.id,
      analysisSessionId: commandRequests.analysisSessionId,
      digest: commandRequests.digest,
      request: commandRequests.request,
    })
    .from(commandRequests)
    .innerJoin(
      analysisSessions,
      and(
        eq(commandRequests.analysisSessionId, analysisSessions.id),
        eq(commandRequests.workspaceId, analysisSessions.workspaceId),
      ),
    )
    .where(
      and(
        eq(commandRequests.workspaceId, input.workspaceId),
        eq(commandRequests.status, "waiting_for_approval"),
        eq(analysisSessions.status, "waiting_for_approval"),
        isNull(commandRequests.requestedDestination),
        isNull(commandRequests.requestedSecretName),
        isNull(commandRequests.privateRequest),
        sql`${analysisSessions.origin}->>'taskId' = ${`workbench:${input.threadId}`}`,
      ),
    );

  let approvedCount = 0;
  for (const cmd of pending) {
    const parsedRequest = commandRequestSchema.safeParse(cmd.request);
    if (
      !parsedRequest.success ||
      !isSandboxedCommandRequest(parsedRequest.data)
    ) {
      continue;
    }
    try {
      await reviewCommand(db, {
        workspaceId: input.workspaceId,
        analysisSessionId: cmd.analysisSessionId,
        commandId: cmd.commandId,
        reviewerUserId: input.reviewerUserId,
        outcome: "approved",
        expectedDigest: cmd.digest,
        note: FULL_ACCESS_AUTO_APPROVE_NOTE,
        requestId: input.requestId,
      });
      approvedCount += 1;
    } catch (error) {
      if (
        !(error instanceof CommandConflict) ||
        !IGNORED_PENDING_APPROVAL_CONFLICTS.has(error.code)
      ) {
        throw error;
      }
    }
  }
  return { approvedCount };
}

export async function expireCommandReview(
  db: Database,
  job: {
    workspaceId: string;
    analysisSessionId: string;
    attemptId: string;
    commandId: string;
    policyDecisionId: string;
  },
) {
  return db.transaction(async (tx) => {
    const { session, attempt } = await lockSession(
      tx,
      job.workspaceId,
      job.analysisSessionId,
      job.attemptId,
    );
    const [command] = await tx
      .select()
      .from(commandRequests)
      .where(
        and(
          eq(commandRequests.workspaceId, job.workspaceId),
          eq(commandRequests.analysisSessionId, job.analysisSessionId),
          eq(commandRequests.attemptId, job.attemptId),
          eq(commandRequests.id, job.commandId),
        ),
      )
      .for("update");
    if (command?.privateRequest && command.status !== "waiting_for_approval") {
      await tx
        .delete(privateCommandResponses)
        .where(
          and(
            eq(privateCommandResponses.commandId, command.id),
            sql`exists (select 1 from ${commandPolicyDecisions} where ${commandPolicyDecisions.commandId} = ${command.id} and ${commandPolicyDecisions.expiresAt} <= clock_timestamp())`,
          ),
        );
      return false;
    }
    if (
      !command ||
      command.status !== "waiting_for_approval" ||
      session.status !== "waiting_for_approval" ||
      attempt.status !== "waiting_for_approval" ||
      session.cancellationRequestedAt ||
      session.staleAt ||
      attempt.attemptNumber !== session.attemptCount
    )
      return false;
    const [decision] = await tx
      .select()
      .from(commandPolicyDecisions)
      .where(
        and(
          eq(commandPolicyDecisions.id, job.policyDecisionId),
          eq(commandPolicyDecisions.commandId, command.id),
        ),
      )
      .for("update");
    const [review] = await tx
      .select()
      .from(commandReviews)
      .where(eq(commandReviews.commandId, command.id))
      .for("update");
    const clock = await tx.execute<{ now: string }>(
      sql`select clock_timestamp() as now`,
    );
    const now = new Date(clock.rows[0]!.now);
    if (
      review ||
      decision?.outcome !== "approval_required" ||
      !decision.expiresAt ||
      now < decision.expiresAt ||
      decision.commandDigest !== command.digest
    )
      return false;
    await tx
      .update(commandRequests)
      .set({ status: "review_expired", completedAt: now, updatedAt: now })
      .where(eq(commandRequests.id, command.id));
    await recordTransition(
      tx,
      command,
      "review_expired",
      command.requestedByUserId,
      decision.id,
    );
    await queueCommandOutcome(tx, command, now, decision);
    return true;
  });
}

// Called inside the existing session cancellation transaction, under its lock.
// Running executions require the signed cancellation protocol, not this path.
export async function cancelPendingCommands(
  tx: Transaction,
  workspaceId: string,
  sessionId: string,
  actorId: string,
  requestId: string,
  now: Date,
) {
  const commands = await tx
    .update(commandRequests)
    .set({ status: "cancelled", completedAt: now, updatedAt: now })
    .where(
      and(
        eq(commandRequests.workspaceId, workspaceId),
        eq(commandRequests.analysisSessionId, sessionId),
        inArray(commandRequests.status, [
          "waiting_for_approval",
          "execution_queued",
        ]),
      ),
    )
    .returning();
  for (const command of commands) {
    await tx
      .update(commandExecutions)
      .set({ state: "cancelled", completedAt: now })
      .where(
        and(
          eq(commandExecutions.commandId, command.id),
          eq(commandExecutions.state, "queued"),
        ),
      );
    await recordTransition(tx, command, "cancelled", actorId, requestId);
  }
  return commands;
}
