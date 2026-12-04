import { and, eq } from "drizzle-orm";
import type { createDatabase } from "@concord/database";
import { piDurableOperations } from "@concord/database/schema";
import {
  parsePiDurableTurn,
  PiDurableDriverError,
  type PiDurableJournal,
  type PiDurableTurn,
} from "@concord/agents/pi-durable";
type Database = ReturnType<typeof createDatabase>["db"];

/** Owns a checkpoint only; admission and runtime leases belong to orchestration. */
export function createPiDurableJournal(
  db: Database,
  scope: { workspaceId: string; sessionId: string; operationId: string },
): PiDurableJournal {
  const filter = and(
    eq(piDurableOperations.workspaceId, scope.workspaceId),
    eq(piDurableOperations.analysisSessionId, scope.sessionId),
    eq(piDurableOperations.operationId, scope.operationId),
  );
  function validate(value: unknown) {
    const state = parsePiDurableTurn(value);
    if (
      state.request.workspaceId !== scope.workspaceId ||
      state.request.sessionId !== scope.sessionId ||
      state.request.operationId !== scope.operationId
    ) {
      throw new PiDurableDriverError("pi_durable_operation_scope_mismatch");
    }
    return state;
  }
  async function read() {
    const [row] = await db
      .select()
      .from(piDurableOperations)
      .where(filter)
      .limit(1);
    if (!row) return undefined;
    const state = validate(row.checkpoint);
    if (
      state.version !== row.version ||
      state.requestHash !== row.requestHash
    ) {
      throw new PiDurableDriverError("pi_durable_invalid_checkpoint");
    }
    return state;
  }
  return {
    read,
    async initialize(value) {
      const state = validate(value);
      if (state.version !== 0)
        throw new PiDurableDriverError("pi_durable_invalid_checkpoint");
      await db
        .insert(piDurableOperations)
        .values({
          workspaceId: scope.workspaceId,
          analysisSessionId: scope.sessionId,
          operationId: scope.operationId,
          version: state.version,
          requestHash: state.requestHash,
          checkpoint: state,
        })
        .onConflictDoNothing();
      const stored = await read();
      if (!stored)
        throw new PiDurableDriverError("pi_durable_operation_conflict");
      return stored;
    },
    async replace(expectedVersion: number, value: PiDurableTurn) {
      const state = validate(value);
      if (
        !Number.isSafeInteger(expectedVersion) ||
        expectedVersion < 0 ||
        state.version !== expectedVersion + 1
      ) {
        throw new PiDurableDriverError("pi_durable_invalid_checkpoint");
      }
      const rows = await db
        .update(piDurableOperations)
        .set({
          version: state.version,
          checkpoint: state,
          updatedAt: new Date(),
        })
        .where(
          and(
            filter,
            eq(piDurableOperations.version, expectedVersion),
            eq(piDurableOperations.requestHash, state.requestHash),
          ),
        )
        .returning({ operationId: piDurableOperations.operationId });
      return rows.length === 1;
    },
  };
}
