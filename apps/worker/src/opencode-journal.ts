import { and, eq } from "drizzle-orm";
import type { createDatabase } from "@concord/database";
import { openCodeOperations } from "@concord/database/schema";
import { OpenCodeDriverError, parseOpenCodeTurn, type OpenCodeJournal, type OpenCodeTurn } from "@concord/agents/opencode";
type Database = ReturnType<typeof createDatabase>["db"];

/** Owns a checkpoint only; admission and runtime leases belong to orchestration. */
export function createOpenCodeJournal(db: Database, scope: { workspaceId: string; sessionId: string; operationId: string }): OpenCodeJournal {
  const filter = and(eq(openCodeOperations.workspaceId, scope.workspaceId), eq(openCodeOperations.analysisSessionId, scope.sessionId), eq(openCodeOperations.operationId, scope.operationId));
  function validate(value: unknown) {
    const state = parseOpenCodeTurn(value);
    if (state.request.workspaceId !== scope.workspaceId || state.request.sessionId !== scope.sessionId || state.request.operationId !== scope.operationId) throw new OpenCodeDriverError("opencode_operation_scope_mismatch");
    return state;
  }
  async function read() {
    const [row] = await db.select().from(openCodeOperations).where(filter).limit(1);
    if (!row) return undefined;
    const state = validate(row.checkpoint);
    if (state.version !== row.version || state.requestHash !== row.requestHash) throw new OpenCodeDriverError("opencode_invalid_checkpoint");
    return state;
  }
  return {
    read,
    async initialize(value) {
      const state = validate(value);
      if (state.version !== 0) throw new OpenCodeDriverError("opencode_invalid_checkpoint");
      await db.insert(openCodeOperations).values({ workspaceId: scope.workspaceId, analysisSessionId: scope.sessionId, operationId: scope.operationId, version: state.version, requestHash: state.requestHash, checkpoint: state }).onConflictDoNothing();
      const stored = await read();
      if (!stored) throw new OpenCodeDriverError("opencode_operation_conflict");
      return stored;
    },
    async replace(expectedVersion: number, value: OpenCodeTurn) {
      const state = validate(value);
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0 || state.version !== expectedVersion + 1) throw new OpenCodeDriverError("opencode_invalid_checkpoint");
      const rows = await db.update(openCodeOperations).set({ version: state.version, checkpoint: state, updatedAt: new Date() })
        .where(and(filter, eq(openCodeOperations.version, expectedVersion), eq(openCodeOperations.requestHash, state.requestHash)))
        .returning({ operationId: openCodeOperations.operationId });
      return rows.length === 1;
    },
  };
}
