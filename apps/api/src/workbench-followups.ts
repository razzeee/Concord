import { recordAudit } from "@concord/audit";
import { visibleWorkspaceAnalysisSessions } from "./analysis-session-visibility.js";
import { and, asc, desc, eq, isNull, isNotNull, lte, sql } from "drizzle-orm";
import {
  type createDatabase,
  workbenchWatches as watches,
  workbenchIssueLinks as links,
  interactiveThreads,
  analysisSessions,
  workspaceAgentProfiles,
  repositoryConnections,
  gitForgeConnections,
} from "@concord/database";
import { z } from "zod";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { INTERACTIVE_SQLITE_FILENAME } from "@concord/agents/interactive";
import type {
  InteractiveThreadView,
  InteractiveMcpBridge,
} from "@concord/agents/interactive";
import {
  workbenchIssueSchema as issue,
  workbenchWatchTargetSchema,
  type ForgeIssueSelection,
  idSchema,
} from "@concord/contracts";

type Database = ReturnType<typeof createDatabase>["db"];
type Watch = typeof watches.$inferSelect;
export class MissingWaitJournal extends Error {
  constructor() {
    super("Restore the missing Workbench journal before resuming the wait.");
  }
}
export function requireWaitJournal(storagePath: string) {
  if (!existsSync(join(storagePath, INTERACTIVE_SQLITE_FILENAME)))
    throw new MissingWaitJournal();
}
export function childStatus(view: InteractiveThreadView) {
  if (view.pendingQuestions.length) return "Needs input";
  if (view.runFailure) return "Failed";
  return view.busy || view.compacting || view.queuedInputs > 0
    ? null
    : "Finished";
}
const watch = z.strictObject({
  requestId: idSchema.optional(),
  target: workbenchWatchTargetSchema,
  timeoutMinutes: z.int().min(1).max(1440).default(60),
});
const schemas = {
  watch_workbench_task: watch,
  cancel_workbench_watch: z.strictObject({ watchId: idSchema }),
  list_workbench_watches: z.strictObject({}),
  link_issue: issue,
  unlink_issue: issue,
  list_thread_issues: z.strictObject({}),
};
const descriptions = {
  watch_workbench_task:
    "Notify this thread when a child or analysis session finishes or needs input, CI fails or finishes, the head changes or the deadline passes. To wait for a review change, pass reviewDigest from list_pull_request_reviews.",
  cancel_workbench_watch:
    "Stop a pending notification without interrupting the child thread or CI.",
  list_workbench_watches:
    "List this thread's recent background watches, deadlines and outcomes.",
  link_issue: "Associate a Forgejo issue with this thread and its Story.",
  unlink_issue: "Remove the issue association without closing the issue.",
  list_thread_issues: "List issue associations for this thread.",
};
export const followupTools = Object.entries(schemas).map(([name, schema]) => ({
  name,
  description: descriptions[name as keyof typeof descriptions],
  inputSchema: z.toJSONSchema(schema, { io: "input" }),
  replay: name.startsWith("list_") ? ("safe" as const) : ("unsafe" as const),
}));
export { schemas as followupSchemas };

export function readableProfile(actorId: string) {
  return and(
    eq(workspaceAgentProfiles.enabled, true),
    sql`(${workspaceAgentProfiles.scope} = 'workspace_bot' or ${workspaceAgentProfiles.ownerUserId} = ${actorId})`,
  );
}

export async function activeWaits(
  db: Database,
  threadId: string,
  workspaceId: string,
  actorId: string,
  delivery: boolean,
) {
  const rows = await db
    .select({
      id: watches.id,
      target: watches.target,
      childNumber: interactiveThreads.number,
      sessionNumber: analysisSessions.number,
      repository: repositoryConnections.fullName,
      actorId: watches.actorId,
      expiresAt: watches.expiresAt,
    })
    .from(watches)
    .leftJoin(
      interactiveThreads,
      and(
        eq(interactiveThreads.workspaceId, workspaceId),
        sql`${interactiveThreads.id}=(${watches.target}->>'threadId')::uuid`,
      ),
    )
    .leftJoin(
      workspaceAgentProfiles,
      and(
        eq(workspaceAgentProfiles.id, interactiveThreads.agentProfileId),
        eq(workspaceAgentProfiles.workspaceId, workspaceId),
        readableProfile(actorId),
      ),
    )
    .leftJoin(
      analysisSessions,
      and(
        visibleWorkspaceAnalysisSessions(workspaceId, actorId),
        sql`${analysisSessions.id}=(${watches.target}->>'sessionId')::uuid`,
      ),
    )
    .leftJoin(
      repositoryConnections,
      and(
        eq(repositoryConnections.workspaceId, workspaceId),
        isNull(repositoryConnections.deletedAt),
        sql`${repositoryConnections.id}=(${watches.target}->>'connectionId')::uuid and ${repositoryConnections.sourceGeneration}::text=${watches.target}->>'sourceGeneration'`,
      ),
    )
    .where(
      and(
        eq(watches.threadId, threadId),
        isNull(watches.outcome),
        sql`(${workspaceAgentProfiles.id} is not null or ${analysisSessions.id} is not null or (${delivery} and ${repositoryConnections.id} is not null))`,
      ),
    )
    .orderBy(asc(watches.expiresAt));
  return rows.map(
    ({
      id,
      target,
      childNumber,
      sessionNumber,
      repository,
      actorId,
      expiresAt,
    }) => ({
      id,
      actorId,
      deadline: expiresAt.toISOString(),
      ...(target.kind === "thread"
        ? { childNumber: childNumber! }
        : {
            label:
              target.kind === "analysis"
                ? `analysis #${sessionNumber}`
                : `${target.reviewDigest ? "reviews" : "checks"} on ${repository ?? "repository"} PR #${target.number}`,
          }),
    }),
  );
}

export async function cancelWatch(
  db: Pick<Database, "update">,
  threadId: string,
  id: string,
  scope?: ReturnType<typeof and>,
) {
  const rows = await db
    .update(watches)
    .set({ outcome: "Cancelled", nextCheckAt: null })
    .where(
      and(
        eq(watches.threadId, threadId),
        eq(watches.id, id),
        scope,
        isNull(watches.outcome),
      ),
    )
    .returning();
  return rows.length === 1;
}

export function childWaitStore(
  db: Database,
  threadId: string,
  notify: () => void = () => {},
) {
  return {
    async parkChild(
      wait: Parameters<NonNullable<InteractiveMcpBridge["parkChild"]>>[0],
    ) {
      const target = { kind: "thread" as const, threadId: wait.childId };
      const created = await db
        .insert(watches)
        .values({
          id: wait.id,
          threadId,
          actorId: wait.actorId,
          parkedTaskId: wait.taskId,
          target,
          expiresAt: new Date(wait.deadline),
        })
        .onConflictDoNothing()
        .returning();
      if (created.length) {
        notify();
        return true;
      }
      const [row] = await db
        .select()
        .from(watches)
        .where(
          and(
            eq(watches.id, wait.id),
            eq(watches.threadId, threadId),
            eq(watches.actorId, wait.actorId),
            eq(watches.parkedTaskId, wait.taskId),
            eq(watches.target, target),
          ),
        );
      if (!row) throw new Error("Wait identity changed");
      return row.outcome !== "Cancelled";
    },
    async finishChildWait(id: string, cancelled: boolean) {
      const updated = await db
        .update(watches)
        .set({
          outcome: cancelled ? "Cancelled" : "Wait ended",
          nextCheckAt: null,
        })
        .where(
          and(
            eq(watches.id, id),
            eq(watches.threadId, threadId),
            isNotNull(watches.parkedTaskId),
            isNull(watches.outcome),
          ),
        )
        .returning();
      notify();
      if (updated.length) return cancelled;
      const [row] = await db
        .select({ outcome: watches.outcome })
        .from(watches)
        .where(and(eq(watches.id, id), eq(watches.threadId, threadId)));
      return row?.outcome === "Cancelled";
    },
  };
}

export async function visibleIssueLinks(
  db: Database,
  workspaceId: string,
  selection: ForgeIssueSelection,
  actorId: string,
) {
  const rows = await db
    .selectDistinct({
      repository: repositoryConnections.fullName,
      number: links.number,
      base: gitForgeConnections.baseUrl,
    })
    .from(links)
    .innerJoin(interactiveThreads, eq(interactiveThreads.id, links.threadId))
    .innerJoin(
      workspaceAgentProfiles,
      and(
        eq(workspaceAgentProfiles.id, interactiveThreads.agentProfileId),
        eq(workspaceAgentProfiles.workspaceId, workspaceId),
      ),
    )
    .innerJoin(
      repositoryConnections,
      and(
        eq(repositoryConnections.id, links.connectionId),
        eq(repositoryConnections.sourceGeneration, links.sourceGeneration),
      ),
    )
    .innerJoin(
      gitForgeConnections,
      eq(gitForgeConnections.id, repositoryConnections.gitForgeConnectionId),
    )
    .where(
      and(
        eq(interactiveThreads.workspaceId, workspaceId),
        eq(repositoryConnections.workspaceId, workspaceId),
        eq(gitForgeConnections.workspaceId, workspaceId),
        isNull(repositoryConnections.deletedAt),
        eq(gitForgeConnections.provider, "forgejo"),
        readableProfile(actorId),
        selection.kind === "thread"
          ? eq(links.threadId, selection.id)
          : eq(interactiveThreads.storyArtifactId, selection.id),
      ),
    )
    .orderBy(links.number);
  return rows.flatMap(({ repository, number, base }) => {
    if (!repository) return [];
    const url = new URL(base);
    if (
      url.username ||
      url.password ||
      !["http:", "https:"].includes(url.protocol)
    )
      return [];
    return [
      {
        repository,
        number,
        url: `${url.origin}${url.pathname.replace(/\/+$/, "")}/${repository.split("/").map(encodeURIComponent).join("/")}/issues/${number}`,
      },
    ];
  });
}

export function watchStore(
  db: Database,
  threadId: string,
  actorId: string,
  delivery: boolean,
) {
  const visibleActorWatches = and(
    eq(watches.threadId, threadId),
    eq(watches.actorId, actorId),
    delivery
      ? undefined
      : sql`${watches.target}->>'kind' in ('thread','analysis')`,
  );
  return {
    list: () =>
      db
        .select()
        .from(watches)
        .where(visibleActorWatches)
        .orderBy(desc(watches.expiresAt))
        .limit(50),
    async cancel(watchId: string) {
      return {
        cancelled: await cancelWatch(
          db,
          threadId,
          watchId,
          visibleActorWatches,
        ),
      };
    },
    async create(
      target: Watch["target"],
      timeoutMinutes: number,
      requestId: string = crypto.randomUUID(),
    ) {
      const [created] = await db
        .insert(watches)
        .values({
          id: requestId,
          threadId,
          actorId,
          target,
          expiresAt: new Date(Date.now() + timeoutMinutes * 60000),
        })
        .onConflictDoNothing()
        .returning();
      if (created) return created;
      const [existing] = await db
        .select()
        .from(watches)
        .where(
          and(
            visibleActorWatches,
            eq(watches.id, requestId),
            eq(watches.target, target),
          ),
        );
      if (!existing) throw new Error("Watch request ID conflict");
      return existing;
    },
  };
}

export function issueStore(
  db: Database,
  threadId: string,
  linkedBy: string,
  workspaceId: string,
  requestId: string,
) {
  return {
    list: () => db.select().from(links).where(eq(links.threadId, threadId)),
    add: (link: z.infer<typeof issue>) =>
      db
        .insert(links)
        .values({ ...link, threadId, linkedBy })
        .onConflictDoNothing(),
    remove: (link: z.infer<typeof issue>) =>
      db.transaction(async (tx) => {
        const [removed] = await tx
          .delete(links)
          .where(
            and(
              eq(links.threadId, threadId),
              eq(links.number, link.number),
              eq(links.connectionId, link.connectionId),
              eq(links.sourceGeneration, link.sourceGeneration),
            ),
          )
          .returning();
        if (removed)
          await recordAudit(tx, {
            workspaceId,
            actorId: linkedBy,
            action: "workbench.issue_unlinked",
            targetType: "workbench_thread",
            targetId: threadId,
            requestId,
            outcome: "succeeded",
            metadata: link,
          });
      }),
  };
}

export async function checkWatches(
  db: Database,
  inspect: (watch: Watch) => Promise<string | null>,
  deliver: (watch: Watch, outcome: string) => Promise<boolean>,
) {
  const pending = await db
    .select()
    .from(watches)
    .where(
      and(isNull(watches.deliveredAt), lte(watches.nextCheckAt, new Date())),
    )
    .orderBy(asc(watches.nextCheckAt))
    .limit(10);
  for (const item of pending) {
    const lease = new Date(Date.now() + 90000);
    const [claimed] = await db
      .update(watches)
      .set({ nextCheckAt: lease })
      .where(
        and(
          eq(watches.id, item.id),
          isNull(watches.deliveredAt),
          lte(watches.nextCheckAt, new Date()),
        ),
      )
      .returning();
    if (!claimed) continue;
    const outcome =
      (claimed.target.kind === "pull_request" ? null : claimed.outcome) ??
      (claimed.expiresAt <= new Date()
        ? "Timed out"
        : await inspect(claimed).catch((error) =>
            error instanceof MissingWaitJournal
              ? error.message
              : "The target is unavailable. Check access and retry.",
          ));
    const ownsLease = and(
      eq(watches.id, item.id),
      eq(watches.nextCheckAt, lease),
      isNull(watches.deliveredAt),
    );
    if (!outcome) {
      await db
        .update(watches)
        .set({ outcome: null, nextCheckAt: new Date(Date.now() + 30000) })
        .where(ownsLease);
      continue;
    }
    const [ready] = await db
      .update(watches)
      .set({ outcome })
      .where(ownsLease)
      .returning();
    if (!ready) continue;
    try {
      const delivered = await deliver(ready, outcome);
      await db
        .update(watches)
        .set(
          delivered
            ? { deliveredAt: new Date() }
            : { outcome: "Access changed", nextCheckAt: null },
        )
        .where(ownsLease);
    } catch (error) {
      if (
        error instanceof MissingWaitJournal ||
        ready.expiresAt <= new Date()
      ) {
        await db
          .update(watches)
          .set({
            nextCheckAt: null,
            outcome:
              error instanceof MissingWaitJournal
                ? error.message
                : "Notification could not be delivered.",
          })
          .where(ownsLease);
      }
      throw error;
    }
  }
}
