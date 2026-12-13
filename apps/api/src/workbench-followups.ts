import { recordAudit } from "@concord/audit";
import { visibleWorkspaceAnalysisSessions } from "./analysis-session-visibility.js";
import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  isNull,
  isNotNull,
  lte,
  or,
  sql,
} from "drizzle-orm";
import {
  type createDatabase,
  type PullRequestCursor,
  users,
  auditEvents,
  workbenchWatches as watches,
  workbenchIssueLinks as links,
  interactiveThreads,
  analysisSessions,
  workspaceAgentProfiles,
  repositoryConnections,
  sessionEvents,
  gitForgeConnections,
} from "@concord/database";
import { z } from "zod";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  INTERACTIVE_SQLITE_FILENAME,
  terminalChildOutcome,
} from "@concord/agents/interactive";
import type {
  InteractiveThreadView,
  InteractiveMcpBridge,
} from "@concord/agents/interactive";
import {
  workbenchIssueSchema as issue,
  orderPrStackSchema,
  requestPrGuideSchema,
  workbenchWatchTargetSchema,
  workbenchWaitSchema,
  type ChildWaitOutcome,
  type ForgeIssueSelection,
  idSchema,
} from "@concord/contracts";

type Database = ReturnType<typeof createDatabase>["db"];
type Watch = typeof watches.$inferSelect;
const cancelledOutcome = "Cancelled";
const deliveryFailure = "Notification could not be delivered.";
export const accessChanged = "Access changed";
export const missingJournal =
  "Restore the missing Workbench journal before resuming the wait.";
export class MissingWaitJournal extends Error {
  constructor() {
    super(missingJournal);
  }
}
export function hasWaitJournal(storagePath: string) {
  return existsSync(join(storagePath, INTERACTIVE_SQLITE_FILENAME));
}
export function requireWaitJournal(storagePath: string) {
  if (!hasWaitJournal(storagePath)) throw new MissingWaitJournal();
}
export function childStatus(view: InteractiveThreadView) {
  const outcome = terminalChildOutcome({
    waitingForQuestion: view.pendingQuestions.length > 0,
    runFailure: view.runFailure,
  });
  if (
    outcome === "Finished" &&
    (view.busy || view.compacting || view.queuedInputs > 0)
  )
    return null;
  return outcome;
}
const watch = z.strictObject({
  requestId: idSchema.optional(),
  target: workbenchWatchTargetSchema,
  timeoutMinutes: z.int().min(1).max(1440).default(60),
});
const schemas = {
  list_thread_pull_requests: z.strictObject({}),
  edit_thread_pull_requests: orderPrStackSchema,
  request_pull_request_guide: requestPrGuideSchema,
  watch_workbench_task: watch,
  cancel_workbench_watch: z.strictObject({ watchId: idSchema }),
  list_workbench_watches: z.strictObject({}),
  link_forge_issue: issue,
  unlink_forge_issue: issue,
  list_thread_forge_issues: z.strictObject({}),
};
const descriptions = {
  request_pull_request_guide:
    "Generate a review guide for a linked PR at its current base and head. Does not perform a Recheck or resolve findings.",
  list_thread_pull_requests:
    "Read this thread's ordered pull requests and stack version.",
  edit_thread_pull_requests:
    "Link, reorder or unlink pull requests in the thread repository. Pass the current version and complete ordered list of up to 12 numbers. This does not edit the forge.",
  watch_workbench_task:
    "Notify this thread when a child or analysis session finishes or needs input. Pull requests stop when checks finish or fail, the head changes or the deadline passes by default. Pass reviewDigest to wait for a review change. Set target.endCondition to lifecycle to follow checks, comments, conflicts, reviews and new heads until merge, closure or the deadline. Passing checks never authorizes a merge.",
  cancel_workbench_watch:
    "Stop a pending notification without interrupting the child thread or CI.",
  list_workbench_watches:
    "List this thread's recent background watches, deadlines and outcomes.",
  link_forge_issue:
    "Link an existing external forge issue to this thread and its Story, if present. Keep requirements and acceptance criteria in Concord.",
  unlink_forge_issue:
    "Remove this thread's link without closing the external forge issue.",
  list_thread_forge_issues:
    "List external forge issues linked to this thread and identify its Story, if present.",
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
  authorize: (target: Watch["target"]) => Promise<boolean>,
  history = false,
) {
  const inPanel = or(
    isNotNull(interactiveThreads.id),
    and(
      isNotNull(watches.lifecycle),
      sql`${watches.expiresAt} > now() - interval '1 day'`,
    ),
    and(
      isNull(watches.deliveredAt),
      sql`(${watches.nextCheckAt} is not null or (${watches.outcome} in (${deliveryFailure}, ${missingJournal}, ${accessChanged}) and ${watches.expiresAt} > now() - interval '1 day'))`,
    ),
  );
  const rows = await db
    .select({
      inPanel: sql<boolean>`${inPanel}`,
      updatedAt: watches.updatedAt,
      id: watches.id,
      target: watches.target,
      childNumber: interactiveThreads.number,
      childTitle: interactiveThreads.title,
      actorName: users.name,
      sessionNumber: analysisSessions.number,
      repository: repositoryConnections.fullName,
      provider: gitForgeConnections.provider,
      base: gitForgeConnections.baseUrl,
      actorId: watches.actorId,
      expiresAt: watches.expiresAt,
      outcome: watches.outcome,
      deliveredAt: watches.deliveredAt,
      retrying: watches.retrying,
      nextCheckAt: watches.nextCheckAt,
    })
    .from(watches)
    .innerJoin(users, eq(users.id, watches.actorId))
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
    .leftJoin(gitForgeConnections, currentIssueForge(workspaceId))
    .where(
      and(
        eq(watches.threadId, threadId),
        history ? undefined : inPanel,
        sql`(${workspaceAgentProfiles.id} is not null or ${analysisSessions.id} is not null or (${delivery} and ${repositoryConnections.id} is not null))`,
      ),
    )
    .orderBy(
      sql`(${watches.nextCheckAt} is null or ${watches.deliveredAt} is not null)`,
      asc(watches.expiresAt),
    );
  const visible = await authorizedWatches(rows, authorize);
  const cancellations = visible.some((row) => row.outcome === cancelledOutcome)
    ? await db
        .select({
          id: sql<string>`${auditEvents.metadata}->>'watchId'`,
          name: users.name,
        })
        .from(auditEvents)
        .innerJoin(users, eq(users.id, auditEvents.actorId))
        .where(
          and(
            eq(auditEvents.workspaceId, workspaceId),
            eq(auditEvents.targetId, threadId),
            eq(auditEvents.action, "workbench.wait_cancelled"),
          ),
        )
    : [];
  const cancelledBy = new Map(cancellations.map((row) => [row.id, row.name]));
  return visible.map(
    ({
      id,
      target,
      childNumber,
      childTitle,
      inPanel,
      updatedAt,
      actorName,
      sessionNumber,
      repository,
      provider,
      base,
      actorId,
      expiresAt,
      outcome,
      deliveredAt,
      retrying,
      nextCheckAt,
    }) => ({
      id,
      inPanel,
      updatedAt: updatedAt.toISOString(),
      sessionId: target.kind === "analysis" ? target.sessionId : undefined,
      pullRequestUrl:
        target.kind === "pull_request" && base && provider && repository
          ? gitForgePullRequestUrl(
              parseGitForgeType(provider),
              base,
              repository,
              target.number,
            )
          : undefined,
      actorName,
      ...((history ||
        target.kind === "thread" ||
        (target.kind === "pull_request" &&
          target.endCondition === "lifecycle")) &&
      outcome &&
      (!nextCheckAt || deliveredAt) &&
      ![deliveryFailure, missingJournal].includes(outcome) &&
      (target.kind !== "thread" || outcome !== accessChanged)
        ? {
            outcome: workbenchWaitSchema.shape.outcome
              .unwrap()
              .catch("Wait ended")
              .parse(outcome.split(": ")[0]),
            cancelledBy:
              cancelledBy.get(id) ??
              (outcome === cancelledOutcome ? actorName : undefined),
          }
        : outcome
          ? {
              deliveryStatus:
                outcome === missingJournal
                  ? ("missing_journal" as const)
                  : nextCheckAt
                    ? retrying
                      ? ("retrying" as const)
                      : ("delivering" as const)
                    : ("failed" as const),
            }
          : {}),
      actorId,
      deadline: expiresAt.toISOString(),
      ...(target.kind === "thread"
        ? {
            childNumber: childNumber!,
            childTitle: childTitle!,
            purpose: target.purpose,
          }
        : {
            label:
              target.kind === "analysis"
                ? `analysis #${sessionNumber}`
                : `${target.endCondition === "lifecycle" ? "activity" : target.reviewDigest ? "reviews" : "checks"} on ${repository ?? "repository"} PR #${target.number}`,
          }),
    }),
  );
}
export async function authorizedWatches<T extends Pick<Watch, "target">>(
  rows: T[],
  authorize: (target: Watch["target"]) => Promise<boolean>,
) {
  const permissions = new Map<string, boolean>();
  const visible: T[] = [];
  for (const row of rows) {
    const key = JSON.stringify(row.target);
    if (!permissions.has(key))
      permissions.set(key, await authorize(row.target));
    if (permissions.get(key)) visible.push(row);
  }
  return visible;
}

export async function cancelWatch(
  db: Pick<Database, "update">,
  threadId: string,
  id: string,
  scope?: ReturnType<typeof and>,
) {
  const rows = await db
    .update(watches)
    .set({ outcome: cancelledOutcome, nextCheckAt: null, retrying: false })
    .where(
      and(
        eq(watches.threadId, threadId),
        eq(watches.id, id),
        scope,
        isNull(watches.deliveredAt),
        isNotNull(watches.nextCheckAt),
        sql`(${watches.outcome} is null or ${watches.retrying})`,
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
      const target = {
        kind: "thread" as const,
        threadId: wait.childId,
        purpose: wait.purpose,
      };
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
      return row.outcome !== cancelledOutcome;
    },
    async finishChildWait(id: string, outcome: ChildWaitOutcome) {
      const updated = await db
        .update(watches)
        .set({
          outcome,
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
      if (updated.length) return outcome === cancelledOutcome;
      const [row] = await db
        .select({ outcome: watches.outcome })
        .from(watches)
        .where(and(eq(watches.id, id), eq(watches.threadId, threadId)));
      return row?.outcome === cancelledOutcome;
    },
  };
}

function currentIssueRepository(workspaceId: string) {
  return and(
    eq(repositoryConnections.id, links.connectionId),
    eq(repositoryConnections.sourceGeneration, links.sourceGeneration),
    eq(repositoryConnections.workspaceId, workspaceId),
    isNull(repositoryConnections.deletedAt),
    isNotNull(repositoryConnections.fullName),
  );
}

function currentIssueForge(workspaceId: string) {
  return and(
    eq(gitForgeConnections.id, repositoryConnections.gitForgeConnectionId),
    eq(gitForgeConnections.workspaceId, workspaceId),
  );
}

export async function visibleIssueLinks(
  db: Database,
  workspaceId: string,
  selection: ForgeIssueSelection,
  actorId: string,
  canRead: (threadId: string) => Promise<boolean>,
) {
  const rows = await db
    .selectDistinct({
      threadId: links.threadId,
      repository: repositoryConnections.fullName,
      number: links.number,
      base: gitForgeConnections.baseUrl,
      provider: gitForgeConnections.provider,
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
    .innerJoin(repositoryConnections, currentIssueRepository(workspaceId))
    .innerJoin(gitForgeConnections, currentIssueForge(workspaceId))
    .where(
      and(
        eq(interactiveThreads.workspaceId, workspaceId),
        readableProfile(actorId),
        selection.kind === "thread"
          ? eq(links.threadId, selection.id)
          : eq(interactiveThreads.storyArtifactId, selection.id),
      ),
    )
    .orderBy(links.number);
  const readable = new Set<string>();
  for (const id of new Set(rows.map((row) => row.threadId)))
    if (await canRead(id)) readable.add(id);
  const seen = new Set<string>();
  return rows.flatMap(({ threadId, repository, number, base, provider }) => {
    if (!readable.has(threadId)) return [];
    if (!repository) return [];
    const url = new URL(base);
    if (
      url.username ||
      url.password ||
      !["http:", "https:"].includes(url.protocol)
    )
      return [];
    const href = gitForgeIssueUrl(
      parseGitForgeType(provider),
      base,
      repository,
      number,
    );
    if (seen.has(href)) return [];
    seen.add(href);
    return [{ repository, number, url: href }];
  });
}

export function watchStore(
  db: Database,
  threadId: string,
  actorId: string,
  delivery: boolean,
) {
  const { lifecycle: _cursor, ...publicColumns } = getTableColumns(watches);
  const visibleActorWatches = and(
    eq(watches.threadId, threadId),
    eq(watches.actorId, actorId),
    delivery
      ? undefined
      : sql`${watches.target}->>'kind' in ('thread','analysis')`,
  );
  async function find(requestId: string, target: Watch["target"]) {
    const [existing] = await db
      .select(publicColumns)
      .from(watches)
      .where(
        and(
          visibleActorWatches,
          eq(watches.id, requestId),
          eq(watches.target, target),
        ),
      );
    return existing;
  }
  return {
    find,
    list: () =>
      db
        .select(publicColumns)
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
      baseline?: PullRequestCursor,
    ) {
      const [created] = await db
        .insert(watches)
        .values({
          id: requestId,
          threadId,
          actorId,
          target,
          lifecycle: baseline ? { sequence: 0, current: baseline } : null,
          expiresAt: new Date(Date.now() + timeoutMinutes * 60000),
        })
        .onConflictDoNothing()
        .returning(publicColumns);
      if (created) return created;
      const existing = await find(requestId, target);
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
    list: () =>
      db
        .select(getTableColumns(links))
        .from(links)
        .innerJoin(repositoryConnections, currentIssueRepository(workspaceId))
        .innerJoin(gitForgeConnections, currentIssueForge(workspaceId))
        .where(eq(links.threadId, threadId)),
    setLinked: (link: z.infer<typeof issue>, linked: boolean) =>
      db.transaction(async (tx) => {
        const [changed] = linked
          ? await tx
              .insert(links)
              .values({ ...link, threadId, linkedBy })
              .onConflictDoNothing()
              .returning()
          : await tx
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
        if (!changed) return false;
        await recordAudit(tx, {
          workspaceId,
          actorId: linkedBy,
          action: linked
            ? "workbench.issue_linked"
            : "workbench.issue_unlinked",
          targetType: "workbench_thread",
          targetId: threadId,
          requestId,
          outcome: "succeeded",
          metadata: link,
        });
        await tx
          .insert(sessionEvents)
          .values({ workspaceId, type: "workbench.issues_changed" });
        return true;
      }),
  };
}

function deliveredState(watch: Watch, outcome: string) {
  if (watch.lifecycle?.pending)
    return {
      lifecycle: {
        current: watch.lifecycle.pending,
        sequence: watch.lifecycle.sequence + 1,
      },
      outcome: null,
      retrying: false,
      nextCheckAt: new Date(Date.now() + 30000),
    };
  return {
    deliveredAt: new Date(),
    outcome,
    retrying: false,
    nextCheckAt: null,
  };
}

export async function checkWatches(
  db: Database,
  inspect: (
    watch: Watch,
  ) => Promise<
    string | null | { cursor: PullRequestCursor; outcome: string | null }
  >,
  deliver: (
    watch: Watch & { retryDeadline: Date | null },
    outcome: string,
  ) => Promise<{ delivered: false } | { delivered: true; outcome: string }>,
  notify?: (threadId: string) => void,
  alreadySubmitted?: (watch: Watch) => Promise<boolean>,
) {
  const pending = await db
    .select()
    .from(watches)
    .where(
      and(isNull(watches.deliveredAt), lte(watches.nextCheckAt, new Date())),
    )
    .orderBy(asc(watches.nextCheckAt))
    .limit(10);
  const failures: unknown[] = [];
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
    if (
      claimed.outcome &&
      !claimed.parkedTaskId &&
      (await alreadySubmitted?.(claimed))
    ) {
      await db
        .update(watches)
        .set(deliveredState(claimed, claimed.outcome))
        .where(and(eq(watches.id, claimed.id), eq(watches.nextCheckAt, lease)));
      notify?.(claimed.threadId);
      continue;
    }
    const inspection =
      (claimed.target.kind === "pull_request" ||
      claimed.outcome === missingJournal
        ? null
        : claimed.outcome) ??
      (claimed.expiresAt <= new Date()
        ? "Timed out"
        : await inspect(claimed).catch((error) =>
            claimed.lifecycle
              ? undefined
              : error instanceof MissingWaitJournal
                ? error.message
                : "The target is unavailable. Check access and retry.",
          ));
    const observation = typeof inspection === "object" ? inspection : null;
    const outcome =
      typeof inspection === "string" ? inspection : observation?.outcome;
    const ownsLease = and(
      eq(watches.id, item.id),
      eq(watches.nextCheckAt, lease),
      isNull(watches.deliveredAt),
    );
    const retryDeadline =
      claimed.outcome !== null && !claimed.lifecycle ? claimed.expiresAt : null;
    if (retryDeadline && retryDeadline <= new Date()) {
      await db
        .update(watches)
        .set({ retrying: false, nextCheckAt: null, outcome: deliveryFailure })
        .where(ownsLease);
      notify?.(claimed.threadId);
      continue;
    }
    if (!outcome) {
      await db
        .update(watches)
        .set({
          outcome:
            inspection === undefined
              ? "Could not read pull request activity."
              : null,
          ...(observation && claimed.lifecycle
            ? {
                lifecycle: {
                  sequence: claimed.lifecycle.sequence,
                  current: observation.cursor,
                },
              }
            : {}),
          retrying: inspection === undefined,
          nextCheckAt: new Date(
            Math.min(Date.now() + 30000, claimed.expiresAt.getTime()),
          ),
        })
        .where(ownsLease);
      if (claimed.outcome || inspection === undefined)
        notify?.(claimed.threadId);
      continue;
    }
    const [ready] = await db
      .update(watches)
      .set({
        outcome,
        retrying: false,
        lifecycle: claimed.lifecycle
          ? {
              sequence: claimed.lifecycle.sequence,
              current: claimed.lifecycle.current,
              ...(observation ? { pending: observation.cursor } : {}),
            }
          : null,
      })
      .where(ownsLease)
      .returning();
    if (!ready) continue;
    notify?.(ready.threadId);
    try {
      if (outcome === missingJournal) throw new MissingWaitJournal();
      const delivery = await deliver({ ...ready, retryDeadline }, outcome);
      if (delivery.delivered) {
        await db
          .update(watches)
          .set(deliveredState(ready, delivery.outcome))
          .where(ownsLease);
      } else {
        await db.transaction(async (tx) => {
          const [denied] = await tx
            .update(watches)
            .set({ outcome: accessChanged, nextCheckAt: null })
            .where(ownsLease)
            .returning();
          if (!denied) return;
          const [thread] = await tx
            .select({ workspaceId: interactiveThreads.workspaceId })
            .from(interactiveThreads)
            .where(eq(interactiveThreads.id, denied.threadId));
          await recordAudit(tx, {
            workspaceId: thread!.workspaceId,
            actorId: denied.actorId,
            action: "workbench.notification",
            targetType: "workbench_watch",
            targetId: denied.id,
            requestId: `watch:${denied.id}`,
            outcome: "denied",
          });
        });
      }
    } catch (error) {
      if (ready.expiresAt <= new Date()) {
        await db
          .update(watches)
          .set({
            nextCheckAt: null,
            outcome:
              error instanceof MissingWaitJournal
                ? error.message
                : deliveryFailure,
          })
          .where(ownsLease);
      } else {
        await db
          .update(watches)
          .set({
            ...(error instanceof MissingWaitJournal
              ? { outcome: missingJournal }
              : {}),
            retrying: true,
            nextCheckAt: new Date(
              Math.min(Date.now() + 10000, ready.expiresAt.getTime()),
            ),
          })
          .where(ownsLease);
      }
      failures.push(error);
    } finally {
      notify?.(ready.threadId);
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length)
    throw new AggregateError(
      failures,
      "Workbench notifications failed. Check delivery status in the affected threads.",
    );
}
import {
  gitForgeIssueUrl,
  gitForgePullRequestUrl,
  parseGitForgeType,
} from "@concord/git";
