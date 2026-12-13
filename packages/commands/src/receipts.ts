import { and, asc, eq, inArray, sql } from "drizzle-orm";
import {
  auditEvents,
  commandExecutions,
  commandPolicyDecisions,
  commandRequests,
  commandReviews,
  commandSourceTargets,
  users,
  type createDatabase,
} from "@concord/database";
import {
  commandAuditMetadataSchema,
  commandReceiptSchema,
  type CommandReceipt,
} from "@concord/contracts";
import { matchesWorkbenchReceipt } from "./workbench-capture.js";

export async function readCommandReceipts(
  db: Omit<ReturnType<typeof createDatabase>["db"], "$client">,
  workspaceId: string,
  sessionId: string,
): Promise<CommandReceipt[]> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`set transaction isolation level repeatable read, read only`,
    );
    const commands = await tx
      .select()
      .from(commandRequests)
      .where(
        and(
          eq(commandRequests.workspaceId, workspaceId),
          eq(commandRequests.analysisSessionId, sessionId),
        ),
      )
      .orderBy(asc(commandRequests.createdAt), asc(commandRequests.id));
    if (!commands.length) return [];
    const ids = commands.map((command) => command.id);
    const decisions = await tx
      .select()
      .from(commandPolicyDecisions)
      .where(inArray(commandPolicyDecisions.commandId, ids));
    const reviews = await tx
      .select()
      .from(commandReviews)
      .where(inArray(commandReviews.commandId, ids));
    const executions = await tx
      .select()
      .from(commandExecutions)
      .where(inArray(commandExecutions.commandId, ids));
    const preparations = executions.length
      ? await tx
          .select()
          .from(commandSourceTargets)
          .where(
            inArray(
              commandSourceTargets.executionOperationId,
              executions.map((execution) => execution.operationId),
            ),
          )
      : [];
    const audit = await tx
      .select({ event: auditEvents, actor: users.name })
      .from(auditEvents)
      .leftJoin(users, eq(users.id, auditEvents.actorId))
      .where(
        and(
          eq(auditEvents.workspaceId, workspaceId),
          eq(auditEvents.targetType, "command"),
          inArray(auditEvents.targetId, ids),
        ),
      )
      .orderBy(asc(auditEvents.id));
    return Promise.all(
      commands.map(async (command) => {
        if (
          command.workbenchCapture &&
          !(await matchesWorkbenchReceipt(command))
        ) {
          throw new Error("command_digest_mismatch");
        }
        const decision = decisions.find((row) => row.commandId === command.id)!;
        const review = reviews.find((row) => row.commandId === command.id);
        const execution = executions.find(
          (row) => row.commandId === command.id,
        );
        const target = preparations.find(
          (row) => row.executionOperationId === execution?.operationId,
        );
        const events = audit.filter(
          ({ event }) => event.targetId === command.id,
        );
        const actor = (action: string) => {
          const entry = events.find(({ event }) => event.action === action);
          return entry?.actor ?? entry?.event.actorId ?? undefined;
        };
        return commandReceiptSchema.parse({
          waitCancelledBy: actor("command.wait_cancelled"),
          cancellationRequestedBy:
            actor("command.cancellation_requested") ??
            actor("command.cancelled"),
          id: command.id,
          requestedByUserId: command.requestedByUserId,
          generation: command.generation,
          request: command.request,
          capture: command.workbenchCapture ?? undefined,
          digest: command.digest,
          status: command.status,
          createdAt: command.createdAt.toISOString(),
          completedAt: command.completedAt?.toISOString() ?? null,
          requestedDestination: command.requestedDestination ?? undefined,
          requestedSecretName: command.requestedSecretName ?? undefined,
          privateRequest: command.privateRequest
            ? { ...command.privateRequest, canRespond: false, canAnswer: false }
            : undefined,
          decision: {
            id: decision.id,
            policy: {
              outcome: decision.outcome,
              policyVersion: decision.policyVersion,
              ruleId: decision.ruleId,
              reason: decision.reason,
              limits: decision.limits,
            },
            expiresAt: decision.expiresAt?.toISOString() ?? null,
          },
          review: review
            ? {
                id: review.id,
                reviewerUserId: review.reviewerUserId,
                outcome: review.outcome,
                note: review.note,
                decidedAt: review.decidedAt.toISOString(),
              }
            : null,
          execution: execution
            ? {
                id: execution.id,
                operationId: execution.operationId,
                state: execution.state,
                stale: execution.stale,
                result: execution.result,
                preparation: target
                  ? {
                      state: target.state,
                      reason: target.reason,
                      reconciliation: target.reconciliation,
                      sourceCleanup: target.sourceCleanup,
                    }
                  : null,
              }
            : null,
          audit: events.map(({ event }) => ({
            id: event.id,
            action: event.action,
            actorId: event.actorId,
            outcome: event.outcome,
            createdAt: event.createdAt.toISOString(),
            metadata: commandAuditMetadataSchema.parse(event.metadata),
          })),
        });
      }),
    );
  });
}
