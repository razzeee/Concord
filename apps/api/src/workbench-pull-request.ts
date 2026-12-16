import { createHash, createPrivateKey } from "node:crypto";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import {
  type codeReviews,
  type gitForgeConnections,
  type repositoryConnections,
  interactiveThreads,
  workbenchForgeRequests as requests,
  type createDatabase,
} from "@concord/database";
import {
  forgeWriteRejected,
  gitHubAppReview,
  type GitForgeProvider,
} from "@concord/git";
import { eq } from "drizzle-orm";

type Database = ReturnType<typeof createDatabase>["db"];

const pilot = z.object({
  workspaceId: z.uuid(),
  repositoryId: z.int().positive(),
  appId: z.int().positive(),
  installationId: z.int().positive(),
  keyPath: z.string().min(1),
});

export async function selectedInstallation(
  forge: typeof gitForgeConnections.$inferSelect,
  repositoryId: number | null,
) {
  const raw = process.env.CONCORD_GITHUB_APP;
  if (!raw || forge.provider !== "github") return;
  const config = pilot.parse(JSON.parse(raw));
  if (
    config.workspaceId !== forge.workspaceId ||
    repositoryId !== config.repositoryId
  )
    return;
  if (forge.baseUrl !== "https://github.com")
    throw new Error("GitHub App host unavailable");
  return {
    ...config,
    privateKey: createPrivateKey(await readFile(config.keyPath)),
  };
}

export async function reviewInstallation(
  thread: typeof interactiveThreads.$inferSelect,
  repository: typeof repositoryConnections.$inferSelect,
  forge: typeof gitForgeConnections.$inferSelect,
  operation: "preview" | "submit" | "recover",
) {
  const config = await selectedInstallation(
    forge,
    repository.externalRepositoryId,
  );
  if (!config) return;
  if (
    !repository.fullName ||
    repository.url !== `https://github.com/${repository.fullName}.git` ||
    !thread.baseRevision ||
    thread.baseBranch !== repository.defaultBranch
  )
    throw new Error("GitHub App destination unavailable");
  return gitHubAppReview(
    config,
    {
      fullName: repository.fullName,
      base: thread.baseBranch,
      revision: thread.baseRevision,
      head: thread.branch,
    },
    operation,
  );
}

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
  target: {
    fullName: string;
    head: string;
    base: string;
    confirmation?: string;
  },
  requireAccess: (
    tx: Parameters<Parameters<Database["transaction"]>[0]>[0],
  ) => Promise<GitForgeProvider | undefined>,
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
      const author = await db.transaction(async (tx) => {
        const personal = await requireAccess(tx);
        await tx.insert(requests).values({ id, threadId, actorId, digest });
        return personal ?? provider;
      });
      try {
        return await author.createPullRequest(target.fullName, {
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
