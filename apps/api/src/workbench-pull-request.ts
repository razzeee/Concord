import { createHash } from "node:crypto";
import {
  type codeReviews,
  interactiveThreads,
  workbenchForgeRequests as requests,
  type createDatabase,
} from "@concord/database";
import { forgeWriteRejected, type GitForgeProvider } from "@concord/git";
import { eq } from "drizzle-orm";

type Database = ReturnType<typeof createDatabase>["db"];

function requestKey(threadId: string) {
  return createHash("sha256")
    .update(`workbench-pr:${threadId}`)
    .digest("hex")
    .slice(0, 32);
}

export async function pendingPullRequest(db: Database, threadId: string) {
  const [reservation] = await db
    .select()
    .from(requests)
    .where(eq(requests.id, requestKey(threadId)));
  return reservation;
}

export function workbenchPullRequest(
  db: Database,
  provider: GitForgeProvider,
  threadId: string,
  actorId: string,
  repository: NonNullable<typeof codeReviews.$inferSelect.repositoryPin>,
  target: { fullName: string; head: string; base: string },
  requireAccess: (
    tx: Parameters<Parameters<Database["transaction"]>[0]>[0],
  ) => Promise<void>,
) {
  const id = requestKey(threadId);
  const digest = createHash("sha256")
    .update(JSON.stringify([threadId, actorId, repository, target]))
    .digest("hex");
  return {
    async recover(pending: typeof requests.$inferSelect) {
      if (
        pending.actorId !== actorId ||
        pending.threadId !== threadId ||
        pending.digest !== digest
      )
        return null;
      return provider.findOperationPullRequest({
        ...target,
        operationId: digest,
      });
    },
    async create(title: string, body: string) {
      await db.transaction(async (tx) => {
        await requireAccess(tx);
        await tx.insert(requests).values({ id, threadId, actorId, digest });
      });
      try {
        return await provider.createPullRequest(target.fullName, {
          head: target.head,
          base: target.base,
          operationId: digest,
          title,
          body,
        });
      } catch (error) {
        if (forgeWriteRejected(error))
          await db.delete(requests).where(eq(requests.id, id));
        throw error;
      }
    },
    async link({ number, url }: { number: number; url: string }) {
      await db.transaction(async (tx) => {
        await requireAccess(tx);
        await tx
          .update(interactiveThreads)
          .set({
            pullRequestNumber: number,
            pullRequestUrl: url,
            updatedAt: new Date(),
          })
          .where(eq(interactiveThreads.id, threadId));
        await tx
          .update(requests)
          .set({ receipt: { number, html_url: url } })
          .where(eq(requests.id, id));
      });
    },
  };
}
