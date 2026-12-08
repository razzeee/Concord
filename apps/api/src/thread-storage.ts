import { interactiveThreads, type createDatabase } from "@concord/database";
import { eq, sql } from "drizzle-orm";
import {
  createSessionWorktree,
  removeSessionStorage,
  removeSessionWorktree,
} from "./interactive-workbench.js";

type WorktreeInput = Parameters<typeof createSessionWorktree>[0];
type SessionWorktree = Awaited<ReturnType<typeof createSessionWorktree>>;

type Db = ReturnType<typeof createDatabase>["db"];
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type ThreadFields = Omit<
  typeof interactiveThreads.$inferInsert,
  | "id"
  | "workspaceId"
  | "branch"
  | "baseBranch"
  | "applicationRepositoryUrl"
  | "baseRevision"
  | "worktreePath"
  | "storagePath"
>;
type InsertThread = (
  fields: ThreadFields,
) => Promise<typeof interactiveThreads.$inferSelect>;

export async function withThreadStorage<T>(
  db: Db,
  input: WorktreeInput,
  persist: (tx: Tx, acquireStorage: () => Promise<InsertThread>) => Promise<T>,
): Promise<T> {
  let owned: SessionWorktree | undefined;
  let inserted = false;
  let awaitingCommit = false;
  const lockThread = sql`select pg_advisory_xact_lock(hashtextextended(${`thread-storage:${input.threadId}`},0))`;
  async function discard() {
    if (!owned) return;
    try {
      await removeSessionWorktree(
        input.workspaceId,
        owned.worktreePath,
        input.branch,
      );
    } finally {
      removeSessionStorage(owned.storagePath);
    }
  }
  let result: T;
  try {
    result = await db.transaction(async (tx) => {
      const value = await persist(tx, async () => {
        if (input.additionalRepositoryId)
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtextextended(${`repository-worktree:${input.additionalRepositoryId}`},0))`,
          );
        const tree = await createSessionWorktree(input);
        owned = tree;
        return async (fields) => {
          await tx.execute(lockThread);
          const [thread] = await tx
            .insert(interactiveThreads)
            .values({
              ...fields,
              id: input.threadId,
              workspaceId: input.workspaceId,
              branch: input.branch,
              baseBranch: input.baseBranch,
              applicationRepositoryUrl: input.repoCloneUrl,
              baseRevision: tree.baseRevision,
              storagePath: tree.storagePath,
              worktreePath: tree.worktreePath,
            })
            .returning();
          inserted = true;
          return thread!;
        };
      });
      awaitingCommit = inserted;
      return value;
    });
  } catch (error) {
    try {
      if (awaitingCommit) {
        const committed = await db.transaction(async (tx) => {
          await tx.execute(lockThread);
          return tx
            .select({ id: interactiveThreads.id })
            .from(interactiveThreads)
            .where(eq(interactiveThreads.id, input.threadId));
        });
        if (committed.length) owned = undefined;
      }
      await discard();
    } catch {
      process.emitWarning(
        `Could not confirm or clean up thread storage for ${input.threadId}`,
      );
    }
    throw error;
  }
  if (!inserted) await discard();
  return result;
}
