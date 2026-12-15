import type { InteractiveSessionHandle } from "@concord/agents/interactive";
import { recordAudit } from "@concord/audit";
import type {
  QuestionResponse,
  QuestionDelegation,
  WorkbenchCommandResult,
} from "@concord/contracts";
import {
  auditEvents,
  type createDatabase,
  type interactiveThreads,
} from "@concord/database";
import { and, eq, sql } from "drizzle-orm";
import { getOrOpenInteractiveSession } from "./interactive-workbench.js";
import {
  attachRunMonitor,
  syncScheduledRunStatusForThread,
  withActiveScheduleRun,
} from "./schedules.js";

type Thread = typeof interactiveThreads.$inferSelect;
type Actor = NonNullable<Parameters<InteractiveSessionHandle["respond"]>[2]>;
type SessionContextLoader = Parameters<typeof getOrOpenInteractiveSession>[1];

export function workbenchSignals({
  db,
  resolveInteractiveContext,
  countPendingWorkbenchApprovals,
}: {
  db: ReturnType<typeof createDatabase>["db"];
  resolveInteractiveContext: (
    workspaceId: string,
    actorId: string,
    thread: Thread,
  ) => ReturnType<SessionContextLoader>;
  countPendingWorkbenchApprovals: Parameters<
    typeof syncScheduledRunStatusForThread
  >[2];
}) {
  function deliver<T>(
    thread: Thread,
    actorId: string,
    signal: (handle: InteractiveSessionHandle) => Promise<T>,
  ) {
    return withActiveScheduleRun(
      db,
      thread.scheduleRunId,
      () =>
        getOrOpenInteractiveSession(thread.id, () =>
          resolveInteractiveContext(thread.workspaceId, actorId, thread),
        ),
      signal,
    );
  }

  async function reconcileRun(
    thread: Thread,
    handle: InteractiveSessionHandle,
    readSnapshot = false,
  ) {
    if (thread.scheduleRunId)
      await attachRunMonitor(
        db,
        countPendingWorkbenchApprovals,
        thread.scheduleRunId,
        thread.id,
        handle,
        true,
      );
    await syncScheduledRunStatusForThread(
      db,
      thread.id,
      countPendingWorkbenchApprovals,
      readSnapshot ? await handle.snapshot() : undefined,
    );
  }

  return {
    async respondToQuestion(
      thread: Thread,
      taskId: string,
      input: {
        response: QuestionResponse;
        actor: Actor;
        requestId: string;
        delegation?: QuestionDelegation;
      },
    ) {
      const { actor, response, requestId } = input;
      const [answered] = await db
        .select({ id: auditEvents.id })
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.workspaceId, thread.workspaceId),
            eq(auditEvents.targetType, "interactive_thread"),
            eq(auditEvents.targetId, thread.id),
            eq(auditEvents.action, "workbench.question_responded"),
            eq(auditEvents.outcome, "succeeded"),
            sql`${auditEvents.metadata}->>'taskId' = ${taskId}`,
          ),
        )
        .limit(1);
      if (answered) return "closed";
      const delivery = await deliver(thread, actor.id, (handle) =>
        input.delegation
          ? handle.respond(taskId, response, undefined, input.delegation)
          : handle.respond(taskId, response, actor),
      );
      if (!delivery) return "run_not_active";
      if (delivery.result !== "delivered") return delivery.result;
      await db.transaction((tx) =>
        recordAudit(tx, {
          workspaceId: thread.workspaceId,
          actorId: actor.id,
          action: "workbench.question_responded",
          targetType: "interactive_thread",
          targetId: thread.id,
          requestId,
          outcome: "succeeded",
          metadata: {
            taskId,
            kind: response.kind,
            ...(input.delegation
              ? {
                  parentProfileId: input.delegation.parentProfileId,
                  parentThreadId: input.delegation.parentThreadId,
                  source: input.delegation.source,
                }
              : {}),
          },
        }),
      );
      if (thread.scheduleId || thread.scheduleRunId)
        await reconcileRun(thread, delivery.handle, true);
      return delivery.result;
    },

    async completeCommand(
      thread: Thread,
      taskId: string,
      input: {
        result: WorkbenchCommandResult | null;
        requestedByUserId: string;
        reconcileRegardlessOfResult: boolean;
      },
    ) {
      const delivery = await deliver(
        thread,
        input.requestedByUserId,
        async (handle) =>
          input.result
            ? handle.signalCommandResult(taskId, input.result)
            : ("not_terminal" as const),
      );
      if (!delivery) return "run_not_active";
      const { result, handle } = delivery;
      if (
        thread.scheduleRunId &&
        (input.reconcileRegardlessOfResult ||
          result === "delivered" ||
          result === "duplicate" ||
          result === "not_terminal")
      )
        await reconcileRun(thread, handle);
      return result;
    },
  };
}
