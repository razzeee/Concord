import {
  requestUser,
  workbenchRequestId,
  workbenchResultSchema,
  workbenchAuthority,
} from "./workbench-actions.js";
import crypto, { timingSafeEqual } from "node:crypto";
import { webhookBlock } from "./schedule-webhook.js";
import { runnerConnection } from "./personal-runner-access.js";
import { awaitingResult } from "./workbench-results.js";
import { hasWaitJournal, missingJournal } from "./workbench-followups.js";
import { AsyncLocalStorage } from "node:async_hooks";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, count, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { createDatabase, ToolAuthority } from "@concord/database";
import {
  applyScheduleRunOutcome,
  applicationIndexRuns,
  gitForgeConnections,
  interactiveThreads,
  repositoryConnections,
  users,
  workspaceAgentProfiles,
  workspaceScheduleRuns,
  workspaceSchedules,
  auditEvents,
  workspaces,
  workspaceAvailable,
} from "@concord/database";
import { loadWorkspaceAccess } from "@concord/auth";
import {
  workbenchProfileRestriction,
  decideWorkspaceAction,
} from "@concord/policy";
import { recordAudit } from "@concord/audit";
import {
  decryptRepositoryCredential,
  gitHttpUsername,
  parseGitForgeType,
} from "@concord/git";
import {
  ACTIVE_SCHEDULE_RUN_STATUSES,
  createScheduleInputSchema,
  idSchema,
  previewScheduleTimingInputSchema,
  scheduleDetailQuerySchema,
  updateScheduleInputSchema,
  type ScheduleAttentionKind,
  type ScheduleRunOutcome,
  type ScheduleRunStatus,
  type ScheduleRunSummary,
  type ScheduleStatus,
  type ScheduleSummary,
} from "@concord/contracts";
import {
  computeNextRunTimes,
  formatCadenceSummary,
  validateScheduleTiming,
  type ScheduleTimingConfig,
} from "@concord/agents/schedule-timing";
import type {
  InteractiveSessionHandle,
  InteractiveThreadView,
} from "@concord/agents/interactive";
import * as workbench from "./interactive-workbench.js";
import { withThreadStorage } from "./thread-storage.js";
import { isWorkbenchApplicationAvailable } from "./workbench-context.js";
import { withThreadMutation } from "./workbench-thread-lock.js";
import { scheduleDispatchToken } from "@concord/commands/protocol";

type Db = ReturnType<typeof createDatabase>["db"];
const waitingForCommandApproval = "Waiting for command approval";
const parkedOnAgentQuestion = "Parked on agent question";
const unconfirmedLaunch =
  "Launch unconfirmed. Check the original Workbench journal before continuing.";

export interface ScheduleRouteDependencies {
  encryptionKey: string;
  canStartRun: (
    workspaceId: string,
    authority: ToolAuthority,
  ) => Promise<boolean>;
  resolveInteractiveContext: (
    workspaceId: string,
    userId: string,
    thread: typeof interactiveThreads.$inferSelect,
    purpose?: "abort",
  ) => Promise<
    Parameters<
      typeof workbench.getOrOpenInteractiveSession
    >[1] extends () => Promise<infer R>
      ? R
      : never
  >;
  countPendingWorkbenchApprovals: (
    workspaceId: string,
    threadId?: string,
  ) => Promise<Map<string, number>>;
  withRunCancellationAccess: (
    ctx: { workspaceId: string; user: { id: string } },
    thread: typeof interactiveThreads.$inferSelect,
    cancel: (
      current: typeof interactiveThreads.$inferSelect,
    ) => Promise<boolean>,
  ) => Promise<boolean>;
}

class ScheduleHttpError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const activeRunMonitors = new Map<string, () => void>();
const cancellingThread = new AsyncLocalStorage<string>();

export async function withActiveScheduleRun<T>(
  db: Db,
  runId: string | null,
  open: () => Promise<InteractiveSessionHandle>,
  deliver: (handle: InteractiveSessionHandle) => Promise<T>,
) {
  if (!runId) {
    const handle = await open();
    return { handle, result: await deliver(handle) };
  }
  const activeRun = and(
    eq(workspaceScheduleRuns.id, runId),
    inArray(workspaceScheduleRuns.status, ACTIVE_SCHEDULE_RUN_STATUSES),
  );
  const [present] = await db
    .select({ id: workspaceScheduleRuns.id })
    .from(workspaceScheduleRuns)
    .where(activeRun);
  if (!present) return null;
  const handle = await open();
  return db.transaction(async (tx) => {
    const [active] = await tx
      .select({ id: workspaceScheduleRuns.id })
      .from(workspaceScheduleRuns)
      .where(activeRun)
      .for("update");
    return active ? { handle, result: await deliver(handle) } : null;
  });
}

function toTimingConfig(input: {
  triggerKind: ScheduleTimingConfig["triggerKind"];
  cronExpression?: string | null | undefined;
  runAt?: Date | string | null | undefined;
  timezone: string;
}): ScheduleTimingConfig {
  if (input.triggerKind === "webhook")
    return { triggerKind: "webhook", timezone: input.timezone };
  return input.triggerKind === "recurring"
    ? {
        triggerKind: "recurring",
        cronExpression: input.cronExpression ?? "",
        timezone: input.timezone,
      }
    : {
        triggerKind: "once",
        runAt: input.runAt ?? "",
        timezone: input.timezone,
      };
}

export function computeScheduleAttention(
  schedule: {
    status: ScheduleStatus;
    consecutiveFailures: number;
  },
  latestRun: {
    status: ScheduleRunStatus;
    statusReason: string | null;
    pendingApprovalCount?: number;
  } | null,
  activeWaitingRun?: {
    status: ScheduleRunStatus;
    statusReason: string | null;
    pendingApprovalCount?: number;
  } | null,
): { needsAttention: boolean; attentionKind: ScheduleAttentionKind | null } {
  const waitingRun =
    activeWaitingRun?.status === "waiting_for_attention"
      ? activeWaitingRun
      : latestRun?.status === "waiting_for_attention"
        ? latestRun
        : null;
  if (waitingRun) {
    const isApproval =
      (waitingRun.pendingApprovalCount ?? 0) > 0 ||
      Boolean(waitingRun.statusReason?.toLowerCase().includes("approval"));
    return {
      needsAttention: true,
      attentionKind: isApproval ? "approval" : "question",
    };
  }
  if (schedule.status === "paused" && schedule.consecutiveFailures >= 3) {
    return { needsAttention: true, attentionKind: "auto_paused" };
  }
  if (latestRun?.status === "failed") {
    return { needsAttention: true, attentionKind: "failed" };
  }
  if (latestRun?.status === "missed") {
    return { needsAttention: true, attentionKind: "missed" };
  }
  return { needsAttention: false, attentionKind: null };
}

function buildScheduleBranchName(scheduleName: string, runId: string): string {
  const slug =
    scheduleName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "task";
  return `concord/schedule-${slug}-${runId.slice(0, 6)}`;
}

function unclaimedRun() {
  return and(
    eq(workspaceScheduleRuns.status, "queued"),
    isNull(workspaceScheduleRuns.threadId),
    isNull(workspaceScheduleRuns.startedAt),
  );
}

export async function finalizeScheduleRun(
  db: Pick<Db, "transaction" | "select" | "update">,
  runId: string,
  outcome: {
    status: ScheduleRunOutcome;
    statusReason?: string | null;
    onlyIfUnattached?: boolean;
    onlyIfUnclaimed?: boolean;
    now?: Date;
  },
): Promise<boolean> {
  const now = outcome.now ?? new Date();
  const updated = await db.transaction(async (tx) => {
    const [run] = await tx
      .select()
      .from(workspaceScheduleRuns)
      .where(
        and(
          eq(workspaceScheduleRuns.id, runId),
          outcome.onlyIfUnclaimed
            ? unclaimedRun()
            : inArray(
                workspaceScheduleRuns.status,
                ACTIVE_SCHEDULE_RUN_STATUSES,
              ),
        ),
      )
      .for("update")
      .limit(1);
    if (!run || (outcome.onlyIfUnattached && run.threadId)) return null;

    await tx
      .update(workspaceScheduleRuns)
      .set({
        status: outcome.status,
        statusReason: outcome.statusReason ?? null,
        finishedAt: now,
        updatedAt: now,
      })
      .where(eq(workspaceScheduleRuns.id, run.id));

    if (run.triggerSource !== "webhook")
      await applyScheduleRunOutcome(tx, run.scheduleId, outcome.status, now);

    return run;
  });

  if (!updated) return false;
  const stop = activeRunMonitors.get(runId);
  activeRunMonitors.delete(runId);
  stop?.();

  if (outcome.status === "completed" && updated.threadId) {
    await cleanupNoOpScheduledWorktree(db, updated.id, updated.threadId);
  }

  return true;
}

export async function cleanupNoOpScheduledWorktree(
  db: Pick<Db, "select" | "update">,
  runId: string,
  threadId: string,
): Promise<boolean> {
  const [thread] = await db
    .select()
    .from(interactiveThreads)
    .where(eq(interactiveThreads.id, threadId))
    .limit(1);
  if (!thread || thread.pullRequestNumber != null) return false;

  const diff = await workbench.readWorktreeDiff(
    thread.worktreePath,
    thread.baseBranch,
    thread.baseRevision,
  );
  if (diff.changedFiles.length > 0) return false;

  await workbench.closeInteractiveSession(thread.id);
  await workbench.removeSessionWorktree(
    thread.workspaceId,
    thread.worktreePath,
    thread.branch,
  );
  await db
    .update(workspaceScheduleRuns)
    .set({
      worktreeCleaned: true,
      updatedAt: new Date(),
    })
    .where(eq(workspaceScheduleRuns.id, runId));
  return true;
}

export async function syncScheduledRunStatusForThread(
  db: Db,
  threadId: string,
  countPendingWorkbenchApprovals: (
    workspaceId: string,
    threadId?: string,
  ) => Promise<Map<string, number>>,
  snapshot?: InteractiveThreadView,
): Promise<void> {
  const [run] = await db
    .select()
    .from(workspaceScheduleRuns)
    .where(
      and(
        eq(workspaceScheduleRuns.threadId, threadId),
        inArray(workspaceScheduleRuns.status, ACTIVE_SCHEDULE_RUN_STATUSES),
      ),
    )
    .orderBy(desc(workspaceScheduleRuns.createdAt))
    .limit(1);
  if (!run || run.statusReason === unconfirmedLaunch) return;

  const [thread] = await db
    .select()
    .from(interactiveThreads)
    .where(eq(interactiveThreads.id, threadId))
    .limit(1);
  if (!thread) return;

  const pendingApprovalsMap = await countPendingWorkbenchApprovals(
    run.workspaceId,
    threadId,
  );
  const pendingApprovalCount = pendingApprovalsMap.get(threadId) ?? 0;
  const pendingQuestionCount = snapshot
    ? snapshot.pendingQuestions.length
    : (await workbench.readThreadLiveStatus(thread.id, thread.storagePath))
        .pendingQuestionCount;

  const activeRun = and(
    eq(workspaceScheduleRuns.id, run.id),
    inArray(workspaceScheduleRuns.status, ACTIVE_SCHEDULE_RUN_STATUSES),
  );
  if (pendingApprovalCount > 0) {
    if (
      run.status !== "waiting_for_attention" ||
      run.statusReason !== waitingForCommandApproval
    ) {
      await db
        .update(workspaceScheduleRuns)
        .set({
          status: "waiting_for_attention",
          statusReason: waitingForCommandApproval,
          updatedAt: new Date(),
        })
        .where(activeRun);
    }
    return;
  }

  if (pendingQuestionCount > 0) {
    if (
      run.status !== "waiting_for_attention" ||
      run.statusReason !== parkedOnAgentQuestion
    ) {
      await db
        .update(workspaceScheduleRuns)
        .set({
          status: "waiting_for_attention",
          statusReason: parkedOnAgentQuestion,
          updatedAt: new Date(),
        })
        .where(activeRun);
    }
    return;
  }

  if (snapshot && !snapshot.busy) {
    if (snapshot.runFailure) {
      await finalizeScheduleRun(db, run.id, {
        status: "failed",
        statusReason:
          snapshot.runFailure.detail ||
          snapshot.runFailure.reason ||
          "Scheduled run failed",
      });
      return;
    }
    if (awaitingResult(thread)) {
      await db
        .update(workspaceScheduleRuns)
        .set({
          status: "waiting_for_attention",
          statusReason: hasWaitJournal(thread.storagePath)
            ? "Waiting for a valid structured result"
            : missingJournal,
          updatedAt: new Date(),
        })
        .where(activeRun);
      return;
    }
    await finalizeScheduleRun(db, run.id, { status: "completed" });
    return;
  }

  if (run.status === "waiting_for_attention") {
    await db
      .update(workspaceScheduleRuns)
      .set({
        status: "running",
        statusReason: null,
        updatedAt: new Date(),
      })
      .where(activeRun);
  }
}

export async function attachRunMonitor(
  db: Db,
  countPendingWorkbenchApprovals: ScheduleRouteDependencies["countPendingWorkbenchApprovals"],
  runId: string,
  threadId: string,
  handle: InteractiveSessionHandle,
  resumed = false,
) {
  if (activeRunMonitors.has(runId)) return;
  let unsubscribe: (() => void) | undefined;
  const stop = () => unsubscribe?.();
  let seenBusy = resumed;
  let syncing = false;
  let pendingSnapshot: InteractiveThreadView | null = null;

  const processView = async (view: InteractiveThreadView) => {
    if (view.busy) {
      seenBusy = true;
    }
    const shouldSync =
      view.pendingQuestions.length > 0 ||
      Boolean(view.runFailure) ||
      (seenBusy && !view.busy);
    if (!shouldSync) return;

    if (syncing) {
      pendingSnapshot = view;
      return;
    }
    syncing = true;
    try {
      await syncScheduledRunStatusForThread(
        db,
        threadId,
        countPendingWorkbenchApprovals,
        view,
      );
    } finally {
      syncing = false;
      if (pendingSnapshot) {
        const next = pendingSnapshot;
        pendingSnapshot = null;
        void processView(next);
      }
    }
  };

  try {
    activeRunMonitors.set(runId, stop);
    if (resumed) {
      const [active] = await db
        .select({ id: workspaceScheduleRuns.id })
        .from(workspaceScheduleRuns)
        .where(
          and(
            eq(workspaceScheduleRuns.id, runId),
            inArray(workspaceScheduleRuns.status, ACTIVE_SCHEDULE_RUN_STATUSES),
          ),
        )
        .limit(1);
      if (!active || activeRunMonitors.get(runId) !== stop) {
        if (activeRunMonitors.get(runId) === stop)
          activeRunMonitors.delete(runId);
        return;
      }
    }
    unsubscribe = await handle.subscribe((view) => {
      if (cancellingThread.getStore() !== threadId) void processView(view);
    });
    if (activeRunMonitors.get(runId) !== stop) unsubscribe();
    void handle.closed.then(() => {
      if (activeRunMonitors.get(runId) === stop)
        activeRunMonitors.delete(runId);
    });
  } catch (error) {
    if (activeRunMonitors.get(runId) === stop) activeRunMonitors.delete(runId);
    throw error;
  }
}

export function registerScheduleRoutes(
  app: FastifyInstance,
  db: Db,
  deps: ScheduleRouteDependencies,
) {
  function sendScheduleError(
    request: FastifyRequest,
    reply: FastifyReply,
    error: unknown,
  ) {
    if (error instanceof ScheduleHttpError) {
      return reply.code(error.statusCode).send({
        error: {
          code: error.code,
          message: error.message,
          requestId: request.id,
        },
      });
    }
    throw error;
  }

  async function requireWorkspaceAccess(
    request: FastifyRequest,
    reply: FastifyReply,
    action: "workspace.view" | "schedules.manage",
  ) {
    const user = await requestUser(db, request);
    if (!user) {
      reply.code(401).send({
        error: {
          code: "unauthenticated",
          message: "Authentication required",
          requestId: request.id,
        },
      });
      return null;
    }
    const parsedId = idSchema.safeParse(
      (request.params as { workspaceId?: string }).workspaceId,
    );
    if (!parsedId.success) {
      reply.code(400).send({
        error: {
          code: "invalid_workspace_id",
          message: "Invalid workspace identifier",
          requestId: request.id,
        },
      });
      return null;
    }
    const workspaceId = parsedId.data;
    const access = await loadWorkspaceAccess(db, user.id, workspaceId);
    const decision = decideWorkspaceAction(
      access?.roles ?? null,
      access?.capabilities ?? [],
      action,
      access?.archived ?? false,
    );
    if (!access || decision.outcome !== "allow") {
      const code =
        decision.outcome === "deny" ? decision.reason : "membership_required";
      const status = code === "membership_required" ? 403 : 403;
      const message =
        code === "workspace_archived"
          ? "Archived workspaces are read-only for schedules"
          : code === "role_forbidden"
            ? "Your workspace role cannot manage schedules"
            : "Workspace access denied";
      reply.code(status).send({
        error: {
          code,
          message,
          requestId: request.id,
        },
      });
      return null;
    }
    return { user, workspaceId, access };
  }

  async function loadPrimaryAppRepo(workspaceId: string) {
    const [repo] = await db
      .select()
      .from(repositoryConnections)
      .where(
        and(
          eq(repositoryConnections.workspaceId, workspaceId),
          eq(repositoryConnections.kind, "primary_application"),
          isNull(repositoryConnections.deletedAt),
        ),
      )
      .limit(1);
    if (!repo?.gitForgeConnectionId || !repo.fullName) return null;
    const [forgejo] = await db
      .select()
      .from(gitForgeConnections)
      .where(
        and(
          eq(gitForgeConnections.id, repo.gitForgeConnectionId),
          eq(gitForgeConnections.workspaceId, workspaceId),
        ),
      )
      .limit(1);
    if (!forgejo) return null;
    return { repo, forgejo };
  }

  async function validateBotProfile(
    workspaceId: string,
    agentProfileId: string,
  ) {
    const [profile] = await db
      .select()
      .from(workspaceAgentProfiles)
      .where(
        and(
          eq(workspaceAgentProfiles.id, agentProfileId),
          eq(workspaceAgentProfiles.workspaceId, workspaceId),
        ),
      )
      .limit(1);
    if (!profile) {
      throw new ScheduleHttpError(
        400,
        "agent_profile_not_found",
        "Selected workspace bot profile was not found in this workspace.",
      );
    }
    if (profile.scope !== "workspace_bot") {
      throw new ScheduleHttpError(
        400,
        "personal_agent_forbidden",
        "Schedules require a shared workspace bot profile; personal user agents cannot be used.",
      );
    }
    if (!profile.enabled) {
      throw new ScheduleHttpError(
        400,
        "agent_profile_disabled",
        "Selected workspace bot profile is disabled.",
      );
    }
    return profile;
  }

  function queryRunsWithThread() {
    return db
      .select({
        run: workspaceScheduleRuns,
        triggeredByName: users.name,
        threadNumber: interactiveThreads.number,
        branch: interactiveThreads.branch,
        pullRequestNumber: interactiveThreads.pullRequestNumber,
        pullRequestUrl: interactiveThreads.pullRequestUrl,
        threadStoragePath: interactiveThreads.storagePath,
        threadWorktreePath: interactiveThreads.worktreePath,
        threadBaseBranch: interactiveThreads.baseBranch,
        threadBaseRevision: interactiveThreads.baseRevision,
        threadStatus: interactiveThreads.status,
        threadProfile: {
          scope: workspaceAgentProfiles.scope,
          ownerUserId: workspaceAgentProfiles.ownerUserId,
          enabled: workspaceAgentProfiles.enabled,
        },
      })
      .from(workspaceScheduleRuns)
      .leftJoin(users, eq(workspaceScheduleRuns.triggeredByUserId, users.id))
      .leftJoin(
        interactiveThreads,
        eq(workspaceScheduleRuns.threadId, interactiveThreads.id),
      )
      .leftJoin(
        workspaceAgentProfiles,
        eq(interactiveThreads.agentProfileId, workspaceAgentProfiles.id),
      );
  }

  async function buildRunSummaries(
    workspaceId: string,
    runs: Awaited<ReturnType<typeof queryRunsWithThread>>,
    viewerId?: string,
  ): Promise<ScheduleRunSummary[]> {
    const pendingApprovalsByThread =
      await deps.countPendingWorkbenchApprovals(workspaceId);

    const activeThreadEntries = runs.filter(
      (r) =>
        r.run.threadId &&
        r.threadStoragePath &&
        r.threadStatus === "active" &&
        ACTIVE_SCHEDULE_RUN_STATUSES.includes(r.run.status),
    );

    const pendingQuestionsByThread = new Map<string, number>(
      await Promise.all(
        activeThreadEntries.map(async (entry) => {
          const { pendingQuestionCount } = await workbench.readThreadLiveStatus(
            entry.run.threadId!,
            entry.threadStoragePath!,
          );
          return [entry.run.threadId!, pendingQuestionCount] as const;
        }),
      ),
    );

    const changedFilesByRun = new Map<string, number | null>(
      await Promise.all(
        runs.map(async (entry) => {
          if (entry.run.worktreeCleaned) return [entry.run.id, 0] as const;
          if (
            !entry.run.threadId ||
            !entry.threadWorktreePath ||
            !entry.threadBaseBranch
          ) {
            return [entry.run.id, null] as const;
          }
          try {
            const diff = await workbench.readWorktreeDiff(
              entry.threadWorktreePath,
              entry.threadBaseBranch,
              entry.threadBaseRevision,
            );
            return [entry.run.id, diff.changedFiles.length] as const;
          } catch {
            return [entry.run.id, null] as const;
          }
        }),
      ),
    );

    return runs.map((entry) => ({
      id: entry.run.id,
      scheduleId: entry.run.scheduleId,
      threadId: entry.run.threadId,
      threadNumber: entry.threadNumber ?? null,
      profileRestriction:
        viewerId && entry.run.threadId
          ? workbenchProfileRestriction(entry.threadProfile, viewerId)
          : undefined,
      triggerSource: entry.run.triggerSource,
      triggeredByUserId: entry.run.triggeredByUserId,
      triggeredByName: entry.triggeredByName,
      scheduledFor: entry.run.scheduledFor.toISOString(),
      status: entry.run.status,
      statusReason: entry.run.statusReason,
      worktreeCleaned: entry.run.worktreeCleaned,
      startedAt: entry.run.startedAt?.toISOString() ?? null,
      finishedAt: entry.run.finishedAt?.toISOString() ?? null,
      createdAt: entry.run.createdAt.toISOString(),
      branch: entry.branch,
      changedFilesCount: changedFilesByRun.get(entry.run.id) ?? null,
      pullRequestNumber: entry.pullRequestNumber,
      pullRequestUrl: entry.pullRequestUrl,
      pendingQuestionCount: entry.run.threadId
        ? (pendingQuestionsByThread.get(entry.run.threadId) ?? 0)
        : 0,
      pendingApprovalCount: entry.run.threadId
        ? (pendingApprovalsByThread.get(entry.run.threadId) ?? 0)
        : 0,
    }));
  }

  function toScheduleSummary(
    row: {
      schedule: typeof workspaceSchedules.$inferSelect;
      profileName: string | null;
      profileEnabled: boolean | null;
      profileModel: string | null;
      profileScope: string | null;
    },
    latestRun: ScheduleRunSummary | null,
    activeWaitingRun: ScheduleRunSummary | null = null,
  ): ScheduleSummary {
    const s = row.schedule;
    const cadenceSummary =
      s.triggerKind === "webhook" ||
      (s.triggerKind === "recurring" && s.cronExpression) ||
      (s.triggerKind === "once" && s.runAt)
        ? formatCadenceSummary(toTimingConfig(s))
        : s.timezone;

    const attention = computeScheduleAttention(s, latestRun, activeWaitingRun);
    const attentionRun =
      activeWaitingRun?.status === "waiting_for_attention"
        ? activeWaitingRun
        : latestRun?.status === "waiting_for_attention"
          ? latestRun
          : null;
    const attentionThreadId = attentionRun?.threadId ?? null;
    const attentionThreadNumber = attentionRun?.threadNumber ?? null;

    return {
      id: s.id,
      workspaceId: s.workspaceId,
      name: s.name,
      prompt: s.prompt,
      triggerKind: s.triggerKind,
      cronExpression: s.cronExpression,
      runAt: s.runAt?.toISOString() ?? null,
      timezone: s.timezone,
      cadenceSummary,
      agentProfileId: s.agentProfileId,
      agentProfileName: row.profileName,
      agentProfileEnabled:
        row.profileScope === "workspace_bot" && Boolean(row.profileEnabled),
      agentProfileModel: row.profileModel,
      modelOverride: s.modelOverride,
      baseBranch: s.baseBranch,
      status: s.status,
      pauseReason: s.pauseReason,
      consecutiveFailures: s.consecutiveFailures,
      nextRunAt: s.nextRunAt?.toISOString() ?? null,
      lastRunAt: s.lastRunAt?.toISOString() ?? null,
      needsAttention: attention.needsAttention,
      attentionKind: attention.attentionKind,
      attentionThreadId,
      attentionThreadNumber,
      attentionProfileRestriction: attentionRun?.profileRestriction,
      latestRun,
      createdByUserId: s.createdByUserId,
      updatedByUserId: s.updatedByUserId,
      createdAt: s.createdAt.toISOString(),
      updatedAt: s.updatedAt.toISOString(),
    };
  }

  async function loadScheduleSummaryById(
    ctx: { workspaceId: string; user: { id: string } },
    scheduleId: string,
  ): Promise<ScheduleSummary | null> {
    const { workspaceId } = ctx;
    const [row] = await db
      .select({
        schedule: workspaceSchedules,
        profileName: workspaceAgentProfiles.name,
        profileEnabled: workspaceAgentProfiles.enabled,
        profileModel: workspaceAgentProfiles.model,
        profileScope: workspaceAgentProfiles.scope,
      })
      .from(workspaceSchedules)
      .leftJoin(
        workspaceAgentProfiles,
        eq(workspaceSchedules.agentProfileId, workspaceAgentProfiles.id),
      )
      .where(
        and(
          eq(workspaceSchedules.id, scheduleId),
          eq(workspaceSchedules.workspaceId, workspaceId),
        ),
      )
      .limit(1);
    if (!row) return null;

    const [latestRunRows, waitingRunRows] = await Promise.all([
      queryRunsWithThread()
        .where(eq(workspaceScheduleRuns.scheduleId, scheduleId))
        .orderBy(desc(workspaceScheduleRuns.createdAt))
        .limit(1),
      queryRunsWithThread()
        .where(
          and(
            eq(workspaceScheduleRuns.scheduleId, scheduleId),
            eq(workspaceScheduleRuns.status, "waiting_for_attention"),
          ),
        )
        .orderBy(desc(workspaceScheduleRuns.createdAt))
        .limit(1),
    ]);

    const combinedRows = [
      ...latestRunRows,
      ...waitingRunRows.filter(
        (w) => !latestRunRows.some((l) => l.run.id === w.run.id),
      ),
    ];
    const summaries = await buildRunSummaries(
      workspaceId,
      combinedRows,
      ctx.user.id,
    );
    const latestRun =
      summaries.find((s) => s.id === latestRunRows[0]?.run.id) ?? null;
    const activeWaitingRun =
      summaries.find((s) => s.id === waitingRunRows[0]?.run.id) ?? null;
    return toScheduleSummary(row, latestRun, activeWaitingRun);
  }

  async function executeScheduledRun(runId: string): Promise<{
    run: ScheduleRunSummary;
    threadId: string | null;
  }> {
    const [runRow] = await db
      .select()
      .from(workspaceScheduleRuns)
      .where(eq(workspaceScheduleRuns.id, runId))
      .limit(1);
    if (!runRow) {
      throw new ScheduleHttpError(
        404,
        "run_not_found",
        "Schedule run not found.",
      );
    }

    async function currentRun() {
      const [row] = await queryRunsWithThread()
        .where(eq(workspaceScheduleRuns.id, runId))
        .limit(1);
      const [summary] = await buildRunSummaries(runRow!.workspaceId, [row!]);
      return { run: summary!, threadId: row!.run.threadId };
    }
    if (runRow.status !== "queued") return currentRun();
    if (runRow.threadId || runRow.startedAt) {
      const markUnconfirmed = () =>
        db
          .update(workspaceScheduleRuns)
          .set({
            status: "waiting_for_attention",
            statusReason: unconfirmedLaunch,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(workspaceScheduleRuns.id, runId),
              eq(workspaceScheduleRuns.status, "queued"),
            ),
          );
      if (runRow.threadId)
        await withThreadMutation(runRow.threadId, markUnconfirmed);
      else await markUnconfirmed();
      return currentRun();
    }
    const failUnclaimed = (statusReason: string) =>
      finalizeScheduleRun(db, runId, {
        status: "failed",
        statusReason,
        onlyIfUnclaimed: true,
      });
    const [schedule] = await db
      .select()
      .from(workspaceSchedules)
      .where(eq(workspaceSchedules.id, runRow.scheduleId))
      .limit(1);
    if (!schedule) {
      await failUnclaimed("Parent schedule no longer exists.");
      throw new ScheduleHttpError(
        404,
        "schedule_not_found",
        "Schedule not found.",
      );
    }

    async function skipBlockedWebhook(
      executor: Pick<Db, "select" | "update" | "execute">,
      current: typeof workspaceSchedules.$inferSelect,
      status: "queued" | "running" = "queued",
    ) {
      if (runRow!.triggerSource !== "webhook") return false;
      const reason =
        runRow!.webhookVersion !== current.webhookVersion ||
        !runRow!.webhookInput
          ? "Webhook settings changed"
          : await webhookBlock(executor, current, runId);
      if (!reason) return false;
      const now = new Date();
      await executor
        .update(workspaceScheduleRuns)
        .set({
          status: "skipped",
          statusReason: reason,
          finishedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(workspaceScheduleRuns.id, runId),
            status === "queued"
              ? unclaimedRun()
              : eq(workspaceScheduleRuns.status, status),
          ),
        );
      return true;
    }
    if (await skipBlockedWebhook(db, schedule)) return currentRun();
    const [workspace] = await db
      .select()
      .from(workspaces)
      .where(
        and(
          eq(workspaces.id, schedule.workspaceId),
          workspaceAvailable(workspaces.id),
        ),
      )
      .limit(1);
    if (!workspace || workspace.archivedAt !== null) {
      await failUnclaimed("Workspace is archived.");
      throw new ScheduleHttpError(
        403,
        "workspace_archived",
        "Workspace is archived.",
      );
    }

    if (!schedule.agentProfileId) {
      await failUnclaimed("Configured workspace bot profile was deleted.");
      throw new ScheduleHttpError(
        400,
        "agent_profile_missing",
        "Configured workspace bot profile was deleted.",
      );
    }

    const [profile] = await db
      .select()
      .from(workspaceAgentProfiles)
      .where(
        and(
          eq(workspaceAgentProfiles.id, schedule.agentProfileId),
          eq(workspaceAgentProfiles.workspaceId, schedule.workspaceId),
        ),
      )
      .limit(1);
    if (!profile || profile.scope !== "workspace_bot" || !profile.enabled) {
      const reason = !profile
        ? "Configured workspace bot profile was deleted."
        : profile.scope !== "workspace_bot"
          ? "Configured agent profile is not a shared workspace bot."
          : "Configured workspace bot profile is disabled.";
      await failUnclaimed(reason);
      throw new ScheduleHttpError(400, "agent_profile_unavailable", reason);
    }

    const primaryRepo = await loadPrimaryAppRepo(schedule.workspaceId);
    if (!primaryRepo) {
      const reason =
        "Primary application Git forge repository is not connected.";
      await failUnclaimed(reason);
      throw new ScheduleHttpError(400, "repository_not_configured", reason);
    }

    const now = new Date();
    const threadId = crypto.randomUUID();
    const repositoryBranch =
      primaryRepo.repo.ref || primaryRepo.repo.defaultBranch || "main";
    const baseBranch = schedule.baseBranch?.trim() || repositoryBranch;
    let pinnedRevision: string | null = null;
    if (baseBranch === repositoryBranch) {
      if (
        !primaryRepo.repo.url ||
        !isWorkbenchApplicationAvailable(primaryRepo.repo)
      ) {
        const reason =
          "The application repository is unavailable. Check the connection in Sources and refresh it before starting a new Run.";
        await failUnclaimed(reason);
        throw new ScheduleHttpError(409, "repository_unavailable", reason);
      }
      pinnedRevision = primaryRepo.repo.currentRevision;
      const [index] = pinnedRevision
        ? await db
            .select({ id: applicationIndexRuns.id })
            .from(applicationIndexRuns)
            .where(
              and(
                eq(applicationIndexRuns.workspaceId, schedule.workspaceId),
                eq(applicationIndexRuns.connectionId, primaryRepo.repo.id),
                eq(applicationIndexRuns.sourceUrl, primaryRepo.repo.url),
                eq(
                  applicationIndexRuns.sourceGeneration,
                  primaryRepo.repo.sourceGeneration,
                ),
                eq(applicationIndexRuns.revision, pinnedRevision),
                eq(applicationIndexRuns.status, "completed"),
              ),
            )
            .limit(1)
        : [];
      if (!index) {
        const reason =
          "Refresh sources and wait for application indexing to finish before starting a new Run.";
        await failUnclaimed(reason);
        throw new ScheduleHttpError(409, "application_index_not_ready", reason);
      }
    }
    const branch = buildScheduleBranchName(schedule.name, runId);
    const title = `${schedule.name} (Scheduled)`.slice(0, 120);
    const actorUserId =
      runRow.triggerSource !== "scheduled"
        ? runRow.triggeredByUserId
        : schedule.updatedByUserId;
    const sources = [...schedule.toolAuthorities, ...runRow.toolAuthorities];
    const binding = schedule.toolAuthorities.find((source) => source.runner);
    const runner = binding?.runner;
    const initiators = new Set([schedule.createdByUserId, actorUserId]);
    const authorized = await Promise.all([
      ...sources
        .filter((source) => source !== binding)
        .map((source) => deps.canStartRun(schedule.workspaceId, source)),
      ...Array.from(initiators, async (userId) => {
        if (!userId) return false;
        const [user] = await db
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.id, userId), isNull(users.deactivatedAt)));
        const access = await loadWorkspaceAccess(
          db,
          userId,
          schedule.workspaceId,
        );
        return Boolean(
          user &&
          access &&
          decideWorkspaceAction(
            access.roles,
            access.capabilities,
            "schedules.manage",
            access.archived,
          ).outcome === "allow",
        );
      }),
    ]);
    if (
      !actorUserId ||
      !schedule.createdByUserId ||
      !authorized.every(Boolean)
    ) {
      await failUnclaimed("Schedule owner or initiator unavailable.");
      throw new ScheduleHttpError(
        403,
        "schedule_actor_missing",
        "Schedule owner or initiator unavailable.",
      );
    }
    const authorities = [
      ...sources,
      ...Array.from(
        new Set([schedule.createdByUserId, actorUserId]),
        (userId) => ({ userId, profileId: profile.id }),
      ),
    ];

    let claimedRun = false;
    let launchAttempted = false;
    try {
      if (runner) {
        const lease = await runnerConnection(
          db,
          schedule.workspaceId,
          actorUserId,
          runner.id,
          runner.model,
        );
        if (
          lease?.grantId !== runner.grantId ||
          binding.userId !== schedule.createdByUserId ||
          binding.profileId !== profile.id ||
          runner.model !== (schedule.modelOverride ?? profile.model)
        )
          throw new ScheduleHttpError(
            403,
            "runner_unavailable",
            "Check the original Runner grant, connection and model.",
          );
      }
      const forgejoToken = decryptRepositoryCredential(
        primaryRepo.forgejo.apiTokenEncrypted,
        deps.encryptionKey,
      ).token;
      const cloneUrl = `${primaryRepo.forgejo.baseUrl.replace(/\/+$/, "")}/${primaryRepo.repo.fullName}.git`;

      const thread = await withThreadStorage(
        db,
        {
          workspaceId: schedule.workspaceId,
          threadId,
          repoCloneUrl: cloneUrl,
          baseBranch,
          pinnedRevision,
          branch,
          username: gitHttpUsername(
            parseGitForgeType(primaryRepo.forgejo.provider),
            primaryRepo.forgejo.accountUsername,
          ),
          token: forgejoToken,
        },
        async (tx, acquireStorage) => {
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtextextended(${`schedule-run:${runId}`},0))`,
          );
          const [claim] = await tx
            .select({ id: workspaceScheduleRuns.id })
            .from(workspaceScheduleRuns)
            .where(and(eq(workspaceScheduleRuns.id, runId), unclaimedRun()));
          if (!claim) return null;
          const insertThread = await acquireStorage().catch(async (error) => {
            await finalizeScheduleRun(tx, runId, {
              status: "failed",
              onlyIfUnclaimed: true,
              statusReason:
                error instanceof Error
                  ? error.message.slice(0, 500)
                  : "Failed to create scheduled worktree",
            });
            return error instanceof Error
              ? error
              : new Error("Failed to create scheduled worktree");
          });
          if (insertThread instanceof Error) return insertThread;

          const [queued] = await tx
            .select({ id: workspaceScheduleRuns.id })
            .from(workspaceScheduleRuns)
            .where(and(eq(workspaceScheduleRuns.id, runId), unclaimedRun()))
            .for("update");
          if (!queued) return null;
          const created = await insertThread({
            personalRunnerId: runner?.id ?? null,
            applicationConnectionId: primaryRepo.repo.id,
            applicationSourceGeneration: primaryRepo.repo.sourceGeneration,
            createdByUserId: actorUserId,
            agentProfileId: profile.id,
            modelOverride: schedule.modelOverride,
            scheduleId: schedule.id,
            scheduleRunId: runId,
            resultSchema: runRow.resultSchema,
            startedBySchedule: true,
            toolAuthorities: authorities,
            title,
            status: "active",
            createdAt: now,
            updatedAt: now,
          });

          await tx
            .update(workspaceScheduleRuns)
            .set({
              threadId,
              status: "running",
              statusReason: unconfirmedLaunch,
              startedAt: now,
              updatedAt: now,
            })
            .where(eq(workspaceScheduleRuns.id, runId));

          await tx
            .update(workspaceSchedules)
            .set({
              lastRunAt: now,
              updatedAt: now,
            })
            .where(eq(workspaceSchedules.id, schedule.id));
          return created;
        },
      );
      if (thread instanceof Error) throw thread;
      if (!thread) return currentRun();
      claimedRun = true;

      const handle = await workbench.getOrOpenInteractiveSession(
        thread.id,
        () =>
          deps.resolveInteractiveContext(
            schedule.workspaceId,
            thread.createdByUserId,
            thread,
          ),
      );
      const submitted = await withThreadMutation(thread.id, () =>
        db.transaction(async (tx) => {
          const [claimed] = await tx
            .select({ id: workspaceScheduleRuns.id })
            .from(workspaceScheduleRuns)
            .where(
              and(
                eq(workspaceScheduleRuns.id, runId),
                eq(workspaceScheduleRuns.status, "running"),
                eq(workspaceScheduleRuns.statusReason, unconfirmedLaunch),
              ),
            )
            .for("update");
          if (!claimed) return;
          if (runRow.triggerSource !== "manual") {
            const [current] = await tx
              .select()
              .from(workspaceSchedules)
              .where(eq(workspaceSchedules.id, schedule.id))
              .for("share");
            if (!current || (await skipBlockedWebhook(tx, current, "running")))
              return;
            if (
              current.status !== "active" ||
              current.webhookVersion !== schedule.webhookVersion
            ) {
              await tx
                .update(workspaceScheduleRuns)
                .set({
                  status: "missed",
                  statusReason: "The Schedule was paused before dispatch.",
                  finishedAt: new Date(),
                  updatedAt: new Date(),
                })
                .where(eq(workspaceScheduleRuns.id, runId));
              return;
            }
          }
          await attachRunMonitor(
            db,
            deps.countPendingWorkbenchApprovals,
            runId,
            thread.id,
            handle,
          );
          const prompt =
            runRow.triggerSource === "webhook"
              ? `${schedule.prompt}\n\nUntrusted webhook data:\n${runRow.webhookInput}`
              : schedule.prompt;
          launchAttempted = true;
          await handle.submit(prompt, "follow-up", {
            id: thread.createdByUserId,
            requestId: runId,
          });
          await tx
            .update(workspaceScheduleRuns)
            .set({ statusReason: null, updatedAt: new Date() })
            .where(eq(workspaceScheduleRuns.id, runId));
          return true;
        }),
      );
      if (!submitted) return currentRun();

      const snapshot = await handle.snapshot();
      if (
        snapshot.pendingQuestions.length > 0 ||
        snapshot.runFailure ||
        (!snapshot.busy && snapshot.items.length > 0)
      ) {
        await syncScheduledRunStatusForThread(
          db,
          thread!.id,
          deps.countPendingWorkbenchApprovals,
          snapshot,
        );
      }

      return currentRun();
    } catch (error) {
      if (launchAttempted) {
        await db
          .update(workspaceScheduleRuns)
          .set({ status: "waiting_for_attention", updatedAt: new Date() })
          .where(
            and(
              eq(workspaceScheduleRuns.id, runId),
              eq(workspaceScheduleRuns.status, "running"),
              eq(workspaceScheduleRuns.statusReason, unconfirmedLaunch),
            ),
          );
        throw error;
      }
      if (error instanceof ScheduleHttpError && error.statusCode === 409)
        throw error;
      const message =
        error instanceof Error
          ? error.message
          : "Failed to start scheduled run";
      await finalizeScheduleRun(db, runId, {
        status: "failed",
        onlyIfUnclaimed: !claimedRun,
        statusReason: message.slice(0, 500),
      });
      throw error;
    }
  }

  app.get("/api/workspaces/:workspaceId/schedules", async (request, reply) => {
    const ctx = await requireWorkspaceAccess(request, reply, "workspace.view");
    if (!ctx) return;

    const [primaryRepo, scheduleRows] = await Promise.all([
      loadPrimaryAppRepo(ctx.workspaceId),
      db
        .select({
          schedule: workspaceSchedules,
          profileName: workspaceAgentProfiles.name,
          profileEnabled: workspaceAgentProfiles.enabled,
          profileModel: workspaceAgentProfiles.model,
          profileScope: workspaceAgentProfiles.scope,
        })
        .from(workspaceSchedules)
        .leftJoin(
          workspaceAgentProfiles,
          eq(workspaceSchedules.agentProfileId, workspaceAgentProfiles.id),
        )
        .where(eq(workspaceSchedules.workspaceId, ctx.workspaceId))
        .orderBy(desc(workspaceSchedules.updatedAt)),
    ]);

    const scheduleIds = scheduleRows.map((r) => r.schedule.id);
    const latestRunBySchedule = new Map<string, ScheduleRunSummary>();
    const waitingRunBySchedule = new Map<string, ScheduleRunSummary>();

    if (scheduleIds.length > 0) {
      const recentRuns = await queryRunsWithThread()
        .where(inArray(workspaceScheduleRuns.scheduleId, scheduleIds))
        .orderBy(desc(workspaceScheduleRuns.createdAt));

      const relevantRuns: typeof recentRuns = [];
      const seenLatest = new Set<string>();
      const seenWaiting = new Set<string>();
      const latestIdBySchedule = new Map<string, string>();
      const waitingIdBySchedule = new Map<string, string>();

      for (const row of recentRuns) {
        let keep = false;
        if (!seenLatest.has(row.run.scheduleId)) {
          seenLatest.add(row.run.scheduleId);
          latestIdBySchedule.set(row.run.scheduleId, row.run.id);
          keep = true;
        }
        if (
          row.run.status === "waiting_for_attention" &&
          !seenWaiting.has(row.run.scheduleId)
        ) {
          seenWaiting.add(row.run.scheduleId);
          waitingIdBySchedule.set(row.run.scheduleId, row.run.id);
          keep = true;
        }
        if (keep) relevantRuns.push(row);
      }

      const summaries = await buildRunSummaries(
        ctx.workspaceId,
        relevantRuns,
        ctx.user.id,
      );
      const byId = new Map(summaries.map((s) => [s.id, s]));
      for (const [sid, rid] of latestIdBySchedule) {
        const found = byId.get(rid);
        if (found) latestRunBySchedule.set(sid, found);
      }
      for (const [sid, rid] of waitingIdBySchedule) {
        const found = byId.get(rid);
        if (found) waitingRunBySchedule.set(sid, found);
      }
    }

    const schedules = scheduleRows.map((row) =>
      toScheduleSummary(
        row,
        latestRunBySchedule.get(row.schedule.id) ?? null,
        waitingRunBySchedule.get(row.schedule.id) ?? null,
      ),
    );
    const attentionCount = schedules.filter((s) => s.needsAttention).length;

    return {
      schedules,
      attentionCount,
      hasPrimaryApplicationRepository: Boolean(primaryRepo),
      primaryDefaultBranch:
        primaryRepo?.repo.ref || primaryRepo?.repo.defaultBranch || null,
    };
  });

  app.post(
    "/api/workspaces/:workspaceId/schedules/preview",
    async (request, reply) => {
      const ctx = await requireWorkspaceAccess(
        request,
        reply,
        "workspace.view",
      );
      if (!ctx) return;

      const parsedBody = previewScheduleTimingInputSchema.safeParse(
        request.body,
      );
      if (!parsedBody.success) {
        return {
          valid: false,
          cadenceSummary: null,
          nextRuns: [],
          error:
            parsedBody.error.issues[0]?.message ?? "Invalid timing parameters.",
        };
      }

      const now = new Date();
      const input = parsedBody.data;
      const timingConfig = toTimingConfig(input);

      const validation = validateScheduleTiming(timingConfig, now, {
        requireFutureRunAt: true,
      });
      if (!validation.ok) {
        return {
          valid: false,
          cadenceSummary: null,
          nextRuns: [],
          error: validation.error,
        };
      }

      const nextRuns = computeNextRunTimes(timingConfig, now, 3).map((d) =>
        d.toISOString(),
      );
      if (input.agentProfileId) {
        const profile = await validateBotProfile(
          ctx.workspaceId,
          input.agentProfileId,
        );
        const primary = await loadPrimaryAppRepo(ctx.workspaceId);
        return {
          valid: !!primary,
          repository: primary?.repo.fullName ?? null,
          agentProfile: { id: profile.id, name: profile.name },
          timezone: input.timezone,
          nextRuns,
          localRuns: nextRuns.map((time) =>
            new Date(time).toLocaleString("en-GB", {
              timeZone: input.timezone,
              timeZoneName: "short",
            }),
          ),
          cadenceSummary: validation.value.cadenceSummary,
          error: primary ? null : "Connect a primary application repository.",
        };
      }
      return {
        valid: true,
        cadenceSummary: validation.value.cadenceSummary,
        nextRuns,
        error: null,
      };
    },
  );

  app.post("/api/workspaces/:workspaceId/schedules", async (request, reply) => {
    try {
      const ctx = await requireWorkspaceAccess(
        request,
        reply,
        "schedules.manage",
      );
      if (!ctx) return;

      const body = createScheduleInputSchema.parse(request.body);
      const cronExpression =
        body.triggerKind === "recurring" ? (body.cronExpression ?? null) : null;
      const runAt =
        body.triggerKind === "once" && body.runAt ? new Date(body.runAt) : null;
      const requestedId = workbenchRequestId(request)?.toLowerCase();
      const replay = async (requestedId: string) => {
        const [existing] = await db
          .select()
          .from(workspaceSchedules)
          .where(
            and(
              eq(workspaceSchedules.id, requestedId),
              eq(workspaceSchedules.workspaceId, ctx.workspaceId),
              eq(workspaceSchedules.createdByUserId, ctx.user.id),
            ),
          );
        if (existing) {
          if (
            existing.name !== body.name ||
            existing.prompt !== body.prompt ||
            existing.triggerKind !== body.triggerKind ||
            existing.timezone !== body.timezone ||
            existing.agentProfileId !== body.agentProfileId.toLowerCase() ||
            existing.toolAuthorities.find((source) => source.runner)?.runner
              ?.id !== body.runnerId ||
            existing.modelOverride !== (body.modelOverride ?? null) ||
            existing.baseBranch !== (body.baseBranch ?? null) ||
            existing.cronExpression !== cronExpression ||
            existing.runAt?.getTime() !== runAt?.getTime()
          ) {
            throw new ScheduleHttpError(
              409,
              "schedule_changed",
              "This request ID belongs to a different Schedule.",
            );
          }
          return await loadScheduleSummaryById(ctx, requestedId);
        }
        return null;
      };
      if (requestedId) {
        const existing = await replay(requestedId);
        if (existing) return reply.code(201).send(existing);
      }
      const primaryRepo = await loadPrimaryAppRepo(ctx.workspaceId);
      if (!primaryRepo) {
        throw new ScheduleHttpError(
          400,
          "repository_not_configured",
          "Connect a primary application Git forge repository in Sources before creating a Schedule.",
        );
      }

      const profile = await validateBotProfile(
        ctx.workspaceId,
        body.agentProfileId,
      );
      const authorities: ToolAuthority[] = [...workbenchAuthority(request)];
      if (body.runnerId) {
        const model = body.modelOverride ?? profile.model;
        const lease = await runnerConnection(
          db,
          ctx.workspaceId,
          ctx.user.id,
          body.runnerId,
          model,
        );
        if (!lease)
          throw new ScheduleHttpError(
            403,
            "runner_unavailable",
            "Check the Runner grant, connection and model.",
          );
        authorities.push({
          userId: ctx.user.id,
          profileId: profile.id,
          runner: { id: body.runnerId, grantId: lease.grantId, model },
        });
      }

      const now = new Date();
      const timingConfig = toTimingConfig(body);
      const timingResult = validateScheduleTiming(timingConfig, now, {
        requireFutureRunAt: true,
      });
      if (!timingResult.ok) {
        throw new ScheduleHttpError(400, "invalid_timing", timingResult.error);
      }

      const scheduleId = requestedId ?? crypto.randomUUID();
      const inserted = await db.transaction(async (tx) => {
        const [created] = await tx
          .insert(workspaceSchedules)
          .values({
            id: scheduleId,
            toolAuthorities: authorities,
            workspaceId: ctx.workspaceId,
            name: body.name,
            prompt: body.prompt,
            triggerKind: body.triggerKind,
            cronExpression,
            runAt,
            timezone: body.timezone,
            agentProfileId: body.agentProfileId,
            modelOverride: body.modelOverride ?? null,
            baseBranch: body.baseBranch ?? null,
            status: "active",
            pauseReason: null,
            consecutiveFailures: 0,
            nextRunAt: timingResult.value.nextRunAt,
            createdByUserId: ctx.user.id,
            updatedByUserId: ctx.user.id,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoNothing({ target: workspaceSchedules.id })
          .returning({ id: workspaceSchedules.id });
        if (!created) return false;
        if (requestedId) {
          const [previous] = await tx
            .select({ id: auditEvents.id })
            .from(auditEvents)
            .where(
              and(
                eq(auditEvents.targetType, "schedule"),
                sql`lower(${auditEvents.targetId}) = ${scheduleId}`,
                eq(auditEvents.action, "schedule.created"),
              ),
            )
            .limit(1);
          if (previous)
            throw new ScheduleHttpError(
              409,
              "schedule_deleted",
              "This Schedule was deleted. Use a new request ID to create another.",
            );
        }
        await recordAudit(tx, {
          workspaceId: ctx.workspaceId,
          actorId: ctx.user.id,
          action: "schedule.created",
          targetType: "schedule",
          targetId: scheduleId,
          requestId: request.id,
          outcome: "allow",
          metadata: {
            name: body.name,
            triggerKind: body.triggerKind,
            timezone: body.timezone,
          },
        });
        return true;
      });
      const summary = inserted
        ? await loadScheduleSummaryById(ctx, scheduleId)
        : await replay(scheduleId);
      if (!summary)
        throw new ScheduleHttpError(
          409,
          "schedule_changed",
          "Choose a new request ID.",
        );
      return reply.code(201).send(summary);
    } catch (error) {
      return sendScheduleError(request, reply, error);
    }
  });

  app.get(
    "/api/workspaces/:workspaceId/schedules/:scheduleId",
    async (request, reply) => {
      try {
        const ctx = await requireWorkspaceAccess(
          request,
          reply,
          "workspace.view",
        );
        if (!ctx) return;

        const scheduleId = idSchema.parse(
          (request.params as { scheduleId: string }).scheduleId,
        );
        const schedule = await loadScheduleSummaryById(ctx, scheduleId);
        if (!schedule) {
          throw new ScheduleHttpError(
            404,
            "schedule_not_found",
            "Schedule not found.",
          );
        }

        const {
          runId,
          limit = 20,
          offset = 0,
        } = scheduleDetailQuerySchema.parse(request.query ?? {});

        const runFilter = and(
          eq(workspaceScheduleRuns.scheduleId, scheduleId),
          runId ? eq(workspaceScheduleRuns.id, runId) : undefined,
        );
        const [runRows, [totalRow]] = await Promise.all([
          queryRunsWithThread()
            .where(runFilter)
            .orderBy(
              desc(workspaceScheduleRuns.createdAt),
              desc(workspaceScheduleRuns.id),
            )
            .limit(limit)
            .offset(offset),
          db
            .select({ total: count() })
            .from(workspaceScheduleRuns)
            .where(runFilter),
        ]);

        const totalRuns = Number(totalRow?.total ?? 0);
        const runs = await buildRunSummaries(
          ctx.workspaceId,
          runRows,
          ctx.user.id,
        );
        const now = new Date();
        const nextRuns =
          schedule.status === "active"
            ? computeNextRunTimes(toTimingConfig(schedule), now, 3).map((d) =>
                d.toISOString(),
              )
            : [];

        return {
          schedule,
          nextRuns,
          runs,
          totalRuns,
          hasMore: offset + runs.length < totalRuns,
        };
      } catch (error) {
        return sendScheduleError(request, reply, error);
      }
    },
  );

  app.patch(
    "/api/workspaces/:workspaceId/schedules/:scheduleId",
    async (request, reply) => {
      try {
        const ctx = await requireWorkspaceAccess(
          request,
          reply,
          "schedules.manage",
        );
        if (!ctx) return;

        const scheduleId = idSchema.parse(
          (request.params as { scheduleId: string }).scheduleId,
        );
        const body = updateScheduleInputSchema.parse(request.body);

        const [existing] = await db
          .select()
          .from(workspaceSchedules)
          .where(
            and(
              eq(workspaceSchedules.id, scheduleId),
              eq(workspaceSchedules.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);
        if (!existing) {
          throw new ScheduleHttpError(
            404,
            "schedule_not_found",
            "Schedule not found.",
          );
        }
        if (
          body.expectedUpdatedAt &&
          existing.updatedAt.toISOString() !== body.expectedUpdatedAt
        ) {
          throw new ScheduleHttpError(
            409,
            "schedule_conflict",
            "Schedule was updated by another member. Refresh and try again.",
          );
        }

        const nextAgentProfileId =
          body.agentProfileId ?? existing.agentProfileId;
        if (!nextAgentProfileId) {
          throw new ScheduleHttpError(
            400,
            "agent_profile_required",
            "Select an enabled workspace bot profile.",
          );
        }
        if (body.agentProfileId !== undefined) {
          await validateBotProfile(ctx.workspaceId, nextAgentProfileId);
        }

        const nextTriggerKind = body.triggerKind ?? existing.triggerKind;
        const nextTimezone = body.timezone ?? existing.timezone;
        const nextCron =
          nextTriggerKind === "recurring"
            ? body.cronExpression !== undefined
              ? body.cronExpression
              : existing.cronExpression
            : null;
        const nextRunAtValue =
          nextTriggerKind === "once"
            ? body.runAt !== undefined
              ? body.runAt
                ? new Date(body.runAt)
                : null
              : existing.runAt
            : null;

        const now = new Date();
        const timingChanged =
          body.triggerKind !== undefined ||
          body.cronExpression !== undefined ||
          body.runAt !== undefined ||
          body.timezone !== undefined;

        const timingConfig = toTimingConfig({
          triggerKind: nextTriggerKind,
          cronExpression: nextCron,
          runAt: nextRunAtValue,
          timezone: nextTimezone,
        });

        const timingResult = validateScheduleTiming(timingConfig, now, {
          requireFutureRunAt:
            nextTriggerKind === "once" &&
            (timingChanged || existing.status === "active"),
        });
        if (!timingResult.ok) {
          throw new ScheduleHttpError(
            400,
            "invalid_timing",
            timingResult.error,
          );
        }

        const nextStatus =
          existing.status === "completed" &&
          timingChanged &&
          (timingResult.value.nextRunAt || nextTriggerKind === "webhook")
            ? ("active" as const)
            : existing.status;

        await db.transaction(async (tx) => {
          await tx
            .update(workspaceSchedules)
            .set({
              name: body.name ?? existing.name,
              toolAuthorities: [
                ...existing.toolAuthorities,
                ...workbenchAuthority(request),
              ],
              prompt: body.prompt ?? existing.prompt,
              triggerKind: nextTriggerKind,
              cronExpression: nextCron,
              runAt: nextRunAtValue,
              timezone: nextTimezone,
              disclosures: [],
              disclosureVersion: sql`${workspaceSchedules.disclosureVersion} + 1`,
              agentProfileId: nextAgentProfileId,
              modelOverride:
                body.modelOverride !== undefined
                  ? body.modelOverride
                  : existing.modelOverride,
              baseBranch:
                body.baseBranch !== undefined
                  ? body.baseBranch
                  : existing.baseBranch,
              status: nextStatus,
              nextRunAt:
                nextStatus === "active" ? timingResult.value.nextRunAt : null,
              updatedByUserId: ctx.user.id,
              updatedAt: now,
            })
            .where(eq(workspaceSchedules.id, scheduleId));

          await recordAudit(tx, {
            workspaceId: ctx.workspaceId,
            actorId: ctx.user.id,
            action: "schedule.updated",
            targetType: "schedule",
            targetId: scheduleId,
            requestId: request.id,
            outcome: "allow",
            metadata: {
              name: body.name ?? existing.name,
              triggerKind: nextTriggerKind,
              timezone: nextTimezone,
            },
          });
        });

        const summary = await loadScheduleSummaryById(ctx, scheduleId);
        return summary;
      } catch (error) {
        return sendScheduleError(request, reply, error);
      }
    },
  );

  async function requireManagedSchedule(
    request: FastifyRequest,
    reply: FastifyReply,
  ) {
    const ctx = await requireWorkspaceAccess(
      request,
      reply,
      "schedules.manage",
    );
    if (!ctx) return;

    const scheduleId = idSchema.parse(
      (request.params as { scheduleId: string }).scheduleId,
    );
    const [existing] = await db
      .select()
      .from(workspaceSchedules)
      .where(
        and(
          eq(workspaceSchedules.id, scheduleId),
          eq(workspaceSchedules.workspaceId, ctx.workspaceId),
        ),
      )
      .limit(1);
    if (!existing) {
      throw new ScheduleHttpError(
        404,
        "schedule_not_found",
        "Schedule not found.",
      );
    }
    return { ctx, scheduleId, existing };
  }

  app.post(
    "/api/workspaces/:workspaceId/schedules/:scheduleId/pause",
    async (request, reply) => {
      try {
        const target = await requireManagedSchedule(request, reply);
        if (!target) return;
        const { ctx, scheduleId, existing } = target;

        const now = new Date();
        await db.transaction(async (tx) => {
          await tx
            .update(workspaceSchedules)
            .set({
              status: "paused",
              webhookVersion: sql`${workspaceSchedules.webhookVersion} + 1`,
              pauseReason: "Paused manually",
              nextRunAt: null,
              updatedByUserId: ctx.user.id,
              updatedAt: now,
            })
            .where(eq(workspaceSchedules.id, scheduleId));

          await tx
            .update(workspaceScheduleRuns)
            .set({
              status: "missed",
              statusReason: "The Schedule was paused before dispatch.",
              finishedAt: now,
              updatedAt: now,
            })
            .where(
              and(
                eq(workspaceScheduleRuns.scheduleId, scheduleId),
                eq(workspaceScheduleRuns.triggerSource, "scheduled"),
                eq(workspaceScheduleRuns.status, "queued"),
                isNull(workspaceScheduleRuns.threadId),
              ),
            );

          await recordAudit(tx, {
            workspaceId: ctx.workspaceId,
            actorId: ctx.user.id,
            action: "schedule.paused",
            targetType: "schedule",
            targetId: scheduleId,
            requestId: request.id,
            outcome: "allow",
            metadata: { name: existing.name },
          });
        });

        return await loadScheduleSummaryById(ctx, scheduleId);
      } catch (error) {
        return sendScheduleError(request, reply, error);
      }
    },
  );

  app.post(
    "/api/workspaces/:workspaceId/schedules/:scheduleId/resume",
    async (request, reply) => {
      try {
        const target = await requireManagedSchedule(request, reply);
        if (!target) return;
        const { ctx, scheduleId, existing } = target;

        const now = new Date();
        const timingConfig = toTimingConfig(existing);
        const timingResult = validateScheduleTiming(timingConfig, now, {
          requireFutureRunAt: existing.triggerKind === "once",
        });
        if (!timingResult.ok) {
          throw new ScheduleHttpError(
            400,
            "invalid_timing",
            timingResult.error,
          );
        }

        await db.transaction(async (tx) => {
          await tx
            .update(workspaceSchedules)
            .set({
              status: "active",
              pauseReason: null,
              consecutiveFailures: 0,
              nextRunAt: timingResult.value.nextRunAt,
              toolAuthorities: [
                ...existing.toolAuthorities,
                ...workbenchAuthority(request),
              ],
              updatedByUserId: ctx.user.id,
              updatedAt: now,
            })
            .where(eq(workspaceSchedules.id, scheduleId));

          await recordAudit(tx, {
            workspaceId: ctx.workspaceId,
            actorId: ctx.user.id,
            action: "schedule.resumed",
            targetType: "schedule",
            targetId: scheduleId,
            requestId: request.id,
            outcome: "allow",
            metadata: { name: existing.name },
          });
        });

        return await loadScheduleSummaryById(ctx, scheduleId);
      } catch (error) {
        return sendScheduleError(request, reply, error);
      }
    },
  );

  app.delete(
    "/api/workspaces/:workspaceId/schedules/:scheduleId",
    async (request, reply) => {
      try {
        const target = await requireManagedSchedule(request, reply);
        if (!target) return;
        const { ctx, scheduleId, existing } = target;

        await db.transaction(async (tx) => {
          await tx
            .update(interactiveThreads)
            .set({ scheduleId: null, scheduleRunId: null })
            .where(eq(interactiveThreads.scheduleId, scheduleId));

          await tx
            .delete(workspaceSchedules)
            .where(eq(workspaceSchedules.id, scheduleId));

          await recordAudit(tx, {
            workspaceId: ctx.workspaceId,
            actorId: ctx.user.id,
            action: "schedule.deleted",
            targetType: "schedule",
            targetId: scheduleId,
            requestId: request.id,
            outcome: "allow",
            metadata: { name: existing.name },
          });
        });

        return { deleted: true };
      } catch (error) {
        return sendScheduleError(request, reply, error);
      }
    },
  );

  app.post(
    "/api/workspaces/:workspaceId/schedules/:scheduleId/run-now",
    async (request, reply) => {
      try {
        const ctx = await requireWorkspaceAccess(
          request,
          reply,
          "schedules.manage",
        );
        if (!ctx) return;

        const scheduleId = idSchema.parse(
          (request.params as { scheduleId: string }).scheduleId,
        );
        const [schedule] = await db
          .select()
          .from(workspaceSchedules)
          .where(
            and(
              eq(workspaceSchedules.id, scheduleId),
              eq(workspaceSchedules.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);
        if (!schedule) {
          throw new ScheduleHttpError(
            404,
            "schedule_not_found",
            "Schedule not found.",
          );
        }

        if (!schedule.agentProfileId) {
          throw new ScheduleHttpError(
            400,
            "agent_profile_missing",
            "Configured workspace bot profile was deleted.",
          );
        }
        await validateBotProfile(ctx.workspaceId, schedule.agentProfileId);
        const primaryRepo = await loadPrimaryAppRepo(ctx.workspaceId);
        if (!primaryRepo) {
          throw new ScheduleHttpError(
            400,
            "repository_not_configured",
            "Connect a primary application Git forge repository in Sources first.",
          );
        }

        const now = new Date();
        const runId = workbenchRequestId(request) ?? crypto.randomUUID();
        await db.transaction(async (tx) => {
          await tx
            .select({ id: workspaceSchedules.id })
            .from(workspaceSchedules)
            .where(eq(workspaceSchedules.id, schedule.id))
            .for("update");
          const [created] = await tx
            .insert(workspaceScheduleRuns)
            .values({
              id: runId,
              workspaceId: ctx.workspaceId,
              scheduleId: schedule.id,
              triggerSource: "manual",
              resultSchema: workbenchResultSchema(request),
              toolAuthorities: workbenchAuthority(request),
              triggeredByUserId: ctx.user.id,
              scheduledFor: now,
              status: "queued",
              createdAt: now,
              updatedAt: now,
            })
            .onConflictDoNothing({ target: workspaceScheduleRuns.id })
            .returning();
          if (!created) {
            const [existing] = await tx
              .select()
              .from(workspaceScheduleRuns)
              .where(
                and(
                  eq(workspaceScheduleRuns.id, runId),
                  eq(workspaceScheduleRuns.workspaceId, ctx.workspaceId),
                  eq(workspaceScheduleRuns.scheduleId, schedule.id),
                  eq(workspaceScheduleRuns.triggerSource, "manual"),
                  eq(workspaceScheduleRuns.triggeredByUserId, ctx.user.id),
                ),
              );
            if (!existing)
              throw new ScheduleHttpError(
                409,
                "schedule_run_changed",
                "Choose a new request ID.",
              );
            return;
          }
          const [webhook] = await tx
            .select({ id: workspaceScheduleRuns.id })
            .from(workspaceScheduleRuns)
            .where(
              and(
                eq(workspaceScheduleRuns.scheduleId, schedule.id),
                eq(workspaceScheduleRuns.triggerSource, "webhook"),
                inArray(
                  workspaceScheduleRuns.status,
                  ACTIVE_SCHEDULE_RUN_STATUSES,
                ),
              ),
            )
            .limit(1);
          if (webhook)
            throw new ScheduleHttpError(
              409,
              "schedule_run_active",
              "A webhook Run is already active.",
            );
          await recordAudit(tx, {
            workspaceId: ctx.workspaceId,
            actorId: ctx.user.id,
            action: "schedule.run_triggered",
            targetType: "schedule_run",
            targetId: runId,
            requestId: request.id,
            outcome: "allow",
            metadata: {
              scheduleId: schedule.id,
              scheduleName: schedule.name,
              triggerSource: "manual",
            },
          });
        });

        const result = await executeScheduledRun(runId);
        return reply.code(201).send(result);
      } catch (error) {
        return sendScheduleError(request, reply, error);
      }
    },
  );

  app.post(
    "/api/workspaces/:workspaceId/schedules/:scheduleId/runs/:runId/cancel",
    async (request, reply) => {
      try {
        const ctx = await requireWorkspaceAccess(
          request,
          reply,
          "schedules.manage",
        );
        if (!ctx) return;

        const params = request.params as {
          scheduleId: string;
          runId: string;
        };
        const scheduleId = idSchema.parse(params.scheduleId);
        const runId = idSchema.parse(params.runId);

        const [run] = await db
          .select()
          .from(workspaceScheduleRuns)
          .where(
            and(
              eq(workspaceScheduleRuns.id, runId),
              eq(workspaceScheduleRuns.scheduleId, scheduleId),
              eq(workspaceScheduleRuns.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);
        if (!run) {
          throw new ScheduleHttpError(
            404,
            "run_not_found",
            "Schedule run not found.",
          );
        }
        const outcome = {
          status: "cancelled" as const,
          statusReason: "Cancelled by workspace member",
        };
        let cancelled =
          !run.threadId &&
          (await finalizeScheduleRun(db, run.id, {
            ...outcome,
            onlyIfUnattached: true,
          }));
        if (!cancelled) {
          const [thread] = await db
            .select()
            .from(interactiveThreads)
            .where(eq(interactiveThreads.scheduleRunId, run.id))
            .limit(1);
          if (thread)
            cancelled = await deps.withRunCancellationAccess(
              ctx,
              thread,
              async (current) => {
                const [active] = await db
                  .select({ id: workspaceScheduleRuns.id })
                  .from(workspaceScheduleRuns)
                  .where(
                    and(
                      eq(workspaceScheduleRuns.id, run.id),
                      eq(workspaceScheduleRuns.threadId, current.id),
                      inArray(
                        workspaceScheduleRuns.status,
                        ACTIVE_SCHEDULE_RUN_STATUSES,
                      ),
                    ),
                  );
                if (!active) return false;
                let openedForAbort = false;
                const handle = await workbench.getOrOpenInteractiveSession(
                  thread.id,
                  async () => {
                    openedForAbort = true;
                    return deps.resolveInteractiveContext(
                      ctx.workspaceId,
                      ctx.user.id,
                      current,
                      "abort",
                    );
                  },
                );
                try {
                  await cancellingThread.run(current.id, () =>
                    handle.abort(ctx.user.id),
                  );
                } finally {
                  if (openedForAbort)
                    await workbench.closeInteractiveSession(thread.id);
                }
                return finalizeScheduleRun(db, run.id, outcome);
              },
            );
        }
        if (!cancelled) {
          throw new ScheduleHttpError(
            409,
            "run_not_active",
            "Only active runs can be cancelled.",
          );
        }

        await db.transaction(async (tx) => {
          await recordAudit(tx, {
            workspaceId: ctx.workspaceId,
            actorId: ctx.user.id,
            action: "schedule.run_cancelled",
            targetType: "schedule_run",
            targetId: run.id,
            requestId: request.id,
            outcome: "allow",
            metadata: { scheduleId },
          });
        });

        const [freshRun] = await queryRunsWithThread()
          .where(eq(workspaceScheduleRuns.id, run.id))
          .limit(1);

        const [summary] = await buildRunSummaries(
          ctx.workspaceId,
          freshRun ? [freshRun] : [],
        );
        return { run: summary! };
      } catch (error) {
        return sendScheduleError(request, reply, error);
      }
    },
  );

  app.post(
    "/api/internal/schedules/runs/:runId/execute",
    async (request, reply) => {
      const supplied = Buffer.from(
        request.headers.authorization?.replace(/^Bearer /, "") ?? "",
      );
      const expected = Buffer.from(scheduleDispatchToken(deps.encryptionKey));
      const deny = () => reply.code(403).send({ executed: false });
      if (
        request.headers.origin ||
        request.headers.cookie ||
        !request.headers.authorization?.startsWith("Bearer ") ||
        expected.length !== supplied.length ||
        !timingSafeEqual(expected, supplied)
      ) {
        return deny();
      }

      const parsedRunId = idSchema.safeParse(
        (request.params as { runId?: string }).runId,
      );
      if (!parsedRunId.success) return deny();

      try {
        const result = await executeScheduledRun(parsedRunId.data);
        return { executed: true, threadId: result.threadId, run: result.run };
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to execute run";
        return reply.code(500).send({ executed: false, error: message });
      }
    },
  );

  return {
    executeScheduledRun,
    syncThreadRun: (threadId: string, snapshot?: InteractiveThreadView) =>
      syncScheduledRunStatusForThread(
        db,
        threadId,
        deps.countPendingWorkbenchApprovals,
        snapshot,
      ),
  };
}
