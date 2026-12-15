import { readInteractiveTaskStatus } from "@concord/agents/interactive";
import type { WorkbenchTask, workbenchWaitSchema } from "@concord/contracts";
import type { z } from "zod";
import {
  type createDatabase,
  interactiveThreads,
  workspaceScheduleRuns,
  workspaceSchedules,
  workspaceAgentProfiles,
  users,
  analysisSessions,
  commandRequests,
  auditEvents,
} from "@concord/database";
import { and, eq, or, sql, inArray, desc, isNull } from "drizzle-orm";
import { visibleWorkspaceAnalysisSessions } from "./analysis-session-visibility.js";
import { getCachedInteractiveSession } from "./interactive-workbench.js";
import { hasWaitJournal, readableProfile } from "./workbench-followups.js";
import { awaitingResult } from "./workbench-results.js";
import {
  attributeTranscript,
  legacyWorkbenchQuestionAttribution,
} from "./workbench-search.js";

type Thread = typeof interactiveThreads.$inferSelect;
type Database = ReturnType<typeof createDatabase>["db"];

export function unresolvedWork(tasks: WorkbenchTask[]) {
  const pending = tasks.filter(
    (task) => task.state !== "Completed" && task.state !== "Cancelled",
  );
  if (!pending.length) return;
  const counts = new Map<string, number>();
  for (const task of pending) {
    const key = `${task.kind} (${task.state})`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return `Unresolved work: ${Array.from(counts, ([key, count]) => (count === 1 ? key : `${count} × ${key}`)).join(", ")}.`;
}

export function watchTasks(
  waits: (z.infer<typeof workbenchWaitSchema> & {
    updatedAt: string;
    sessionId: string | undefined;
    pullRequestUrl: string | undefined;
  })[],
): WorkbenchTask[] {
  return waits.map((wait) => ({
    id: wait.id,
    kind: "watch",
    owner: wait.actorName,
    updatedAt: wait.updatedAt,
    title: wait.label ?? wait.childTitle ?? "Thread",
    sessionId: wait.sessionId,
    pullRequestUrl: wait.pullRequestUrl,
    threadNumber: wait.childNumber,
    state:
      wait.outcome === "Cancelled"
        ? "Cancelled"
        : wait.deliveryStatus === "missing_journal" ||
            wait.deliveryStatus === "failed" ||
            ["Failed", "Timed out", "Access changed"].includes(
              wait.outcome ?? "",
            )
          ? "Blocked"
          : wait.outcome
            ? "Completed"
            : "Running",
    detail: wait.cancelledBy
      ? `Cancelled by ${wait.cancelledBy}`
      : (wait.outcome ?? wait.deliveryStatus?.replaceAll("_", " ")),
  }));
}

export async function commandTasks(
  db: Database,
  parent: Thread,
  userId: string,
): Promise<WorkbenchTask[]> {
  const rows = await db
    .select({
      id: commandRequests.id,
      status: commandRequests.status,
      updatedAt: commandRequests.updatedAt,
      owner: users.name,
      sessionId: analysisSessions.id,
      title: sql<string>`case when ${commandRequests.privateRequest} is null then ${commandRequests.request}->'command'->>'executable' else 'Private command' end`,
    })
    .from(commandRequests)
    .innerJoin(users, eq(users.id, commandRequests.requestedByUserId))
    .innerJoin(
      analysisSessions,
      eq(analysisSessions.id, commandRequests.analysisSessionId),
    )
    .where(
      and(
        eq(commandRequests.workspaceId, parent.workspaceId),
        visibleWorkspaceAnalysisSessions(parent.workspaceId, userId),
        sql`coalesce(${commandRequests.privateRequest}->>'threadId',case when ${analysisSessions.origin}->>'taskId'=${`workbench:${parent.id}`} then ${parent.id}::text end)=${parent.id}`,
      ),
    );
  if (!rows.length) return [];
  const blockers = [
    "command.journal_unavailable",
    "command.operation_missing",
    "command.dispatch_unconfirmed",
  ];
  const events = await db
    .select({
      id: auditEvents.targetId,
      name: users.name,
      action: auditEvents.action,
      at: auditEvents.createdAt,
    })
    .from(auditEvents)
    .leftJoin(users, eq(users.id, auditEvents.actorId))
    .where(
      and(
        eq(auditEvents.workspaceId, parent.workspaceId),
        eq(auditEvents.targetType, "command"),
        inArray(
          auditEvents.targetId,
          rows.map((row) => row.id),
        ),
        inArray(auditEvents.action, [
          "command.wait_cancelled",
          "command.cancellation_requested",
          "command.cancelled",
          ...blockers,
        ]),
      ),
    )
    .orderBy(desc(auditEvents.id));
  return rows.map(({ id, title, owner, status, updatedAt, sessionId }) => {
    const records = events.filter((e) => e.id === id);
    const blocked =
      status === "running" && records.some((e) => blockers.includes(e.action));
    const event = records.find((e) => e.name && !blockers.includes(e.action));
    const latest = records[0]?.at;
    return {
      id,
      title: title ?? "Command",
      owner,
      sessionId,
      kind: "command",
      updatedAt: (latest && latest > updatedAt
        ? latest
        : updatedAt
      ).toISOString(),
      state: blocked
        ? "Blocked"
        : status === "completed"
          ? "Completed"
          : status === "cancelled"
            ? "Cancelled"
            : status === "waiting_for_approval"
              ? "Waiting for input"
              : status === "running" || status === "execution_queued"
                ? "Running"
                : "Blocked",
      detail: event
        ? `${event.action === "command.wait_cancelled" ? "Wait cancelled" : status === "cancelled" ? "Cancelled" : "Cancellation requested"} by ${event.name}`
        : blocked
          ? "Command outcome unknown"
          : status.replaceAll("_", " "),
    };
  });
}

async function journalStatus(db: Database, thread: Thread) {
  if (!hasWaitJournal(thread.storagePath)) return null;
  const cached = await getCachedInteractiveSession(thread.id);
  const view = cached
    ? await cached.snapshot()
    : await readInteractiveTaskStatus(
        thread.storagePath,
        legacyWorkbenchQuestionAttribution(db, thread.id),
      );
  return view && attributeTranscript(db, view);
}

export async function delegatedTasks(
  db: Database,
  parent: Thread,
  userId: string,
  readable: (thread: Thread) => Promise<boolean>,
) {
  const launched = sql`${workspaceScheduleRuns.toolAuthorities} @> ${JSON.stringify([{ threadId: parent.id, operation: "run_schedule_now" }])}::jsonb`;
  const rows = await db
    .select({
      thread: interactiveThreads,
      owner: users.name,
      run: workspaceScheduleRuns,
    })
    .from(interactiveThreads)
    .innerJoin(users, eq(users.id, interactiveThreads.createdByUserId))
    .leftJoin(
      workspaceScheduleRuns,
      and(
        eq(workspaceScheduleRuns.threadId, interactiveThreads.id),
        eq(workspaceScheduleRuns.workspaceId, parent.workspaceId),
      ),
    )
    .where(
      and(
        eq(interactiveThreads.workspaceId, parent.workspaceId),
        or(eq(interactiveThreads.parentThreadId, parent.id), launched),
      ),
    );
  const unassigned = await db
    .select({
      run: workspaceScheduleRuns,
      title: workspaceSchedules.name,
      owner: users.name,
    })
    .from(workspaceScheduleRuns)
    .innerJoin(
      workspaceSchedules,
      and(
        eq(workspaceSchedules.id, workspaceScheduleRuns.scheduleId),
        eq(workspaceSchedules.workspaceId, parent.workspaceId),
      ),
    )
    .innerJoin(
      workspaceAgentProfiles,
      and(
        eq(workspaceAgentProfiles.id, workspaceSchedules.agentProfileId),
        eq(workspaceAgentProfiles.workspaceId, parent.workspaceId),
        readableProfile(userId),
      ),
    )
    .innerJoin(users, eq(users.id, workspaceScheduleRuns.triggeredByUserId))
    .where(
      and(
        eq(workspaceScheduleRuns.workspaceId, parent.workspaceId),
        isNull(workspaceScheduleRuns.threadId),
        launched,
      ),
    );
  const tasks: WorkbenchTask[] = unassigned.map(({ run, title, owner }) => ({
    kind: "Run",
    id: run.id,
    title,
    owner,
    updatedAt: run.updatedAt.toISOString(),
    state:
      run.status === "queued"
        ? "Running"
        : run.status === "cancelled"
          ? "Cancelled"
          : "Blocked",
    detail: run.status,
  }));
  for (const { thread, owner, run } of rows) {
    if (!(await readable(thread))) continue;
    const view = await journalStatus(db, thread).catch(() => null);
    const answer = view?.items.findLast((item) => item.kind === "question");
    const updatedAt = new Date(
      Math.max(
        thread.updatedAt.getTime(),
        run?.updatedAt.getTime() ?? 0,
        ...(view?.items ?? []).map(
          (item) => Date.parse(item.timestamp ?? "") || 0,
        ),
      ),
    );
    tasks.push({
      id: run?.id ?? thread.id,
      kind: run ? "Run" : "child",
      title: thread.title,
      owner,
      threadNumber: thread.number,
      updatedAt: updatedAt.toISOString(),
      answeredBy: answer?.delegation?.parentProfileName ?? answer?.author?.name,
      detail: !view ? "Journal unavailable" : run?.status.replaceAll("_", " "),
      state: !view
        ? "Blocked"
        : run?.status === "cancelled" || view.runFailure?.kind === "aborted"
          ? "Cancelled"
          : view.runFailure ||
              (run && ["failed", "missed", "skipped"].includes(run.status))
            ? "Blocked"
            : view.pendingQuestions.length
              ? "Waiting for input"
              : view.busy ||
                  view.compacting ||
                  view.queuedInputs ||
                  run?.status === "running" ||
                  run?.status === "queued"
                ? "Running"
                : awaitingResult(thread) ||
                    run?.status === "waiting_for_attention"
                  ? "Waiting for input"
                  : "Completed",
    });
  }
  const cancelled = tasks.filter((task) => task.state === "Cancelled");
  if (cancelled.length) {
    const events = await db
      .select({
        id: auditEvents.targetId,
        name: users.name,
        at: auditEvents.createdAt,
      })
      .from(auditEvents)
      .innerJoin(users, eq(users.id, auditEvents.actorId))
      .where(
        and(
          eq(auditEvents.workspaceId, parent.workspaceId),
          inArray(
            auditEvents.targetId,
            cancelled.map((task) => task.id),
          ),
          inArray(auditEvents.action, [
            "workbench.thread_aborted",
            "schedule.run_cancelled",
          ]),
        ),
      )
      .orderBy(desc(auditEvents.id));
    for (const task of cancelled) {
      const event = events.find((e) => e.id === task.id);
      if (event) {
        task.detail = `Cancelled by ${event.name}`;
        if (event.at.toISOString() > task.updatedAt)
          task.updatedAt = event.at.toISOString();
      }
    }
  }
  return tasks;
}
