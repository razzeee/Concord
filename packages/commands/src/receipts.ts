import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { auditEvents, commandExecutions, commandPolicyDecisions, commandRequests, commandReviews, type createDatabase } from "@concord/database";
import { commandAuditMetadataSchema, commandReceiptSchema, type CommandReceipt } from "@concord/contracts";

export async function readCommandReceipts(db: Omit<ReturnType<typeof createDatabase>["db"], "$client">, workspaceId: string, sessionId: string): Promise<CommandReceipt[]> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`set transaction isolation level repeatable read, read only`);
    const commands = await tx.select().from(commandRequests).where(and(eq(commandRequests.workspaceId, workspaceId), eq(commandRequests.analysisSessionId, sessionId))).orderBy(asc(commandRequests.createdAt), asc(commandRequests.id));
    if (!commands.length) return [];
    const ids = commands.map((command) => command.id);
    const decisions = await tx.select().from(commandPolicyDecisions).where(inArray(commandPolicyDecisions.commandId, ids));
    const reviews = await tx.select().from(commandReviews).where(inArray(commandReviews.commandId, ids));
    const executions = await tx.select().from(commandExecutions).where(inArray(commandExecutions.commandId, ids));
    const audit = await tx.select().from(auditEvents).where(and(eq(auditEvents.workspaceId, workspaceId), eq(auditEvents.targetType, "command"), inArray(auditEvents.targetId, ids))).orderBy(asc(auditEvents.id));
    return commands.map((command) => {
      const decision = decisions.find((row) => row.commandId === command.id)!;
      const review = reviews.find((row) => row.commandId === command.id);
      const execution = executions.find((row) => row.commandId === command.id);
      return commandReceiptSchema.parse({ id: command.id, requestedByUserId: command.requestedByUserId, generation: command.generation, request: command.request, digest: command.digest, status: command.status, createdAt: command.createdAt.toISOString(), completedAt: command.completedAt?.toISOString() ?? null,
        decision: { id: decision.id, policy: { outcome: decision.outcome, policyVersion: decision.policyVersion, ruleId: decision.ruleId, reason: decision.reason, limits: decision.limits }, expiresAt: decision.expiresAt?.toISOString() ?? null },
        review: review ? { id: review.id, reviewerUserId: review.reviewerUserId, outcome: review.outcome, note: review.note, decidedAt: review.decidedAt.toISOString() } : null,
        execution: execution ? { id: execution.id, state: execution.state, stale: execution.stale, result: execution.result } : null,
        audit: audit.filter((event) => event.targetId === command.id).map((event) => ({ id: event.id, action: event.action, actorId: event.actorId, outcome: event.outcome, createdAt: event.createdAt.toISOString(), metadata: commandAuditMetadataSchema.parse(event.metadata) })),
      });
    });
  });
}
