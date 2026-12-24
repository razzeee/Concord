import { reportException } from "@werkli/reporting/node";
import {
  deliverRemoteFollow,
  type FollowDeliveryOptions,
} from "./remote-workspace-follows.js";
import {
  scheduleDispatchToken,
  workbenchNotificationToken,
} from "@werkli/commands/protocol";
import { executionDisabled, storageGuard } from "@werkli/commands/host-policy";
import {
  cleanupQueues,
  executionQueues,
  work,
  workWithMetadata,
} from "./work.js";
import { deliverStoryNotification } from "./story-notifications.js";
import Fastify from "fastify";
import { createObjectRetention } from "./object-retention.js";
import { expireCommandReview, recordCommandRequest } from "@werkli/commands";
import {
  omitUndefined,
  commandJobSchema,
  commandLimits,
  commandRequestSchema,
  commandResultSchema,
  commandSchema,
  commandTerminalStatusSchema,
  runnerResolveResponseSchema,
  repositorySnapshotLimits,
  idSchema,
  type CommandJob,
} from "@werkli/contracts";
import { commandExecutions, commandSourceTargets } from "@werkli/database";
import {
  createHttpWorkbenchCommandNotifier,
  notifyWorkbenchCommandBestEffort,
  processCommandExecution,
  processCommandCancellation,
  processCommandSourceReconciliation,
  type CommandRunnerClient,
  type WorkbenchCommandNotifier,
} from "./commands.js";
import { resolvePiDurableAdapter } from "./pi-durable-runtime.js";
import {
  loadWorkspaceDesignContext,
  reviewedDesignMappings,
} from "@werkli/penpot/design-context";
import { sweepCommandSourceReconciliation } from "@werkli/commands/source-preparation";
import { createDeterministicCommandAnalysisAdapter } from "@werkli/agents";
import { processGapScan } from "./gap-scans.js";
import {
  repositoryGuidance,
  formatRunGuidance,
  type WorktreeSkillContext,
} from "@werkli/agents/interactive";
import {
  expireQueuedBrowserChecks,
  reconcileStaleCommands,
} from "@werkli/commands/execution";
import { commandReviewExpiryJobSchema } from "@werkli/contracts";
import { commandRequests } from "@werkli/database";
import { registerPenpotWorkers, type PenpotWorkerOptions } from "./penpot.js";
import {
  failExhaustedWorkspaceImport,
  processWorkspaceImport,
  sweepExpiredImportCredentials,
} from "./workspace-imports.js";
import {
  createHttpScheduleRunDispatcher,
  sweepDueSchedules,
} from "./schedules.js";
import { fromDrizzle, PgBoss, type SendOptions } from "pg-boss";
import {
  createWorkerQueues,
  gitForgeWebhookRetryLimit,
  workspaceProvisioningRetryLimit,
  contextIndexRetryDelaySeconds,
  repositorySynchronizationFailureQueue,
  workspaceImportFailureQueue,
} from "./queue-bootstrap.js";
import { createHash, randomBytes } from "node:crypto";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  isNotNull,
  ne,
  notInArray,
  notExists,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import * as databaseSchema from "@werkli/database/schema";
import { recordAudit } from "@werkli/audit";
import {
  createDeterministicFakeAnalysisAdapter,
  type AgentAnalysisAdapter,
  type AgentSessionEvent,
  type AgentSessionInput,
  type PinnedSourceSnapshot,
  type SnapshotEvidence,
} from "@werkli/agents";
import {
  loadWorkspaceAccess,
  loadWorkspaceMembership,
  repositoryWriteAccess,
  verifyRepositoryAccess,
} from "@werkli/auth";
import {
  deliverStory,
  deliverStoryReply,
  deliverStoryRemoval,
  deliverWorkspaceAcceptance,
} from "@werkli/auth/federation";
import {
  analysisExecutionProvenanceSchema,
  analysisSessionFindingSchema,
  analysisSessionJobSchema,
  applicationReindexJobSchema,
  contextDraftPublicationJobSchema,
  contextBranchCheckJobSchema,
  publicationFailureCodeSchema,
  retryDraftBranchCheckJobSchema,
  contextReindexJobSchema,
  contextReviewOpeningJobSchema,
  gitForgeWebhookJobSchema,
  repositorySynchronizationJobSchema,
  workspaceJobSchema,
  type AnalysisExecutionProvenance,
  type AnalysisSessionEventPayload,
  type AnalysisSessionFinding,
  type AnalysisSessionJob,
  type ApplicationReindexJob,
  type Capability,
  type ContextDraftPublicationJob,
  type ContextReindexJob,
  type ContextReviewOpeningJob,
  type GitForgeErrorCode,
  type GitForgeWebhookJob,
  type RepositorySynchronizationJob,
  type WorkspaceJob,
  deliveryEventSchema,
  storyDeliverySchema,
} from "@werkli/contracts";
import {
  parseContextSnapshot,
  hasAssignee,
  storyAssignmentChanges,
  storyScopeChanged,
  validateContextDraft,
} from "@werkli/context";
import {
  analysisSessionAttempts,
  analysisSessionEvents,
  analysisSessionFindings,
  analysisSessionSources,
  analysisSessions,
  applicationIndexRuns,
  auditEvents,
  contextDrafts,
  draftSourceMatches,
  contextIndexRuns,
  contextReviews,
  createDatabase,
  enqueueRepositoryReindex,
  retireAdoptedSkills,
  hasActiveLegacySkills,
  visibleWorkspaceSkills,
  gitForgeConnections,
  gitForgeWebhookDeliveries,
  indexedApplicationFiles,
  indexedApplicationSymbols,
  indexedContextArtifacts,
  indexedContextLinks,
  indexedContextRelationships,
  jobOutbox,
  repositoryConnections,
  repositoryAccessSources,
  repositoryRevisions,
  sessionEvents,
  users,
  workspaceAgentSkills,
  workspaceProvisioning,
  workspaceImports,
  workspaces,
  storyScopeProperties,
  indexedReviewRevision,
  reconcileDeliveryReview,
  recordReviewedScopeChanges,
  storyFingerprint,
  activeStoryObservation,
  storyObservationKey,
  legacyDeliveryEvent,
  retainedLegacyStatus,
  removedCompletedDelivery,
  acceptedStoryMerge,
  workspaceAvailable,
} from "@werkli/database";
import {
  decryptRepositoryCredential,
  readOutgoingContextGuidance,
  encryptRepositoryCredential,
  ForgejoRepositoryNameConflict,
  GitForgeError,
  getGitForgeWebhookAdapter,
  parseGitForgeType,
  werkliCommitAuthor,
  isDraftReviewBranch,
  pullRequestAttribution,
  RepositoryPublicationError,
  ApplicationSnapshotError,
  type ApplicationRepositorySnapshotReader,
  type GitForgeCoreProvider,
  type GitForgeProvider,
  type GitForgeProviderType,
  type GitForgePullRequestEvent,
  type GitForgePullRequestReviewEvent,
  type GitForgeWorkspaceRepository,
  type RepositoryBatchPublisher,
  type RepositoryDraftPublisher,
  type RepositoryImporter,
  type RepositoryRefsInspector,
  type RepositoryResolver,
  type RepositorySnapshotReader,
} from "@werkli/git";
import { deriveApplicationIndex, deriveContextIndex } from "@werkli/index";
import {
  decideContextPublication,
  decideSystemAction,
  decideWorkspaceAction,
} from "@werkli/policy";

import { recordPublishedContextDraft } from "./context-publication.js";

type Database = NodePgDatabase<typeof databaseSchema>;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type JobSender = {
  send(
    name: string,
    data: object,
    options: SendOptions,
  ): Promise<string | null>;
};
type GitForgeProviderFactory = (
  provider: GitForgeProviderType,
  baseUrl: string,
  token: string,
) => GitForgeCoreProvider &
  Partial<Pick<GitForgeProvider, "getPullRequest" | "hasPullRequestApproval">>;
const analysisCancellationPollMilliseconds = 50;
const analysisEvidencePerSourceLimit = 500;

export type AnalysisSessionAdapter = AgentAnalysisAdapter & {
  persistReport?: (tx: Transaction) => Promise<void>;
};

function deterministicUuid(namespace: string, value: string) {
  const hash = createHash("sha256")
    .update(`${namespace}:${value}`)
    .digest("hex");
  const variant = ((Number.parseInt(hash[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-${variant}${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

function sanitizedFailure(
  event?: Extract<AgentSessionEvent, { type: "failure" }>,
) {
  const code =
    event?.code.replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 255) ||
    "analysis_failed";
  const message =
    code === "pi_durable_model_failed"
      ? "The configured model provider did not complete the request."
      : "Analysis failed";
  return { code, message, retryable: event?.retryable ?? false };
}

type NormalizedAnalysisEvent = {
  sequence: number;
  payload: AnalysisSessionEventPayload;
  finding?: AnalysisSessionFinding;
};

function normalizeAnalysisEvent(
  candidate: unknown,
  input: AgentSessionInput,
  executionProvenance: AnalysisExecutionProvenance,
): NormalizedAnalysisEvent {
  if (!candidate || typeof candidate !== "object")
    throw new Error("analysis_invalid_output");
  const event = candidate as Record<string, unknown>;
  if (!Number.isInteger(event.sequence) || (event.sequence as number) < 1)
    throw new Error("analysis_invalid_output");
  const sequence = event.sequence as number;
  if (
    event.type === "progress" &&
    ["queued", "running", "completed", "failed"].includes(
      event.state as string,
    ) &&
    typeof event.message === "string"
  ) {
    return {
      sequence,
      payload: {
        type: "progress",
        message: event.message.slice(0, 2_000) || "Analysis progress",
      },
    };
  }
  if (
    event.type === "conversation" &&
    event.role === "assistant" &&
    typeof event.message === "string"
  ) {
    return {
      sequence,
      payload: {
        type: "conversation",
        role: event.role,
        message: event.message.slice(0, 100_000) || "Analysis update",
      },
    };
  }
  if (
    event.type === "failure" &&
    typeof event.code === "string" &&
    typeof event.message === "string" &&
    typeof event.retryable === "boolean"
  ) {
    return {
      sequence,
      payload: {
        type: "failure",
        ...sanitizedFailure(
          event as Extract<AgentSessionEvent, { type: "failure" }>,
        ),
      },
    };
  }
  if (
    event.type === "finding" &&
    event.finding &&
    typeof event.finding === "object" &&
    typeof (event.finding as { id?: unknown }).id === "string"
  ) {
    const finding = analysisSessionFindingSchema.safeParse({
      ...event.finding,
      id: deterministicUuid(
        input.sessionId,
        (event.finding as { id: string }).id,
      ),
      executionProvenance,
    });
    if (!finding.success) throw new Error("analysis_invalid_output");
    for (const evidence of finding.data.evidenceReferences) {
      const source = input.sources[evidence.source];
      if (
        source.availability !== "available" ||
        evidence.revision !== source.revision ||
        !source.evidence.some(
          ({ reference }) => reference === evidence.reference,
        )
      ) {
        throw new Error("analysis_invalid_output");
      }
    }
    const pinnedRelationships = new Set(
      Object.values(input.sources).flatMap((source) =>
        source.availability === "available"
          ? source.evidence.flatMap(({ relationships = [] }) =>
              relationships.map(
                ({ type, source, target }) => `${type}\0${source}\0${target}`,
              ),
            )
          : [],
      ),
    );
    if (
      finding.data.relationships.some(
        (relationship) =>
          relationship.provenance === "human_confirmed" &&
          !pinnedRelationships.has(
            `${relationship.type}\0${relationship.source}\0${relationship.target}`,
          ),
      )
    ) {
      throw new Error("analysis_invalid_output");
    }
    const pinnedSources = Object.values(input.sources);
    const availableSources = new Set(
      pinnedSources
        .filter((source) => source.availability === "available")
        .map(({ kind }) => kind),
    );
    const unavailableSources = new Map(
      pinnedSources.flatMap((source) =>
        source.availability === "unavailable"
          ? [[source.kind, source.reason] as const]
          : [],
      ),
    );
    const coverage = finding.data.evidenceCoverage;
    if (
      coverage.availableSources.length !== availableSources.size ||
      coverage.availableSources.some(
        (source) => !availableSources.has(source),
      ) ||
      coverage.unavailableSources.length !== unavailableSources.size ||
      coverage.unavailableSources.some(
        ({ source, reason }) => unavailableSources.get(source) !== reason,
      )
    ) {
      throw new Error("analysis_invalid_output");
    }
    return {
      sequence,
      payload: { type: "finding", finding: finding.data },
      finding: finding.data,
    };
  }
  throw new Error("analysis_invalid_output");
}

async function nextAnalysisSequence(
  tx: Transaction,
  analysisSessionId: string,
) {
  const [last] = await tx
    .select({ sequence: analysisSessionEvents.sequence })
    .from(analysisSessionEvents)
    .where(eq(analysisSessionEvents.analysisSessionId, analysisSessionId))
    .orderBy(desc(analysisSessionEvents.sequence))
    .limit(1);
  return (last?.sequence ?? 0) + 1;
}

async function cancelAnalysisSession(
  tx: Transaction,
  session: typeof analysisSessions.$inferSelect,
  attempt: typeof analysisSessionAttempts.$inferSelect,
  jobId: string,
) {
  const completedAt = new Date();
  await tx
    .update(analysisSessionAttempts)
    .set({ status: "cancelled", jobId, completedAt, updatedAt: completedAt })
    .where(eq(analysisSessionAttempts.id, attempt.id));
  await tx
    .update(analysisSessions)
    .set({ status: "cancelled", completedAt, updatedAt: completedAt })
    .where(eq(analysisSessions.id, session.id));
  const sequence = await nextAnalysisSequence(tx, session.id);
  const [inserted] = await tx
    .insert(analysisSessionEvents)
    .values({
      workspaceId: session.workspaceId,
      analysisSessionId: session.id,
      attemptId: attempt.id,
      sequence,
      type: "lifecycle",
      idempotencyKey: `${attempt.operationId}:cancelled`,
      payload: {
        type: "lifecycle",
        status: "cancelled",
        message: "Analysis cancelled",
      },
    })
    .onConflictDoNothing({
      target: [
        analysisSessionEvents.analysisSessionId,
        analysisSessionEvents.idempotencyKey,
      ],
    })
    .returning({ id: analysisSessionEvents.id });
  if (inserted)
    await recordAudit(tx, {
      workspaceId: session.workspaceId,
      actorId: session.cancellationRequestedByUserId,
      action: "analysis_session.cancelled",
      targetType: "analysis_session",
      targetId: session.id,
      requestId: jobId,
      outcome: "succeeded",
      metadata: {
        operationId: attempt.operationId,
        attemptNumber: attempt.attemptNumber,
      },
    });
}

async function loadAnalysisInput(
  tx: Transaction,
  session: typeof analysisSessions.$inferSelect,
): Promise<AgentSessionInput> {
  const sources = await tx
    .select()
    .from(analysisSessionSources)
    .where(
      and(
        eq(analysisSessionSources.workspaceId, session.workspaceId),
        eq(analysisSessionSources.analysisSessionId, session.id),
      ),
    )
    .orderBy(asc(analysisSessionSources.kind));
  const snapshots = new Map<"context" | "code", PinnedSourceSnapshot>();
  for (const source of sources) {
    if (source.availability === "unavailable") {
      snapshots.set(source.kind, {
        kind: source.kind,
        availability: "unavailable",
        revision: source.revision ?? "0".repeat(40),
        reason: source.unavailableReason!,
      });
      continue;
    }
    let evidence: SnapshotEvidence[];
    if (source.kind === "context") {
      const selectedCapabilities = sql.join(
        session.capabilities.map((capability) => sql`${capability}`),
        sql`, `,
      );
      const artifacts = await tx
        .select()
        .from(indexedContextArtifacts)
        .where(
          and(
            eq(indexedContextArtifacts.runId, source.contextIndexRunId!),
            sql`${indexedContextArtifacts.capabilities} <@ ARRAY[${selectedCapabilities}]::text[]`,
          ),
        )
        .orderBy(asc(indexedContextArtifacts.path))
        .limit(analysisEvidencePerSourceLimit);
      const relationships =
        artifacts.length === 0
          ? []
          : await tx
              .select()
              .from(indexedContextRelationships)
              .where(
                and(
                  eq(
                    indexedContextRelationships.runId,
                    source.contextIndexRunId!,
                  ),
                  inArray(
                    indexedContextRelationships.sourceArtifactId,
                    artifacts.map(({ id }) => id),
                  ),
                  or(
                    isNull(
                      indexedContextRelationships.resolvedTargetArtifactId,
                    ),
                    inArray(
                      indexedContextRelationships.resolvedTargetArtifactId,
                      tx
                        .select({ id: indexedContextArtifacts.id })
                        .from(indexedContextArtifacts)
                        .where(
                          and(
                            eq(
                              indexedContextArtifacts.runId,
                              source.contextIndexRunId!,
                            ),
                            sql`${indexedContextArtifacts.capabilities} <@ ARRAY[${selectedCapabilities}]::text[]`,
                          ),
                        ),
                    ),
                  ),
                ),
              )
              .orderBy(asc(indexedContextRelationships.key))
              .limit(1_000);
      evidence = artifacts.map((artifact) => ({
        reference: artifact.path,
        summary: artifact.title ?? artifact.markdown,
        relationships: relationships
          .filter(({ sourceArtifactId }) => sourceArtifactId === artifact.id)
          .map((relationship) => ({
            type: relationship.type,
            source: artifact.stableId ?? artifact.path,
            target: relationship.target,
            provenance: "human_confirmed" as const,
          })),
      }));
    } else {
      const symbols = await tx
        .select({
          path: indexedApplicationFiles.path,
          name: indexedApplicationSymbols.name,
          kind: indexedApplicationSymbols.kind,
          startLine: indexedApplicationSymbols.startLine,
          startColumn: indexedApplicationSymbols.startColumn,
          endLine: indexedApplicationSymbols.endLine,
          endColumn: indexedApplicationSymbols.endColumn,
        })
        .from(indexedApplicationSymbols)
        .innerJoin(
          indexedApplicationFiles,
          eq(indexedApplicationFiles.id, indexedApplicationSymbols.fileId),
        )
        .where(
          eq(indexedApplicationSymbols.runId, source.applicationIndexRunId!),
        )
        .orderBy(
          asc(indexedApplicationFiles.path),
          asc(indexedApplicationSymbols.startLine),
          asc(indexedApplicationSymbols.startColumn),
          asc(indexedApplicationSymbols.name),
        )
        .limit(analysisEvidencePerSourceLimit);
      if (symbols.length > 0) {
        evidence = symbols.map((symbol) => ({
          reference: `${symbol.path}:${symbol.startLine}:${symbol.startColumn}-${symbol.endLine}:${symbol.endColumn}`,
          summary: `${symbol.kind} ${symbol.name}`,
        }));
      } else {
        evidence = (
          await tx
            .select({
              path: indexedApplicationFiles.path,
              language: indexedApplicationFiles.language,
            })
            .from(indexedApplicationFiles)
            .where(
              eq(indexedApplicationFiles.runId, source.applicationIndexRunId!),
            )
            .orderBy(asc(indexedApplicationFiles.path))
            .limit(analysisEvidencePerSourceLimit)
        ).map((file) => ({
          reference: file.path,
          summary: file.language
            ? `${file.language} source file`
            : "Source file",
        }));
      }
    }
    snapshots.set(source.kind, {
      kind: source.kind,
      availability: "available",
      revision: source.revision!,
      evidence,
    });
  }
  if (!snapshots.has("context") || !snapshots.has("code"))
    throw new Error("analysis_sources_incomplete");
  return {
    sessionId: session.id,
    requestedByUserId: session.requestedByUserId,
    task: {
      id:
        session.origin.kind === "task"
          ? session.origin.taskId
          : session.origin.artifactId,
      instruction: session.instruction,
    },
    origin:
      session.origin.kind === "task"
        ? { kind: "task", reference: session.origin.taskId }
        : { kind: "artifact", reference: session.origin.artifactId },
    capabilities: session.capabilities,
    sources: {
      context: snapshots.get("context") as PinnedSourceSnapshot<"context">,
      code: snapshots.get("code") as PinnedSourceSnapshot<"code">,
    },
  };
}

async function analysisDesignPrompt(
  db: Database,
  workspaceId: string,
  input: AgentSessionInput,
) {
  const storyArtifactId =
    input.origin.kind === "artifact" ? input.origin.reference : undefined;
  const source = input.sources.context;
  const origin =
    storyArtifactId && source.availability === "available"
      ? source.evidence.find((item) =>
          item.relationships?.some((link) => link.source === storyArtifactId),
        )
      : undefined;
  const targets =
    origin?.relationships
      ?.filter(
        (link) =>
          link.source === storyArtifactId && link.type === "represented-by",
      )
      .map((link) => link.target) ?? [];
  const [pin] = targets.length
    ? await db
        .select({ connectionId: analysisSessionSources.connectionId })
        .from(analysisSessionSources)
        .where(
          and(
            eq(analysisSessionSources.analysisSessionId, input.sessionId),
            eq(analysisSessionSources.kind, "context"),
          ),
        )
    : [];
  const publishedObjects =
    pin?.connectionId && origin && storyArtifactId
      ? await reviewedDesignMappings(
          db,
          {
            workspaceId,
            connectionId: pin.connectionId,
            path: origin.reference,
            stableId: storyArtifactId,
          },
          targets,
        )
      : [];
  const design = await loadWorkspaceDesignContext(db, workspaceId, {
    storyArtifactId,
    publishedObjects,
  });
  return {
    snapshots: design.briefs.map(
      ({ fileId, snapshotId, revision, boards }) => ({
        fileId,
        snapshotId,
        revision,
        boardIds: boards.slice(0, 12).map((board) => board.id),
      }),
    ),
    summary: design.promptBlock,
  };
}

export async function processAnalysisSession(
  db: Database,
  input: AnalysisSessionJob,
  jobId: string,
  adapter: AnalysisSessionAdapter | null = input.agentProfileId
    ? null
    : createDeterministicFakeAnalysisAdapter(),
  continuation?: CommandJob,
  repositories?: {
    snapshotReader?: RepositorySnapshotReader;
    encryptionKey: string;
  },
) {
  const data = analysisSessionJobSchema.parse(input);
  const adapterOperationId = continuation?.operationId ?? data.operationId;
  const provenanceResult = analysisExecutionProvenanceSchema.safeParse(
    adapter?.executionProvenance,
  );
  async function failStaleContinuation(
    tx: Transaction,
    session: typeof analysisSessions.$inferSelect,
    attempt: typeof analysisSessionAttempts.$inferSelect,
    commandId: string,
  ) {
    const now = new Date();
    const failure = {
      status: "failed" as const,
      errorCode: "analysis_sources_stale",
      errorMessage: "Analysis sources changed",
      errorRetryable: false,
      completedAt: now,
      updatedAt: now,
    };
    await tx
      .update(analysisSessions)
      .set(failure)
      .where(eq(analysisSessions.id, session.id));
    await tx
      .update(analysisSessionAttempts)
      .set(failure)
      .where(eq(analysisSessionAttempts.id, attempt.id));
    await tx.insert(analysisSessionEvents).values({
      workspaceId: session.workspaceId,
      analysisSessionId: session.id,
      attemptId: attempt.id,
      sequence: await nextAnalysisSequence(tx, session.id),
      type: "failure",
      idempotencyKey: `${adapterOperationId}:stale`,
      payload: {
        type: "failure",
        code: failure.errorCode,
        message: failure.errorMessage,
        retryable: false,
      },
    });
    await recordAudit(tx, {
      workspaceId: session.workspaceId,
      actorId: session.requestedByUserId,
      action: "command.continuation_stale",
      targetType: "command",
      targetId: commandId,
      requestId: jobId,
      outcome: "denied",
      metadata: { operationId: adapterOperationId },
    });
  }

  async function checkAnalysisAccess(
    tx: Transaction,
    session: typeof analysisSessions.$inferSelect,
    attempt: typeof analysisSessionAttempts.$inferSelect,
  ) {
    const access = await loadWorkspaceAccess(
      tx,
      data.requestedByUserId,
      data.workspaceId,
      { forShare: true },
    );
    const decision =
      (data.action === "engineering.use" ||
        (data.action === "product.use" && access?.aiValidationEnabled)) &&
      session.capabilities.every((cap) => access?.capabilities.includes(cap))
        ? decideWorkspaceAction(
            access?.roles ?? null,
            access?.capabilities ?? [],
            data.action,
            access?.archived ?? false,
          )
        : ({ outcome: "deny", reason: "role_forbidden" } as const);
    if (decision.outcome === "allow") return true;
    const now = new Date();
    const sequence = await nextAnalysisSequence(tx, session.id);
    const failure = {
      status: "failed" as const,
      errorCode: "analysis_access_denied",
      errorMessage: "Analysis access denied",
      errorRetryable: false,
      completedAt: now,
      updatedAt: now,
    };
    await tx
      .update(analysisSessionAttempts)
      .set({ ...failure, jobId })
      .where(eq(analysisSessionAttempts.id, attempt.id));
    await tx
      .update(analysisSessions)
      .set(failure)
      .where(eq(analysisSessions.id, session.id));
    await tx.insert(analysisSessionEvents).values([
      {
        workspaceId: session.workspaceId,
        analysisSessionId: session.id,
        attemptId: attempt.id,
        sequence,
        type: "failure",
        idempotencyKey: `${attempt.operationId}:access`,
        payload: {
          type: "failure",
          code: failure.errorCode,
          message: failure.errorMessage,
          retryable: false,
        },
      },
      {
        workspaceId: session.workspaceId,
        analysisSessionId: session.id,
        attemptId: attempt.id,
        sequence: sequence + 1,
        type: "lifecycle",
        idempotencyKey: `${attempt.operationId}:failed`,
        payload: {
          type: "lifecycle",
          status: "failed",
          message: "Analysis failed",
        },
      },
    ]);
    await recordAudit(tx, {
      workspaceId: session.workspaceId,
      actorId: data.requestedByUserId,
      action: data.action,
      targetType: "analysis_session",
      targetId: session.id,
      requestId: jobId,
      outcome: "denied",
      metadata: {
        operationId: attempt.operationId,
        attemptNumber: attempt.attemptNumber,
        reason: decision.reason,
      },
    });
    return false;
  }
  const prepared = await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`analysis-session:${data.analysisSessionId}`}))`,
    );
    const [session] = await tx
      .select()
      .from(analysisSessions)
      .where(
        and(
          eq(analysisSessions.id, data.analysisSessionId),
          eq(analysisSessions.workspaceId, data.workspaceId),
        ),
      )
      .limit(1)
      .for("update");
    const [attempt] = session
      ? await tx
          .select()
          .from(analysisSessionAttempts)
          .where(
            and(
              eq(analysisSessionAttempts.id, data.attemptId),
              eq(analysisSessionAttempts.analysisSessionId, session.id),
              eq(analysisSessionAttempts.workspaceId, data.workspaceId),
            ),
          )
          .limit(1)
          .for("update")
      : [];
    const resumable =
      attempt?.status === "running" && session?.status === "running";
    const queued = attempt?.status === "queued" && session?.status === "queued";
    if (
      !session ||
      !attempt ||
      attempt.operationId !== data.operationId ||
      attempt.attemptNumber !== data.attemptNumber ||
      session.attemptCount !== data.attemptNumber ||
      (!queued && !resumable)
    )
      return null;
    const [command] = await tx
      .select()
      .from(commandRequests)
      .where(eq(commandRequests.attemptId, attempt.id))
      .limit(1);
    // Once phase one records a command, only its separate durable continuation
    // may resume the agent. An old analysis-session job cannot bypass it.
    if (command && !continuation) return null;
    if (continuation) {
      const [outbox] = await tx
        .select()
        .from(jobOutbox)
        .where(
          and(
            eq(jobOutbox.id, continuation.operationId),
            eq(jobOutbox.queue, "analysis-command-resume"),
          ),
        );
      if (
        !command ||
        command.id !== continuation.commandId ||
        ![
          "policy_denied",
          "review_denied",
          ...(command.privateRequest ? ["cancelled"] : []),
          "review_expired",
          "completed",
          "failed",
          "timed_out",
        ].includes(command.status) ||
        !outbox ||
        JSON.stringify(commandJobSchema.parse(outbox.payload)) !==
          JSON.stringify(continuation)
      )
        return null;
      if (session.staleAt) {
        await failStaleContinuation(tx, session, attempt, command.id);
        return null;
      }
    }
    const now = new Date();
    if (session.cancellationRequestedAt) {
      await cancelAnalysisSession(tx, session, attempt, jobId);
      return null;
    }
    if (!(await checkAnalysisAccess(tx, session, attempt))) return null;
    const agentInput = await loadAnalysisInput(tx, session);
    if (continuation && command) {
      const [execution] = await tx
        .select()
        .from(commandExecutions)
        .where(eq(commandExecutions.commandId, command.id));
      const [preparation] = execution
        ? await tx
            .select()
            .from(commandSourceTargets)
            .where(
              eq(
                commandSourceTargets.executionOperationId,
                execution.operationId,
              ),
            )
        : [];
      agentInput.commandOutcome = {
        ...(command.privateRequest && command.status === "review_denied"
          ? { privateRequestDeclined: true }
          : {}),
        status: commandTerminalStatusSchema.parse(command.status),
        result: execution?.result
          ? commandResultSchema.parse(execution.result)
          : null,
        ...(preparation?.reason
          ? { preparationReason: preparation.reason }
          : {}),
      };
    }
    const executionProvenance = resumable
      ? session.executionProvenance
      : provenanceResult.success
        ? provenanceResult.data
        : session.executionProvenance;
    await tx
      .update(analysisSessionAttempts)
      .set({
        status: "running",
        jobId,
        startedAt: attempt.startedAt ?? now,
        updatedAt: now,
      })
      .where(eq(analysisSessionAttempts.id, attempt.id));
    await tx
      .update(analysisSessions)
      .set({
        status: "running",
        executionProvenance,
        errorCode: null,
        errorMessage: null,
        errorRetryable: null,
        completedAt: null,
        startedAt: session.startedAt ?? now,
        updatedAt: now,
      })
      .where(eq(analysisSessions.id, session.id));
    if (queued)
      await tx.insert(analysisSessionEvents).values({
        workspaceId: session.workspaceId,
        analysisSessionId: session.id,
        attemptId: attempt.id,
        sequence: await nextAnalysisSequence(tx, session.id),
        type: "lifecycle",
        idempotencyKey: `${adapterOperationId}:running`,
        payload: {
          type: "lifecycle",
          status: "running",
          message: continuation
            ? "Analysis resumed from command outcome"
            : "Analysis started",
        },
      });
    return {
      agentInput,
      executionProvenance,
      invalidProvenance: queued && !provenanceResult.success,
    };
  });
  if (!prepared) return;
  // Proposal reviews already retained their complete design input at dispatch.
  if (
    !adapter?.persistReport &&
    prepared.agentInput.capabilities.includes("design")
  ) {
    const penpot = await analysisDesignPrompt(
      db,
      data.workspaceId,
      prepared.agentInput,
    ).catch(() => ({ snapshots: [], summary: "Design evidence unavailable." }));
    if (prepared.executionProvenance.agent === "pi-durable") {
      prepared.agentInput.connectorEvidence = {
        penpot: {
          ...penpot,
          summary: penpot.summary || "No pinned Penpot evidence is available.",
        },
      };
    } else if (penpot.summary) {
      prepared.agentInput.task.instruction += `\n\n${penpot.summary}`;
    }
  }
  async function loadAnalysisGuidance(contextPin?: {
    revision: string;
    connectionId: string;
  }) {
    const skillRows = await db
      .select()
      .from(workspaceAgentSkills)
      .where(
        and(
          visibleWorkspaceSkills(
            db,
            data.workspaceId,
            contextPin?.revision,
            contextPin?.connectionId,
          ),
          eq(workspaceAgentSkills.enabled, true),
        ),
      )
      .orderBy(asc(workspaceAgentSkills.name));
    const analysisSkills = skillRows.filter((row) =>
      row.useCases.includes("analysis"),
    );
    return analysisSkills;
  }
  const abortController = new AbortController();

  const withActiveAttempt = async <T>(
    callback: (
      tx: Transaction,
      session: typeof analysisSessions.$inferSelect,
      attempt: typeof analysisSessionAttempts.$inferSelect,
    ) => Promise<T>,
  ): Promise<T | undefined> =>
    db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`analysis-session:${data.analysisSessionId}`}))`,
      );
      const [session] = await tx
        .select()
        .from(analysisSessions)
        .where(
          and(
            eq(analysisSessions.id, data.analysisSessionId),
            eq(analysisSessions.workspaceId, data.workspaceId),
          ),
        )
        .limit(1)
        .for("update");
      const [attempt] = await tx
        .select()
        .from(analysisSessionAttempts)
        .where(
          and(
            eq(analysisSessionAttempts.id, data.attemptId),
            eq(
              analysisSessionAttempts.analysisSessionId,
              data.analysisSessionId,
            ),
            eq(analysisSessionAttempts.workspaceId, data.workspaceId),
          ),
        )
        .limit(1)
        .for("update");
      if (
        !session ||
        !attempt ||
        attempt.operationId !== data.operationId ||
        attempt.attemptNumber !== data.attemptNumber ||
        attempt.status !== "running" ||
        session.attemptCount !== data.attemptNumber ||
        session.status !== "running"
      )
        return undefined;
      if (continuation && session.staleAt && !session.cancellationRequestedAt) {
        await failStaleContinuation(
          tx,
          session,
          attempt,
          continuation.commandId,
        );
        return undefined;
      }
      if (
        !session.cancellationRequestedAt &&
        !(await checkAnalysisAccess(tx, session, attempt))
      ) {
        abortController.abort();
        return undefined;
      }
      return callback(tx, session, attempt);
    });

  const checkCancellation = () =>
    withActiveAttempt(async (tx, session, attempt) => {
      if (!session.cancellationRequestedAt) return "active" as const;
      abortController.abort();
      await cancelAnalysisSession(tx, session, attempt, jobId);
      return "cancelled" as const;
    });

  const persistEvent = (
    event: NormalizedAnalysisEvent,
    idempotencyKey: string,
  ) =>
    withActiveAttempt(async (tx, session, attempt) => {
      if (session.cancellationRequestedAt) {
        abortController.abort();
        await cancelAnalysisSession(tx, session, attempt, jobId);
        return "cancelled" as const;
      }
      const sequence = await nextAnalysisSequence(tx, session.id);
      const [inserted] = await tx
        .insert(analysisSessionEvents)
        .values({
          workspaceId: session.workspaceId,
          analysisSessionId: session.id,
          attemptId: attempt.id,
          sequence,
          type: event.payload.type,
          idempotencyKey,
          payload: event.payload,
        })
        .onConflictDoNothing({
          target: [
            analysisSessionEvents.analysisSessionId,
            analysisSessionEvents.idempotencyKey,
          ],
        })
        .returning({ id: analysisSessionEvents.id });
      if (inserted && event.finding) {
        const [lastFinding] = await tx
          .select({ ordinal: analysisSessionFindings.ordinal })
          .from(analysisSessionFindings)
          .where(eq(analysisSessionFindings.analysisSessionId, session.id))
          .orderBy(desc(analysisSessionFindings.ordinal))
          .limit(1);
        await tx
          .insert(analysisSessionFindings)
          .values({
            id: event.finding.id,
            workspaceId: session.workspaceId,
            analysisSessionId: session.id,
            ordinal: (lastFinding?.ordinal ?? 0) + 1,
            title: event.finding.title,
            summary: event.finding.summary,
            evidenceReferences: event.finding.evidenceReferences,
            evidenceCoverage: event.finding.evidenceCoverage,
            uncertainty: event.finding.uncertainty,
            relationships: event.finding.relationships,
            executionProvenance: event.finding.executionProvenance,
          })
          .onConflictDoNothing();
      }
      return "active" as const;
    });

  let failure: ReturnType<typeof sanitizedFailure> | undefined;
  let yielded = 0;
  const persistTerminalFailure = async (
    code:
      | "analysis_failed"
      | "analysis_invalid_output"
      | "agent_profile_unavailable",
  ) => {
    failure = { code, message: "Analysis failed", retryable: false };
    return persistEvent(
      { sequence: 1, payload: { type: "failure", ...failure } },
      `${adapterOperationId}:adapter:terminal`,
    );
  };

  if ((await checkCancellation()) !== "active") return;
  if (!adapter) {
    await persistTerminalFailure("agent_profile_unavailable");
  } else if (prepared.invalidProvenance) {
    await persistTerminalFailure("analysis_invalid_output");
  } else {
    let iterator: AsyncIterator<AgentSessionEvent> | undefined;
    const closeIterator = () => {
      try {
        const closing = iterator?.return?.();
        if (closing) void Promise.resolve(closing).catch(() => {});
      } catch {
        // The durable terminal state must not depend on adapter cleanup.
      }
    };
    let stream: unknown;
    try {
      if (!adapter.persistReport) {
        const guidance: WorktreeSkillContext[] = [];
        let contextPin: { revision: string; connectionId: string } | undefined;
        if (repositories?.snapshotReader) {
          const pins = await db
            .select({
              pin: analysisSessionSources,
              repo: repositoryConnections,
            })
            .from(analysisSessionSources)
            .innerJoin(
              repositoryConnections,
              and(
                eq(
                  repositoryConnections.workspaceId,
                  analysisSessionSources.workspaceId,
                ),
                eq(
                  repositoryConnections.id,
                  analysisSessionSources.connectionId,
                ),
                eq(
                  repositoryConnections.sourceGeneration,
                  analysisSessionSources.sourceGeneration,
                ),
                isNull(repositoryConnections.deletedAt),
              ),
            )
            .where(
              and(
                eq(analysisSessionSources.workspaceId, data.workspaceId),
                eq(
                  analysisSessionSources.analysisSessionId,
                  data.analysisSessionId,
                ),
                eq(analysisSessionSources.availability, "available"),
              ),
            )
            .orderBy(asc(analysisSessionSources.kind));
          for (const { pin, repo } of pins) {
            if (!repo.url || !pin.revision) continue;
            const snapshot = await repositories.snapshotReader({
              url: repo.url,
              revision: pin.revision,
              guidanceRepositoryId: repo.id,
              ...(repo.credentialEncrypted
                ? {
                    credential: decryptRepositoryCredential(
                      repo.credentialEncrypted,
                      repositories.encryptionKey,
                    ),
                  }
                : {}),
            });
            if (snapshot.revision !== pin.revision)
              throw new Error("revision_mismatch");
            if (pin.kind === "context") {
              contextPin = { revision: pin.revision, connectionId: repo.id };
              if (pin.revision === repo.currentRevision)
                await retireAdoptedSkills(db, data.workspaceId, snapshot.files);
            }
            guidance.push(
              repositoryGuidance(snapshot.files, pin.kind, "analysis"),
            );
          }
        }
        const instructions = formatRunGuidance(
          await loadAnalysisGuidance(contextPin),
          guidance,
        );
        if (instructions)
          prepared.agentInput.task.instruction += `\n\n${instructions}`;
      }
      stream = adapter.analyze(prepared.agentInput, abortController.signal);
    } catch {
      await persistTerminalFailure("analysis_failed");
    }
    if (!failure) {
      try {
        if (
          !stream ||
          typeof (stream as AsyncIterable<AgentSessionEvent>)[
            Symbol.asyncIterator
          ] !== "function"
        )
          throw new Error("analysis_invalid_output");
        iterator = (stream as AsyncIterable<AgentSessionEvent>)[
          Symbol.asyncIterator
        ]();
      } catch {
        await persistTerminalFailure("analysis_invalid_output");
      }
    }
    if (iterator) {
      let lastSequence = 0;
      while (true) {
        if ((await checkCancellation()) !== "active") {
          closeIterator();
          return;
        }
        const nextResult = Promise.resolve()
          .then(() => iterator!.next())
          .then(
            (next) => ({ type: "next" as const, next }),
            () => ({ type: "error" as const }),
          );
        let pollTimer: ReturnType<typeof setTimeout> | undefined;
        let finishPoll: (() => void) | undefined;
        let polling = true;
        const cancellationResult = (async () => {
          while (polling) {
            await new Promise<void>((resolve) => {
              finishPoll = resolve;
              pollTimer = setTimeout(
                resolve,
                analysisCancellationPollMilliseconds,
              );
            });
            if (!polling) return { type: "active" as const };
            if ((await checkCancellation()) !== "active")
              return { type: "cancelled" as const };
          }
          return { type: "active" as const };
        })();
        const result = await Promise.race([nextResult, cancellationResult]);
        polling = false;
        if (pollTimer) clearTimeout(pollTimer);
        finishPoll?.();
        if (result.type === "cancelled") {
          closeIterator();
          return;
        }
        if (result.type === "active") continue;
        if (result.type === "error") {
          await persistTerminalFailure("analysis_failed");
          break;
        }
        const next = result.next;
        if (next.done) break;
        let event: NormalizedAnalysisEvent;
        try {
          if (!next.value || typeof next.value !== "object")
            throw new Error("analysis_invalid_output");
          if (next.value.type === "command") {
            if (
              continuation ||
              !Number.isInteger(next.value.sequence) ||
              next.value.sequence <= lastSequence
            )
              throw new Error("analysis_invalid_output");
            const requested = commandSchema.parse(next.value.command);
            const sources = await db
              .select()
              .from(analysisSessionSources)
              .where(
                and(
                  eq(analysisSessionSources.workspaceId, data.workspaceId),
                  eq(
                    analysisSessionSources.analysisSessionId,
                    data.analysisSessionId,
                  ),
                ),
              );
            await recordCommandRequest(
              db,
              commandRequestSchema.parse({
                version: "command-request-v1",
                workspaceId: data.workspaceId,
                analysisSessionId: data.analysisSessionId,
                attemptId: data.attemptId,
                commandRequestId: deterministicUuid(
                  data.attemptId,
                  `command:${next.value.sequence}`,
                ),
                generation: 1,
                command: requested,
                sources: sources.map((source) => ({
                  kind: source.kind,
                  availability: source.availability,
                  connectionId: source.connectionId,
                  sourceGeneration: source.sourceGeneration,
                  snapshotId:
                    source.contextIndexRunId ?? source.applicationIndexRunId,
                  revision: source.revision,
                })),
                network: "none",
                secrets: [],
                limits: commandLimits,
                resultContractVersion: "command-result-v1",
              }),
              `${data.operationId}:adapter:${next.value.sequence}`,
            );
            closeIterator();
            return;
          }
          yielded += 1;
          event = normalizeAnalysisEvent(
            next.value,
            prepared.agentInput,
            prepared.executionProvenance,
          );
          if (event.sequence <= lastSequence)
            throw new Error("analysis_invalid_output");
          lastSequence = event.sequence;
        } catch {
          await persistTerminalFailure("analysis_invalid_output");
          closeIterator();
          break;
        }
        if (event.payload.type === "failure") failure = event.payload;
        if (
          (await persistEvent(
            event,
            `${adapterOperationId}:adapter:${event.sequence}`,
          )) !== "active"
        ) {
          closeIterator();
          return;
        }
      }
    }
  }
  if (yielded === 0 && !failure)
    await persistTerminalFailure("analysis_invalid_output");

  await withActiveAttempt(async (tx, session, attempt) => {
    if (session.cancellationRequestedAt) {
      abortController.abort();
      await cancelAnalysisSession(tx, session, attempt, jobId);
      return;
    }
    const completedAt = new Date();
    const sequence = await nextAnalysisSequence(tx, session.id);
    const [persistedFailureEvent] = await tx
      .select({ payload: analysisSessionEvents.payload })
      .from(analysisSessionEvents)
      .where(
        and(
          eq(analysisSessionEvents.attemptId, attempt.id),
          eq(analysisSessionEvents.type, "failure"),
        ),
      )
      .orderBy(desc(analysisSessionEvents.sequence))
      .limit(1);
    const persistedFailure =
      persistedFailureEvent?.payload.type === "failure"
        ? persistedFailureEvent.payload
        : failure;
    if (persistedFailure) {
      await tx
        .update(analysisSessionAttempts)
        .set({
          status: "failed",
          errorCode: persistedFailure.code,
          errorMessage: persistedFailure.message,
          errorRetryable: persistedFailure.retryable,
          completedAt,
          updatedAt: completedAt,
        })
        .where(eq(analysisSessionAttempts.id, attempt.id));
      await tx
        .update(analysisSessions)
        .set({
          status: "failed",
          errorCode: persistedFailure.code,
          errorMessage: persistedFailure.message,
          errorRetryable: persistedFailure.retryable,
          completedAt,
          updatedAt: completedAt,
        })
        .where(eq(analysisSessions.id, session.id));
      const [inserted] = await tx
        .insert(analysisSessionEvents)
        .values({
          workspaceId: session.workspaceId,
          analysisSessionId: session.id,
          attemptId: attempt.id,
          sequence,
          type: "lifecycle",
          idempotencyKey: `${attempt.operationId}:failed`,
          payload: {
            type: "lifecycle",
            status: "failed",
            message: "Analysis failed",
          },
        })
        .onConflictDoNothing({
          target: [
            analysisSessionEvents.analysisSessionId,
            analysisSessionEvents.idempotencyKey,
          ],
        })
        .returning({ id: analysisSessionEvents.id });
      if (inserted)
        await recordAudit(tx, {
          workspaceId: session.workspaceId,
          actorId: data.requestedByUserId,
          action: "analysis_session.failed",
          targetType: "analysis_session",
          targetId: session.id,
          requestId: jobId,
          outcome: "failed",
          metadata: {
            operationId: attempt.operationId,
            attemptNumber: attempt.attemptNumber,
            errorCode: persistedFailure.code,
            retryable: persistedFailure.retryable,
          },
        });
      return;
    }
    await adapter?.persistReport?.(tx);
    await tx
      .update(analysisSessionAttempts)
      .set({ status: "completed", completedAt, updatedAt: completedAt })
      .where(eq(analysisSessionAttempts.id, attempt.id));
    await tx
      .update(analysisSessions)
      .set({ status: "completed", completedAt, updatedAt: completedAt })
      .where(eq(analysisSessions.id, session.id));
    const [inserted] = await tx
      .insert(analysisSessionEvents)
      .values({
        workspaceId: session.workspaceId,
        analysisSessionId: session.id,
        attemptId: attempt.id,
        sequence,
        type: "lifecycle",
        idempotencyKey: `${attempt.operationId}:completed`,
        payload: {
          type: "lifecycle",
          status: "completed",
          message: "Analysis completed",
        },
      })
      .onConflictDoNothing({
        target: [
          analysisSessionEvents.analysisSessionId,
          analysisSessionEvents.idempotencyKey,
        ],
      })
      .returning({ id: analysisSessionEvents.id });
    if (inserted)
      await recordAudit(tx, {
        workspaceId: session.workspaceId,
        actorId: data.requestedByUserId,
        action: "analysis_session.completed",
        targetType: "analysis_session",
        targetId: session.id,
        requestId: jobId,
        outcome: "succeeded",
        metadata: {
          operationId: attempt.operationId,
          attemptNumber: attempt.attemptNumber,
        },
      });
  });
}

export type WorkspaceProvisioningOptions = {
  baseUrl: string;
  token: string;
  publicApiUrl: string;
  encryptionKey: string;
  providerFactory: GitForgeProviderFactory;
};

async function decideWorkspaceJob(tx: Transaction, data: WorkspaceJob) {
  if (data.systemOperation) {
    const [requestingUser] = await tx
      .select({ isAdministrator: users.isAdministrator })
      .from(users)
      .where(eq(users.id, data.requestedByUserId))
      .limit(1);
    return decideSystemAction(
      requestingUser?.isAdministrator ?? false,
      "system.operate",
    );
  }
  const access = await loadWorkspaceAccess(
    tx,
    data.requestedByUserId,
    data.workspaceId,
    { forUpdate: true, includeOrganization: true },
  );
  return decideWorkspaceAction(
    access?.roles ?? null,
    access?.capabilities ?? [],
    data.action,
    access?.archived,
    access?.organizationRole,
  );
}

export async function processWorkspaceCreated(
  db: ReturnType<typeof createDatabase>["db"],
  input: WorkspaceJob,
  jobId: string,
  provisioning?: WorkspaceProvisioningOptions,
) {
  const data = workspaceJobSchema.parse(input);
  const [eligible] = await db
    .select({ workspaceId: workspaceProvisioning.workspaceId })
    .from(workspaceProvisioning)
    .where(eq(workspaceProvisioning.workspaceId, data.workspaceId))
    .limit(1);
  if (eligible) {
    // A session lock spans remote effects without keeping a transaction open.
    const lock = await db.$client.connect();
    const key = `${data.workspaceId}:provisioning-effects`;
    let acquired = false;
    try {
      const { rows } = await lock.query<{ acquired: boolean }>(
        "select pg_try_advisory_lock(hashtextextended($1, 0)) as acquired",
        [key],
      );
      acquired = rows[0]?.acquired ?? false;
      if (!acquired) throw new Error("workspace_provisioning_busy");
      return await processWorkspaceProvisioning(
        drizzle(lock, { schema: databaseSchema }),
        data,
        jobId,
        provisioning,
      );
    } finally {
      try {
        if (acquired)
          await lock.query(
            "select pg_advisory_unlock(hashtextextended($1, 0))",
            [key],
          );
      } finally {
        lock.release(true);
      }
    }
  }
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${data.workspaceId}))`,
    );
    const decision = await decideWorkspaceJob(tx, data);
    const allowed = decision.outcome === "allow";
    const inserted = await tx
      .insert(sessionEvents)
      .values({
        workspaceId: data.workspaceId,
        type: allowed ? "workspace.ready" : "workspace.setup_denied",
        operationKey: `workspace-created:${data.operationId}`,
        payload: allowed
          ? { jobId, operationId: data.operationId }
          : { jobId, operationId: data.operationId, reason: decision.reason },
      })
      .onConflictDoNothing({ target: sessionEvents.operationKey })
      .returning({ id: sessionEvents.id });
    if (inserted.length === 0) return;
    await recordAudit(tx, {
      workspaceId: data.workspaceId,
      actorId: data.requestedByUserId,
      action: allowed ? "workspace.ready" : data.action,
      targetType: "workspace",
      targetId: data.workspaceId,
      requestId: jobId,
      outcome: allowed ? "succeeded" : "denied",
      metadata: allowed
        ? { operationId: data.operationId }
        : { operationId: data.operationId, reason: decision.reason },
    });
  });
}

async function processWorkspaceProvisioning(
  db: Database,
  data: WorkspaceJob,
  jobId: string,
  options?: WorkspaceProvisioningOptions,
) {
  const operationKey = `workspace-created:${data.operationId}`;
  const attempt = await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${data.workspaceId}))`,
    );
    const [completed] = await tx
      .select({ id: sessionEvents.id })
      .from(sessionEvents)
      .where(eq(sessionEvents.operationKey, operationKey))
      .limit(1);
    if (completed) return null;
    const [current] = await tx
      .select()
      .from(workspaceProvisioning)
      .where(eq(workspaceProvisioning.workspaceId, data.workspaceId))
      .limit(1)
      .for("update");
    if (!current || current.operationId !== data.operationId)
      throw new Error("Workspace provisioning operation changed");
    const decision = await decideWorkspaceJob(tx, data);
    if (decision.outcome !== "allow") {
      await tx
        .update(workspaceProvisioning)
        .set({
          status: "failed",
          step: "authorization_denied",
          errorCode: "workspace_setup_denied",
          retryAt: null,
          updatedAt: new Date(),
        })
        .where(eq(workspaceProvisioning.workspaceId, data.workspaceId));
      const [denied] = await tx
        .insert(sessionEvents)
        .values({
          workspaceId: data.workspaceId,
          type: "workspace.setup_denied",
          operationKey: `${operationKey}:denied:${jobId}`,
          payload: {
            jobId,
            operationId: data.operationId,
            reason: decision.reason,
            retryable: true,
          },
        })
        .onConflictDoNothing({ target: sessionEvents.operationKey })
        .returning({ id: sessionEvents.id });
      if (denied)
        await recordAudit(tx, {
          workspaceId: data.workspaceId,
          actorId: data.requestedByUserId,
          action: data.action,
          targetType: "workspace",
          targetId: data.workspaceId,
          requestId: jobId,
          outcome: "denied",
          metadata: { operationId: data.operationId, reason: decision.reason },
        });
      return null;
    }
    const nextAttempt = (current?.attempts ?? 0) + 1;
    await tx
      .insert(workspaceProvisioning)
      .values({
        workspaceId: data.workspaceId,
        operationId: data.operationId,
        requestedByUserId: data.requestedByUserId,
        attempts: nextAttempt,
      })
      .onConflictDoUpdate({
        target: workspaceProvisioning.workspaceId,
        set: {
          status: "provisioning",
          attempts: nextAttempt,
          errorCode: null,
          retryAt: null,
          updatedAt: new Date(),
        },
      });
    await tx
      .insert(sessionEvents)
      .values({
        workspaceId: data.workspaceId,
        type: "workspace.provisioning_started",
        operationKey: `${operationKey}:started`,
        payload: { operationId: data.operationId },
      })
      .onConflictDoNothing({ target: sessionEvents.operationKey });
    return nextAttempt;
  });
  if (attempt === null) return;

  try {
    if (!options) throw new GitForgeError("git_forge_unavailable");
    const provider = options.providerFactory(
      "forgejo",
      options.baseUrl,
      options.token,
    );
    const account = await provider.testConnection();
    const connection = await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${data.workspaceId}))`,
      );
      const [existing] = await tx
        .select()
        .from(gitForgeConnections)
        .where(
          and(
            eq(gitForgeConnections.workspaceId, data.workspaceId),
            eq(gitForgeConnections.managed, true),
          ),
        )
        .limit(1)
        .for("update");
      if (
        existing &&
        (!existing.managed ||
          existing.baseUrl !== options.baseUrl ||
          existing.accountId !== account.id)
      ) {
        throw new GitForgeError("git_forge_unavailable");
      }
      const values = {
        workspaceId: data.workspaceId,
        baseUrl: options.baseUrl,
        apiTokenEncrypted: encryptRepositoryCredential(
          { token: options.token },
          options.encryptionKey,
        ),
        webhookSecretEncrypted:
          existing?.webhookSecretEncrypted ??
          encryptRepositoryCredential(
            { token: randomBytes(32).toString("base64url") },
            options.encryptionKey,
          ),
        accountId: account.id,
        accountUsername: account.username,
        managed: true,
        status: "current" as const,
        errorCode: null,
        updatedAt: new Date(),
      };
      const [saved] = existing
        ? await tx
            .update(gitForgeConnections)
            .set(values)
            .where(eq(gitForgeConnections.id, existing.id))
            .returning()
        : await tx.insert(gitForgeConnections).values(values).returning();
      if (!saved) throw new Error("Managed Forgejo connection was not saved");
      return saved;
    });
    const webhookSecret = decryptRepositoryCredential(
      connection.webhookSecretEncrypted,
      options.encryptionKey,
    ).token;

    for (const kind of ["context", "primary_application"] as const) {
      const [existing] = await db
        .select()
        .from(repositoryConnections)
        .where(
          and(
            eq(repositoryConnections.workspaceId, data.workspaceId),
            eq(repositoryConnections.kind, kind),
            isNull(repositoryConnections.deletedAt),
          ),
        )
        .limit(1);
      if (existing?.managed && existing.currentRevision && existing.fullName) {
        await provider.ensureRepositoryWebhook({
          fullName: existing.fullName,
          callbackUrl: `${options.publicApiUrl.replace(/\/+$/, "")}/api/webhooks/git-forge/${connection.webhookId}`,
          secret: webhookSecret,
        });
        await db.transaction(async (tx) => {
          const [current] = await tx
            .select()
            .from(repositoryConnections)
            .where(eq(repositoryConnections.id, existing.id))
            .limit(1)
            .for("update");
          if (
            !current?.managed ||
            current.deletedAt ||
            current.sourceGeneration !== existing.sourceGeneration ||
            current.url !== existing.url ||
            current.ref !== existing.ref ||
            current.fullName !== existing.fullName ||
            current.externalRepositoryId !== existing.externalRepositoryId ||
            current.gitForgeConnectionId !== connection.id
          ) {
            throw new GitForgeError("git_forge_unavailable");
          }
          await tx
            .update(repositoryConnections)
            .set({
              credentialEncrypted: encryptRepositoryCredential(
                { username: connection.accountUsername, token: options.token },
                options.encryptionKey,
              ),
              updatedAt: new Date(),
            })
            .where(eq(repositoryConnections.id, current.id));
        });
        continue;
      }
      if (existing && !existing.managed)
        throw new GitForgeError("git_forge_unavailable");
      const [workspaceRow] = await db
        .select({ slug: workspaces.slug })
        .from(workspaces)
        .where(eq(workspaces.id, data.workspaceId))
        .limit(1);
      const safeSlug =
        (workspaceRow?.slug ?? data.workspaceId)
          .toLowerCase()
          .replace(/[^a-z0-9._-]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 70) || data.workspaceId.slice(0, 8);
      const suffix = kind === "context" ? "context" : "application";
      const marker = `werkli-workspace:${data.workspaceId}:${kind}`;
      let repository: GitForgeWorkspaceRepository;
      try {
        repository = await provider.ensureWorkspaceRepository({
          name: `${safeSlug}-${suffix}`,
          marker,
        });
      } catch (err) {
        if (err instanceof ForgejoRepositoryNameConflict) {
          repository = await provider.ensureWorkspaceRepository({
            name: `${safeSlug}-${data.workspaceId.slice(0, 8)}-${suffix}`,
            marker,
          });
        } else {
          throw err;
        }
      }
      await provider.ensureRepositoryWebhook({
        fullName: repository.fullName,
        callbackUrl: `${options.publicApiUrl.replace(/\/+$/, "")}/api/webhooks/git-forge/${connection.webhookId}`,
        secret: webhookSecret,
      });
      await saveProvisionedRepository(
        db,
        data,
        connection.id,
        repository,
        kind,
        options,
        jobId,
      );
    }

    await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${data.workspaceId}))`,
      );
      const [completed] = await tx
        .insert(sessionEvents)
        .values({
          workspaceId: data.workspaceId,
          type: "workspace.ready",
          operationKey,
          payload: { jobId, operationId: data.operationId },
        })
        .onConflictDoNothing({ target: sessionEvents.operationKey })
        .returning({ id: sessionEvents.id });
      await tx
        .update(workspaceProvisioning)
        .set({
          status: "ready",
          step: "ready",
          errorCode: null,
          retryAt: null,
          updatedAt: new Date(),
        })
        .where(eq(workspaceProvisioning.workspaceId, data.workspaceId));
      if (completed)
        await recordAudit(tx, {
          workspaceId: data.workspaceId,
          actorId: data.requestedByUserId,
          action: "workspace.ready",
          targetType: "workspace",
          targetId: data.workspaceId,
          requestId: jobId,
          outcome: "succeeded",
          metadata: { operationId: data.operationId },
        });
    });
  } catch (error) {
    const errorCode =
      error instanceof GitForgeError ? error.code : "git_forge_unavailable";
    const retryAt =
      error instanceof GitForgeError ? (error.retryAt ?? null) : null;
    const completed = await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${data.workspaceId}))`,
      );
      const [ready] = await tx
        .select({ id: sessionEvents.id })
        .from(sessionEvents)
        .where(eq(sessionEvents.operationKey, operationKey))
        .limit(1);
      if (ready) return true;
      await tx
        .update(workspaceProvisioning)
        .set({ status: "failed", errorCode, retryAt, updatedAt: new Date() })
        .where(eq(workspaceProvisioning.workspaceId, data.workspaceId));
      await tx
        .update(gitForgeConnections)
        .set({ status: "unavailable", errorCode, updatedAt: new Date() })
        .where(
          and(
            eq(gitForgeConnections.workspaceId, data.workspaceId),
            eq(gitForgeConnections.managed, true),
          ),
        );
      await tx
        .insert(sessionEvents)
        .values({
          workspaceId: data.workspaceId,
          type: "workspace.provisioning_failed",
          operationKey: `${operationKey}:failure:${attempt}`,
          payload: {
            operationId: data.operationId,
            attempt,
            errorCode,
            ...(retryAt ? { retryAt: retryAt.toISOString() } : {}),
          },
        })
        .onConflictDoNothing({ target: sessionEvents.operationKey });
      await recordAudit(tx, {
        workspaceId: data.workspaceId,
        actorId: data.requestedByUserId,
        action: "workspace.provisioning_failed",
        targetType: "workspace",
        targetId: data.workspaceId,
        requestId: jobId,
        outcome: "failed",
        metadata: { operationId: data.operationId, attempt, errorCode },
      });
      return false;
    });
    if (!completed && attempt <= workspaceProvisioningRetryLimit)
      throw new GitForgeError(errorCode, retryAt ?? undefined);
  }
}

async function saveProvisionedRepository(
  db: Database,
  data: WorkspaceJob,
  gitForgeConnectionId: string,
  repository: GitForgeWorkspaceRepository,
  kind: "context" | "primary_application",
  options: WorkspaceProvisioningOptions,
  jobId: string,
) {
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`${data.workspaceId}:repository:${kind}`}))`,
    );
    const [completed] = await tx
      .select({ id: sessionEvents.id })
      .from(sessionEvents)
      .where(
        eq(
          sessionEvents.operationKey,
          `workspace-created:${data.operationId}:${kind}`,
        ),
      )
      .limit(1);
    if (completed) return;
    const [existing] = await tx
      .select()
      .from(repositoryConnections)
      .where(
        and(
          eq(repositoryConnections.workspaceId, data.workspaceId),
          eq(repositoryConnections.kind, kind),
          kind === "primary_application"
            ? isNull(repositoryConnections.deletedAt)
            : undefined,
        ),
      )
      .limit(1)
      .for("update");
    if (existing && !existing.managed)
      throw new GitForgeError("git_forge_unavailable");
    const now = new Date();
    const values = {
      workspaceId: data.workspaceId,
      gitForgeConnectionId,
      externalRepositoryId: repository.id,
      fullName: repository.fullName,
      defaultBranch: repository.defaultBranch,
      kind,
      managed: true,
      url: repository.cloneUrl,
      ref: repository.defaultBranch,
      credentialEncrypted: encryptRepositoryCredential(
        {
          username: repository.fullName.split("/", 1)[0],
          token: options.token,
        },
        options.encryptionKey,
      ),
      pendingUrl: null,
      pendingRef: null,
      pendingCredentialEncrypted: null,
      status: "current" as const,
      currentRevision: repository.revision,
      sourceTimestamp: new Date(repository.sourceTimestamp),
      synchronizedAt: now,
      errorCode: null,
      deletedAt: null,
      updatedAt: now,
    };
    const [saved] = existing
      ? await tx
          .update(repositoryConnections)
          .set(values)
          .where(eq(repositoryConnections.id, existing.id))
          .returning()
      : await tx.insert(repositoryConnections).values(values).returning();
    if (!saved) throw new Error("Managed repository connection was not saved");
    await tx
      .insert(repositoryRevisions)
      .values({
        connectionId: saved.id,
        operationId: saved.id,
        revision: repository.revision,
        url: repository.cloneUrl,
        ref: repository.defaultBranch,
        sourceGeneration: saved.sourceGeneration,
        sourceTimestamp: new Date(repository.sourceTimestamp),
        synchronizedAt: now,
      })
      .onConflictDoNothing({ target: repositoryRevisions.operationId });
    await enqueueRepositoryReindex(tx, saved, repository.revision);
    const completedStep =
      kind === "context"
        ? "context_repository_ready"
        : "application_repository_ready";
    await tx
      .insert(sessionEvents)
      .values({
        workspaceId: data.workspaceId,
        type: `workspace.${completedStep}`,
        operationKey: `workspace-created:${data.operationId}:${kind}`,
        payload: {
          operationId: data.operationId,
          kind,
          revision: repository.revision,
        },
      })
      .onConflictDoNothing({ target: sessionEvents.operationKey });
    await tx
      .update(workspaceProvisioning)
      .set({ step: completedStep, updatedAt: now })
      .where(eq(workspaceProvisioning.workspaceId, data.workspaceId));
    await recordAudit(tx, {
      workspaceId: data.workspaceId,
      actorId: data.requestedByUserId,
      action: "repository.provisioned",
      targetType: "repository",
      targetId: saved.id,
      requestId: jobId,
      outcome: "succeeded",
      metadata: {
        operationId: data.operationId,
        kind,
        revision: repository.revision,
      },
    });
  });
}

function repositorySourceMatches(
  current: typeof repositoryConnections.$inferSelect,
  observed: typeof repositoryConnections.$inferSelect,
) {
  return (
    current.id === observed.id &&
    current.sourceGeneration === observed.sourceGeneration &&
    current.url === observed.url &&
    current.ref === observed.ref &&
    current.credentialEncrypted === observed.credentialEncrypted &&
    current.gitForgeConnectionId === observed.gitForgeConnectionId &&
    current.externalRepositoryId === observed.externalRepositoryId &&
    current.fullName === observed.fullName &&
    current.defaultBranch === observed.defaultBranch
  );
}

function repositoryObservationMatches(
  current: typeof repositoryConnections.$inferSelect,
  observed: typeof repositoryConnections.$inferSelect,
) {
  return (
    repositorySourceMatches(current, observed) &&
    current.generation === observed.generation &&
    current.currentRevision === observed.currentRevision &&
    current.status === observed.status &&
    current.synchronizedAt?.getTime() === observed.synchronizedAt?.getTime() &&
    current.updatedAt.getTime() === observed.updatedAt.getTime() &&
    current.pendingUrl === observed.pendingUrl &&
    current.pendingRef === observed.pendingRef &&
    current.pendingCredentialEncrypted ===
      observed.pendingCredentialEncrypted &&
    current.pendingSourceGeneration === observed.pendingSourceGeneration
  );
}

async function synchronizedSkillFiles(
  db: Pick<Database, "select">,
  repository: typeof repositoryConnections.$inferSelect,
  reader: RepositorySnapshotReader | undefined,
  source: Parameters<RepositorySnapshotReader>[0],
) {
  if (repository.kind !== "context") return [];
  if (!(await hasActiveLegacySkills(db, repository.workspaceId))) return [];
  if (!reader)
    throw new Error(
      "Repository guidance reader is required to synchronize workspace skills",
    );
  const snapshot = await reader({
    ...source,
    guidanceRepositoryId: repository.id,
  });
  if (snapshot.revision !== source.revision)
    throw new Error("revision_mismatch");
  return snapshot.files;
}

async function persistBranchRevision(
  tx: Transaction,
  repository: typeof repositoryConnections.$inferSelect,
  head: Awaited<ReturnType<RepositoryResolver>>,
  operationId: string,
  synchronizedAt: Date,
  guidanceFiles: Awaited<ReturnType<typeof synchronizedSkillFiles>>,
  nextBranchCheckAt?: Date,
  requester?: ContextReviewOpeningJob,
) {
  const { url, ref } = repository;
  if (!url || !ref) throw new Error("Repository connection has no source");
  const sourceTimestamp = new Date(head.sourceTimestamp);
  await retireAdoptedSkills(tx, repository.workspaceId, guidanceFiles);
  await tx
    .insert(repositoryRevisions)
    .values({
      connectionId: repository.id,
      operationId,
      revision: head.revision,
      url,
      ref,
      sourceGeneration: repository.sourceGeneration,
      sourceTimestamp,
      synchronizedAt,
    })
    .onConflictDoNothing({ target: repositoryRevisions.operationId });
  await tx
    .update(repositoryConnections)
    .set({
      ...(repository.pendingUrl
        ? {}
        : {
            status: "current" as const,
            refreshGeneration: null,
            errorCode: null,
          }),
      currentRevision: head.revision,
      sourceTimestamp,
      synchronizedAt,
      nextBranchCheckAt,
      updatedAt: synchronizedAt,
    })
    .where(eq(repositoryConnections.id, repository.id));
  await enqueueRepositoryReindex(
    tx,
    repository,
    head.revision,
    repository.kind !== "context" ||
      repository.currentRevision !== head.revision,
    requester?.requestedByUserId,
    requester?.action,
  );
  await tx
    .update(contextReviews)
    .set({
      state: "stale",
      errorCode: "target_changed",
      errorMessage:
        "The review target moved. Compare the latest source before updating the review.",
      updatedAt: synchronizedAt,
    })
    .where(
      and(
        eq(contextReviews.connectionId, repository.id),
        eq(contextReviews.targetBranch, ref.replace(/^refs\/heads\//, "")),
        ne(contextReviews.targetRevision, head.revision),
        inArray(contextReviews.state, ["open", "approved", "unavailable"]),
      ),
    );
}

const checkableContextBranch = and(
  eq(repositoryConnections.kind, "context"),
  isNull(repositoryConnections.deletedAt),
  ne(repositoryConnections.url, ""),
  ne(repositoryConnections.ref, ""),
  or(
    sql`${repositoryConnections.pendingUrl} is not null`,
    inArray(repositoryConnections.status, ["current", "unavailable"]),
    and(
      eq(repositoryConnections.status, "stale"),
      sql`${repositoryConnections.errorCode} is not null`,
    ),
  ),
  sql`${repositoryConnections.currentRevision} is not null`,
  isNull(workspaces.archivedAt),
  workspaceAvailable(workspaces.id),
);

async function checkContextBranch(
  db: Database,
  connectionId: string,
  resolver: RepositoryResolver,
  encryptionKey: string,
  reader?: RepositorySnapshotReader,
  dueBefore?: Date,
) {
  const source = (executor: Pick<Database, "select">) =>
    executor
      .select({ repository: repositoryConnections })
      .from(repositoryConnections)
      .innerJoin(
        workspaces,
        eq(workspaces.id, repositoryConnections.workspaceId),
      )
      .where(
        and(checkableContextBranch, eq(repositoryConnections.id, connectionId)),
      );
  const [selected] = await source(db);
  if (!selected) return null;
  const observed = selected.repository;
  const { url, ref } = observed;
  if (!url || !ref) return null;
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`context-branch-check:${connectionId}`}))`,
    );
    const [locked] = await source(tx);
    if (!locked) return null;
    const unchanged = (row: typeof observed) =>
      repositoryObservationMatches(row, observed) &&
      row.nextBranchCheckAt.getTime() === observed.nextBranchCheckAt.getTime();
    const supersedingHead = (
      row: typeof observed,
      resolvedRevision?: string,
    ) =>
      repositorySourceMatches(row, observed) &&
      (row.currentRevision === resolvedRevision ||
        ((row.status === "current" || row.pendingUrl) &&
          row.synchronizedAt &&
          row.synchronizedAt.getTime() >
            (observed.synchronizedAt?.getTime() ?? -Infinity)))
        ? row.currentRevision
        : null;
    if (!unchanged(locked.repository))
      return supersedingHead(locked.repository);
    if (dueBefore && locked.repository.nextBranchCheckAt > dueBefore)
      return null;

    let head: Awaited<ReturnType<RepositoryResolver>> | null = null;
    let guidanceFiles: Awaited<ReturnType<typeof synchronizedSkillFiles>> = [];
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      if (
        !(await verifyRepositoryAccess(tx, undefined, observed.workspaceId, {
          encryptionKey,
        }))
      ) {
        await tx
          .update(repositoryConnections)
          .set({ nextBranchCheckAt: new Date(Date.now() + 15 * 60_000) })
          .where(eq(repositoryConnections.id, observed.id));
        return null;
      }
      const credential = observed.credentialEncrypted
        ? decryptRepositoryCredential(
            observed.credentialEncrypted,
            encryptionKey,
          )
        : undefined;
      const deadline = new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error("repository_timeout")),
          15_000,
        );
      });
      head = runnerResolveResponseSchema.parse(
        await Promise.race([
          resolver(omitUndefined({ url, ref, credential })),
          deadline,
        ]),
      );
      if (head.revision !== observed.currentRevision)
        guidanceFiles = await Promise.race([
          synchronizedSkillFiles(
            tx,
            observed,
            reader,
            omitUndefined({ url, revision: head.revision, credential }),
          ),
          deadline,
        ]);
    } catch {
      head = null;
    } finally {
      clearTimeout(timeout);
    }

    const [row] = await source(tx).for("update");
    if (!row) return null;
    if (
      head &&
      !(await verifyRepositoryAccess(tx, undefined, observed.workspaceId, {
        encryptionKey,
      }))
    )
      head = null;
    const current = row.repository;
    if (!unchanged(current)) return supersedingHead(current, head?.revision);
    const now = new Date();
    const nextBranchCheckAt = new Date(
      now.getTime() + (head ? 15 : 60) * 60_000,
    );
    if (!head) {
      await tx
        .update(repositoryConnections)
        .set({
          nextBranchCheckAt,
          ...(current.pendingUrl || current.status === "unavailable"
            ? {}
            : {
                status: "unavailable" as const,
                errorCode: "repository_unavailable",
                updatedAt: now,
              }),
        })
        .where(eq(repositoryConnections.id, current.id));
      return null;
    }
    if (head.revision === current.currentRevision) {
      await tx
        .update(repositoryConnections)
        .set({
          synchronizedAt: now,
          nextBranchCheckAt,
          ...(!current.pendingUrl && current.status !== "current"
            ? {
                status: "current" as const,
                errorCode: null,
                updatedAt: now,
              }
            : {}),
        })
        .where(eq(repositoryConnections.id, current.id));
    } else {
      const operationId = crypto.randomUUID();
      await persistBranchRevision(
        tx,
        current,
        head,
        operationId,
        now,
        guidanceFiles,
        nextBranchCheckAt,
      );
      await tx.insert(sessionEvents).values({
        workspaceId: current.workspaceId,
        type: "repository.synchronized",
        payload: {
          connectionId: current.id,
          kind: current.kind,
          operationId,
          revision: head.revision,
        },
      });
      await recordAudit(tx, {
        workspaceId: current.workspaceId,
        actorId: null,
        action: "repository.synchronized",
        targetType: "repository",
        targetId: current.id,
        requestId: operationId,
        outcome: "succeeded",
        metadata: {
          revision: head.revision,
          previousRevision: current.currentRevision,
        },
      });
    }
    return head.revision;
  });
}

export async function checkDueContextBranches(
  db: Database,
  resolver: RepositoryResolver,
  encryptionKey: string,
  reader?: RepositorySnapshotReader,
) {
  const cutoff = new Date();
  for (;;) {
    const rows = await db
      .select({ id: repositoryConnections.id })
      .from(repositoryConnections)
      .innerJoin(
        workspaces,
        eq(workspaces.id, repositoryConnections.workspaceId),
      )
      .where(
        and(
          checkableContextBranch,
          sql`${repositoryConnections.nextBranchCheckAt} <= ${cutoff.toISOString()}`,
        ),
      )
      .orderBy(
        asc(repositoryConnections.nextBranchCheckAt),
        asc(repositoryConnections.id),
      )
      .limit(128);
    if (!rows.length) return;
    const due = rows.values();
    await Promise.all(
      Array.from({ length: Math.min(6, rows.length) }, async () => {
        for (const { id } of due)
          await checkContextBranch(
            db,
            id,
            resolver,
            encryptionKey,
            reader,
            cutoff,
          );
      }),
    );
  }
}

function draftAfterBranchCheck(
  head: string | null,
  baseRevision: string,
  failureCode: string | null,
) {
  if (head && head !== baseRevision) {
    return {
      status: "stale" as const,
      conflictRevision: head,
      publicationError: null,
    };
  }
  const displayCode = publicationFailureCodeSchema.safeParse(failureCode);
  return {
    status: "draft" as const,
    conflictRevision: null,
    publicationError: head
      ? displayCode.success
        ? displayCode.data
        : "publication_rejected"
      : "branch_unavailable",
  };
}

export async function retryDraftBranchCheck(
  db: Database,
  input: unknown,
  resolver: RepositoryResolver,
  encryptionKey: string,
  reader?: RepositorySnapshotReader,
) {
  const job = retryDraftBranchCheckJobSchema.parse(input);
  const pending = and(
    eq(contextDrafts.id, job.draftId),
    eq(contextDrafts.status, "draft"),
    eq(contextDrafts.publicationOperationId, job.publicationOperationId),
    eq(contextDrafts.branchCheckRequestId, job.requestId),
    sql`${contextDrafts.branchCheckExpiresAt} > now()`,
    eq(contextDrafts.publicationError, "checking_branch"),
  );
  const [draft] = await db.select().from(contextDrafts).where(pending);
  if (!draft) return;
  const head = await checkContextBranch(
    db,
    draft.connectionId,
    resolver,
    encryptionKey,
    reader,
  );
  await db
    .update(contextDrafts)
    .set({
      ...draftAfterBranchCheck(
        head,
        draft.baseRevision,
        draft.publicationFailureCode,
      ),
      branchCheckRequestId: null,
      branchCheckExpiresAt: null,
      updatedAt: new Date(),
    })
    .where(pending);
}

function repositorySynchronizationGeneration(
  data: RepositorySynchronizationJob,
) {
  return and(
    eq(repositoryConnections.id, data.connectionId),
    eq(repositoryConnections.workspaceId, data.workspaceId),
    eq(repositoryConnections.generation, data.generation),
    isNull(repositoryConnections.deletedAt),
  );
}

function repositorySynchronizationKeys(data: RepositorySynchronizationJob) {
  return {
    operationKey: `repository-synchronize:${data.operationId}`,
    connectionLock: `repository:${data.connectionId}`,
  };
}

async function recordRepositorySynchronizationFailure(
  tx: Transaction,
  data: RepositorySynchronizationJob,
  jobId: string,
  kind: (typeof repositoryConnections.$inferSelect)["kind"],
  operationKey: string,
  actorId: string | null = data.requestedByUserId,
) {
  const metadata = {
    operationId: data.operationId,
    kind,
    errorCode: "repository_unavailable",
  };
  await tx.insert(sessionEvents).values({
    workspaceId: data.workspaceId,
    type: "repository.unavailable",
    operationKey,
    payload: { connectionId: data.connectionId, ...metadata },
  });
  await recordAudit(tx, {
    workspaceId: data.workspaceId,
    actorId,
    action: "repository.synchronization_failed",
    targetType: "repository",
    targetId: data.connectionId,
    requestId: jobId,
    outcome: "failed",
    metadata,
  });
}

async function processExhaustedRepositorySynchronization(
  db: Database,
  input: RepositorySynchronizationJob,
  jobId: string,
) {
  const data = repositorySynchronizationJobSchema.parse(input);
  const { operationKey, connectionLock } = repositorySynchronizationKeys(data);
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${connectionLock}))`,
    );
    const [requester] = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, data.requestedByUserId))
      .for("key share");
    const [repository] = await tx
      .update(repositoryConnections)
      .set({
        refreshGeneration: null,
        status: "unavailable",
        errorCode: "repository_unavailable",
        generation: sql`${repositoryConnections.generation} + 1`,
        updatedAt: new Date(),
      })
      .where(
        and(
          repositorySynchronizationGeneration(data),
          ne(repositoryConnections.status, "current"),
          notExists(
            tx
              .select({ id: sessionEvents.id })
              .from(sessionEvents)
              .where(eq(sessionEvents.operationKey, operationKey)),
          ),
        ),
      )
      .returning({ kind: repositoryConnections.kind });
    if (repository)
      await recordRepositorySynchronizationFailure(
        tx,
        data,
        jobId,
        repository.kind,
        operationKey,
        requester?.id ?? null,
      );
  });
}

export async function processRepositorySynchronization(
  db: Database,
  input: RepositorySynchronizationJob,
  jobId: string,
  resolver: RepositoryResolver,
  encryptionKey: string,
  snapshotReader?: RepositorySnapshotReader,
) {
  const data = repositorySynchronizationJobSchema.parse(input);
  const { operationKey, connectionLock } = repositorySynchronizationKeys(data);
  const clearDeniedRefresh = (tx: Transaction) =>
    tx
      .update(repositoryConnections)
      .set({ refreshGeneration: null, status: "current" })
      .where(
        and(
          repositorySynchronizationGeneration(data),
          eq(repositoryConnections.status, "stale"),
          eq(repositoryConnections.refreshGeneration, data.generation),
        ),
      );
  const prepared = await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${connectionLock}))`,
    );
    const [completed] = await tx
      .select({ id: sessionEvents.id })
      .from(sessionEvents)
      .where(eq(sessionEvents.operationKey, operationKey))
      .limit(1);
    if (completed) return null;
    const access = await loadWorkspaceMembership(
      tx,
      data.requestedByUserId,
      data.workspaceId,
      { forUpdate: true },
    );
    const decision = decideWorkspaceAction(
      access?.roles ?? null,
      access?.capabilities ?? [],
      data.action,
      access?.archived,
    );
    const [current] = await tx
      .select()
      .from(repositoryConnections)
      .where(
        and(
          eq(repositoryConnections.id, data.connectionId),
          eq(repositoryConnections.workspaceId, data.workspaceId),
          isNull(repositoryConnections.deletedAt),
        ),
      )
      .limit(1)
      .for("update");
    if (
      decision.outcome === "allow" &&
      current?.generation === data.generation &&
      (await verifyRepositoryAccess(
        tx,
        data.requestedByUserId,
        data.workspaceId,
        omitUndefined({
          encryptionKey,
          readUrl: current.pendingUrl ?? current.url ?? undefined,
        }),
      ))
    ) {
      const providerId = current.pendingUrl
        ? current.pendingGitForgeConnectionId
        : current.gitForgeConnectionId;
      const [provider] = providerId
        ? await tx
            .select()
            .from(gitForgeConnections)
            .where(eq(gitForgeConnections.id, providerId))
            .limit(1)
        : [];
      return { connection: current, provider, providerId };
    }
    const reason =
      decision.outcome === "deny"
        ? decision.reason
        : current?.generation !== data.generation
          ? "superseded"
          : "repository_unavailable";
    await clearDeniedRefresh(tx);
    await tx
      .insert(sessionEvents)
      .values({
        workspaceId: data.workspaceId,
        type: "repository.synchronization_denied",
        operationKey,
        payload: {
          connectionId: data.connectionId,
          operationId: data.operationId,
          reason,
        },
      })
      .onConflictDoNothing({ target: sessionEvents.operationKey });
    await recordAudit(tx, {
      workspaceId: data.workspaceId,
      actorId: data.requestedByUserId,
      action: data.action,
      targetType: "repository",
      targetId: data.connectionId,
      requestId: jobId,
      outcome: "denied",
      metadata: { operationId: data.operationId, reason },
    });
    return null;
  });
  if (!prepared) return;
  const { connection, provider, providerId } = prepared;
  let resolved: Awaited<ReturnType<RepositoryResolver>> | null = null;
  const candidate =
    connection.pendingUrl && connection.pendingRef
      ? {
          url: connection.pendingUrl,
          ref: connection.pendingRef,
          credentialEncrypted: connection.pendingCredentialEncrypted,
        }
      : connection.url && connection.ref
        ? {
            url: connection.url,
            ref: connection.ref,
            credentialEncrypted: connection.credentialEncrypted,
          }
        : null;
  try {
    if (!candidate) throw new Error("Repository connection has no source");
    resolved = await resolver(
      omitUndefined({
        url: candidate.url,
        ref: candidate.ref,
        credential: candidate.credentialEncrypted
          ? decryptRepositoryCredential(
              candidate.credentialEncrypted,
              encryptionKey,
            )
          : undefined,
      }),
    );
  } catch {
    resolved = null;
  }

  const guidanceFiles =
    resolved && candidate
      ? await synchronizedSkillFiles(
          db,
          connection,
          snapshotReader,
          omitUndefined({
            url: candidate.url,
            revision: resolved.revision,
            credential: candidate.credentialEncrypted
              ? decryptRepositoryCredential(
                  candidate.credentialEncrypted,
                  encryptionKey,
                )
              : undefined,
          }),
        )
      : [];

  await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${connectionLock}))`,
    );
    const [completed] = await tx
      .select({ id: sessionEvents.id })
      .from(sessionEvents)
      .where(eq(sessionEvents.operationKey, operationKey))
      .limit(1);
    if (completed) return;
    const access = await loadWorkspaceMembership(
      tx,
      data.requestedByUserId,
      data.workspaceId,
      { forUpdate: true },
    );
    const decision = decideWorkspaceAction(
      access?.roles ?? null,
      access?.capabilities ?? [],
      data.action,
      access?.archived,
    );
    const [currentProvider] = providerId
      ? await tx
          .select()
          .from(gitForgeConnections)
          .where(eq(gitForgeConnections.id, providerId))
          .limit(1)
          .for("update")
      : [];
    const [current] = await tx
      .select()
      .from(repositoryConnections)
      .where(
        and(
          eq(repositoryConnections.id, data.connectionId),
          eq(repositoryConnections.workspaceId, data.workspaceId),
          isNull(repositoryConnections.deletedAt),
        ),
      )
      .limit(1)
      .for("update");
    if (
      decision.outcome !== "allow" ||
      current?.generation !== data.generation ||
      !(await verifyRepositoryAccess(
        tx,
        data.requestedByUserId,
        data.workspaceId,
        omitUndefined({ encryptionKey, readUrl: candidate?.url }),
      ))
    ) {
      const reason =
        decision.outcome === "deny"
          ? decision.reason
          : current?.generation !== data.generation
            ? "superseded"
            : "repository_unavailable";
      await clearDeniedRefresh(tx);
      await tx.insert(sessionEvents).values({
        workspaceId: data.workspaceId,
        type: "repository.synchronization_denied",
        operationKey,
        payload: {
          connectionId: data.connectionId,
          operationId: data.operationId,
          reason,
        },
      });
      await recordAudit(tx, {
        workspaceId: data.workspaceId,
        actorId: data.requestedByUserId,
        action: data.action,
        targetType: "repository",
        targetId: data.connectionId,
        requestId: jobId,
        outcome: "denied",
        metadata: { operationId: data.operationId, reason },
      });
      return;
    }
    if (
      candidate &&
      (current.pendingUrl
        ? current.pendingCredentialEncrypted
        : current.credentialEncrypted) !== candidate.credentialEncrypted
    )
      throw new Error("repository_credentials_changed");
    if (
      !repositoryObservationMatches(current, connection) ||
      currentProvider?.generation !== provider?.generation
    )
      throw new Error("repository_source_changed");
    const synchronizedAt = new Date();
    if (resolved) {
      if (
        current.kind === "context" &&
        current.pendingUrl &&
        current.url &&
        (await hasActiveLegacySkills(tx, data.workspaceId))
      ) {
        const outgoing = await readOutgoingContextGuidance(
          current,
          resolver,
          snapshotReader,
          encryptionKey,
        );
        await retireAdoptedSkills(tx, data.workspaceId, outgoing);
      }
      await retireAdoptedSkills(tx, data.workspaceId, guidanceFiles);
      const synchronizedUrl = current.pendingUrl ?? current.url;
      const synchronizedRef = current.pendingRef ?? current.ref;
      if (!synchronizedUrl || !synchronizedRef)
        throw new Error("Repository connection has no source");
      const sourceTimestamp = new Date(resolved.sourceTimestamp);
      const sourceGeneration =
        current.pendingSourceGeneration ?? current.sourceGeneration;
      await tx
        .insert(repositoryRevisions)
        .values({
          connectionId: current.id,
          operationId: data.operationId,
          revision: resolved.revision,
          url: synchronizedUrl,
          ref: synchronizedRef,
          sourceGeneration,
          sourceTimestamp,
          synchronizedAt,
        })
        .onConflictDoNothing({ target: repositoryRevisions.operationId });
      await tx
        .update(repositoryConnections)
        .set({
          managed: current.pendingUrl ? false : current.managed,
          url: synchronizedUrl,
          ref: synchronizedRef,
          credentialEncrypted: current.pendingUrl
            ? current.pendingCredentialEncrypted
            : current.credentialEncrypted,
          gitForgeConnectionId: current.pendingUrl
            ? current.pendingGitForgeConnectionId
            : current.gitForgeConnectionId,
          externalRepositoryId: current.pendingUrl
            ? current.pendingExternalRepositoryId
            : current.externalRepositoryId,
          fullName: current.pendingUrl
            ? current.pendingFullName
            : current.fullName,
          defaultBranch: current.pendingUrl
            ? current.pendingDefaultBranch
            : current.defaultBranch,
          sourceGeneration,
          pendingUrl: null,
          pendingRef: null,
          pendingCredentialEncrypted: null,
          pendingGitForgeConnectionId: null,
          pendingExternalRepositoryId: null,
          pendingFullName: null,
          pendingDefaultBranch: null,
          pendingSourceGeneration: null,
          refreshGeneration: null,
          status: "current",
          currentRevision: resolved.revision,
          sourceTimestamp,
          synchronizedAt,
          errorCode: null,
          updatedAt: synchronizedAt,
        })
        .where(eq(repositoryConnections.id, current.id));
      await enqueueRepositoryReindex(
        tx,
        current,
        resolved.revision,
        true,
        data.requestedByUserId,
      );
      await tx.insert(sessionEvents).values({
        workspaceId: data.workspaceId,
        type: "repository.synchronized",
        operationKey,
        payload: {
          connectionId: current.id,
          kind: current.kind,
          operationId: data.operationId,
          revision: resolved.revision,
          sourceTimestamp: resolved.sourceTimestamp,
        },
      });
      await recordAudit(tx, {
        workspaceId: data.workspaceId,
        actorId: data.requestedByUserId,
        action: current.synchronizedAt
          ? "repository.synchronized"
          : "repository.registered",
        targetType: "repository",
        targetId: current.id,
        requestId: jobId,
        outcome: "succeeded",
        metadata: {
          operationId: data.operationId,
          kind: current.kind,
          revision: resolved.revision,
        },
      });
    } else {
      const rejectedUpdate = Boolean(current.pendingUrl && current.url);
      await tx
        .update(repositoryConnections)
        .set({
          pendingUrl: rejectedUpdate ? null : current.pendingUrl,
          pendingRef: rejectedUpdate ? null : current.pendingRef,
          pendingCredentialEncrypted: rejectedUpdate
            ? null
            : current.pendingCredentialEncrypted,
          pendingGitForgeConnectionId: rejectedUpdate
            ? null
            : current.pendingGitForgeConnectionId,
          pendingExternalRepositoryId: rejectedUpdate
            ? null
            : current.pendingExternalRepositoryId,
          pendingFullName: rejectedUpdate ? null : current.pendingFullName,
          pendingDefaultBranch: rejectedUpdate
            ? null
            : current.pendingDefaultBranch,
          pendingSourceGeneration: rejectedUpdate
            ? null
            : current.pendingSourceGeneration,
          refreshGeneration: null,
          status:
            rejectedUpdate && current.status !== "unavailable"
              ? "current"
              : "unavailable",
          errorCode: "repository_unavailable",
          updatedAt: synchronizedAt,
        })
        .where(eq(repositoryConnections.id, current.id));
      await recordRepositorySynchronizationFailure(
        tx,
        data,
        jobId,
        current.kind,
        operationKey,
      );
    }
  });
}

function mergeSourceIsCurrent(
  repository: typeof repositoryConnections.$inferSelect,
  review: typeof contextReviews.$inferSelect,
  mergeRevision: string | null,
) {
  return (
    mergeRevision !== null &&
    !repository.deletedAt &&
    repository.status === "current" &&
    repository.currentRevision === mergeRevision &&
    repository.ref?.replace(/^refs\/heads\//, "") === review.targetBranch &&
    repository.gitForgeConnectionId === review.gitForgeConnectionId
  );
}

async function isWorkspaceArchived(
  executor: Pick<Database, "select">,
  workspaceId: string,
) {
  const [workspace] = await executor
    .select({ archivedAt: workspaces.archivedAt })
    .from(workspaces)
    .where(
      and(eq(workspaces.id, workspaceId), workspaceAvailable(workspaces.id)),
    )
    .limit(1);
  return !workspace || Boolean(workspace.archivedAt);
}

async function lockWebhookDelivery(tx: Transaction, data: GitForgeWebhookJob) {
  const deliveryLock = `git-forge-webhook:${data.connectionId}:${data.deliveryId}`;
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${deliveryLock}))`,
  );
}

async function beginWebhookDelivery(
  tx: Transaction,
  data: GitForgeWebhookJob,
  jobId: string,
) {
  await lockWebhookDelivery(tx, data);
  const [delivery] = await tx
    .select()
    .from(gitForgeWebhookDeliveries)
    .where(
      and(
        eq(gitForgeWebhookDeliveries.connectionId, data.connectionId),
        eq(gitForgeWebhookDeliveries.deliveryId, data.deliveryId),
      ),
    )
    .limit(1);
  if (!delivery || delivery.status !== "pending") return null;
  const [connection] = await tx
    .select()
    .from(gitForgeConnections)
    .where(eq(gitForgeConnections.id, delivery.connectionId))
    .limit(1);
  if (!connection) return null;
  const attempt = delivery.attempts + 1;
  await tx
    .update(gitForgeWebhookDeliveries)
    .set({ attempts: attempt, updatedAt: new Date() })
    .where(eq(gitForgeWebhookDeliveries.id, delivery.id));

  const finish = async (
    status: "ignored" | "failed",
    reason: string,
    errorCode: GitForgeErrorCode | null = null,
  ) => {
    const now = new Date();
    const action =
      status === "ignored"
        ? "git_forge.webhook_ignored"
        : "git_forge.webhook_failed";
    const metadata = {
      connectionId: connection.id,
      deliveryId: delivery.deliveryId,
      attempt,
      reason,
      ...(errorCode ? { errorCode } : {}),
    };
    await tx
      .update(gitForgeWebhookDeliveries)
      .set({ status, errorCode, processedAt: now, updatedAt: now })
      .where(eq(gitForgeWebhookDeliveries.id, delivery.id));
    await tx
      .insert(sessionEvents)
      .values({
        workspaceId: connection.workspaceId,
        type: action,
        operationKey: `git-forge-webhook:${delivery.id}:result`,
        payload: metadata,
      })
      .onConflictDoNothing({ target: sessionEvents.operationKey });
    await recordAudit(tx, {
      workspaceId: connection.workspaceId,
      actorId: null,
      action,
      targetType: "git_forge_webhook_delivery",
      targetId: delivery.id,
      requestId: jobId,
      outcome: status,
      metadata,
    });
  };

  if (await isWorkspaceArchived(tx, connection.workspaceId)) {
    await finish("ignored", "workspace_archived");
    return null;
  }

  const webhookAdapter = getGitForgeWebhookAdapter(
    parseGitForgeType(connection.provider),
  );
  return { delivery, connection, attempt, finish, webhookAdapter };
}

async function authorizeReviewWebhook(
  tx: Transaction,
  repository: typeof repositoryConnections.$inferSelect,
  review: typeof contextReviews.$inferSelect,
  encryptionKey: string,
  reopening = false,
) {
  const { workspaceId, url } = repository;
  if (
    await verifyRepositoryAccess(tx, undefined, workspaceId, { encryptionKey })
  )
    return;
  if (!url || !repository.externalRepositoryId || repository.pendingUrl)
    throw new Error("Repository access unavailable");
  const [record] = await tx
    .select({ payload: jobOutbox.payload, draft: contextDrafts })
    .from(jobOutbox)
    .innerJoin(contextReviews, eq(contextReviews.id, jobOutbox.id))
    .innerJoin(contextDrafts, eq(contextDrafts.id, contextReviews.draftId))
    .innerJoin(
      repositoryAccessSources,
      and(
        eq(repositoryAccessSources.workspaceId, workspaceId),
        eq(repositoryAccessSources.url, url),
        eq(
          repositoryAccessSources.externalRepositoryId,
          repository.externalRepositoryId,
        ),
      ),
    )
    .where(
      and(
        eq(jobOutbox.id, review.id),
        eq(jobOutbox.queue, "context-review-open"),
        eq(contextReviews.connectionId, repository.id),
        eq(contextReviews.targetRevision, review.targetRevision),
        sql`${contextReviews.headRevision} is not distinct from ${review.headRevision}`,
        reopening
          ? sql`${contextReviews.state} <> 'merged'`
          : sql`${contextReviews.state} not in ('closed', 'merged')`,
      ),
    )
    .limit(1);
  const request = contextReviewOpeningJobSchema.safeParse(record?.payload).data;
  if (
    !request ||
    !record ||
    review.workspaceId !== workspaceId ||
    review.connectionId !== repository.id ||
    review.gitForgeConnectionId !== repository.gitForgeConnectionId ||
    request.workspaceId !== workspaceId ||
    request.reviewId !== review.id ||
    request.operationId !== review.operationId ||
    request.generation !== review.generation ||
    request.draftId !== review.draftId ||
    record.draft.workspaceId !== workspaceId ||
    record.draft.publicationOperationId !== review.operationId ||
    record.draft.status !== "reviewing" ||
    !draftSourceMatches(record.draft, repository)
  )
    throw new Error("Repository access unavailable");
  if (
    record.draft.artifact.type === "story" ||
    record.draft.path.startsWith("context/product/")
  )
    request.action = "product.use";
  const access = await loadWorkspaceMembership(
    tx,
    request.requestedByUserId,
    workspaceId,
    { forShare: true },
  );
  if (
    !access ||
    decideWorkspaceAction(
      access.roles,
      access.capabilities,
      request.action,
      access.archived,
    ).outcome !== "allow" ||
    !(await verifyRepositoryAccess(tx, request.requestedByUserId, workspaceId, {
      writeUrl: url,
      encryptionKey,
    }))
  )
    throw new Error("Repository access unavailable");
  return request;
}

type ReviewSource = typeof repositoryConnections.$inferSelect;
type ReviewIndex = Pick<
  typeof contextIndexRuns.$inferSelect,
  "id" | "revision"
> & { firstParents: string[] | null | undefined };

function reviewTransaction(
  db: Database,
  reader: RepositorySnapshotReader | undefined,
  encryptionKey: string,
) {
  return async function transaction<T>(
    work: (
      tx: Transaction,
      verify: (
        repo: ReviewSource,
        index: ReviewIndex,
        merge?: string,
      ) => Promise<void>,
    ) => Promise<T>,
  ) {
    const checked = new Map<string, boolean>();
    const retry = new Error("review_ancestry_changed");
    for (let attempt = 0; ; attempt++) {
      let read: (() => Promise<void>) | undefined;
      try {
        return await db.transaction(async (tx) =>
          work(tx, async (repo, index, merge) => {
            const { url, ref, sourceGeneration } = repo;
            const recent = index.firstParents;
            if (
              !reader ||
              !url ||
              !ref ||
              !recent ||
              recent.length < repositorySnapshotLimits.maxFirstParents
            )
              return;
            const candidates = merge
              ? [merge]
              : (
                  await tx.execute<{ sha: string }>(sql`
          select distinct pending.sha from indexed_context_artifacts s
          cross join lateral (
            select coalesce(a.metadata->>'mergeRevision',a.metadata->>'fastForwardCandidate') as sha,a.metadata from audit_events a
            where a.workspace_id=${repo.workspaceId} and a.target_id=${repo.id}
              and a.action='story.delivery_reviewed' and a.metadata#>>'{delivery,storyId}'=s.stable_id
              and a.metadata->>'sourceGeneration'=${String(sourceGeneration)}
              and (a.metadata->>'mergeRevision' is not null or a.metadata ? 'fastForwardCandidate')
            order by a.id desc limit 1
          ) pending
          where s.run_id=${index.id} and s.authoritative and s.type='story'
            and ${indexedReviewRevision(repo.id, sql`pending.metadata`)} is null
          limit ${repositorySnapshotLimits.maxFiles}`)
                ).rows.map((row) => row.sha);
            const missing = candidates.filter(
              (sha) => sha !== index.revision && !recent.includes(sha),
            );
            if (!missing.length) return;
            const key = (sha: string) =>
              JSON.stringify([
                repo.id,
                sourceGeneration,
                url,
                ref,
                index.revision,
                sha,
              ]);
            const unknown = missing.filter((sha) => !checked.has(key(sha)));
            if (unknown.length) {
              read = async () => {
                const credential = repo.credentialEncrypted
                  ? decryptRepositoryCredential(
                      repo.credentialEncrypted,
                      encryptionKey,
                    )
                  : undefined;
                while (unknown.length) {
                  const firstParentCandidates = unknown.splice(
                    0,
                    repositorySnapshotLimits.maxFirstParents,
                  );
                  const result = await reader(
                    omitUndefined({
                      url,
                      revision: index.revision,
                      credential,
                      firstParentCandidates,
                    }),
                  );
                  if (
                    result.revision !== index.revision ||
                    !result.firstParents ||
                    result.firstParents.some(
                      (sha) => !firstParentCandidates.includes(sha),
                    )
                  )
                    throw new Error("revision_mismatch");
                  for (const sha of firstParentCandidates)
                    checked.set(key(sha), result.firstParents.includes(sha));
                }
              };
              throw retry;
            }
            const found = missing.filter((sha) => checked.get(key(sha)));
            if (found.length)
              await tx.execute(sql`insert into context_review_ancestors(run_id,merge_revision)
          values ${sql.join(
            found.map((sha) => sql`(${index.id},${sha})`),
            sql`, `,
          )} on conflict do nothing`);
          }),
        );
      } catch (error) {
        if (error !== retry || !read || attempt >= 3) throw error;
        await read();
      }
    }
  };
}

async function processForgejoReviewWebhookDelivery(
  db: Database,
  data: GitForgeWebhookJob,
  jobId: string,
  resolver: RepositoryResolver,
  encryptionKey: string,
  reader?: RepositorySnapshotReader,
): Promise<void> {
  const transaction = reviewTransaction(db, reader, encryptionKey);
  const prepared = await transaction(async (tx, verify) => {
    const pending = await beginWebhookDelivery(tx, data, jobId);
    if (!pending) return null;
    const { delivery, connection, attempt, finish, webhookAdapter } = pending;
    let event: GitForgePullRequestEvent | GitForgePullRequestReviewEvent;
    try {
      const payload = JSON.parse(delivery.rawBody) as unknown;
      event =
        webhookAdapter.classifyEvent(delivery.event, payload) === "pull_request"
          ? webhookAdapter.normalizePullRequestEvent(payload)
          : webhookAdapter.normalizePullRequestReviewEvent(
              payload,
              delivery.event,
            );
    } catch {
      await finish(
        "failed",
        "invalid_payload",
        "git_forge_invalid_webhook_payload",
      );
      return null;
    }
    const [repository] = await tx
      .select()
      .from(repositoryConnections)
      .where(
        and(
          eq(repositoryConnections.gitForgeConnectionId, connection.id),
          eq(repositoryConnections.externalRepositoryId, event.repositoryId),
          eq(repositoryConnections.kind, "context"),
          isNull(repositoryConnections.deletedAt),
        ),
      )
      .limit(1);
    let [review] = repository
      ? await tx
          .select()
          .from(contextReviews)
          .where(
            and(
              eq(contextReviews.gitForgeConnectionId, connection.id),
              eq(contextReviews.connectionId, repository.id),
              eq(contextReviews.externalPullRequestId, event.pullRequest.id),
            ),
          )
          .limit(1)
      : [];
    if (repository && !review) {
      [review] = await tx
        .select()
        .from(contextReviews)
        .where(
          and(
            eq(contextReviews.gitForgeConnectionId, connection.id),
            eq(contextReviews.connectionId, repository.id),
            isNull(contextReviews.externalPullRequestId),
            eq(contextReviews.headBranch, event.pullRequest.head.ref),
          ),
        )
        .limit(1);
    }
    const timestamp = new Date(event.sourceTimestamp);
    if (
      !Number.isFinite(timestamp.getTime()) &&
      (review || !event.pullRequest.merged)
    ) {
      await finish(
        "failed",
        "invalid_payload",
        "git_forge_invalid_webhook_payload",
      );
      return null;
    }
    if (
      repository &&
      !review &&
      repository.ref?.replace(/^refs\/heads\//, "") ===
        event.pullRequest.base.ref &&
      event.pullRequest.head.ref.startsWith("werkli/stories-")
    ) {
      const { pullRequest } = event;
      const operationId = pullRequest.head.ref.slice("werkli/stories-".length);
      const [request] = await tx
        .select({
          metadata: auditEvents.metadata,
          createdAt: auditEvents.createdAt,
        })
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.workspaceId, connection.workspaceId),
            eq(auditEvents.targetId, repository.id),
            inArray(auditEvents.action, [
              "story.review_requested",
              "story.delivery_review_failed",
            ]),
            sql`${auditEvents.metadata}->>'operationId' = ${operationId}`,
            sql`${auditEvents.metadata}->>'base' = ${pullRequest.base.ref}`,
            sql`${auditEvents.metadata}->>'sourceGeneration' = ${String(repository.sourceGeneration)}`,
          ),
        )
        .orderBy(desc(auditEvents.id))
        .limit(1);
      if (
        request?.metadata.delivery &&
        !request.metadata.rejected &&
        (!request.metadata.forgeId ||
          (request.metadata.forgeId === connection.id &&
            request.metadata.externalRepositoryId === event.repositoryId)) &&
        request.metadata.pullRequest === pullRequest.number
      ) {
        const modified =
          request.metadata.revision !== pullRequest.head.revision;
        const mergeRevision = pullRequest.merged
          ? pullRequest.mergeRevision
          : null;
        const sha = mergeRevision ?? pullRequest.fastForwardCandidate;
        const [locked] = await tx
          .select()
          .from(repositoryConnections)
          .where(eq(repositoryConnections.id, repository.id))
          .for("update");
        if (
          !locked ||
          locked.deletedAt ||
          locked.sourceGeneration !== repository.sourceGeneration ||
          locked.ref !== repository.ref ||
          locked.gitForgeConnectionId !== connection.id ||
          locked.externalRepositoryId !== event.repositoryId
        )
          throw new Error("repository_source_changed");
        if (sha) {
          const [current] = await tx
            .select({
              id: contextIndexRuns.id,
              revision: contextIndexRuns.revision,
              firstParents: contextIndexRuns.firstParents,
            })
            .from(contextIndexRuns)
            .where(
              and(
                eq(contextIndexRuns.connectionId, locked.id),
                eq(contextIndexRuns.current, true),
                sql`exists(select from context_promotions p where p.run_id=${contextIndexRuns.id} and p.source_generation=${locked.sourceGeneration})`,
              ),
            )
            .limit(1);
          if (current) await verify(locked, current, sha);
        }
        await reconcileDeliveryReview(tx, recordAudit, {
          workspaceId: connection.workspaceId,
          actorId: null,
          connectionId: repository.id,
          requestId: jobId,
          operationId,
          decision: event.action,
          sourceTimestamp: event.sourceTimestamp,
          requestedAt: request.createdAt.toISOString(),
          sourceGeneration: repository.sourceGeneration,
          mergeRevision,
          merged: pullRequest.merged,
          fastForwardCandidate: pullRequest.fastForwardCandidate,
          modified,
          delivery: request.metadata.delivery,
        });
        await tx
          .update(gitForgeWebhookDeliveries)
          .set({
            status: "processed",
            processedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(gitForgeWebhookDeliveries.id, delivery.id));
        return null;
      }
    }
    if (!repository || !review) {
      await finish(
        "ignored",
        review ? "unsupported_pull_request" : "unsupported_repository",
      );
      return null;
    }
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`context-review:${review.id}`}))`,
    );
    [review] = await tx
      .select()
      .from(contextReviews)
      .where(eq(contextReviews.id, review.id))
      .limit(1)
      .for("update");
    if (
      !review ||
      (review.pullRequestNumber !== null &&
        review.pullRequestNumber !== event.pullRequest.number)
    ) {
      await finish("ignored", "unsupported_pull_request");
      return null;
    }

    if (
      (review.sourceUpdatedAt && timestamp < review.sourceUpdatedAt) ||
      review.state === "merged"
    ) {
      await finish("ignored", "superseded_event");
      return null;
    }
    const requester = await authorizeReviewWebhook(
      tx,
      repository,
      review,
      encryptionKey,
      event.action === "reopened",
    );
    const reviewedHeadMatches =
      event.pullRequest.head.ref === review.headBranch &&
      event.pullRequest.head.revision === review.headRevision &&
      event.pullRequest.base.ref === review.targetBranch;
    const targetMatches =
      event.pullRequest.base.revision === review.targetRevision &&
      !(review.state === "stale" && review.errorCode === "target_changed");
    if (
      review.state === "stale" &&
      event.action !== "closed" &&
      !(
        review.errorCode === "target_changed" &&
        reviewedHeadMatches &&
        !targetMatches &&
        (event.action === "approved" || event.action === "rejected")
      )
    ) {
      await tx
        .update(contextReviews)
        .set({
          externalPullRequestId: event.pullRequest.id,
          pullRequestNumber: event.pullRequest.number,
          pullRequestUrl: event.pullRequest.url,
        })
        .where(eq(contextReviews.id, review.id));
      await finish("ignored", "superseded_event");
      return null;
    }
    const mergePushConditions =
      event.pullRequest.mergeRevision === null
        ? null
        : and(
            eq(gitForgeWebhookDeliveries.connectionId, connection.id),
            eq(gitForgeWebhookDeliveries.eventKind, "push"),
            eq(
              gitForgeWebhookDeliveries.repositoryId,
              String(event.repositoryId),
            ),
            eq(
              gitForgeWebhookDeliveries.ref,
              `refs/heads/${review.targetBranch}`,
            ),
            eq(
              gitForgeWebhookDeliveries.afterRevision,
              event.pullRequest.mergeRevision,
            ),
          );
    const processedPush = eq(gitForgeWebhookDeliveries.status, "processed");
    const reviewedBase = eq(
      gitForgeWebhookDeliveries.beforeRevision,
      review.targetRevision,
    );
    const [mergePush] = mergePushConditions
      ? await tx
          .select({ id: gitForgeWebhookDeliveries.id })
          .from(gitForgeWebhookDeliveries)
          .where(and(mergePushConditions, processedPush, reviewedBase))
          .limit(1)
      : [];
    const [anyMergePush] =
      mergePush || !mergePushConditions
        ? [mergePush]
        : await tx
            .select({ id: gitForgeWebhookDeliveries.id })
            .from(gitForgeWebhookDeliveries)
            .where(and(mergePushConditions, processedPush))
            .limit(1);
    const mergedTargetMatches = Boolean(mergePush);
    if (
      event.action === "closed" &&
      event.pullRequest.merged &&
      reviewedHeadMatches &&
      !anyMergePush
    ) {
      if (requester && mergePushConditions && event.pullRequest.mergeRevision) {
        const [push] = await tx
          .select({ deliveryId: gitForgeWebhookDeliveries.deliveryId })
          .from(gitForgeWebhookDeliveries)
          .where(
            and(
              mergePushConditions,
              reviewedBase,
              eq(gitForgeWebhookDeliveries.status, "pending"),
            ),
          )
          .limit(1);
        if (push)
          return { push, review, revision: event.pullRequest.mergeRevision };
      }
      return null;
    }
    if (
      event.action === "closed" &&
      event.pullRequest.merged &&
      reviewedHeadMatches &&
      mergedTargetMatches
    ) {
      // A processed push proves delivery handling, not that its historical
      // `after` is still the selected head. Wait for current reconciliation.
      if (
        !mergeSourceIsCurrent(
          repository,
          review,
          event.pullRequest.mergeRevision,
        )
      ) {
        await tx
          .update(contextReviews)
          .set({
            state: "stale",
            errorCode: null,
            errorMessage: null,
            errorDetails: null,
            updatedAt: new Date(),
          })
          .where(eq(contextReviews.id, review.id));
        if (attempt > gitForgeWebhookRetryLimit) {
          await finish(
            "failed",
            "merge_source_not_current",
            "git_forge_unavailable",
          );
          return null;
        }
        return { retrySource: true as const };
      }
      if (!reader || !repository.url) {
        await finish(
          "failed",
          "repository_reader_unavailable",
          "git_forge_unavailable",
        );
        return null;
      }
      return { attempt, connection, delivery, event, repository, review };
    }

    let state: "open" | "approved" | "stale" | "closed";
    if (
      event.action === "closed" &&
      event.pullRequest.merged &&
      (!reviewedHeadMatches || !mergedTargetMatches)
    )
      state = "stale";
    else if (event.action === "closed") state = "closed";
    else if (!reviewedHeadMatches || !targetMatches) state = "stale";
    else if (
      event.action === "approved" ||
      (event.action === "synchronized" && review.state === "approved")
    )
      state = "approved";
    else state = "open";
    const statePriority = {
      unavailable: -1,
      open: 0,
      approved: 1,
      stale: 2,
      closed: 3,
      merged: 4,
    } as const;
    if (
      review.sourceUpdatedAt?.getTime() === timestamp.getTime() &&
      statePriority[state] < statePriority[review.state]
    ) {
      await finish("ignored", "superseded_event");
      return null;
    }
    const changedTarget =
      state === "stale" &&
      event.action !== "closed" &&
      reviewedHeadMatches &&
      !targetMatches;
    const changedHead =
      state === "stale" &&
      event.action === "synchronized" &&
      (review.state === "open" ||
        review.state === "approved" ||
        (review.state === "stale" && review.errorCode === "head_changed")) &&
      event.pullRequest.head.ref === review.headBranch &&
      event.pullRequest.base.ref === review.targetBranch &&
      event.pullRequest.head.revision !== review.headRevision;
    await tx
      .update(contextReviews)
      .set({
        externalPullRequestId: event.pullRequest.id,
        pullRequestNumber: event.pullRequest.number,
        pullRequestUrl: event.pullRequest.url,
        state,
        approvedBy:
          state === "approved" || (changedTarget && event.action === "approved")
            ? ("reviewer" in event && event.reviewer) ||
              review.approvedBy ||
              "forgejo"
            : changedTarget && event.action !== "rejected"
              ? review.approvedBy
              : null,
        approvedAt:
          state === "approved" || (changedTarget && event.action === "approved")
            ? event.action === "synchronized"
              ? review.approvedAt
              : timestamp
            : changedTarget && event.action !== "rejected"
              ? review.approvedAt
              : null,
        closedAt: state === "closed" ? timestamp : null,
        errorCode: changedHead
          ? "head_changed"
          : changedTarget
            ? "target_changed"
            : null,
        errorMessage: changedHead
          ? "The review branch changed."
          : changedTarget
            ? "The review target moved. Compare the latest source before updating the review."
            : null,
        errorDetails: changedHead
          ? {
              head: event.pullRequest.head.revision,
              target: event.pullRequest.base.revision,
              approvedBy:
                review.approvedBy ?? review.errorDetails?.approvedBy ?? null,
              approvedAt:
                review.approvedAt?.toISOString() ??
                review.errorDetails?.approvedAt ??
                null,
            }
          : null,
        sourceUpdatedAt: timestamp,
        updatedAt: timestamp,
      })
      .where(eq(contextReviews.id, review.id));
    await tx
      .update(gitForgeWebhookDeliveries)
      .set({
        status: "processed",
        errorCode: null,
        processedAt: timestamp,
        updatedAt: timestamp,
      })
      .where(eq(gitForgeWebhookDeliveries.id, delivery.id));
    await tx
      .insert(sessionEvents)
      .values({
        workspaceId: connection.workspaceId,
        type: `context_review.${state}`,
        operationKey: `git-forge-webhook:${delivery.id}:result`,
        payload: {
          reviewId: review.id,
          draftId: review.draftId,
          deliveryId: delivery.deliveryId,
          state,
        },
      })
      .onConflictDoNothing({ target: sessionEvents.operationKey });
    await recordAudit(tx, {
      workspaceId: connection.workspaceId,
      actorId: null,
      action: "git_forge.webhook_processed",
      targetType: "context_review",
      targetId: review.id,
      requestId: jobId,
      outcome: "succeeded",
      metadata: { deliveryId: delivery.deliveryId, state },
    });
    return null;
  });
  if (!prepared) return;
  if ("retrySource" in prepared) throw new Error("repository_source_changed");
  if (prepared.push) {
    await processForgejoPush(
      db,
      { connectionId: data.connectionId, deliveryId: prepared.push.deliveryId },
      jobId,
      resolver,
      encryptionKey,
      reader,
      prepared,
    );
    return;
  }

  let snapshot: Awaited<ReturnType<RepositorySnapshotReader>>;
  try {
    const credential = prepared.repository.credentialEncrypted
      ? decryptRepositoryCredential(
          prepared.repository.credentialEncrypted,
          encryptionKey,
        )
      : decryptRepositoryCredential(
          prepared.connection.apiTokenEncrypted,
          encryptionKey,
        );
    snapshot = await reader!({
      url: prepared.repository.url!,
      revision: prepared.event.pullRequest.mergeRevision!,
      credential,
    });
    if (snapshot.revision !== prepared.event.pullRequest.mergeRevision)
      throw new Error("revision_mismatch");
    const [draft] = await db
      .select()
      .from(contextDrafts)
      .where(eq(contextDrafts.id, prepared.review.draftId))
      .limit(1);
    const content = snapshot.files.find(
      (file) => file.path === draft?.path,
    )?.content;
    if (!draft || content !== draft.renderedMarkdown)
      throw new Error("published_readback_mismatch");
  } catch (error) {
    const errorCode: GitForgeErrorCode =
      error instanceof GitForgeError ? error.code : "git_forge_unavailable";
    const shouldRetry = await db.transaction(async (tx) => {
      await lockWebhookDelivery(tx, data);
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`context-review:${prepared.review.id}`}))`,
      );
      const [delivery] = await tx
        .select()
        .from(gitForgeWebhookDeliveries)
        .where(eq(gitForgeWebhookDeliveries.id, prepared.delivery.id))
        .limit(1);
      if (!delivery || delivery.status !== "pending") return false;
      const [connection] = await tx
        .select()
        .from(gitForgeConnections)
        .where(eq(gitForgeConnections.id, prepared.connection.id))
        .limit(1)
        .for("update");
      const [repository] = await tx
        .select()
        .from(repositoryConnections)
        .where(eq(repositoryConnections.id, prepared.repository.id))
        .limit(1)
        .for("update");
      const [review] = await tx
        .select()
        .from(contextReviews)
        .where(eq(contextReviews.id, prepared.review.id))
        .limit(1)
        .for("update");
      const eventTimestamp = new Date(prepared.event.sourceTimestamp);
      if (
        !review ||
        review.state === "merged" ||
        (review.sourceUpdatedAt && review.sourceUpdatedAt > eventTimestamp)
      ) {
        const ignoredAt = new Date();
        await tx
          .update(gitForgeWebhookDeliveries)
          .set({
            status: "ignored",
            errorCode: null,
            processedAt: ignoredAt,
            updatedAt: ignoredAt,
          })
          .where(eq(gitForgeWebhookDeliveries.id, delivery.id));
        return false;
      }
      const failedAt = new Date();
      const exhausted = prepared.attempt > gitForgeWebhookRetryLimit;
      if (
        connection?.generation === prepared.connection.generation &&
        review.generation === prepared.review.generation &&
        repository &&
        repositoryObservationMatches(repository, prepared.repository) &&
        mergeSourceIsCurrent(
          repository,
          review,
          prepared.event.pullRequest.mergeRevision,
        )
      ) {
        await tx
          .update(contextReviews)
          .set({
            state: "unavailable",
            sourceUpdatedAt: eventTimestamp,
            errorCode,
            errorMessage: "Git forge review is temporarily unavailable",
            errorDetails: { deliveryId: delivery.deliveryId },
            updatedAt: failedAt,
          })
          .where(eq(contextReviews.id, review.id));
      }
      await tx
        .update(gitForgeWebhookDeliveries)
        .set({
          status: exhausted ? "failed" : "pending",
          errorCode,
          processedAt: exhausted ? failedAt : null,
          updatedAt: failedAt,
        })
        .where(eq(gitForgeWebhookDeliveries.id, delivery.id));
      if (exhausted) {
        await tx
          .insert(sessionEvents)
          .values({
            workspaceId: prepared.connection.workspaceId,
            type: "git_forge.webhook_failed",
            operationKey: `git-forge-webhook:${delivery.id}:result`,
            payload: {
              connectionId: prepared.connection.id,
              deliveryId: delivery.deliveryId,
              reviewId: prepared.review.id,
              attempt: prepared.attempt,
              reason: "retries_exhausted",
              errorCode,
            },
          })
          .onConflictDoNothing({ target: sessionEvents.operationKey });
        await recordAudit(tx, {
          workspaceId: prepared.connection.workspaceId,
          actorId: null,
          action: "git_forge.webhook_failed",
          targetType: "context_review",
          targetId: prepared.review.id,
          requestId: jobId,
          outcome: "failed",
          metadata: {
            deliveryId: delivery.deliveryId,
            attempt: prepared.attempt,
            reason: "retries_exhausted",
            errorCode,
          },
        });
      }
      return !exhausted;
    });
    if (shouldRetry) throw error;
    return;
  }

  await db.transaction(async (tx) => {
    await lockWebhookDelivery(tx, data);
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`context-review:${prepared.review.id}`}))`,
    );
    const [delivery] = await tx
      .select()
      .from(gitForgeWebhookDeliveries)
      .where(eq(gitForgeWebhookDeliveries.id, prepared.delivery.id))
      .limit(1)
      .for("update");
    const [connection] = await tx
      .select()
      .from(gitForgeConnections)
      .where(eq(gitForgeConnections.id, prepared.connection.id))
      .limit(1)
      .for("update");
    const [repository] = await tx
      .select()
      .from(repositoryConnections)
      .where(eq(repositoryConnections.id, prepared.repository.id))
      .limit(1)
      .for("update");
    const [review] = await tx
      .select()
      .from(contextReviews)
      .where(eq(contextReviews.id, prepared.review.id))
      .limit(1)
      .for("update");
    const [draft] = await tx
      .select()
      .from(contextDrafts)
      .where(eq(contextDrafts.id, prepared.review.draftId))
      .limit(1)
      .for("update");
    if (!delivery || delivery.status !== "pending") return;
    const mergeRevision = prepared.event.pullRequest.mergeRevision!;
    const mergeTimestamp = new Date(prepared.event.sourceTimestamp);
    const eventIsCurrent =
      review?.state !== "merged" &&
      (!review?.sourceUpdatedAt || review.sourceUpdatedAt <= mergeTimestamp);
    const current =
      connection?.generation === prepared.connection.generation &&
      repository?.generation === prepared.repository.generation &&
      !repository.deletedAt &&
      repository.gitForgeConnectionId === prepared.connection.id &&
      repository.sourceGeneration === prepared.repository.sourceGeneration &&
      repository.url === prepared.repository.url &&
      repository.ref === prepared.repository.ref &&
      review?.generation === prepared.review.generation &&
      draft?.status === "reviewing" &&
      snapshot.files.find((file) => file.path === draft.path)?.content ===
        draft.renderedMarkdown &&
      mergeSourceIsCurrent(repository, review, mergeRevision) &&
      review.headRevision === prepared.event.pullRequest.head.revision &&
      eventIsCurrent;
    if (!current) {
      const now = new Date();
      if (eventIsCurrent)
        await tx
          .update(contextReviews)
          .set({ state: "stale", updatedAt: now })
          .where(eq(contextReviews.id, prepared.review.id));
      await tx
        .update(gitForgeWebhookDeliveries)
        .set({
          status: "ignored",
          errorCode: null,
          processedAt: now,
          updatedAt: now,
        })
        .where(eq(gitForgeWebhookDeliveries.id, delivery.id));
      return;
    }
    const requester = await authorizeReviewWebhook(
      tx,
      repository,
      review,
      encryptionKey,
    );
    const mergedAt = mergeTimestamp;
    const content = snapshot.files.find(
      (file) => file.path === draft.path,
    )!.content;
    await tx
      .update(contextReviews)
      .set({
        state: "merged",
        mergedRevision: mergeRevision,
        mergedAt,
        closedAt: null,
        sourceUpdatedAt: mergedAt,
        errorCode: null,
        errorMessage: null,
        errorDetails: null,
        updatedAt: mergedAt,
      })
      .where(eq(contextReviews.id, review.id));
    await recordPublishedContextDraft(tx, repository, {
      ...(requester && {
        requestedByUserId: requester.requestedByUserId,
        action: requester.action,
      }),
      draftId: draft.id,
      branch: review.headBranch,
      revision: mergeRevision,
      markdown: content,
      publishedAt: mergedAt,
    });
    await tx
      .update(gitForgeWebhookDeliveries)
      .set({
        status: "processed",
        errorCode: null,
        processedAt: mergedAt,
        updatedAt: mergedAt,
      })
      .where(eq(gitForgeWebhookDeliveries.id, delivery.id));
    await tx
      .insert(sessionEvents)
      .values({
        workspaceId: repository.workspaceId,
        type: "context_review.merged",
        operationKey: `git-forge-webhook:${delivery.id}:result`,
        payload: {
          reviewId: review.id,
          draftId: draft.id,
          deliveryId: delivery.deliveryId,
          revision: mergeRevision,
        },
      })
      .onConflictDoNothing({ target: sessionEvents.operationKey });
    await recordAudit(tx, {
      workspaceId: repository.workspaceId,
      actorId: null,
      action: "context_review.merged",
      targetType: "context_review",
      targetId: review.id,
      requestId: jobId,
      outcome: "succeeded",
      metadata: { deliveryId: delivery.deliveryId, revision: mergeRevision },
    });
  });
}

export async function processForgejoWebhookDelivery(
  db: Database,
  input: GitForgeWebhookJob,
  jobId: string,
  resolver: RepositoryResolver,
  encryptionKey: string,
  reader?: RepositorySnapshotReader,
) {
  const data = gitForgeWebhookJobSchema.parse(input);
  const [queued] = await db
    .select({
      event: gitForgeWebhookDeliveries.event,
      rawBody: gitForgeWebhookDeliveries.rawBody,
      provider: gitForgeConnections.provider,
    })
    .from(gitForgeWebhookDeliveries)
    .innerJoin(
      gitForgeConnections,
      eq(gitForgeConnections.id, gitForgeWebhookDeliveries.connectionId),
    )
    .where(
      and(
        eq(gitForgeWebhookDeliveries.connectionId, data.connectionId),
        eq(gitForgeWebhookDeliveries.deliveryId, data.deliveryId),
      ),
    )
    .limit(1);
  if (queued) {
    let parsedPayload: unknown;
    try {
      parsedPayload = JSON.parse(queued.rawBody) as unknown;
    } catch {
      parsedPayload = undefined;
    }
    const kind = getGitForgeWebhookAdapter(
      parseGitForgeType(queued.provider),
    ).classifyEvent(queued.event, parsedPayload);
    if (kind === "pull_request" || kind === "pull_request_review") {
      return processForgejoReviewWebhookDelivery(
        db,
        data,
        jobId,
        resolver,
        encryptionKey,
        reader,
      );
    }
  }
  return processForgejoPush(db, data, jobId, resolver, encryptionKey, reader);
}

async function processForgejoPush(
  db: Database,
  data: GitForgeWebhookJob,
  jobId: string,
  resolver: RepositoryResolver,
  encryptionKey: string,
  reader?: RepositorySnapshotReader,
  merge?: { review: typeof contextReviews.$inferSelect; revision: string },
): Promise<void> {
  const prepared = await db.transaction(async (tx) => {
    const pending = await beginWebhookDelivery(tx, data, jobId);
    if (!pending) return null;
    const { delivery, connection, attempt, finish, webhookAdapter } = pending;
    let parsedPayload: unknown;
    try {
      parsedPayload = JSON.parse(delivery.rawBody) as unknown;
    } catch {
      parsedPayload = undefined;
    }
    const eventKind = webhookAdapter.classifyEvent(
      delivery.event,
      parsedPayload,
    );
    if (
      eventKind !== "push" &&
      eventKind !== "branch_created" &&
      eventKind !== "branch_deleted"
    ) {
      await finish("ignored", "unsupported_event");
      return null;
    }
    let event: ReturnType<typeof webhookAdapter.normalizePushEvent>;
    try {
      const payload =
        parsedPayload !== undefined
          ? parsedPayload
          : (JSON.parse(delivery.rawBody) as unknown);
      event =
        eventKind === "push"
          ? webhookAdapter.normalizePushEvent(payload)
          : webhookAdapter.normalizeBranchEvent(
              payload,
              eventKind === "branch_deleted",
            );
    } catch {
      await finish(
        "failed",
        "invalid_payload",
        "git_forge_invalid_webhook_payload",
      );
      return null;
    }
    const [repository] = await tx
      .select()
      .from(repositoryConnections)
      .where(
        and(
          eq(repositoryConnections.gitForgeConnectionId, connection.id),
          eq(repositoryConnections.externalRepositoryId, event.repositoryId),
          isNull(repositoryConnections.deletedAt),
        ),
      )
      .limit(1);
    if (
      !repository ||
      !repository.url ||
      !repository.ref ||
      event.ref !== `refs/heads/${repository.ref.replace(/^refs\/heads\//, "")}`
    ) {
      await finish(
        "ignored",
        repository ? "unsupported_branch" : "unsupported_repository",
        null,
      );
      return null;
    }
    const prepared = {
      attempt,
      connection,
      delivery,
      event,
      eventKind,
      repository,
    };
    if (merge) {
      if (
        eventKind !== "push" ||
        event.before !== merge.review.targetRevision ||
        event.after !== merge.revision ||
        event.ref !== `refs/heads/${merge.review.targetBranch}` ||
        repository.id !== merge.review.connectionId
      )
        throw new Error("Repository access unavailable");
      await authorizeReviewWebhook(tx, repository, merge.review, encryptionKey);
    } else if (
      !(await verifyRepositoryAccess(tx, undefined, connection.workspaceId, {
        encryptionKey,
      }))
    ) {
      if (
        eventKind !== "push" ||
        repository.kind !== "context" ||
        !event.before ||
        !event.after
      )
        throw new Error("Repository access unavailable");
      const [candidate] = await tx
        .select({ id: contextReviews.id })
        .from(contextReviews)
        .where(
          and(
            eq(contextReviews.connectionId, repository.id),
            eq(contextReviews.gitForgeConnectionId, connection.id),
            eq(
              contextReviews.targetBranch,
              event.ref.replace(/^refs\/heads\//, ""),
            ),
            eq(contextReviews.targetRevision, event.before),
            sql`${contextReviews.state} not in ('closed', 'merged')`,
          ),
        )
        .limit(1);
      if (!candidate) throw new Error("Repository access unavailable");
      await tx
        .update(gitForgeWebhookDeliveries)
        .set({
          eventKind,
          repositoryId: String(event.repositoryId),
          ref: event.ref,
          beforeRevision: event.before,
          afterRevision: event.after,
        })
        .where(eq(gitForgeWebhookDeliveries.id, delivery.id));
      return { ...prepared, waiting: true };
    }
    return prepared;
  });
  if (!prepared) return;
  if ("waiting" in prepared) {
    await reconcilePendingMerges(
      db,
      prepared.connection,
      prepared.event,
      jobId,
      resolver,
      encryptionKey,
      reader,
    );
    return;
  }
  const selectionIsCurrent = (
    connection: typeof prepared.connection | undefined,
    repository: typeof prepared.repository | undefined,
  ) =>
    Boolean(
      connection &&
      repository &&
      connection.generation === prepared.connection.generation &&
      repository.generation === prepared.repository.generation &&
      repository.gitForgeConnectionId === prepared.connection.id &&
      repository.externalRepositoryId === prepared.event.repositoryId &&
      repository.defaultBranch === prepared.repository.defaultBranch &&
      repository.url === prepared.repository.url &&
      repository.ref === prepared.repository.ref &&
      repository.sourceGeneration === prepared.repository.sourceGeneration &&
      prepared.event.ref ===
        `refs/heads/${repository.ref?.replace(/^refs\/heads\//, "")}` &&
      !repository.deletedAt,
    );

  // A changed observation must be resolved again by the durable queue. Do not
  // turn a stale read into a terminal ignored event or overwrite the winner.
  const deferChangedObservation = async (tx: Transaction) => {
    const exhausted = prepared.attempt > gitForgeWebhookRetryLimit;
    const now = new Date();
    await tx
      .update(gitForgeWebhookDeliveries)
      .set({
        status: exhausted ? "failed" : "pending",
        errorCode: exhausted ? "git_forge_unavailable" : null,
        processedAt: exhausted ? now : null,
        updatedAt: now,
      })
      .where(eq(gitForgeWebhookDeliveries.id, prepared.delivery.id));
    await tx
      .insert(sessionEvents)
      .values({
        workspaceId: prepared.connection.workspaceId,
        type: exhausted
          ? "git_forge.webhook_failed"
          : "git_forge.webhook_retry",
        operationKey: exhausted
          ? `git-forge-webhook:${prepared.delivery.id}:result`
          : `git-forge-webhook:${prepared.delivery.id}:attempt:${prepared.attempt}`,
        payload: {
          connectionId: prepared.connection.id,
          deliveryId: prepared.delivery.deliveryId,
          attempt: prepared.attempt,
          reason: "repository_source_changed",
        },
      })
      .onConflictDoNothing({ target: sessionEvents.operationKey });
    await recordAudit(tx, {
      workspaceId: prepared.connection.workspaceId,
      actorId: null,
      action: exhausted
        ? "git_forge.webhook_failed"
        : "git_forge.webhook_retry",
      targetType: "git_forge_webhook_delivery",
      targetId: prepared.delivery.id,
      requestId: jobId,
      outcome: exhausted ? "failed" : "succeeded",
      metadata: {
        deliveryId: prepared.delivery.deliveryId,
        attempt: prepared.attempt,
        reason: "repository_source_changed",
      },
    });
    return exhausted ? false : ("retry" as const);
  };

  let resolved: Awaited<ReturnType<RepositoryResolver>>;
  let sourceTimestamp: Date;
  let guidanceFiles: { path: string; content: string }[];
  try {
    const credential = decryptRepositoryCredential(
      prepared.connection.apiTokenEncrypted,
      encryptionKey,
    );
    resolved = await resolver({
      url: prepared.repository.url!,
      ref: prepared.repository.ref!,
      credential,
    });
    sourceTimestamp = new Date(resolved.sourceTimestamp);
    if (!merge || resolved.revision === merge.revision)
      guidanceFiles = await synchronizedSkillFiles(
        db,
        prepared.repository,
        reader,
        {
          url: prepared.repository.url!,
          revision: resolved.revision,
          credential,
        },
      );
    if (!Number.isFinite(sourceTimestamp.getTime()))
      throw new Error("invalid_source_timestamp");
  } catch (error) {
    const errorCode: GitForgeErrorCode =
      error instanceof GitForgeError ? error.code : "git_forge_unavailable";
    const shouldRetry = await db.transaction(async (tx) => {
      await lockWebhookDelivery(tx, data);
      const [delivery] = await tx
        .select()
        .from(gitForgeWebhookDeliveries)
        .where(eq(gitForgeWebhookDeliveries.id, prepared.delivery.id))
        .limit(1)
        .for("update");
      if (!delivery || delivery.status !== "pending") return false;
      const [connection] = await tx
        .select()
        .from(gitForgeConnections)
        .where(eq(gitForgeConnections.id, prepared.connection.id))
        .limit(1)
        .for("update");
      const [repository] = await tx
        .select()
        .from(repositoryConnections)
        .where(eq(repositoryConnections.id, prepared.repository.id))
        .limit(1)
        .for("update");
      const failedAt = new Date();
      if (!selectionIsCurrent(connection, repository)) {
        await tx
          .update(gitForgeWebhookDeliveries)
          .set({
            status: "ignored",
            errorCode: null,
            processedAt: failedAt,
            updatedAt: failedAt,
          })
          .where(eq(gitForgeWebhookDeliveries.id, prepared.delivery.id));
        await tx
          .insert(sessionEvents)
          .values({
            workspaceId: prepared.connection.workspaceId,
            type: "git_forge.webhook_ignored",
            operationKey: `git-forge-webhook:${prepared.delivery.id}:result`,
            payload: {
              connectionId: prepared.connection.id,
              deliveryId: prepared.delivery.deliveryId,
              repositoryConnectionId: prepared.repository.id,
              attempt: prepared.attempt,
              reason: "superseded",
            },
          })
          .onConflictDoNothing({ target: sessionEvents.operationKey });
        await recordAudit(tx, {
          workspaceId: prepared.connection.workspaceId,
          actorId: null,
          action: "git_forge.webhook_ignored",
          targetType: "git_forge_webhook_delivery",
          targetId: prepared.delivery.id,
          requestId: jobId,
          outcome: "ignored",
          metadata: {
            connectionId: prepared.connection.id,
            deliveryId: prepared.delivery.deliveryId,
            repositoryConnectionId: prepared.repository.id,
            attempt: prepared.attempt,
            reason: "superseded",
          },
        });
        return false;
      }
      if (!repositoryObservationMatches(repository!, prepared.repository))
        return deferChangedObservation(tx);
      if (!repository!.pendingUrl || repository!.kind !== "context")
        await tx
          .update(repositoryConnections)
          .set({
            status:
              repository!.currentRevision && !repository!.pendingUrl
                ? "stale"
                : "unavailable",
            refreshGeneration: null,
            errorCode,
            updatedAt: failedAt,
          })
          .where(eq(repositoryConnections.id, repository!.id));
      await tx
        .update(gitForgeConnections)
        .set({ status: "unavailable", errorCode, updatedAt: failedAt })
        .where(eq(gitForgeConnections.id, connection!.id));
      const exhausted = prepared.attempt > gitForgeWebhookRetryLimit;
      await tx
        .update(gitForgeWebhookDeliveries)
        .set({
          status: exhausted ? "failed" : "pending",
          errorCode,
          processedAt: exhausted ? failedAt : null,
          updatedAt: failedAt,
        })
        .where(eq(gitForgeWebhookDeliveries.id, prepared.delivery.id));
      await tx
        .insert(sessionEvents)
        .values({
          workspaceId: prepared.connection.workspaceId,
          type: "repository.unavailable",
          operationKey: `git-forge-webhook:${prepared.delivery.id}:attempt:${prepared.attempt}`,
          payload: {
            connectionId: prepared.connection.id,
            deliveryId: prepared.delivery.deliveryId,
            repositoryConnectionId: prepared.repository.id,
            attempt: prepared.attempt,
            errorCode,
          },
        })
        .onConflictDoNothing({ target: sessionEvents.operationKey });
      await recordAudit(tx, {
        workspaceId: prepared.connection.workspaceId,
        actorId: null,
        action: "git_forge.webhook_processing_failed",
        targetType: "git_forge_webhook_delivery",
        targetId: prepared.delivery.id,
        requestId: jobId,
        outcome: "failed",
        metadata: {
          connectionId: prepared.connection.id,
          deliveryId: prepared.delivery.deliveryId,
          repositoryConnectionId: prepared.repository.id,
          attempt: prepared.attempt,
          errorCode,
        },
      });
      if (exhausted) {
        await tx
          .insert(sessionEvents)
          .values({
            workspaceId: prepared.connection.workspaceId,
            type: "git_forge.webhook_failed",
            operationKey: `git-forge-webhook:${prepared.delivery.id}:result`,
            payload: {
              connectionId: prepared.connection.id,
              deliveryId: prepared.delivery.deliveryId,
              repositoryConnectionId: prepared.repository.id,
              attempt: prepared.attempt,
              reason: "retries_exhausted",
              errorCode,
            },
          })
          .onConflictDoNothing({ target: sessionEvents.operationKey });
        await recordAudit(tx, {
          workspaceId: prepared.connection.workspaceId,
          actorId: null,
          action: "git_forge.webhook_failed",
          targetType: "git_forge_webhook_delivery",
          targetId: prepared.delivery.id,
          requestId: jobId,
          outcome: "failed",
          metadata: {
            connectionId: prepared.connection.id,
            deliveryId: prepared.delivery.deliveryId,
            repositoryConnectionId: prepared.repository.id,
            attempt: prepared.attempt,
            reason: "retries_exhausted",
            errorCode,
          },
        });
      }
      return !exhausted;
    });
    if (shouldRetry === "retry") throw new Error("repository_source_changed");
    if (shouldRetry) throw error;
    return;
  }

  const synchronized = await db.transaction(async (tx) => {
    await lockWebhookDelivery(tx, data);
    const [delivery] = await tx
      .select()
      .from(gitForgeWebhookDeliveries)
      .where(eq(gitForgeWebhookDeliveries.id, prepared.delivery.id))
      .limit(1)
      .for("update");
    if (!delivery || delivery.status !== "pending") return;
    const [connection] = await tx
      .select()
      .from(gitForgeConnections)
      .where(eq(gitForgeConnections.id, prepared.connection.id))
      .limit(1)
      .for("update");
    const [repository] = await tx
      .select()
      .from(repositoryConnections)
      .where(eq(repositoryConnections.id, prepared.repository.id))
      .limit(1)
      .for("update");
    const synchronizedAt = new Date();
    if (!selectionIsCurrent(connection, repository)) {
      await tx
        .update(gitForgeWebhookDeliveries)
        .set({
          status: "ignored",
          errorCode: null,
          processedAt: synchronizedAt,
          updatedAt: synchronizedAt,
        })
        .where(eq(gitForgeWebhookDeliveries.id, prepared.delivery.id));
      await tx
        .insert(sessionEvents)
        .values({
          workspaceId: prepared.connection.workspaceId,
          type: "git_forge.webhook_ignored",
          operationKey: `git-forge-webhook:${prepared.delivery.id}:result`,
          payload: {
            connectionId: prepared.connection.id,
            deliveryId: prepared.delivery.deliveryId,
            repositoryConnectionId: prepared.repository.id,
            attempt: prepared.attempt,
            reason: "superseded",
          },
        })
        .onConflictDoNothing({ target: sessionEvents.operationKey });
      await recordAudit(tx, {
        workspaceId: prepared.connection.workspaceId,
        actorId: null,
        action: "git_forge.webhook_ignored",
        targetType: "git_forge_webhook_delivery",
        targetId: prepared.delivery.id,
        requestId: jobId,
        outcome: "ignored",
        metadata: {
          connectionId: prepared.connection.id,
          deliveryId: prepared.delivery.deliveryId,
          repositoryConnectionId: prepared.repository.id,
          attempt: prepared.attempt,
          reason: "superseded",
        },
      });
      return false;
    }
    if (
      !repositoryObservationMatches(repository!, prepared.repository) ||
      (merge && resolved.revision !== merge.revision)
    )
      return deferChangedObservation(tx);
    const requester = merge
      ? await authorizeReviewWebhook(
          tx,
          repository!,
          merge.review,
          encryptionKey,
        )
      : undefined;
    if (
      !merge &&
      !(await verifyRepositoryAccess(
        tx,
        undefined,
        prepared.connection.workspaceId,
        { encryptionKey },
      ))
    )
      throw new Error("Repository access unavailable");
    await persistBranchRevision(
      tx,
      repository!,
      resolved,
      prepared.delivery.id,
      synchronizedAt,
      guidanceFiles,
      undefined,
      requester,
    );
    await tx
      .update(gitForgeConnections)
      .set({ status: "current", errorCode: null, updatedAt: synchronizedAt })
      .where(eq(gitForgeConnections.id, connection!.id));
    await tx
      .update(gitForgeWebhookDeliveries)
      .set({
        status: "processed",
        errorCode: null,
        eventKind: prepared.eventKind,
        repositoryId: String(prepared.event.repositoryId),
        ref: prepared.event.ref,
        beforeRevision: prepared.event.before,
        afterRevision: prepared.event.after,
        processedAt: synchronizedAt,
        updatedAt: synchronizedAt,
      })
      .where(eq(gitForgeWebhookDeliveries.id, prepared.delivery.id));
    await tx
      .update(jobOutbox)
      .set({ dispatchedAt: null })
      .where(
        and(
          eq(jobOutbox.queue, "git-forge-webhook"),
          sql`${jobOutbox.payload} ->> 'connectionId' = ${prepared.connection.id}`,
          sql`${jobOutbox.payload} ->> 'deliveryId' in (
        select ${gitForgeWebhookDeliveries.deliveryId}
        from ${gitForgeWebhookDeliveries}
        where ${gitForgeWebhookDeliveries.connectionId} = ${prepared.connection.id}
          and (${gitForgeWebhookDeliveries.eventKind} = 'pull_request' or (${gitForgeWebhookDeliveries.eventKind} is null and ${gitForgeWebhookDeliveries.event} = 'pull_request'))
          and ${gitForgeWebhookDeliveries.status} = 'pending'
      )`,
        ),
      );
    await tx
      .insert(sessionEvents)
      .values({
        workspaceId: prepared.connection.workspaceId,
        type: "repository.synchronized",
        operationKey: `git-forge-webhook:${prepared.delivery.id}:result`,
        payload: {
          connectionId: prepared.connection.id,
          deliveryId: prepared.delivery.deliveryId,
          repositoryConnectionId: prepared.repository.id,
          attempt: prepared.attempt,
          revision: resolved.revision,
          sourceTimestamp: resolved.sourceTimestamp,
        },
      })
      .onConflictDoNothing({ target: sessionEvents.operationKey });
    await recordAudit(tx, {
      workspaceId: prepared.connection.workspaceId,
      actorId: null,
      action: "git_forge.webhook_processed",
      targetType: "git_forge_webhook_delivery",
      targetId: prepared.delivery.id,
      requestId: jobId,
      outcome: "succeeded",
      metadata: {
        connectionId: prepared.connection.id,
        deliveryId: prepared.delivery.deliveryId,
        repositoryConnectionId: prepared.repository.id,
        attempt: prepared.attempt,
        revision: resolved.revision,
      },
    });
    return true;
  });
  if (synchronized === "retry") throw new Error("repository_source_changed");
  if (!synchronized || !reader) return;
  await reconcilePendingMerges(
    db,
    prepared.connection,
    prepared.event,
    jobId,
    resolver,
    encryptionKey,
    reader,
  );
}

async function reconcilePendingMerges(
  db: Database,
  connection: typeof gitForgeConnections.$inferSelect,
  push: { repositoryId: number; ref: string; after: string | null },
  jobId: string,
  resolver: RepositoryResolver,
  encryptionKey: string,
  reader?: RepositorySnapshotReader,
) {
  const webhookAdapter = getGitForgeWebhookAdapter(
    parseGitForgeType(connection.provider),
  );
  const pendingDeliveries = await db
    .select({
      deliveryId: gitForgeWebhookDeliveries.deliveryId,
      event: gitForgeWebhookDeliveries.event,
      rawBody: gitForgeWebhookDeliveries.rawBody,
    })
    .from(gitForgeWebhookDeliveries)
    .where(
      and(
        eq(gitForgeWebhookDeliveries.connectionId, connection.id),
        eq(gitForgeWebhookDeliveries.status, "pending"),
        sql`(${gitForgeWebhookDeliveries.eventKind} = 'pull_request' or (${gitForgeWebhookDeliveries.eventKind} is null and ${gitForgeWebhookDeliveries.event} = 'pull_request'))`,
      ),
    );
  for (const pending of pendingDeliveries) {
    let payload: unknown;
    try {
      payload = JSON.parse(pending.rawBody) as unknown;
    } catch {
      continue;
    }
    if (webhookAdapter.classifyEvent(pending.event, payload) !== "pull_request")
      continue;
    let event: GitForgePullRequestEvent;
    try {
      event = webhookAdapter.normalizePullRequestEvent(payload);
    } catch {
      continue;
    }
    if (
      event.repositoryId === push.repositoryId &&
      event.pullRequest.base.ref === push.ref.replace(/^refs\/heads\//, "") &&
      event.pullRequest.mergeRevision === push.after
    ) {
      await processForgejoReviewWebhookDelivery(
        db,
        {
          connectionId: connection.id,
          deliveryId: pending.deliveryId,
        },
        jobId,
        resolver,
        encryptionKey,
        reader,
      );
    }
  }
}

export async function processContextDraftPublication(
  db: Database,
  input: ContextDraftPublicationJob,
  jobId: string,
  reader: RepositorySnapshotReader,
  publisher: RepositoryDraftPublisher,
  encryptionKey: string,
  resolver?: RepositoryResolver,
  providerFactory?: GitForgeProviderFactory,
) {
  const data = contextDraftPublicationJobSchema.parse(input);
  const operationKey = `context-draft-publish:${data.operationId}`;
  const preparedKey = `${operationKey}:prepared`;
  const draftLock = `draft:${data.draftId}`;
  async function retryAfterDenial(
    tx: Transaction,
    phase: "before_prepare" | "before_write",
  ) {
    if (!data.suggestionId) return {};
    const [previous] = await tx
      .select({ payload: sessionEvents.payload })
      .from(sessionEvents)
      .where(eq(sessionEvents.operationKey, preparedKey));
    const confirmedPreWrite =
      phase === "before_prepare"
        ? !previous
        : previous?.payload.repeated === false;
    if (!confirmedPreWrite) return {};
    const retryRequestId = crypto.randomUUID();
    await tx.insert(sessionEvents).values({
      workspaceId: data.workspaceId,
      type: "suggestion.publication_retry_available",
      operationKey: `suggestion-publication-retry:${retryRequestId}`,
      payload: { suggestionId: data.suggestionId, draftId: data.draftId },
    });
    return { retryRequestId };
  }
  const prepared = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${draftLock}))`);
    const [completed] = await tx
      .select({ id: sessionEvents.id })
      .from(sessionEvents)
      .where(eq(sessionEvents.operationKey, operationKey))
      .limit(1);
    if (completed) return null;
    const access = await loadWorkspaceAccess(
      tx,
      data.requestedByUserId,
      data.workspaceId,
      { forUpdate: true },
    );
    const [workspace] = await tx
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, data.workspaceId))
      .limit(1);
    const [draft] = await tx
      .select()
      .from(contextDrafts)
      .where(
        and(
          eq(contextDrafts.id, data.draftId),
          eq(contextDrafts.workspaceId, data.workspaceId),
        ),
      )
      .limit(1);
    if (
      draft?.artifact.type === "story" ||
      draft?.path.startsWith("context/product/")
    )
      data.action = "product.use";
    const decision = decideWorkspaceAction(
      access?.roles ?? null,
      access?.capabilities ?? [],
      data.action,
      access?.archived,
    );
    const [connection] = draft
      ? await tx
          .select()
          .from(repositoryConnections)
          .where(eq(repositoryConnections.id, draft.connectionId))
          .limit(1)
      : [];
    const [forgejoConnection] = connection?.gitForgeConnectionId
      ? await tx
          .select()
          .from(gitForgeConnections)
          .where(eq(gitForgeConnections.id, connection.gitForgeConnectionId))
          .limit(1)
      : [];
    const [author] = await tx
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, data.requestedByUserId))
      .limit(1);
    const publication = workspace
      ? decideContextPublication(workspace.contextPublicationMode)
      : null;
    const reviewProviderValid =
      publication?.outcome !== "approval_required" ||
      Boolean(
        connection?.gitForgeConnectionId &&
        connection.fullName &&
        connection.defaultBranch &&
        forgejoConnection?.status === "current",
      );
    const valid =
      decision.outcome === "allow" &&
      publication &&
      (!data.publicationMode ||
        workspace?.contextPublicationMode === data.publicationMode) &&
      draft?.status === "publishing" &&
      draft.publicationOperationId === data.operationId &&
      connection?.kind === "context" &&
      !connection.deletedAt &&
      !connection.pendingUrl &&
      draftSourceMatches(draft, connection) &&
      (connection.currentRevision === draft.baseRevision ||
        workspace?.contextPublicationMode === "direct") &&
      connection.url &&
      connection.ref &&
      draft.publishRequestedAt &&
      author &&
      reviewProviderValid &&
      (await verifyRepositoryAccess(
        tx,
        data.requestedByUserId,
        data.workspaceId,
        { writeUrl: connection.url, encryptionKey },
      ));
    if (valid) {
      if (data.suggestionId)
        await tx
          .insert(sessionEvents)
          .values({
            workspaceId: data.workspaceId,
            type: "context_draft.publication_prepared",
            operationKey: preparedKey,
            payload: { repeated: false },
          })
          .onConflictDoUpdate({
            target: sessionEvents.operationKey,
            set: { payload: { repeated: true } },
          });
      return {
        draft,
        connection,
        forgejoConnection:
          workspace!.contextPublicationMode === "forge_review"
            ? forgejoConnection
            : undefined,
        mode: workspace!.contextPublicationMode,
        author,
        capabilities: access!.capabilities as Capability[],
      };
    }
    const reason =
      decision.outcome !== "allow"
        ? decision.reason
        : connection?.pendingUrl &&
            !connection.deletedAt &&
            connection.currentRevision === draft?.baseRevision
          ? "repository_change_pending"
          : connection?.currentRevision !== draft?.baseRevision ||
              !connection ||
              !draft ||
              !draftSourceMatches(draft, connection)
            ? "stale_base"
            : "superseded";
    const active =
      draft?.status === "publishing" &&
      draft.publicationOperationId === data.operationId;
    const retry = active ? await retryAfterDenial(tx, "before_prepare") : {};
    if (active && draft)
      await tx
        .update(contextDrafts)
        .set({
          status: reason === "stale_base" ? "stale" : "draft",
          ...(reason === "repository_change_pending" && {
            publicationError: reason,
          }),
          conflictRevision:
            reason === "stale_base"
              ? (connection?.currentRevision ?? null)
              : draft.conflictRevision,
          updatedAt: new Date(),
        })
        .where(eq(contextDrafts.id, draft.id));
    await tx
      .insert(sessionEvents)
      .values({
        workspaceId: data.workspaceId,
        type:
          reason === "stale_base"
            ? "context_draft.stale"
            : "context_draft.publication_denied",
        operationKey,
        payload: {
          draftId: data.draftId,
          operationId: data.operationId,
          reason,
          ...retry,
        },
      })
      .onConflictDoNothing({ target: sessionEvents.operationKey });
    await recordAudit(tx, {
      workspaceId: data.workspaceId,
      actorId: data.requestedByUserId,
      action: data.action,
      targetType: "context_draft",
      targetId: data.draftId,
      requestId: jobId,
      outcome: "denied",
      metadata: { operationId: data.operationId, reason },
    });
    return null;
  });
  if (!prepared) return;

  const credential = prepared.connection.credentialEncrypted
    ? decryptRepositoryCredential(
        prepared.connection.credentialEncrypted,
        encryptionKey,
      )
    : undefined;
  const snapshot = await reader(
    omitUndefined({
      url: prepared.connection.url!,
      revision: prepared.draft.baseRevision,
      credential,
    }),
  );
  if (snapshot.revision !== prepared.draft.baseRevision)
    throw new Error("revision_mismatch");
  const errors = validateContextDraft(
    snapshot.files,
    prepared.draft.path,
    prepared.draft.renderedMarkdown,
    prepared.capabilities,
  );
  const noChanges =
    !data.reviewUpdate &&
    prepared.draft.baseContent === prepared.draft.renderedMarkdown;
  if (errors.length > 0 || noChanges) {
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${draftLock}))`,
      );
      const [completed] = await tx
        .select({ id: sessionEvents.id })
        .from(sessionEvents)
        .where(eq(sessionEvents.operationKey, operationKey))
        .limit(1);
      if (completed) return;
      await tx
        .update(contextDrafts)
        .set({ status: "draft", updatedAt: new Date() })
        .where(
          and(
            eq(contextDrafts.id, data.draftId),
            eq(contextDrafts.publicationOperationId, data.operationId),
          ),
        );
      const errorCode = noChanges ? "no_changes" : "validation_failed";
      await tx.insert(sessionEvents).values({
        workspaceId: data.workspaceId,
        type: "context_draft.validation_failed",
        operationKey,
        payload: {
          draftId: data.draftId,
          operationId: data.operationId,
          errorCode,
          errors,
        },
      });
      await recordAudit(tx, {
        workspaceId: data.workspaceId,
        actorId: data.requestedByUserId,
        action: "context_draft.publication_failed",
        targetType: "context_draft",
        targetId: data.draftId,
        requestId: jobId,
        outcome: "failed",
        metadata: { operationId: data.operationId, errorCode },
      });
    });
    return;
  }

  try {
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${draftLock}))`,
      );
      const [completed] = await tx
        .select({ id: sessionEvents.id })
        .from(sessionEvents)
        .where(eq(sessionEvents.operationKey, operationKey))
        .limit(1);
      if (completed) return;
      const access = await loadWorkspaceAccess(
        tx,
        data.requestedByUserId,
        data.workspaceId,
        { forUpdate: true },
      );
      const decision = decideWorkspaceAction(
        access?.roles ?? null,
        access?.capabilities ?? [],
        data.action,
        access?.archived,
      );
      const [workspace] = await tx
        .select()
        .from(workspaces)
        .where(eq(workspaces.id, data.workspaceId))
        .limit(1);
      const [forgejoConnection] = prepared.forgejoConnection
        ? await tx
            .select()
            .from(gitForgeConnections)
            .where(eq(gitForgeConnections.id, prepared.forgejoConnection.id))
            .limit(1)
            .for("update")
        : [];
      const [connection] = await tx
        .select()
        .from(repositoryConnections)
        .where(eq(repositoryConnections.id, prepared.connection.id))
        .limit(1)
        .for("update");
      const [draft] = await tx
        .select()
        .from(contextDrafts)
        .where(eq(contextDrafts.id, data.draftId))
        .limit(1)
        .for("update");
      const stillCurrent =
        decision.outcome === "allow" &&
        workspace?.contextPublicationMode === prepared.mode &&
        draft?.status === "publishing" &&
        draft.publicationOperationId === data.operationId &&
        connection &&
        draftSourceMatches(draft, connection) &&
        repositorySourceMatches(connection, prepared.connection) &&
        !connection.deletedAt &&
        !connection.pendingUrl &&
        connection.currentRevision === prepared.connection.currentRevision &&
        (!prepared.forgejoConnection ||
          (forgejoConnection?.generation ===
            prepared.forgejoConnection.generation &&
            forgejoConnection.status === "current")) &&
        validateContextDraft(
          snapshot.files,
          prepared.draft.path,
          prepared.draft.renderedMarkdown,
          access?.capabilities ?? [],
        ).length === 0 &&
        (await verifyRepositoryAccess(
          tx,
          data.requestedByUserId,
          data.workspaceId,
          { writeUrl: connection.url!, encryptionKey },
        ));
      if (!stillCurrent) {
        const reason =
          decision.outcome !== "allow"
            ? decision.reason
            : connection?.pendingUrl &&
                !connection.deletedAt &&
                connection.currentRevision === prepared.draft.baseRevision
              ? "repository_change_pending"
              : "superseded";
        const retry =
          draft?.status === "publishing" &&
          draft.publicationOperationId === data.operationId
            ? await retryAfterDenial(tx, "before_write")
            : {};
        await tx
          .update(contextDrafts)
          .set({
            status:
              connection?.currentRevision !== prepared.draft.baseRevision
                ? "stale"
                : "draft",
            ...(reason === "repository_change_pending" && {
              publicationError: reason,
            }),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(contextDrafts.id, data.draftId),
              eq(contextDrafts.publicationOperationId, data.operationId),
            ),
          );
        await tx
          .insert(sessionEvents)
          .values({
            workspaceId: data.workspaceId,
            type: "context_draft.publication_denied",
            operationKey,
            payload: {
              draftId: data.draftId,
              operationId: data.operationId,
              reason,
              ...retry,
            },
          })
          .onConflictDoNothing({ target: sessionEvents.operationKey });
        await recordAudit(tx, {
          workspaceId: data.workspaceId,
          actorId: data.requestedByUserId,
          action: data.action,
          targetType: "context_draft",
          targetId: data.draftId,
          requestId: jobId,
          outcome: "denied",
          metadata: { operationId: data.operationId, reason },
        });
        return;
      }
      // These row locks also fence normal membership, policy, provider and source mutations.
      // Keep them through the authoritative Git write and receipt, not just the permission read.
      const update = data.reviewUpdate;
      const [previous] = update
        ? await tx
            .select()
            .from(contextDrafts)
            .where(
              and(
                eq(contextDrafts.id, update.draftId),
                eq(contextDrafts.workspaceId, data.workspaceId),
              ),
            )
            .for("update")
        : [];
      const [reviewToUpdate] = previous
        ? await tx
            .select()
            .from(contextReviews)
            .where(eq(contextReviews.draftId, previous.id))
            .orderBy(desc(contextReviews.generation))
            .limit(1)
            .for("update")
        : [];
      const observedHead =
        reviewToUpdate?.state === "stale" &&
        reviewToUpdate.errorCode === "head_changed" &&
        reviewToUpdate.errorDetails?.target === draft.baseRevision &&
        typeof reviewToUpdate.errorDetails.head === "string"
          ? reviewToUpdate.errorDetails.head
          : null;
      if (
        update &&
        (prepared.mode !== "forge_review" ||
          !previous ||
          previous.status !== "reviewing" ||
          previous.connectionId !== connection.id ||
          previous.path !== draft.path ||
          previous.artifact.id !== draft.artifact.id ||
          !reviewToUpdate ||
          !(
            ["open", "approved"].includes(reviewToUpdate.state) ||
            observedHead ||
            (reviewToUpdate.state === "stale" &&
              reviewToUpdate.errorCode === "target_changed")
          ) ||
          reviewToUpdate.externalPullRequestId === null ||
          reviewToUpdate.gitForgeConnectionId !== forgejoConnection?.id ||
          reviewToUpdate.headRevision !== update.head ||
          previous.renderedMarkdown === draft.renderedMarkdown ||
          !isDraftReviewBranch(reviewToUpdate.headBranch) ||
          reviewToUpdate.headBranch === reviewToUpdate.targetBranch)
      )
        throw new RepositoryPublicationError("publication_conflict");
      const provider =
        reviewToUpdate && forgejoConnection
          ? providerFactory?.(
              parseGitForgeType(forgejoConnection.provider),
              forgejoConnection.baseUrl,
              decryptRepositoryCredential(
                forgejoConnection.apiTokenEncrypted,
                encryptionKey,
              ).token,
            )
          : undefined;
      if (reviewToUpdate && forgejoConnection) {
        if (
          !provider?.getPullRequest ||
          !connection.fullName ||
          !reviewToUpdate.pullRequestNumber
        )
          throw new RepositoryPublicationError("repository_unavailable");
        const pull = await provider.getPullRequest(
          connection.fullName,
          reviewToUpdate.pullRequestNumber,
        );
        if (
          !pull ||
          pull.state !== "open" ||
          pull.merged ||
          pull.headRef !== reviewToUpdate.headBranch ||
          pull.baseRef !== reviewToUpdate.targetBranch ||
          (observedHead &&
            (pull.headSha !== observedHead ||
              pull.baseSha !== draft.baseRevision))
        )
          throw new RepositoryPublicationError("publication_conflict");
      }
      if (
        reviewToUpdate &&
        !(await verifyRepositoryAccess(
          tx,
          data.requestedByUserId,
          data.workspaceId,
          { writeUrl: connection.url!, encryptionKey },
        ))
      )
        throw new RepositoryPublicationError("repository_unavailable");
      const author = werkliCommitAuthor(prepared.author.name);
      const result = await publisher({
        url: connection.url!,
        ref: reviewToUpdate?.headBranch ?? connection.ref!,
        revision: update?.head ?? prepared.draft.baseRevision,
        ...(reviewToUpdate &&
          reviewToUpdate.targetRevision !== draft.baseRevision &&
          draft.baseRevision !== update?.head && {
            reviewTargetRevision: draft.baseRevision,
          }),
        credential,
        draftId: prepared.draft.id,
        operationId: data.operationId,
        path: prepared.draft.path,
        content: prepared.draft.renderedMarkdown,
        authoredAt: prepared.draft.publishRequestedAt!.toISOString(),
        authorName: author.name,
        authorEmail: author.email,
        advanceSource: Boolean(update) || prepared.mode === "direct",
      });
      if (observedHead && result.revision !== observedHead)
        throw new RepositoryPublicationError("publication_conflict");
      if (
        result.path !== prepared.draft.path ||
        result.content !== prepared.draft.renderedMarkdown
      )
        throw new Error("published_readback_mismatch");
      if (reviewToUpdate && previous) {
        const priorApproval = observedHead ? reviewToUpdate.errorDetails : null;
        const reviewer =
          typeof priorApproval?.approvedBy === "string" &&
          typeof priorApproval.approvedAt === "string"
            ? {
                by: priorApproval.approvedBy,
                at: new Date(priorApproval.approvedAt),
              }
            : { by: reviewToUpdate.approvedBy, at: reviewToUpdate.approvedAt };
        const retainedApproval =
          reviewer.by &&
          (await provider?.hasPullRequestApproval?.(
            connection.fullName!,
            reviewToUpdate.pullRequestNumber!,
            reviewer.by,
          ));
        await tx
          .update(contextReviews)
          .set({
            headRevision: result.revision,
            errorCode: null,
            errorMessage: null,
            errorDetails: null,
            targetRevision: draft.baseRevision,
            state: retainedApproval ? "approved" : "open",
            approvedBy: retainedApproval ? reviewer.by : null,
            approvedAt: retainedApproval ? reviewer.at : null,
            updatedAt: new Date(),
          })
          .where(eq(contextReviews.id, reviewToUpdate.id));
        await tx
          .update(contextDrafts)
          .set({
            artifact: draft.artifact,
            renderedMarkdown: draft.renderedMarkdown,
            baseContent: draft.baseContent,
            baseRevision: draft.baseRevision,
            lastSavedByUserId: data.requestedByUserId,
            updatedAt: new Date(),
          })
          .where(eq(contextDrafts.id, previous.id));
        await tx
          .update(contextDrafts)
          .set({
            status: "reviewing",
            branch: reviewToUpdate.headBranch,
            updatedAt: new Date(),
          })
          .where(eq(contextDrafts.id, draft.id));
        const metadata = {
          reviewDraftNumber: previous.number,
          reviewId: reviewToUpdate.id,
          previousHead: update!.head,
          head: result.revision,
        };
        await tx.insert(sessionEvents).values({
          workspaceId: data.workspaceId,
          type: "context_review.updated",
          operationKey,
          payload: metadata,
        });
        await recordAudit(tx, {
          workspaceId: data.workspaceId,
          actorId: data.requestedByUserId,
          action: "context_review.updated",
          targetType: "context_review",
          targetId: reviewToUpdate.id,
          requestId: jobId,
          outcome: "succeeded",
          metadata,
        });
        return;
      }
      if (prepared.mode === "direct") {
        await tx
          .update(repositoryConnections)
          .set({
            currentRevision: result.revision,
            sourceTimestamp: prepared.draft.publishRequestedAt!,
            status: "current",
            synchronizedAt: new Date(),
            errorCode: null,
            updatedAt: new Date(),
          })
          .where(eq(repositoryConnections.id, prepared.connection.id));
        await tx
          .insert(repositoryRevisions)
          .values({
            connectionId: prepared.connection.id,
            operationId: data.operationId,
            revision: result.revision,
            url: prepared.connection.url!,
            ref: result.branch,
            sourceGeneration: prepared.connection.sourceGeneration,
            sourceTimestamp: prepared.draft.publishRequestedAt!,
            synchronizedAt: new Date(),
          })
          .onConflictDoNothing({ target: repositoryRevisions.operationId });
        await recordPublishedContextDraft(tx, connection!, {
          requestedByUserId: data.requestedByUserId,
          action: data.action,
          draftId: data.draftId,
          branch: result.branch,
          revision: result.revision,
          markdown: result.content,
          publishedAt: new Date(),
        });
        await tx.insert(sessionEvents).values({
          workspaceId: data.workspaceId,
          type: "context_draft.published",
          operationKey,
          payload: {
            draftId: data.draftId,
            operationId: data.operationId,
            branch: result.branch,
            revision: result.revision,
            path: result.path,
          },
        });
        await recordAudit(tx, {
          workspaceId: data.workspaceId,
          actorId: data.requestedByUserId,
          action: "context_draft.published",
          targetType: "context_draft",
          targetId: data.draftId,
          requestId: jobId,
          outcome: "succeeded",
          metadata: {
            operationId: data.operationId,
            branch: result.branch,
            revision: result.revision,
            path: result.path,
          },
        });
        return;
      }
      const [review] = await tx
        .insert(contextReviews)
        .values({
          workspaceId: data.workspaceId,
          draftId: data.draftId,
          connectionId: prepared.connection.id,
          gitForgeConnectionId: prepared.forgejoConnection!.id,
          operationId: data.operationId,
          generation: 1,
          targetBranch: prepared.connection.defaultBranch!,
          targetRevision: prepared.draft.baseRevision,
          headBranch: result.branch,
          headRevision: result.revision,
        })
        .onConflictDoNothing({ target: contextReviews.operationId })
        .returning();
      if (!review) return;
      await tx
        .update(contextDrafts)
        .set({
          status: "reviewing",
          branch: result.branch,
          updatedAt: new Date(),
        })
        .where(eq(contextDrafts.id, data.draftId));
      await tx
        .insert(jobOutbox)
        .values({
          id: review.id,
          queue: "context-review-open",
          payload: {
            workspaceId: data.workspaceId,
            draftId: data.draftId,
            reviewId: review.id,
            generation: review.generation,
            operationId: data.operationId,
            requestedByUserId: data.requestedByUserId,
            action: data.action,
          },
        })
        .onConflictDoNothing({ target: jobOutbox.id });
      await tx.insert(sessionEvents).values({
        workspaceId: data.workspaceId,
        type: "context_draft.review_requested",
        operationKey,
        payload: {
          draftId: data.draftId,
          reviewId: review.id,
          operationId: data.operationId,
          branch: result.branch,
          revision: result.revision,
          targetBranch: review.targetBranch,
          targetRevision: review.targetRevision,
        },
      });
      await recordAudit(tx, {
        workspaceId: data.workspaceId,
        actorId: data.requestedByUserId,
        action: "context_draft.review_requested",
        targetType: "context_draft",
        targetId: data.draftId,
        requestId: jobId,
        outcome: "succeeded",
        metadata: {
          reviewId: review.id,
          operationId: data.operationId,
          branch: result.branch,
          revision: result.revision,
          targetBranch: review.targetBranch,
          targetRevision: review.targetRevision,
        },
      });
    });
  } catch (error) {
    if (!(error instanceof RepositoryPublicationError)) throw error;
    const parsed = publicationFailureCodeSchema.safeParse(error.code);
    const failureCode =
      parsed.success ||
      [
        "internal_error",
        "invalid_request",
        "unauthorized",
        "revision_not_found",
        "snapshot_too_large",
        "repository_publication_unavailable",
      ].includes(error.code)
        ? error.code
        : "publication_rejected";
    const head = resolver
      ? await checkContextBranch(
          db,
          prepared.connection.id,
          resolver,
          encryptionKey,
          reader,
        )
      : null;
    const outcome = draftAfterBranchCheck(
      head,
      prepared.draft.baseRevision,
      failureCode,
    );
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${draftLock}))`,
      );
      const inserted = await tx
        .insert(sessionEvents)
        .values({
          workspaceId: data.workspaceId,
          type:
            outcome.status === "stale"
              ? "context_draft.stale"
              : "context_draft.publication_failed",
          operationKey,
          payload: {
            draftId: data.draftId,
            operationId: data.operationId,
            reason: failureCode,
          },
        })
        .onConflictDoNothing({ target: sessionEvents.operationKey })
        .returning({ id: sessionEvents.id });
      if (inserted.length === 0) return;
      await tx
        .update(contextDrafts)
        .set({
          ...outcome,
          publicationFailureCode: failureCode,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(contextDrafts.id, data.draftId),
            eq(contextDrafts.publicationOperationId, data.operationId),
          ),
        );
      await recordAudit(tx, {
        workspaceId: data.workspaceId,
        actorId: data.requestedByUserId,
        action: "context_draft.publication_failed",
        targetType: "context_draft",
        targetId: data.draftId,
        requestId: jobId,
        outcome: "failed",
        metadata: { operationId: data.operationId, errorCode: failureCode },
      });
    });
  }
}

export async function processContextReviewOpening(
  db: Database,
  input: ContextReviewOpeningJob,
  jobId: string,
  providerFactory: GitForgeProviderFactory,
  encryptionKey: string,
) {
  const data = contextReviewOpeningJobSchema.parse(input);
  const operationKey = `context-review-open:${data.operationId}`;
  const reviewLock = `context-review:${data.reviewId}`;
  const prepared = await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${reviewLock}))`,
    );
    const [completed] = await tx
      .select({ id: sessionEvents.id })
      .from(sessionEvents)
      .where(eq(sessionEvents.operationKey, operationKey))
      .limit(1);
    if (completed) return null;
    const access = await loadWorkspaceAccess(
      tx,
      data.requestedByUserId,
      data.workspaceId,
      { forUpdate: true },
    );
    const [workspace] = await tx
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, data.workspaceId))
      .limit(1);
    const [review] = await tx
      .select()
      .from(contextReviews)
      .where(
        and(
          eq(contextReviews.id, data.reviewId),
          eq(contextReviews.workspaceId, data.workspaceId),
        ),
      )
      .limit(1);
    const [draft] = review
      ? await tx
          .select()
          .from(contextDrafts)
          .where(eq(contextDrafts.id, review.draftId))
          .limit(1)
      : [];
    if (
      draft?.artifact.type === "story" ||
      draft?.path.startsWith("context/product/")
    )
      data.action = "product.use";
    const decision = decideWorkspaceAction(
      access?.roles ?? null,
      access?.capabilities ?? [],
      data.action,
      access?.archived,
    );
    const [repository] = review
      ? await tx
          .select()
          .from(repositoryConnections)
          .where(eq(repositoryConnections.id, review.connectionId))
          .limit(1)
      : [];
    const [forgejoConnection] = review
      ? await tx
          .select()
          .from(gitForgeConnections)
          .where(eq(gitForgeConnections.id, review.gitForgeConnectionId))
          .limit(1)
      : [];
    if (review?.externalPullRequestId) return null;
    const valid =
      decision.outcome === "allow" &&
      workspace?.contextPublicationMode === "forge_review" &&
      review?.generation === data.generation &&
      review.operationId === data.operationId &&
      draft?.id === data.draftId &&
      draft.status === "reviewing" &&
      draft.publicationOperationId === data.operationId &&
      draft.branch === review.headBranch &&
      repository?.kind === "context" &&
      !repository.deletedAt &&
      !repository.pendingUrl &&
      draftSourceMatches(draft, repository) &&
      repository.currentRevision === review.targetRevision &&
      repository.gitForgeConnectionId === forgejoConnection?.id &&
      repository.fullName &&
      repository.defaultBranch === review.targetBranch &&
      forgejoConnection.status === "current";
    if (valid) return { draft, forgejoConnection, repository, review };
    if (review)
      await tx
        .update(contextReviews)
        .set({ state: "stale", updatedAt: new Date() })
        .where(eq(contextReviews.id, review.id));
    await tx
      .insert(sessionEvents)
      .values({
        workspaceId: data.workspaceId,
        type: "context_review.opening_denied",
        operationKey,
        payload: {
          draftId: data.draftId,
          reviewId: data.reviewId,
          operationId: data.operationId,
          reason: decision.outcome === "allow" ? "superseded" : decision.reason,
        },
      })
      .onConflictDoNothing({ target: sessionEvents.operationKey });
    await recordAudit(tx, {
      workspaceId: data.workspaceId,
      actorId: data.requestedByUserId,
      action: data.action,
      targetType: "context_review",
      targetId: data.reviewId,
      requestId: jobId,
      outcome: "denied",
      metadata: {
        operationId: data.operationId,
        reason: decision.outcome === "allow" ? "superseded" : decision.reason,
      },
    });
    return null;
  });
  if (!prepared) return;

  const authorizedToOpen = await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${reviewLock}))`,
    );
    const access = await loadWorkspaceAccess(
      tx,
      data.requestedByUserId,
      data.workspaceId,
      { forUpdate: true },
    );
    const decision = decideWorkspaceAction(
      access?.roles ?? null,
      access?.capabilities ?? [],
      data.action,
      access?.archived,
    );
    const writeAccess =
      decision.outcome === "allow" &&
      (await repositoryWriteAccess(
        tx,
        data.requestedByUserId,
        data.workspaceId,
        { writeUrl: prepared.repository.url!, encryptionKey },
      ));
    if (writeAccess) return writeAccess;
    const reason =
      decision.outcome === "allow" ? "repository_unavailable" : decision.reason;
    await tx
      .update(contextReviews)
      .set({ state: "stale", updatedAt: new Date() })
      .where(
        and(
          eq(contextReviews.id, data.reviewId),
          eq(contextReviews.generation, data.generation),
          isNull(contextReviews.externalPullRequestId),
        ),
      );
    await tx
      .insert(sessionEvents)
      .values({
        workspaceId: data.workspaceId,
        type: "context_review.opening_denied",
        operationKey,
        payload: {
          draftId: data.draftId,
          reviewId: data.reviewId,
          operationId: data.operationId,
          reason,
        },
      })
      .onConflictDoNothing({ target: sessionEvents.operationKey });
    await recordAudit(tx, {
      workspaceId: data.workspaceId,
      actorId: data.requestedByUserId,
      action: data.action,
      targetType: "context_review",
      targetId: data.reviewId,
      requestId: jobId,
      outcome: "denied",
      metadata: { operationId: data.operationId, reason },
    });
    return false;
  });
  if (!authorizedToOpen) return;

  let pullRequest: Awaited<
    ReturnType<GitForgeCoreProvider["ensurePullRequest"]>
  >;
  try {
    const author =
      authorizedToOpen.personalProvider ??
      providerFactory(
        parseGitForgeType(prepared.forgejoConnection.provider),
        prepared.forgejoConnection.baseUrl,
        decryptRepositoryCredential(
          prepared.forgejoConnection.apiTokenEncrypted,
          encryptionKey,
        ).token,
      );
    const [requester] = prepared.forgejoConnection.managed
      ? await db
          .select({ name: users.name })
          .from(users)
          .where(eq(users.id, data.requestedByUserId))
      : [];
    pullRequest = await author.ensurePullRequest({
      fullName: prepared.repository.fullName!,
      title: `Werkli context review: ${prepared.draft.artifact.title}`,
      body: `Review the Werkli context draft at \`${prepared.draft.path}\`.\n\n${pullRequestAttribution(requester?.name)}`,
      head: prepared.review.headBranch,
      base: prepared.review.targetBranch,
      operationId: prepared.review.operationId,
      beforeCreate: async () => {
        const access = await loadWorkspaceMembership(
          db,
          data.requestedByUserId,
          data.workspaceId,
        );
        if (
          !access ||
          decideWorkspaceAction(
            access.roles,
            access.capabilities,
            data.action,
            access.archived,
          ).outcome !== "allow" ||
          !(await verifyRepositoryAccess(
            db,
            data.requestedByUserId,
            data.workspaceId,
            { writeUrl: prepared.repository.url!, encryptionKey },
          ))
        )
          throw new GitForgeError("git_forge_unavailable");
      },
    });
    if (
      pullRequest.head.ref !== prepared.review.headBranch ||
      pullRequest.head.revision !== prepared.review.headRevision ||
      pullRequest.base.ref !== prepared.review.targetBranch
    )
      throw new GitForgeError("git_forge_unavailable");
  } catch (error) {
    const errorCode =
      error instanceof GitForgeError ? error.code : "git_forge_unavailable";
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${reviewLock}))`,
      );
      await tx
        .update(contextReviews)
        .set({
          state: "unavailable",
          errorCode,
          errorMessage: "Git forge review is temporarily unavailable",
          errorDetails: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(contextReviews.id, data.reviewId),
            eq(contextReviews.generation, data.generation),
            isNull(contextReviews.externalPullRequestId),
          ),
        );
    });
    throw error;
  }

  await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${reviewLock}))`,
    );
    const [completed] = await tx
      .select({ id: sessionEvents.id })
      .from(sessionEvents)
      .where(eq(sessionEvents.operationKey, operationKey))
      .limit(1);
    if (completed) return;
    const access = await loadWorkspaceAccess(
      tx,
      data.requestedByUserId,
      data.workspaceId,
      { forUpdate: true },
    );
    const decision = decideWorkspaceAction(
      access?.roles ?? null,
      access?.capabilities ?? [],
      data.action,
      access?.archived,
    );
    const [workspace] = await tx
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, data.workspaceId))
      .limit(1);
    const [forgejoConnection] = await tx
      .select()
      .from(gitForgeConnections)
      .where(eq(gitForgeConnections.id, prepared.forgejoConnection.id))
      .limit(1)
      .for("update");
    const [repository] = await tx
      .select()
      .from(repositoryConnections)
      .where(eq(repositoryConnections.id, prepared.repository.id))
      .limit(1)
      .for("update");
    const [review] = await tx
      .select()
      .from(contextReviews)
      .where(eq(contextReviews.id, data.reviewId))
      .limit(1)
      .for("update");
    const [draft] = await tx
      .select()
      .from(contextDrafts)
      .where(eq(contextDrafts.id, data.draftId))
      .limit(1)
      .for("update");
    const current =
      decision.outcome === "allow" &&
      workspace?.contextPublicationMode === "forge_review" &&
      review?.generation === prepared.review.generation &&
      review.operationId === data.operationId &&
      draft?.status === "reviewing" &&
      draft.publicationOperationId === data.operationId &&
      repository &&
      !repository.deletedAt &&
      !repository.pendingUrl &&
      draftSourceMatches(draft, repository) &&
      repositorySourceMatches(repository, prepared.repository) &&
      forgejoConnection?.generation === prepared.forgejoConnection.generation;
    if (!current) {
      if (review)
        await tx
          .update(contextReviews)
          .set({ state: "stale", updatedAt: new Date() })
          .where(eq(contextReviews.id, review.id));
      return;
    }
    const openedAt = new Date();
    const stale =
      repository.currentRevision !== review.targetRevision ||
      pullRequest.base.revision !== review.targetRevision ||
      pullRequest.state !== "open" ||
      pullRequest.merged;
    const state = stale
      ? "stale"
      : review.sourceUpdatedAt
        ? review.state
        : "open";
    await tx
      .update(contextReviews)
      .set({
        externalPullRequestId: pullRequest.id,
        pullRequestNumber: pullRequest.number,
        pullRequestUrl: pullRequest.url,
        state,
        errorCode: null,
        errorMessage: null,
        errorDetails: null,
        updatedAt: openedAt,
      })
      .where(eq(contextReviews.id, review.id));
    await tx.insert(sessionEvents).values({
      workspaceId: data.workspaceId,
      type: stale ? "context_review.stale" : "context_review.opened",
      operationKey,
      payload: {
        draftId: data.draftId,
        reviewId: review.id,
        operationId: data.operationId,
        pullRequestNumber: pullRequest.number,
        pullRequestUrl: pullRequest.url,
      },
    });
    await recordAudit(tx, {
      workspaceId: data.workspaceId,
      actorId: data.requestedByUserId,
      action: stale ? "context_review.stale" : "context_review.opened",
      targetType: "context_review",
      targetId: review.id,
      requestId: jobId,
      outcome: "succeeded",
      metadata: {
        operationId: data.operationId,
        pullRequestNumber: pullRequest.number,
        pullRequestUrl: pullRequest.url,
      },
    });
  });
}

export async function recordUnstartedContextIndexFailure(
  db: Database,
  data: ContextReindexJob,
  jobId: string,
) {
  const lock = `context-index:${data.connectionId}:${data.revision}`;
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${lock}))`);
    const [active] = await tx
      .select({ id: repositoryConnections.id })
      .from(repositoryConnections)
      .where(
        and(
          eq(repositoryConnections.id, data.connectionId),
          eq(repositoryConnections.workspaceId, data.workspaceId),
          eq(repositoryConnections.kind, "context"),
          eq(repositoryConnections.currentRevision, data.revision),
          eq(repositoryConnections.generation, data.generation),
          isNull(repositoryConnections.deletedAt),
          notExists(
            tx
              .select({ id: contextIndexRuns.id })
              .from(contextIndexRuns)
              .where(
                and(
                  eq(contextIndexRuns.connectionId, data.connectionId),
                  eq(contextIndexRuns.revision, data.revision),
                ),
              ),
          ),
        ),
      )
      .for("update");
    if (!active) return;
    const errorCode = "context_index_interrupted";
    const [run] = await tx
      .insert(contextIndexRuns)
      .values({
        workspaceId: data.workspaceId,
        connectionId: data.connectionId,
        revision: data.revision,
        jobId,
        status: "failed",
        errorCode,
      })
      .returning({ id: contextIndexRuns.id });
    await recordAudit(tx, {
      workspaceId: data.workspaceId,
      actorId: data.requestedByUserId ?? null,
      action: "context.index_failed",
      targetType: "context_index_run",
      targetId: run!.id,
      requestId: jobId,
      outcome: "failed",
      metadata: { revision: data.revision, errorCode },
    });
  });
}

async function authorizeIndex(
  tx: Transaction,
  data: ApplicationReindexJob | ContextReindexJob,
  encryptionKey: string,
  url: string | undefined,
) {
  if (data.requestedByUserId) {
    const access = await loadWorkspaceMembership(
      tx,
      data.requestedByUserId,
      data.workspaceId,
      { forShare: true },
    );
    if (
      !access ||
      decideWorkspaceAction(
        access.roles,
        access.capabilities,
        data.action ?? "repositories.manage",
        access.archived,
      ).outcome !== "allow"
    )
      throw new Error("Repository access unavailable");
  }
  if (
    !(await verifyRepositoryAccess(
      tx,
      data.requestedByUserId,
      data.workspaceId,
      omitUndefined({ encryptionKey, readUrl: url }),
    ))
  )
    throw new Error("Repository access unavailable");
}

function pendingDepartures(
  tx: Transaction,
  data: ContextReindexJob,
  sourceGeneration: number,
) {
  return tx
    .select({
      actorId: auditEvents.actorId,
      requestId: auditEvents.requestId,
      metadata: auditEvents.metadata,
    })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.workspaceId, data.workspaceId),
        eq(auditEvents.targetId, data.connectionId),
        eq(auditEvents.action, "story.departure_pending_index"),
        sql`${auditEvents.metadata}->>'sourceGeneration' = ${String(sourceGeneration)}`,
        sql`${auditEvents.id} > coalesce((
          select max(id) from audit_events
          where workspace_id=${data.workspaceId} and target_id=${data.connectionId}
            and action='story.departures_indexed'
            and metadata->>'sourceGeneration'=${String(sourceGeneration)}
        ),0)`,
      ),
    )
    .orderBy(asc(auditEvents.id));
}

type DepartureTeam = { handles: Set<string>; fileRevision: string | undefined };
type DepartureSnapshots = Map<string, Map<string, DepartureTeam>>;

async function confirmFastForwards(
  tx: Transaction,
  connectionId: string,
  sourceGeneration: number,
  workspaceId: string,
  requestId: string,
) {
  const { rows } = await tx.execute<{ metadata: Record<string, unknown> }>(sql`
    select distinct on (a.metadata->>'operationId') a.metadata
    from audit_events a where a.workspace_id=${workspaceId} and a.target_id=${connectionId}
      and a.action='story.delivery_reviewed' and a.metadata ? 'fastForwardCandidate'
      and a.metadata->>'sourceGeneration'=${String(sourceGeneration)}
      and not exists(select from audit_events b where b.workspace_id=a.workspace_id and b.target_id=a.target_id
        and b.action=a.action and b.metadata->>'operationId'=a.metadata->>'operationId'
        and b.metadata->>'mergeRevision' is not null)
      and ${indexedReviewRevision(connectionId, sql`a.metadata || jsonb_build_object('mergeRevision',a.metadata->'fastForwardCandidate')`)} is not null
    order by a.metadata->>'operationId',a.id desc limit ${repositorySnapshotLimits.maxFiles}`);
  for (const {
    metadata: { fastForwardCandidate, ...metadata },
  } of rows)
    await recordAudit(tx, {
      workspaceId,
      requestId,
      actorId: null,
      action: "story.delivery_reviewed",
      targetType: "repository_connection",
      targetId: connectionId,
      outcome: "succeeded",
      metadata: { ...metadata, mergeRevision: fastForwardCandidate },
    });
  if (rows.length)
    await tx.execute(
      sql`select reconcile_story_placements(connection_id,workspace_id,revision) from context_index_runs where connection_id=${connectionId} and current`,
    );
}

async function recordExternalDelivery(
  tx: Transaction,
  data: ContextReindexJob,
  runId: string,
  jobId: string,
  sourceGeneration: number,
  snapshots: DepartureSnapshots,
  firstParents: string[] | null | undefined,
) {
  const [previous] = await tx
    .select({ id: contextIndexRuns.id })
    .from(contextIndexRuns)
    .where(
      and(
        eq(contextIndexRuns.connectionId, data.connectionId),
        eq(contextIndexRuns.current, true),
      ),
    );
  const transitions: string[] = [];
  if (previous?.id === runId) return transitions;
  const departures = await pendingDepartures(tx, data, sourceGeneration);
  if (departures.length)
    await recordAudit(tx, {
      workspaceId: data.workspaceId,
      actorId: null,
      requestId: jobId,
      action: "story.departures_indexed",
      targetType: "repository",
      targetId: data.connectionId,
      outcome: "succeeded",
      metadata: { revision: data.revision, sourceGeneration },
    });
  if (!previous && !departures.length) return transitions;
  const stories = await tx
    .select({
      run: indexedContextArtifacts.runId,
      decisionRevision: indexedContextArtifacts.storyDecisionRevision,
      assignmentStatusRevision: indexedContextArtifacts.storyStatusRevision,
      assignmentHistory: indexedContextArtifacts.storyAssignmentHistory,
      fileRevision: indexedContextArtifacts.storyRevision,
      statusRevision: sql<
        string | null
      >`coalesce(${indexedContextArtifacts.storyReviewStatusRevision},${indexedContextArtifacts.storyStatusRevision},${indexedContextArtifacts.storyDecisionRevision},${indexedContextArtifacts.storyRevision})`,
      storyRevision: sql<
        string | null
      >`coalesce(${indexedContextArtifacts.storyDecisionRevision},${indexedContextArtifacts.storyRevision})`,
      id: indexedContextArtifacts.stableId,
      path: indexedContextArtifacts.path,
      markdown: indexedContextArtifacts.markdown,
      properties: indexedContextArtifacts.properties,
    })
    .from(indexedContextArtifacts)
    .where(
      and(
        inArray(
          indexedContextArtifacts.runId,
          previous ? [previous.id, runId] : [runId],
        ),
        eq(indexedContextArtifacts.authoritative, true),
        eq(indexedContextArtifacts.type, "story"),
      ),
    );
  const prior = new Map(
    stories
      .filter((row) => row.run === previous?.id)
      .map((row) => [row.id, row]),
  );
  const resets = stories.flatMap((story) =>
    story.run === runId &&
    story.id &&
    prior.has(story.id) &&
    prior.get(story.id)?.properties.delivery === undefined &&
    storyDeliverySchema.safeParse(story.properties.delivery).data?.status ===
      "not-started"
      ? [story.id]
      : [],
  );
  if (resets.length)
    await tx.execute(sql`update story_priorities set previous_version=version
      where connection_id=${data.connectionId} and status='not-started'
      and story_id in (${sql.join(
        resets.map((id) => sql`${id}`),
        sql`, `,
      )})`);
  const legacy = [...prior.values()].flatMap((story) =>
    story.id && story.properties.delivery === undefined ? [story.id] : [],
  );
  const ongoing = new Map<string, "in-progress" | "in-review">();
  const completed = new Set<string>();
  const activeObservation = activeStoryObservation();
  if (legacy.length) {
    const matchesScope = (revision: SQL, path: SQL, fingerprint: SQL) => sql`(
      ${fingerprint}=${storyFingerprint(sql`spec.properties - 'delivery' - 'owners' - 'status'`, sql`spec.markdown`)}
      or exists(select from context_index_runs r join indexed_context_artifacts a on a.run_id=r.id
        where r.connection_id=${data.connectionId} and r.revision=${revision} and r.status='completed'
          and a.authoritative and a.stable_id=spec.stable_id and a.path=${path} and a.markdown=spec.markdown
          and ${storyScopeProperties(sql`a.properties`)}=${storyScopeProperties(sql`spec.properties`)}))`;
    const active = await tx.execute<{ story: string; thread: string }>(sql`
      select spec.stable_id as story,t.id as thread from indexed_context_artifacts spec
      join interactive_threads t on t.workspace_id=${data.workspaceId}
        and (t.story_artifact_id=spec.stable_id or (t.story_artifact_id is null and t.story_path=spec.path))
      where spec.run_id=${previous!.id} and spec.type='story' and spec.authoritative
        and not (spec.properties ? 'delivery')
        and t.status='active' and not t.review_handoff and coalesce(t.client_request_id,'') not like 'coding:%'
        and (t.story_revision is null or ${matchesScope(sql`t.story_revision`, sql`coalesce(t.story_path,spec.path)`, sql`t.delivered_story_fingerprint`)})`);
    const mergedThreads = new Set<string>();
    const requestKey = storyObservationKey();
    const observations = await tx.execute<{
      story: string;
      metadata: Record<string, unknown>;
      completed: boolean;
      thread: string | null;
    }>(sql`
      with latest as (
      select distinct on (target_id,${requestKey}) target_id as story,metadata,action,request_id,id
      from audit_events
      where workspace_id=${data.workspaceId} and metadata->>'connectionId'=${data.connectionId}
        and target_id in (${sql.join(
          legacy.map((id) => sql`${id}`),
          sql`, `,
        )})
        and (action='story.delivery' and (metadata ? 'scopeChanged' or metadata->>'from'<>metadata->>'to')
          or action in ('story.merge_observed','story.review_observed') and ${activeObservation})
      order by target_id,${requestKey},id desc)
      select latest.story,latest.metadata,verified.thread,verified.id is not null as completed from latest
      left join lateral (
        select audit_events.id,origin.thread from audit_events
        join indexed_context_artifacts spec on spec.run_id=${previous!.id}
          and spec.stable_id=latest.story and spec.type='story' and spec.authoritative
        join lateral (
          select t.id as thread,t.story_revision as revision,t.story_path as path,t.delivered_story_fingerprint as fingerprint
          from interactive_threads t join repository_connections repo on repo.id::text=audit_events.target_id
          where t.workspace_id=audit_events.workspace_id and not t.review_handoff
            and (t.application_connection_id=repo.id or t.application_connection_id is null
              and repo.kind='primary_application' and t.created_at>=repo.created_at)
            and coalesce(t.application_source_generation,1)::text=audit_events.metadata->>'sourceGeneration'
            and t.pull_request_url=audit_events.metadata->>'pullRequestUrl'
            and t.pull_request_number::text=audit_events.metadata->>'pullRequestNumber'
            and (t.story_artifact_id=latest.story or t.story_artifact_id is null and t.story_path=spec.path)
            and not (audit_events.metadata ? 'linkId')
          union all
          select null,link.metadata->>'storyRevision',link.metadata->>'storyPath',audit_events.metadata->>'deliveredStoryFingerprint'
          from audit_events link where link.workspace_id=audit_events.workspace_id
            and link.target_id=audit_events.target_id and link.action='story.implementation_pr_opened'
            and link.id<audit_events.id and link.metadata->>'storyArtifactId'=latest.story
            and link.metadata->>'pullRequestUrl'=audit_events.metadata->>'pullRequestUrl'
            and link.metadata->>'sourceGeneration'=audit_events.metadata->>'sourceGeneration'
            and link.metadata->>'linkId' is not distinct from audit_events.metadata->>'linkId'
        ) origin on origin.revision is not null
        where audit_events.workspace_id=${data.workspaceId}
          and latest.metadata->>'state'='merged'
          and action='pull_request.merged_in_tandem'
          and request_id=latest.request_id and target_id=latest.metadata->>'repositoryId'
          and metadata->>'sourceGeneration'=latest.metadata->>'sourceGeneration'
          and metadata->>'pullRequestUrl'=latest.metadata->>'pullRequestUrl'
          and metadata->>'linkId' is not distinct from latest.metadata->>'linkId'
          and metadata->>'linkedStoryId'=latest.story and metadata->>'merged'='true'
          and (metadata->>'storyOutcome'='updated' or ${acceptedStoryMerge()})
          and metadata->>'partial' is distinct from 'true'
          and ${matchesScope(sql`origin.revision`, sql`origin.path`, sql`origin.fingerprint`)}
          and not exists(select from audit_events decision where decision.workspace_id=${data.workspaceId}
            and decision.action='story.delivery' and decision.target_id=latest.story
            and decision.metadata->>'connectionId'=${data.connectionId} and decision.id>latest.id
            and (decision.metadata ? 'scopeChanged' or decision.metadata->>'from'<>decision.metadata->>'to')
            and decision.metadata->>'to'<>'done' and decision.metadata->>'from'<>'done')
        order by origin.thread nulls last limit 1
      ) verified on true where action='story.delivery'
        or (action='story.review_observed' and metadata->>'uncertain'='false')
      order by action='story.delivery'`);
    for (const {
      story,
      metadata,
      completed: verified,
      thread,
    } of observations.rows) {
      if (verified) completed.add(story);
      if (thread) mergedThreads.add(thread);
      if (
        metadata.scopeChanged === true &&
        (metadata.to === "in-review" || metadata.to === "in-progress")
      )
        ongoing.set(story, metadata.to);
      else if (metadata.state === "open" && ongoing.get(story) !== "in-review")
        ongoing.set(
          story,
          metadata.readiness === "ready" ? "in-review" : "in-progress",
        );
    }
    for (const row of active.rows)
      if (!mergedThreads.has(row.thread) && !ongoing.has(row.story))
        ongoing.set(row.story, "in-progress");
  }
  const retainedStatuses = new Map(
    legacy.length
      ? (
          await tx.execute<{
            story: string;
            metadata: Record<string, unknown>;
            removed: boolean;
          }>(sql`
    with latest as (
      select distinct on (target_id) target_id as story, action, metadata, ${removedCompletedDelivery()} as removed
      from audit_events where workspace_id=${data.workspaceId}
        and target_id in (${sql.join(
          legacy.map((id) => sql`${id}`),
          sql`, `,
        )})
        and metadata->>'connectionId'=${data.connectionId}
        and ${legacyDeliveryEvent()} and ${activeObservation}
      order by target_id,id desc
    )
    select story,metadata,removed from latest l where l.action<>'story.merge_observed'
      or exists (
          select from audit_events a join repository_connections r on r.id::text=a.target_id
          where a.workspace_id=${data.workspaceId} and a.action='pull_request.merged_in_tandem'
            and r.deleted_at is null and r.source_generation::text=l.metadata->>'sourceGeneration'
            and a.target_id=l.metadata->>'repositoryId' and a.metadata->>'sourceGeneration'=r.source_generation::text
            and a.metadata->>'pullRequestUrl'=l.metadata->>'pullRequestUrl'
            and a.metadata->>'linkId' is not distinct from l.metadata->>'linkId'
            and a.metadata->>'linkedStoryId'=l.story and a.metadata->>'merged'='true'
        )`)
        ).rows.map(
          ({ story, metadata, removed }) =>
            [
              story,
              retainedLegacyStatus(metadata) ??
                (removed && completed.has(story) && !ongoing.has(story)
                  ? "done"
                  : undefined),
            ] as const,
        )
      : [],
  );
  const ended = departures.length
    ? await tx
        .select({
          story: auditEvents.targetId,
          id: auditEvents.id,
          metadata: auditEvents.metadata,
        })
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.workspaceId, data.workspaceId),
            eq(auditEvents.action, "story.assignment_ended"),
            inArray(
              auditEvents.requestId,
              departures.map((row) => row.requestId),
            ),
            sql`${auditEvents.metadata}->>'connectionId'=${data.connectionId}`,
          ),
        )
    : [];
  const manual = await tx
    .select({
      id: auditEvents.targetId,
      eventId: auditEvents.id,
      metadata: auditEvents.metadata,
    })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.workspaceId, data.workspaceId),
        eq(auditEvents.action, "story.delivery"),
        sql`(${auditEvents.metadata}->>'sourceGeneration' is null or ${auditEvents.metadata}->>'sourceGeneration'=${String(sourceGeneration)})`,
        or(
          inArray(sql`${auditEvents.metadata}->>'revision'`, [
            data.revision,
            ...departures.map(({ metadata }) => String(metadata.revision)),
          ]),
          previous &&
            sql`${auditEvents.metadata} ? 'storyPath'
            and ${auditEvents.id} > (select max(i.id) from audit_events i
              where i.workspace_id=${data.workspaceId} and i.action='context.indexed'
              and i.target_id=${previous.id})`,
        ),
        sql`${auditEvents.metadata}->>'connectionId' = ${data.connectionId}`,
        sql`${auditEvents.metadata}->>'cause' <> 'git'`,
      ),
    )
    .orderBy(desc(auditEvents.id));
  function read(value: unknown) {
    return storyDeliverySchema.safeParse(
      value === undefined ? { status: "not-started" } : value,
    ).data;
  }
  const publications = new Map(
    (
      await tx.execute<{
        story: string;
        actorId: string | null;
        actor: string | null;
      }>(sql`
      select distinct on (s.stable_id) s.stable_id as story,a.actor_id as "actorId",u.name as actor
      from indexed_context_artifacts s
      join context_drafts d on d.workspace_id=${data.workspaceId} and d.connection_id=${data.connectionId}
        and d.base_source_generation=${sourceGeneration} and d.artifact->>'id'=s.stable_id
        and (d.path=s.path or (
          d.published_revision=coalesce(s.story_status_revision,s.story_decision_revision)
          and exists(select from indexed_context_artifacts original
            where original.run_id=${previous?.id ?? null} and original.authoritative
              and original.type='story' and original.stable_id=s.stable_id and original.path=d.path)))
        and d.status='published' and d.rendered_markdown=d.published_markdown
        and d.published_revision in (${data.revision},coalesce(s.story_status_revision,s.story_decision_revision,s.story_revision))
      join audit_events a on a.workspace_id=d.workspace_id and a.action='context_draft.publication_requested'
        and a.metadata->>'deliveryDraftId'=d.id::text
        and a.metadata->>'deliveryHash'=encode(sha256(convert_to(d.published_markdown,'UTF8')),'hex')
      left join users u on u.id=a.actor_id
      where s.run_id=${runId} and s.authoritative and s.type='story'
      order by s.stable_id,a.id desc`)
    ).rows.map((row) => [row.story, row]),
  );
  const materialized: SQL[] = [];
  for (const story of stories) {
    if (story.run !== runId || !story.id) continue;
    const old = prior.get(story.id);
    const recorded = manual.filter((row) => row.id === story.id);
    const latest = recorded[0]?.metadata;
    const matchesStory = (metadata: Record<string, unknown>) =>
      metadata.sourceGeneration === sourceGeneration &&
      typeof metadata.storyPath === "string" &&
      (metadata.storyPath === story.path || metadata.storyPath === old?.path);
    const skipped =
      latest && matchesStory(latest) && latest.revision !== data.revision
        ? latest
        : undefined;
    const published =
      recorded.some((row) => row.metadata.revision === data.revision) ||
      (!!skipped &&
        (skipped.storyPath === story.path ||
          (skipped.cause === "assign" &&
            skipped.revision === story.decisionRevision)) &&
        skipped.revision === story.storyRevision);

    const before = read(old?.properties.delivery);
    const after = read(story.properties.delivery);
    if (!before || !after) continue;
    const retained = retainedStatuses.get(story.id) ?? ongoing.get(story.id);
    if (retained) {
      before.status = retained;
      if (story.properties.delivery === undefined) after.status = retained;
    }
    const effectiveStatus = before.status;
    if (skipped && !published) {
      const event = deliveryEventSchema.parse(skipped);
      before.status = event.to;
      let team = before.assignees;
      for (const { metadata } of recorded.toReversed()) {
        if (!matchesStory(metadata)) continue;
        const change = deliveryEventSchema.parse(metadata);
        team = storyDeliverySchema.parse({
          status: change.to,
          assignees: metadata.assignedTeam ?? [
            ...team.filter((handle) => !hasAssignee(change.removed, handle)),
            ...change.added,
          ],
        }).assignees;
      }
      if (
        event.cause !== "assign" ||
        team.some((ref) => !hasAssignee(after.assignees, ref)) ||
        after.assignees.some((ref) => !hasAssignee(team, ref))
      )
        before.assignees = team;
    }
    if (
      old &&
      old.properties.delivery === undefined &&
      story.properties.delivery !== undefined &&
      after.status !== "not-started" &&
      !recorded.some(
        ({ metadata }) =>
          matchesStory(metadata) && metadata.from !== metadata.to,
      ) &&
      (published
        ? recorded.some(
            ({ metadata }) =>
              (metadata.revision === data.revision ||
                metadata.revision === story.storyRevision) &&
              metadata.from === after.status &&
              metadata.to === after.status,
          )
        : effectiveStatus === after.status && after.assignees.length)
    )
      materialized.push(sql`(${story.id},${after.status})`);
    const teamPublication =
      (latest?.cause === "assign" || latest?.cause === "departure") &&
      latest.from === latest.to &&
      latest.to === after.status;
    if (teamPublication) {
      const decision = recorded.find(
        ({ metadata }) =>
          matchesStory(metadata) && metadata.from !== metadata.to,
      );
      before.status = decision
        ? deliveryEventSchema.parse(decision.metadata).to
        : effectiveStatus;
    }
    const original = new Set(before.assignees.map((ref) => ref.toLowerCase()));
    for (const { metadata } of recorded)
      if (
        metadata.revision === data.revision ||
        departures.some((row) => row.metadata.revision === metadata.revision)
      )
        for (const ref of deliveryEventSchema.parse(metadata).added)
          original.add(ref.toLowerCase());
    const current = new Set(after.assignees.map((ref) => ref.toLowerCase()));
    const history = story.assignmentHistory;
    const priorPublication = published
      ? recorded.slice(1).find(({ metadata }) => matchesStory(metadata))
          ?.metadata
      : skipped;
    const changes = storyAssignmentChanges(
      history,
      priorPublication?.revision ?? old?.fileRevision,
    );
    const publishedChange =
      published && latest && deliveryEventSchema.parse(latest);
    const statusPublication =
      publishedChange &&
      publishedChange.from !== publishedChange.to &&
      publishedChange.to === after.status;
    const assignmentPublication =
      publishedChange &&
      publishedChange.from === publishedChange.to &&
      publishedChange.to === after.status &&
      (publishedChange.added.length > 0 || publishedChange.removed.length > 0);
    const reassigned = new Set<string>();
    if ((!published || statusPublication || assignmentPublication) && changes)
      for (const entry of changes)
        for (const handle of entry.added)
          if (!publishedChange || !hasAssignee(publishedChange.added, handle))
            reassigned.add(handle.toLowerCase());
    const added = after.assignees.filter(
      (ref) =>
        !original.has(ref.toLowerCase()) || reassigned.has(ref.toLowerCase()),
    );
    const removed = before.assignees.filter(
      (ref) =>
        !current.has(ref.toLowerCase()) &&
        !ended.some(
          (row) =>
            row.story === story.id &&
            (!recorded[0] || row.id > recorded[0].eventId) &&
            hasAssignee(deliveryEventSchema.parse(row.metadata).removed, ref),
        ),
    );
    const externalAdded = !published
      ? added
      : added.filter((ref) => reassigned.has(ref.toLowerCase()));
    const externalRemoved = !published
      ? removed
      : (statusPublication || assignmentPublication) && changes
        ? removed.filter(
            (handle) =>
              !hasAssignee(publishedChange.removed, handle) &&
              (!priorPublication ||
                changes.some((change) =>
                  hasAssignee(change.removed ?? [], handle),
                )),
          )
        : [];
    const changed = old && storyScopeChanged(old, story);
    const restored =
      (!published || teamPublication) &&
      !changed &&
      !!story.storyRevision &&
      !!(priorPublication?.revision ?? old?.storyRevision) &&
      story.storyRevision !==
        (priorPublication?.revision ?? old?.storyRevision) &&
      before.status === after.status &&
      story.properties.delivery !== undefined;
    const restoredStatus =
      restored &&
      changes &&
      changes.length > 1 &&
      story.statusRevision !==
        (priorPublication?.revision ?? old?.statusRevision) &&
      ((!published && story.statusRevision === story.fileRevision) ||
        changes
          .slice(0, -1)
          .some((entry) => entry.revision === story.statusRevision));
    const scopeChanged =
      changed &&
      ((before.status === "done" && after.status === "done") ||
        ((before.status === "in-progress" || before.status === "in-review") &&
          (after.status === "in-progress" || after.status === "in-review")));
    if (
      !scopeChanged &&
      !restored &&
      before.status === after.status &&
      !added.length &&
      !removed.length
    )
      continue;
    const statusChanged = before.status !== after.status;
    if (
      old &&
      (!published ||
        scopeChanged ||
        restoredStatus ||
        (teamPublication && statusChanged) ||
        externalAdded.length ||
        externalRemoved.length)
    ) {
      const publication =
        changed && before.status === "done"
          ? publications.get(story.id)
          : undefined;
      if (
        !publication &&
        !scopeChanged &&
        !statusPublication &&
        before.status !== after.status &&
        after.status !== "not-started"
      )
        transitions.push(story.id);
      const deliveryAudit = {
        workspaceId: data.workspaceId,
        action: "story.delivery" as const,
        targetType: "story" as const,
        targetId: story.id,
        requestId: jobId,
        outcome: "succeeded" as const,
      };
      const indexedEvent = {
        connectionId: data.connectionId,
        revision: data.revision,
        sourceGeneration,
        at: new Date().toISOString(),
        to: after.status,
      };
      const decision = published ? story.storyRevision : story.statusRevision;
      const decisionHistory =
        changes ??
        (!published &&
        !priorPublication &&
        statusChanged &&
        !changed &&
        decision &&
        (decision === data.revision || firstParents?.includes(decision))
          ? history
          : undefined);
      const decisionIndex =
        decisionHistory?.findIndex(
          (_, index) =>
            (index
              ? decisionHistory[index - 1]!.revision
              : story.fileRevision) === decision,
        ) ?? -1;
      const laterChanges =
        !published && (statusChanged || restoredStatus)
          ? storyAssignmentChanges(history, story.assignmentStatusRevision)
          : undefined;
      const priorTeam =
        !publication &&
        (statusChanged || statusPublication || assignmentPublication) &&
        decision &&
        decisionIndex >= 0 &&
        (assignmentPublication || story.statusRevision === decision) &&
        decisionHistory &&
        decisionHistory.length > decisionIndex + 1;
      const partition = (field: "added" | "removed", handles: string[]) => {
        const prior: string[] = [];
        const atDecision: string[] = [];
        const later: string[] = [];
        for (const handle of handles) {
          const matches = (entry?: NonNullable<typeof history>[number]) =>
            hasAssignee(entry?.[field] ?? [], handle);
          if ((!published && publication) || laterChanges?.some(matches))
            later.push(handle);
          else if (
            priorTeam &&
            !matches(decisionHistory[decisionIndex]) &&
            decisionHistory.slice(decisionIndex + 1).some(matches)
          )
            prior.push(handle);
          else if (laterChanges && !matches(history?.[laterChanges.length]))
            later.push(handle);
          else atDecision.push(handle);
        }
        return { prior, atDecision, later };
      };
      const {
        prior: priorAdded,
        atDecision: decisionAdded,
        later: laterAdded,
      } = partition("added", externalAdded);
      const {
        prior: priorRemoved,
        atDecision: decisionRemoved,
        later: laterRemoved,
      } = partition("removed", externalRemoved);
      if (
        laterChanges &&
        statusChanged &&
        !publication &&
        decision === story.assignmentStatusRevision
      ) {
        const statusChange = history?.[laterChanges.length];
        const removals = laterChanges.flatMap((change) => change.removed ?? []);
        for (const handle of statusChange?.added ?? []) {
          if (current.has(handle.toLowerCase())) continue;
          const removal = removals.find(
            (ref) => ref.toLowerCase() === handle.toLowerCase(),
          );
          if (!removal) continue;
          decisionAdded.push(handle);
          if (!hasAssignee(laterRemoved, removal)) laterRemoved.push(removal);
        }
      }
      const priorStatus =
        assignmentPublication &&
        statusChanged &&
        decisionIndex >= 0 &&
        changes
          ?.slice(decisionIndex, -1)
          .some((entry) => entry.revision === story.assignmentStatusRevision);
      const beforeDeliveryId =
        (statusPublication ||
          (assignmentPublication && (!statusChanged || priorStatus))) &&
        !changed &&
        !restoredStatus &&
        latest &&
        latest.revision === decision &&
        matchesStory(latest) &&
        (priorStatus || priorAdded.length || priorRemoved.length) &&
        priorAdded.length === externalAdded.length &&
        priorRemoved.length === externalRemoved.length
          ? recorded[0]!.eventId
          : undefined;
      if (
        beforeDeliveryId ||
        (!published && (priorAdded.length || priorRemoved.length))
      )
        await recordAudit(tx, {
          ...deliveryAudit,
          actorId: null,
          metadata: {
            ...indexedEvent,
            cause: "git",
            actor: null,
            ...(beforeDeliveryId && {
              beforeDeliveryId,
              revision: decision,
            }),
            from: statusPublication ? publishedChange.from : before.status,
            to: statusPublication
              ? publishedChange.from
              : priorStatus
                ? after.status
                : before.status,
            added: priorAdded,
            removed: priorRemoved,
          },
        });
      if (!beforeDeliveryId)
        await recordAudit(tx, {
          ...deliveryAudit,
          actorId: publication?.actorId ?? null,
          metadata: {
            ...indexedEvent,
            cause: publication
              ? after.status === "done"
                ? "done"
                : "reopen"
              : "git",
            ...(scopeChanged && { scopeChanged: !publication }),
            ...(restoredStatus && { scopeChanged: false }),
            actor: publication?.actor ?? null,
            from:
              statusPublication && !scopeChanged ? after.status : before.status,
            added: published ? externalAdded : decisionAdded,
            removed: published ? externalRemoved : decisionRemoved,
          },
        });
      if (laterAdded.length || laterRemoved.length)
        await recordAudit(tx, {
          ...deliveryAudit,
          actorId: null,
          metadata: {
            ...indexedEvent,
            cause: "git",
            actor: null,
            from: after.status,
            added: laterAdded,
            removed: laterRemoved,
          },
        });
    }
    const newlyAssigned = new Set(added.map((ref) => ref.toLowerCase()));
    for (const { actorId, requestId, metadata } of departures) {
      const { handle, at, actor, revision } = metadata;
      if (typeof handle !== "string" || !newlyAssigned.has(handle)) continue;
      if (revision !== data.revision) {
        const previousTeam = snapshots.get(`${sourceGeneration}:${revision}`);
        if (!previousTeam) throw new Error("context_index_superseded");
        const team = previousTeam.get(story.id);
        if (!team?.handles.has(handle)) continue;
        if (
          typeof revision === "string" &&
          (team.fileRevision === revision ||
            firstParents?.includes(revision)) &&
          storyAssignmentChanges(history, team.fileRevision)?.some((change) =>
            hasAssignee(change.added, handle),
          )
        )
          continue;
      }
      newlyAssigned.delete(handle);
      await recordAudit(tx, {
        workspaceId: data.workspaceId,
        actorId,
        requestId,
        action: "story.assignment_ended",
        targetType: "story",
        targetId: story.id,
        outcome: "succeeded",
        metadata: {
          connectionId: data.connectionId,
          cause: "departure",
          actor,
          at,
          from: after.status,
          to: after.status,
          added: [],
          removed: [handle],
        },
      });
    }
  }
  if (materialized.length)
    await tx.execute(sql`update story_priorities p set status = s.status
      from (values ${sql.join(materialized, sql`, `)}) as s(id,status)
      where p.connection_id=${data.connectionId} and p.story_id=s.id and p.status='not-started'`);
  return transitions;
}

export async function processContextIndex(
  db: Database,
  input: ContextReindexJob,
  jobId: string,
  reader: RepositorySnapshotReader,
  encryptionKey: string,
  isJobAbandoned?: (previousJobId: string) => Promise<boolean>,
) {
  const data = contextReindexJobSchema.parse(input);
  const runLock = `context-index:${data.connectionId}:${data.revision}`;
  const snapshots: DepartureSnapshots = new Map();
  async function hasPublishedReceipt(tx: Transaction) {
    const [receipt] = await tx
      .select({ id: contextDrafts.id })
      .from(contextDrafts)
      .where(
        and(
          eq(contextDrafts.connectionId, data.connectionId),
          eq(contextDrafts.status, "published"),
          eq(contextDrafts.publishedRevision, data.revision),
        ),
      )
      .limit(1);
    return Boolean(receipt);
  }
  const prepare = async (
    tx: Transaction,
    verify: (repo: ReviewSource, index: ReviewIndex) => Promise<void>,
    failedSnapshot = false,
  ) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${runLock}))`);
    const [latestRun] = await tx
      .select()
      .from(contextIndexRuns)
      .where(
        and(
          eq(contextIndexRuns.connectionId, data.connectionId),
          eq(contextIndexRuns.revision, data.revision),
        ),
      )
      .orderBy(desc(contextIndexRuns.attempts))
      .limit(1)
      .for("update");
    if (
      latestRun?.status === "pending" &&
      latestRun.jobId !== jobId &&
      !(await isJobAbandoned?.(latestRun.jobId))
    )
      return null;
    const [workspace] = await tx
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, data.workspaceId))
      .limit(1);
    const [connection] = await tx
      .select()
      .from(repositoryConnections)
      .where(
        and(
          eq(repositoryConnections.id, data.connectionId),
          eq(repositoryConnections.workspaceId, data.workspaceId),
          isNull(repositoryConnections.deletedAt),
        ),
      )
      .limit(1)
      .for("update");
    const [revision] = await tx
      .select()
      .from(repositoryRevisions)
      .where(
        and(
          eq(repositoryRevisions.connectionId, data.connectionId),
          eq(repositoryRevisions.revision, data.revision),
          eq(
            repositoryRevisions.sourceGeneration,
            connection?.sourceGeneration ?? 0,
          ),
        ),
      )
      .limit(1);
    const current =
      connection?.currentRevision === data.revision &&
      connection.generation === data.generation;
    await authorizeIndex(tx, data, encryptionKey, revision?.url);
    if (
      current &&
      workspace &&
      connection.kind === "context" &&
      revision &&
      !latestRun?.current
    ) {
      const departures = await pendingDepartures(
        tx,
        data,
        connection.sourceGeneration,
      );
      const missing = new Set<string>();
      for (const { metadata } of departures) {
        const sha = metadata.revision;
        if (
          typeof sha === "string" &&
          sha !== data.revision &&
          !snapshots.has(`${connection.sourceGeneration}:${sha}`)
        )
          missing.add(sha);
      }
      if (missing.size && !failedSnapshot)
        return { missing, workspace, connection, revision };
    }
    if (latestRun?.status === "completed" && !failedSnapshot) {
      if (current && revision && !latestRun.current) {
        await verify(connection, latestRun);
        const transitions = await recordExternalDelivery(
          tx,
          data,
          latestRun.id,
          jobId,
          connection.sourceGeneration,
          snapshots,
          latestRun.firstParents,
        );
        await tx
          .update(contextIndexRuns)
          .set({ current: false })
          .where(
            and(
              eq(contextIndexRuns.workspaceId, data.workspaceId),
              eq(contextIndexRuns.current, true),
            ),
          );
        await tx
          .update(contextIndexRuns)
          .set({ current: true })
          .where(eq(contextIndexRuns.id, latestRun.id));
        await confirmFastForwards(
          tx,
          connection.id,
          connection.sourceGeneration,
          data.workspaceId,
          jobId,
        );
        await recordReviewedScopeChanges(
          tx,
          recordAudit,
          connection.id,
          connection.sourceGeneration,
          data.workspaceId,
          jobId,
          transitions,
        );
      }
      return null;
    }
    const valid =
      workspace &&
      connection?.kind === "context" &&
      revision &&
      (current || (await hasPublishedReceipt(tx)));
    if (!valid) return null;
    const startedAt = new Date();
    if (latestRun?.status === "pending") {
      await tx
        .update(contextIndexRuns)
        .set({
          status: "failed",
          errorCode: "context_index_interrupted",
          retryAt: null,
          updatedAt: startedAt,
        })
        .where(eq(contextIndexRuns.id, latestRun.id));
      await tx
        .insert(sessionEvents)
        .values({
          workspaceId: data.workspaceId,
          type: "context.index_failed",
          operationKey: `context-index:${latestRun.id}:interrupted`,
          payload: {
            connectionId: data.connectionId,
            revision: data.revision,
            attempt: latestRun.attempts,
            errorCode: "context_index_interrupted",
          },
        })
        .onConflictDoNothing({ target: sessionEvents.operationKey });
      await recordAudit(tx, {
        workspaceId: data.workspaceId,
        actorId: data.requestedByUserId ?? null,
        action: "context.index_failed",
        targetType: "context_index_run",
        targetId: latestRun.id,
        requestId: jobId,
        outcome: "failed",
        metadata: {
          revision: data.revision,
          attempt: latestRun.attempts,
          errorCode: "context_index_interrupted",
        },
      });
    }
    const attempts = (latestRun?.attempts ?? 0) + 1;
    const [run] = await tx
      .insert(contextIndexRuns)
      .values({
        workspaceId: data.workspaceId,
        connectionId: data.connectionId,
        revision: data.revision,
        jobId,
        attempts,
        startedAt,
      })
      .returning();
    if (!run) throw new Error("Context index run was not prepared");
    return { run, workspace, connection, revision };
  };
  const transaction = reviewTransaction(db, reader, encryptionKey);
  let prepared = await transaction(prepare);
  let snapshotFailure: { error: unknown } | undefined;
  while (prepared?.missing) {
    const { connection, workspace, revision, missing } = prepared;
    try {
      const credential = connection.credentialEncrypted
        ? decryptRepositoryCredential(
            connection.credentialEncrypted,
            encryptionKey,
          )
        : undefined;
      for (const sha of missing) {
        const snapshot = await reader(
          omitUndefined({
            url: revision.url,
            revision: sha,
            credential,
            includeStoryDates: true,
          }),
        );
        if (snapshot.revision !== sha) throw new Error("revision_mismatch");
        const teams = new Map<string, DepartureTeam>();
        const revisions = new Map(
          snapshot.files.map((file) => [file.path, file.storyRevision]),
        );
        for (const story of parseContextSnapshot(
          snapshot.files,
          workspace.capabilities as Capability[],
        ).artifacts) {
          if (!story.authoritative || story.type !== "story" || !story.id)
            continue;
          const delivery = storyDeliverySchema.safeParse(
            story.properties.delivery,
          ).data;
          if (delivery)
            teams.set(story.id, {
              handles: new Set(
                delivery.assignees.map((ref) => ref.toLowerCase()),
              ),
              fileRevision: revisions.get(story.path),
            });
        }
        snapshots.set(`${connection.sourceGeneration}:${sha}`, teams);
      }
    } catch (error) {
      snapshotFailure = { error };
    }
    prepared = await transaction((tx, verify) =>
      prepare(tx, verify, !!snapshotFailure),
    );
  }
  if (!prepared) return;

  try {
    if (snapshotFailure) throw snapshotFailure.error;
    const credential = prepared.connection.credentialEncrypted
      ? decryptRepositoryCredential(
          prepared.connection.credentialEncrypted,
          encryptionKey,
        )
      : undefined;
    const snapshot = await reader(
      omitUndefined({
        includeStoryDates: true,
        url: prepared.revision.url,
        revision: data.revision,
        credential,
      }),
    );
    if (snapshot.revision !== data.revision)
      throw new Error("revision_mismatch");
    const parsed = parseContextSnapshot(
      snapshot.files,
      prepared.workspace.capabilities as Capability[],
    );
    const index = deriveContextIndex(parsed.artifacts);
    const storyDates = new Map(
      snapshot.files.map(
        ({
          path,
          storyDates,
          storyRevision,
          storyDecisionRevision,
          storyAssignmentHistory,
          storyStatusRevision,
          storyReviewStatusRevision,
        }) => [
          path,
          {
            storyRevision,
            storyDecisionRevision,
            storyAssignmentHistory,
            storyStatusRevision,
            storyReviewStatusRevision,
            ...(storyDates && {
              storyCreatedAt: new Date(storyDates.createdAt),
              storyUpdatedAt: new Date(storyDates.updatedAt),
            }),
          },
        ],
      ),
    );

    await transaction(async (tx, verify) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${runLock}))`);
      await authorizeIndex(tx, data, encryptionKey, prepared.revision.url);
      const [run] = await tx
        .select()
        .from(contextIndexRuns)
        .where(eq(contextIndexRuns.id, prepared.run.id))
        .limit(1)
        .for("update");
      if (run?.status !== "pending") return;
      const [workspace] = await tx
        .select()
        .from(workspaces)
        .where(eq(workspaces.id, data.workspaceId))
        .limit(1);
      const [connection] = await tx
        .select()
        .from(repositoryConnections)
        .where(
          and(
            eq(repositoryConnections.id, data.connectionId),
            eq(repositoryConnections.workspaceId, data.workspaceId),
            isNull(repositoryConnections.deletedAt),
          ),
        )
        .limit(1)
        .for("update");
      const [revision] = await tx
        .select({ id: repositoryRevisions.id })
        .from(repositoryRevisions)
        .where(
          and(
            eq(repositoryRevisions.connectionId, data.connectionId),
            eq(repositoryRevisions.revision, data.revision),
          ),
        )
        .limit(1);
      if (
        !run ||
        !workspace ||
        connection?.kind !== "context" ||
        !revision ||
        connection.sourceGeneration !== prepared.revision.sourceGeneration
      ) {
        throw new Error("context_index_superseded");
      }

      const current = connection.currentRevision === data.revision;
      if (
        (!current || connection.generation !== data.generation) &&
        !(await hasPublishedReceipt(tx))
      ) {
        throw new Error("context_index_superseded");
      }
      await tx
        .delete(indexedContextRelationships)
        .where(eq(indexedContextRelationships.runId, run.id));
      await tx
        .delete(indexedContextLinks)
        .where(eq(indexedContextLinks.runId, run.id));
      await tx
        .delete(indexedContextArtifacts)
        .where(eq(indexedContextArtifacts.runId, run.id));
      const insertedArtifacts =
        index.artifacts.length === 0
          ? []
          : await tx
              .insert(indexedContextArtifacts)
              .values(
                index.artifacts.map((artifact) => ({
                  ...storyDates.get(artifact.path),
                  runId: run.id,
                  path: artifact.path,
                  stableId: artifact.id,
                  type: artifact.type,
                  title: artifact.title,
                  status: artifact.status,
                  owners: artifact.owners,
                  capabilities: artifact.capabilities,
                  properties: artifact.properties,
                  markdown: artifact.markdown,
                  authoritative: artifact.authoritative,
                  validationErrors: artifact.errors,
                  searchDocument: artifact.searchDocument,
                })),
              )
              .returning({
                id: indexedContextArtifacts.id,
                path: indexedContextArtifacts.path,
              });
      const idsByPath = new Map(
        insertedArtifacts.map((artifact) => [artifact.path, artifact.id]),
      );
      const artifactIds = new Map(
        index.artifacts.map((artifact) => [
          artifact.key,
          idsByPath.get(artifact.path)!,
        ]),
      );
      if (index.links.length > 0)
        await tx.insert(indexedContextLinks).values(
          index.links.map((link) => ({
            runId: run.id,
            sourceArtifactId: artifactIds.get(link.sourceArtifactKey)!,
            resolvedTargetArtifactId: link.resolvedTargetArtifactKey
              ? (artifactIds.get(link.resolvedTargetArtifactKey) ?? null)
              : null,
            key: link.key,
            kind: link.kind,
            label: link.label,
            target: link.target,
            targetPath: link.targetPath,
            start: link.start,
            end: link.end,
          })),
        );
      if (index.relationships.length > 0)
        await tx.insert(indexedContextRelationships).values(
          index.relationships.map((relationship) => ({
            runId: run.id,
            sourceArtifactId: artifactIds.get(relationship.sourceArtifactKey)!,
            resolvedTargetArtifactId: relationship.resolvedTargetArtifactKey
              ? (artifactIds.get(relationship.resolvedTargetArtifactKey) ??
                null)
              : null,
            key: relationship.key,
            type: relationship.type,
            target: relationship.target,
            targetPath: relationship.targetPath,
          })),
        );
      const completedAt = new Date();
      if (current)
        await verify(connection, {
          ...run,
          firstParents: snapshot.firstParents,
        });
      const transitions = current
        ? await recordExternalDelivery(
            tx,
            data,
            run.id,
            jobId,
            connection.sourceGeneration,
            snapshots,
            snapshot.firstParents,
          )
        : [];
      if (current)
        await tx
          .update(contextIndexRuns)
          .set({ current: false, updatedAt: completedAt })
          .where(
            and(
              eq(contextIndexRuns.workspaceId, data.workspaceId),
              eq(contextIndexRuns.current, true),
              ne(contextIndexRuns.id, run.id),
            ),
          );
      await tx
        .update(contextIndexRuns)
        .set({
          status: "completed",
          current,
          firstParents: snapshot.firstParents,
          artifactCount: index.artifacts.length,
          errorCode: null,
          retryAt: null,
          completedAt,
          updatedAt: completedAt,
        })
        .where(eq(contextIndexRuns.id, run.id));
      if (current)
        await confirmFastForwards(
          tx,
          connection.id,
          connection.sourceGeneration,
          data.workspaceId,
          jobId,
        );
      if (current)
        await recordReviewedScopeChanges(
          tx,
          recordAudit,
          connection.id,
          connection.sourceGeneration,
          data.workspaceId,
          jobId,
          transitions,
        );
      await tx
        .insert(sessionEvents)
        .values({
          workspaceId: data.workspaceId,
          type: "context.indexed",
          operationKey: `context-index:${run.id}`,
          payload: {
            connectionId: data.connectionId,
            revision: data.revision,
            artifactCount: index.artifacts.length,
          },
        })
        .onConflictDoNothing({ target: sessionEvents.operationKey });
      await recordAudit(tx, {
        workspaceId: data.workspaceId,
        actorId: data.requestedByUserId ?? null,
        action: "context.indexed",
        targetType: "context_index_run",
        targetId: run.id,
        requestId: jobId,
        outcome: "succeeded",
        metadata: {
          revision: data.revision,
          artifactCount: index.artifacts.length,
        },
      });
    });
  } catch (error) {
    const failed = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${runLock}))`);
      const [run] = await tx
        .select()
        .from(contextIndexRuns)
        .where(eq(contextIndexRuns.id, prepared.run.id))
        .limit(1)
        .for("update");
      if (run?.status !== "pending") return false;
      const failedAt = new Date();
      const retryAt = new Date(
        failedAt.getTime() + contextIndexRetryDelaySeconds * 1_000,
      );
      await tx
        .update(contextIndexRuns)
        .set({
          status: "failed",
          current: false,
          errorCode: "context_index_failed",
          retryAt,
          updatedAt: failedAt,
        })
        .where(eq(contextIndexRuns.id, run.id));
      await tx
        .insert(sessionEvents)
        .values({
          workspaceId: data.workspaceId,
          type: "context.index_failed",
          operationKey: `context-index:${run.id}:attempt:${run.attempts}`,
          payload: {
            connectionId: data.connectionId,
            revision: data.revision,
            attempt: run.attempts,
            errorCode: "context_index_failed",
            retryAt: retryAt.toISOString(),
          },
        })
        .onConflictDoNothing({ target: sessionEvents.operationKey });
      await recordAudit(tx, {
        workspaceId: data.workspaceId,
        actorId: data.requestedByUserId ?? null,
        action: "context.index_failed",
        targetType: "context_index_run",
        targetId: run.id,
        requestId: jobId,
        outcome: "failed",
        metadata: {
          revision: data.revision,
          attempt: run.attempts,
          errorCode: "context_index_failed",
        },
      });
      return true;
    });
    if (failed) throw error;
  }
}

export async function processApplicationIndex(
  db: Database,
  input: ApplicationReindexJob,
  jobId: string,
  reader: ApplicationRepositorySnapshotReader,
  encryptionKey: string,
) {
  const data = applicationReindexJobSchema.parse(input);
  const runLock = `application-index:${data.connectionId}:${data.revision}`;
  const prepared = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${runLock}))`);
    const [workspace] = await tx
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.id, data.workspaceId))
      .limit(1);
    const [connection] = await tx
      .select()
      .from(repositoryConnections)
      .where(
        and(
          eq(repositoryConnections.id, data.connectionId),
          eq(repositoryConnections.workspaceId, data.workspaceId),
          isNull(repositoryConnections.deletedAt),
        ),
      )
      .limit(1);
    const [revision] = connection
      ? await tx
          .select()
          .from(repositoryRevisions)
          .where(
            and(
              eq(repositoryRevisions.connectionId, data.connectionId),
              eq(repositoryRevisions.revision, data.revision),
              eq(
                repositoryRevisions.sourceGeneration,
                connection.sourceGeneration,
              ),
            ),
          )
          .orderBy(
            desc(repositoryRevisions.synchronizedAt),
            desc(repositoryRevisions.sourceTimestamp),
            desc(repositoryRevisions.id),
          )
          .limit(1)
      : [];
    await authorizeIndex(tx, data, encryptionKey, revision?.url);
    if (
      !workspace ||
      !connection ||
      connection.kind === "context" ||
      connection.generation !== data.generation ||
      connection.currentRevision !== data.revision ||
      !revision
    )
      return null;
    const [latestRun] = await tx
      .select()
      .from(applicationIndexRuns)
      .where(
        and(
          eq(applicationIndexRuns.connectionId, data.connectionId),
          eq(applicationIndexRuns.revision, data.revision),
          eq(
            applicationIndexRuns.sourceGeneration,
            connection.sourceGeneration,
          ),
        ),
      )
      .orderBy(
        desc(applicationIndexRuns.attempts),
        desc(applicationIndexRuns.createdAt),
      )
      .limit(1)
      .for("update");
    if (latestRun?.status === "pending" && latestRun.jobId !== jobId)
      return null;
    const startedAt = new Date();
    if (latestRun?.status === "completed") {
      if (latestRun.workspaceId !== data.workspaceId || !latestRun.coverage)
        return null;
      await tx
        .update(applicationIndexRuns)
        .set({ current: false, updatedAt: startedAt })
        .where(
          and(
            eq(applicationIndexRuns.workspaceId, data.workspaceId),
            eq(applicationIndexRuns.connectionId, data.connectionId),
            eq(applicationIndexRuns.current, true),
            ne(applicationIndexRuns.id, latestRun.id),
          ),
        );
      await tx
        .update(applicationIndexRuns)
        .set({ current: true, updatedAt: startedAt })
        .where(eq(applicationIndexRuns.id, latestRun.id));
      return null;
    }
    if (latestRun?.status === "pending") {
      await tx
        .update(applicationIndexRuns)
        .set({
          status: "failed",
          errorCode: "application_index_interrupted",
          retryAt: null,
          updatedAt: startedAt,
        })
        .where(eq(applicationIndexRuns.id, latestRun.id));
      await tx
        .insert(sessionEvents)
        .values({
          workspaceId: data.workspaceId,
          type: "application.index_failed",
          operationKey: `application-index:${latestRun.id}:interrupted`,
          payload: {
            connectionId: data.connectionId,
            revision: data.revision,
            attempt: latestRun.attempts,
            errorCode: "application_index_interrupted",
          },
        })
        .onConflictDoNothing({ target: sessionEvents.operationKey });
      await recordAudit(tx, {
        workspaceId: data.workspaceId,
        actorId: data.requestedByUserId ?? null,
        action: "application.index_failed",
        targetType: "application_index_run",
        targetId: latestRun.id,
        requestId: jobId,
        outcome: "failed",
        metadata: {
          revision: data.revision,
          attempt: latestRun.attempts,
          errorCode: "application_index_interrupted",
        },
      });
    }
    const attempts = (latestRun?.attempts ?? 0) + 1;
    const [run] = await tx
      .insert(applicationIndexRuns)
      .values({
        workspaceId: data.workspaceId,
        connectionId: data.connectionId,
        revision: data.revision,
        sourceUrl: revision.url,
        sourceRef: revision.ref,
        sourceFullName: connection.fullName,
        sourceGeneration: connection.sourceGeneration,
        jobId,
        attempts,
        startedAt,
      })
      .returning();
    if (!run) throw new Error("Application index run was not prepared");
    return { run, connection, revision };
  });
  if (!prepared) return;

  try {
    const credential = prepared.connection.credentialEncrypted
      ? decryptRepositoryCredential(
          prepared.connection.credentialEncrypted,
          encryptionKey,
        )
      : undefined;
    const snapshot = await reader(
      omitUndefined({
        url: prepared.revision.url,
        revision: data.revision,
        isolationKey: data.connectionId,
        credential,
      }),
    );
    if (snapshot.revision !== data.revision)
      throw new Error("revision_mismatch");
    const index = deriveApplicationIndex(snapshot.files);

    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${runLock}))`);
      await authorizeIndex(tx, data, encryptionKey, prepared.revision.url);
      const [run] = await tx
        .select()
        .from(applicationIndexRuns)
        .where(eq(applicationIndexRuns.id, prepared.run.id))
        .limit(1)
        .for("update");
      if (run?.status !== "pending") return;
      const [workspace] = await tx
        .select({ id: workspaces.id })
        .from(workspaces)
        .where(eq(workspaces.id, data.workspaceId))
        .limit(1);
      const [connection] = await tx
        .select()
        .from(repositoryConnections)
        .where(
          and(
            eq(repositoryConnections.id, data.connectionId),
            eq(repositoryConnections.workspaceId, data.workspaceId),
            isNull(repositoryConnections.deletedAt),
          ),
        )
        .limit(1)
        .for("update");
      const [revision] = connection
        ? await tx
            .select({ id: repositoryRevisions.id })
            .from(repositoryRevisions)
            .where(
              and(
                eq(repositoryRevisions.connectionId, data.connectionId),
                eq(repositoryRevisions.revision, data.revision),
                eq(
                  repositoryRevisions.sourceGeneration,
                  connection.sourceGeneration,
                ),
              ),
            )
            .limit(1)
        : [];
      if (
        !workspace ||
        !connection ||
        connection.kind === "context" ||
        connection.generation !== data.generation ||
        connection.currentRevision !== data.revision ||
        !revision
      )
        throw new Error("application_index_superseded");

      await tx
        .delete(indexedApplicationSymbols)
        .where(eq(indexedApplicationSymbols.runId, run.id));
      await tx
        .delete(indexedApplicationFiles)
        .where(eq(indexedApplicationFiles.runId, run.id));
      const insertedFiles =
        index.files.length === 0
          ? []
          : await tx
              .insert(indexedApplicationFiles)
              .values(
                index.files.map((file) => ({
                  runId: run.id,
                  path: file.path,
                  language: file.language,
                  content: file.content,
                  byteCount: file.byteCount,
                  checksum: file.checksum,
                  searchDocument: file.searchDocument,
                })),
              )
              .returning({
                id: indexedApplicationFiles.id,
                path: indexedApplicationFiles.path,
              });
      const fileIds = new Map(
        insertedFiles.map((file) => [`file:${file.path}`, file.id]),
      );
      if (index.symbols.length > 0)
        await tx.insert(indexedApplicationSymbols).values(
          index.symbols.map((symbol) => ({
            runId: run.id,
            fileId: fileIds.get(symbol.fileKey)!,
            name: symbol.name,
            kind: symbol.kind,
            startLine: symbol.startLine,
            startColumn: symbol.startColumn,
            endLine: symbol.endLine,
            endColumn: symbol.endColumn,
            searchDocument: symbol.searchDocument,
          })),
        );
      const completedAt = new Date();
      await tx
        .update(applicationIndexRuns)
        .set({ current: false, updatedAt: completedAt })
        .where(
          and(
            eq(applicationIndexRuns.workspaceId, data.workspaceId),
            eq(applicationIndexRuns.connectionId, data.connectionId),
            eq(applicationIndexRuns.current, true),
            ne(applicationIndexRuns.id, run.id),
          ),
        );
      await tx
        .update(applicationIndexRuns)
        .set({
          status: "completed",
          current: true,
          fileCount: index.files.length,
          symbolCount: index.symbols.length,
          coverage: snapshot.coverage,
          errorCode: null,
          retryAt: null,
          completedAt,
          updatedAt: completedAt,
        })
        .where(eq(applicationIndexRuns.id, run.id));
      await tx
        .insert(sessionEvents)
        .values({
          workspaceId: data.workspaceId,
          type: "application.indexed",
          operationKey: `application-index:${run.id}`,
          payload: {
            connectionId: data.connectionId,
            revision: data.revision,
            fileCount: index.files.length,
            symbolCount: index.symbols.length,
            coverage: snapshot.coverage,
          },
        })
        .onConflictDoNothing({ target: sessionEvents.operationKey });
      await recordAudit(tx, {
        workspaceId: data.workspaceId,
        actorId: data.requestedByUserId ?? null,
        action: "application.indexed",
        targetType: "application_index_run",
        targetId: run.id,
        requestId: jobId,
        outcome: "succeeded",
        metadata: {
          revision: data.revision,
          fileCount: index.files.length,
          symbolCount: index.symbols.length,
          coverage: snapshot.coverage,
        },
      });
    });
  } catch (error) {
    const failed = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${runLock}))`);
      const [run] = await tx
        .select()
        .from(applicationIndexRuns)
        .where(eq(applicationIndexRuns.id, prepared.run.id))
        .limit(1)
        .for("update");
      if (run?.status !== "pending") return false;
      const failedAt = new Date();
      const errorCode =
        error instanceof ApplicationSnapshotError &&
        error.code === "snapshot_too_large"
          ? error.code
          : "application_index_failed";
      const retryAt = new Date(
        failedAt.getTime() + contextIndexRetryDelaySeconds * 1_000,
      );
      await tx
        .update(applicationIndexRuns)
        .set({
          status: "failed",
          current: false,
          errorCode,
          retryAt,
          updatedAt: failedAt,
        })
        .where(eq(applicationIndexRuns.id, run.id));
      await tx
        .insert(sessionEvents)
        .values({
          workspaceId: data.workspaceId,
          type: "application.index_failed",
          operationKey: `application-index:${run.id}:attempt:${run.attempts}`,
          payload: {
            connectionId: data.connectionId,
            revision: data.revision,
            attempt: run.attempts,
            errorCode,
            retryAt: retryAt.toISOString(),
          },
        })
        .onConflictDoNothing({ target: sessionEvents.operationKey });
      await recordAudit(tx, {
        workspaceId: data.workspaceId,
        actorId: data.requestedByUserId ?? null,
        action: "application.index_failed",
        targetType: "application_index_run",
        targetId: run.id,
        requestId: jobId,
        outcome: "failed",
        metadata: {
          revision: data.revision,
          attempt: run.attempts,
          errorCode,
        },
      });
      return true;
    });
    if (failed) throw error;
  }
}

export async function processCommandContinuation(
  db: Database,
  input: unknown,
  jobId: string,
  adapter: AnalysisSessionAdapter,
  repositories?: {
    snapshotReader?: RepositorySnapshotReader;
    encryptionKey: string;
  },
) {
  const job = commandJobSchema.parse(input);
  const [attempt] = await db
    .select()
    .from(analysisSessionAttempts)
    .where(
      and(
        eq(analysisSessionAttempts.id, job.attemptId),
        eq(analysisSessionAttempts.workspaceId, job.workspaceId),
        eq(analysisSessionAttempts.analysisSessionId, job.analysisSessionId),
      ),
    );
  const [session] = await db
    .select()
    .from(analysisSessions)
    .where(
      and(
        eq(analysisSessions.id, job.analysisSessionId),
        eq(analysisSessions.workspaceId, job.workspaceId),
      ),
    );
  if (!attempt || !session) return;
  await processAnalysisSession(
    db,
    {
      workspaceId: job.workspaceId,
      analysisSessionId: job.analysisSessionId,
      attemptId: attempt.id,
      attemptNumber: attempt.attemptNumber,
      operationId: attempt.operationId,
      requestedByUserId: session.requestedByUserId,
      action: "engineering.use",
    },
    jobId,
    adapter,
    job,
    repositories,
  );
}

export async function recoverWorkbenchCommandJobs(db: Database) {
  const overdue = db
    .select({ id: commandExecutions.operationId })
    .from(commandRequests)
    .innerJoin(
      commandExecutions,
      eq(commandExecutions.commandId, commandRequests.id),
    )
    .innerJoin(jobOutbox, eq(jobOutbox.id, commandExecutions.operationId))
    .where(
      sql`${commandRequests.status} in ('execution_queued', 'running')
      and ${commandRequests.workbenchCapture} is not null and ${jobOutbox.queue} = 'command-execute'
      and ${jobOutbox.dispatchedAt} < now() - interval '15 minutes'
      and not exists (select 1 from pgboss.job j where j.name = 'command-execute'
        and j.singleton_key = ${jobOutbox.id}::text and j.state in ('created', 'retry', 'active'))`,
    )
    .limit(100);
  await db
    .update(jobOutbox)
    .set({ dispatchedAt: null })
    .where(
      and(
        inArray(jobOutbox.id, overdue),
        sql`${jobOutbox.dispatchedAt} < now() - interval '15 minutes'`,
      ),
    );
}

const backgroundQueues = ["analysis-session", "workspace-import", "gap-scan"];
const synchronizationQueues = [
  "repository-synchronize",
  "context-reindex",
  "application-reindex",
];
const reviewRecovery = sql`${jobOutbox.queue} = 'workspace-import' and ${jobOutbox.id}::text <> ${jobOutbox.payload}->>'importId'`;

async function admitBackground(tx: Transaction, lane: string[]) {
  if (!lane.length) return [];
  const [pending] = await tx
    .select({ id: jobOutbox.id })
    .from(jobOutbox)
    .where(
      and(
        isNull(jobOutbox.dispatchedAt),
        inArray(jobOutbox.queue, lane),
        sql`${jobOutbox.availableAt} <= now()`,
      ),
    )
    .limit(1);
  if (!pending) return [];
  const queues = sql.join(
    lane.map((queue) => sql`${queue}`),
    sql`, `,
  );
  const owner = sql`coalesce('user:' || o.user_id, 'organization:' || o.organization_id, 'unassigned')`;
  const result = await tx.execute<{ id: string }>(sql`
    with usage as (
      select ${owner} as owner, max(j.created_on) as last_turn,
        count(*) filter (where j.state in ('created','active','retry')) as occupied
      from pgboss.job j
      left join workspace_owners o on o.workspace_id::text = j.data->>'workspaceId'
      where j.name in (${queues})
        and (j.name <> 'workspace-import' or j.id::text = j.data->>'importId')
      group by 1
    ), waiting as (
      select distinct on (${owner}) ${owner} as owner, p.id, p.created_at
      from job_outbox p
      left join workspace_owners o on o.workspace_id::text = p.payload->>'workspaceId'
      where p.dispatched_at is null and p.available_at <= now() and p.queue in (${queues})
        and not exists (select 1 from blocked_workspaces d where d.workspace_id::text=lower(p.payload->>'workspaceId'))
        and (p.queue <> 'workspace-import' or p.id::text = p.payload->>'importId')
      order by 1, p.created_at, p.id
    )
    select id from waiting left join usage using (owner)
    where coalesce(occupied, 0) = 0
    order by last_turn nulls first, created_at, id
    limit greatest(0, 2 - (select coalesce(sum(occupied), 0) from usage))
  `);
  return result.rows.map((row) => row.id);
}

export async function dispatchOutbox(
  db: Database,
  sender: JobSender,
  commandExecutionAvailable = false,
  fairDispatch = false,
) {
  const held = executionDisabled() ? [...executionQueues] : [];
  const pressure = await storageGuard()?.();
  if (pressure === "low" || pressure === "critical") {
    held.push(
      ...backgroundQueues,
      ...synchronizationQueues,
      "penpot-synchronize",
      "penpot-webhook",
    );
  }
  await reconcileStaleCommands(db);
  await expireQueuedBrowserChecks(db);
  const pending = (client: Database | Transaction) =>
    client
      .select()
      .from(jobOutbox)
      .where(
        and(
          isNull(jobOutbox.dispatchedAt),
          held.length ? notInArray(jobOutbox.queue, held) : undefined,
          or(
            inArray(jobOutbox.queue, cleanupQueues),
            sql`not exists (
              select 1 from blocked_workspaces d where d.workspace_id::text=lower(${jobOutbox.payload}->>'workspaceId'))`,
          ),
          fairDispatch
            ? or(
                notInArray(jobOutbox.queue, [
                  ...backgroundQueues,
                  ...synchronizationQueues,
                ]),
                reviewRecovery,
              )
            : undefined,
          sql`${jobOutbox.availableAt} <= now()`,
          commandExecutionAvailable
            ? undefined
            : sql`(${jobOutbox.queue} <> 'command-execute' or exists (
    select 1 from ${commandExecutions} join ${commandRequests} on ${commandRequests.id} = ${commandExecutions.commandId}
    where ${commandExecutions.operationId}::text = ${jobOutbox.payload}->>'operationId' and (${commandExecutions.state} <> 'queued'
      or ${commandRequests.workbenchCapture} is not null)))`,
        ),
      )
      .orderBy(asc(jobOutbox.createdAt))
      .limit(20);
  if (!fairDispatch) return sendPending(db, sender, await pending(db));
  await db.transaction(async (tx) => {
    const urgent = await pending(tx).for("update", { skipLocked: true });
    await sendPending(tx, sender, urgent, fromDrizzle(tx, sql));
  });
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext('concord-background-dispatch'))`,
    );
    const ids = [
      ...(await admitBackground(
        tx,
        synchronizationQueues.filter((queue) => !held.includes(queue)),
      )),
      ...(await admitBackground(
        tx,
        backgroundQueues.filter((queue) => !held.includes(queue)),
      )),
    ];
    if (!ids.length) return;
    const admitted = await tx
      .select()
      .from(jobOutbox)
      .where(and(inArray(jobOutbox.id, ids), isNull(jobOutbox.dispatchedAt)))
      .for("update");
    await sendPending(tx, sender, admitted, fromDrizzle(tx, sql));
  });
}

async function sendPending(
  db: Database | Transaction,
  sender: JobSender,
  pending: (typeof jobOutbox.$inferSelect)[],
  connection?: SendOptions["db"],
) {
  for (const item of pending) {
    const generation =
      ["context-reindex", "application-reindex"].includes(item.queue) &&
      typeof item.payload.generation === "number"
        ? item.payload.generation
        : null;
    await sender.send(item.queue, item.payload, {
      ...(connection && { db: connection }),
      ...(item.queue === "workspace-import" && { id: item.id }),
      singletonKey: generation === null ? item.id : `${item.id}:${generation}`,
      ...(item.queue === "analysis-session" && item.payload.agentProfileId
        ? { heartbeatSeconds: 30 }
        : {}),
    });
    await db
      .update(jobOutbox)
      .set({ dispatchedAt: new Date() })
      .where(
        and(
          eq(jobOutbox.id, item.id),
          isNull(jobOutbox.dispatchedAt),
          sql`${jobOutbox.payload} = ${JSON.stringify(item.payload)}::jsonb`,
        ),
      );
  }
}

async function createHealthServer(
  port: number,
  checkReady: () => Promise<void>,
) {
  const app = Fastify({ logger: false });
  app.get("/health/ready", async (_request, reply) => {
    try {
      await checkReady();
      return { status: "ok", service: "worker" };
    } catch {
      return reply.code(503).send({ status: "degraded", service: "worker" });
    }
  });
  await app.listen({ port, host: "0.0.0.0" });
  return app;
}

export async function startWorker(
  databaseUrl: string,
  port: number,
  repositoryOptions?: {
    resolver: RepositoryResolver;
    federationLookup?: FollowDeliveryOptions["lookup"];
    snapshotReader?: RepositorySnapshotReader;
    applicationSnapshotReader?: ApplicationRepositorySnapshotReader;
    draftPublisher?: RepositoryDraftPublisher;
    repositoryImporter?: RepositoryImporter;
    refsInspector?: RepositoryRefsInspector;
    batchPublisher?: RepositoryBatchPublisher;
    gitForgeProviderFactory?: GitForgeProviderFactory;
    encryptionKey: string;
    provisioning?: Omit<
      WorkspaceProvisioningOptions,
      "encryptionKey" | "providerFactory"
    >;
    analysisAdapter?: AnalysisSessionAdapter;
    commandRunner?: CommandRunnerClient;
    penpot?: PenpotWorkerOptions;
    workbenchApiUrl?: string;
    workbenchCommandNotifier?: WorkbenchCommandNotifier;
    federationOrigin?: string;
  },
) {
  const executionOff = executionDisabled();
  const boss = new PgBoss(databaseUrl);
  const fairDispatch = process.env.WERKLI_FAIR_DISPATCH === "true";
  const { db, pool } = createDatabase(databaseUrl);
  let healthServer: Awaited<ReturnType<typeof createHealthServer>> | undefined;
  let outboxInterval: ReturnType<typeof setInterval> | undefined;
  try {
    await boss.start();
    await createWorkerQueues(boss);
    await work(boss, "public-story-notification", async (jobs) => {
      for (const { data } of jobs) await deliverStoryNotification(db, data);
    });
    const outputRetention = createObjectRetention(process.env, "workspaces/");
    if (outputRetention) {
      await work(boss, "command-output-cleanup", async () => {
        for await (const { key, etag } of outputRetention.expired(
          new Date(Date.now() - 30 * 86400_000),
        )) {
          const path =
            /^workspaces\/([^/]+)\/sessions\/([^/]+)\/commands\/([^/]+)\/executions\/([^/]+)\/(?:stdout|stderr|diff)$/.exec(
              key,
            );
          if (
            !path ||
            !path.slice(1).every((id) => idSchema.safeParse(id).success)
          )
            continue;
          // Execution IDs are allocated before upload. Keep the whole execution
          // prefix even if its result has not been committed yet.
          const [owner] = await db
            .select({ id: commandExecutions.id })
            .from(commandExecutions)
            .where(eq(commandExecutions.id, path[4]!));
          if (!owner) await outputRetention.remove(key, etag);
        }
      });
      await boss.schedule("command-output-cleanup", "30 * * * *");
    }
    await work(boss, "analysis-dispatch-cleanup", async () => {
      // A dispatched envelope is still needed for retry or restart as long as
      // its session exists, even when the operation is no longer current.
      await db.execute(sql`
      delete from job_outbox where id in (
        select dispatch.id from job_outbox dispatch
        where dispatch.queue = 'analysis-session'
          and dispatch.dispatched_at < now() - interval '30 days'
          and dispatch.payload->>'analysisSessionId' is not null
          and not exists (select 1 from analysis_sessions s where s.id::text = dispatch.payload->>'analysisSessionId')
          and not exists (select 1 from analysis_sessions s where s.operation_id = dispatch.id)
          and not exists (select 1 from analysis_session_attempts a where a.operation_id = dispatch.id)
        order by dispatch.dispatched_at, dispatch.id limit 500 for update of dispatch skip locked
      )
    `);
    });
    await boss.schedule("analysis-dispatch-cleanup", "0 * * * *");
    await work(boss, "workspace-event-cleanup", async () => {
      await db.execute(sql`select purge_deleted_workspaces()`);
      // The workspace feed is separate from analysis_session_events (session
      // replay). Keyed feed entries are durable worker idempotency receipts.
      await db.execute(sql`
      delete from session_events where id in (
        select id from session_events
        where operation_key is null and created_at < now() - interval '30 days'
          and type in ('workspace.created', 'workspace.provisioning_retry_requested',
            'repository.synchronization_requested', 'context_draft.publication_requested',
            'context_draft.conflicted', 'context_draft.rebased', 'context_draft.resolved', 'context_draft.abandoned')
        order by created_at, id limit 500 for update skip locked
      )
    `);
    });
    await boss.schedule("workspace-event-cleanup", "45 * * * *");
    const contextIndexJobAbandoned = async (id: string) => {
      const [job] = await boss.findJobs("context-reindex", { id });
      return !job || job.state === "failed" || job.state === "cancelled";
    };
    const sweepImports = async () => {
      await sweepExpiredImportCredentials(db);
      const imports = await db
        .select({
          id: workspaceImports.id,
          workspaceId: workspaceImports.workspaceId,
          summary: workspaceImports.summary,
          dispatchedAt: jobOutbox.dispatchedAt,
        })
        .from(workspaceImports)
        .leftJoin(
          jobOutbox,
          sql`${jobOutbox.id}::text = coalesce(${workspaceImports.summary}->>'reviewRecoveryJobId', ${workspaceImports.id}::text)`,
        )
        .where(inArray(workspaceImports.status, ["queued", "running"]));
      for (const { id, workspaceId, summary, dispatchedAt } of imports) {
        const key = summary?.reviewRecoveryJobId ?? id;
        const jobs = await boss.findJobs("workspace-import", { key });
        if (
          jobs.length
            ? jobs.every(
                ({ state }) =>
                  state === "failed" ||
                  state === "cancelled" ||
                  state === "completed",
              )
            : dispatchedAt
        )
          await failExhaustedWorkspaceImport(
            db,
            { workspaceId, importId: id },
            key,
          );
      }
      const pendingIndexes = await db
        .select({
          id: contextIndexRuns.id,
          jobId: contextIndexRuns.jobId,
        })
        .from(contextIndexRuns)
        .where(eq(contextIndexRuns.status, "pending"));
      for (const { id, jobId } of pendingIndexes) {
        if (await contextIndexJobAbandoned(jobId)) {
          await db
            .update(contextIndexRuns)
            .set({
              status: "failed",
              errorCode: "context_index_interrupted",
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(contextIndexRuns.id, id),
                eq(contextIndexRuns.status, "pending"),
              ),
            );
        }
      }
      const unstartedIndexes = await db
        .select({ id: jobOutbox.id, payload: jobOutbox.payload })
        .from(jobOutbox)
        .innerJoin(
          repositoryConnections,
          and(
            sql`${jobOutbox.payload}->>'connectionId' = ${repositoryConnections.id}::text`,
            sql`${jobOutbox.payload}->>'revision' = ${repositoryConnections.currentRevision}`,
            sql`${jobOutbox.payload}->>'generation' = ${repositoryConnections.generation}::text`,
          ),
        )
        .where(
          and(
            eq(jobOutbox.queue, "context-reindex"),
            isNotNull(jobOutbox.dispatchedAt),
            isNull(repositoryConnections.deletedAt),
            notExists(
              db
                .select({ id: contextIndexRuns.id })
                .from(contextIndexRuns)
                .where(
                  and(
                    eq(contextIndexRuns.connectionId, repositoryConnections.id),
                    eq(
                      contextIndexRuns.revision,
                      repositoryConnections.currentRevision,
                    ),
                  ),
                ),
            ),
          ),
        );
      for (const item of unstartedIndexes) {
        const data = contextReindexJobSchema.parse(item.payload);
        const jobs = await boss.findJobs("context-reindex", {
          key: `${item.id}:${data.generation}`,
        });
        if (
          jobs.every(({ state }) => state === "failed" || state === "cancelled")
        ) {
          await recordUnstartedContextIndexFailure(
            db,
            data,
            jobs[0]?.id ?? item.id,
          );
        }
      }
    };
    await sweepImports().catch((error) => {
      reportException(error, { queue: "import-credential-sweep" });
    });
    await work(boss, "import-credential-sweep", async () => {
      await sweepImports();
    });
    await boss.schedule("import-credential-sweep", "*/5 * * * *");
    await workWithMetadata<{ workspaceId: string; importId: string }>(
      boss,
      "workspace-import",
      async (jobs) => {
        if (
          !repositoryOptions?.repositoryImporter ||
          !repositoryOptions?.snapshotReader ||
          !repositoryOptions?.batchPublisher ||
          !repositoryOptions?.gitForgeProviderFactory
        ) {
          throw new Error("workspace_import_dependencies_unavailable");
        }
        for (const job of jobs) {
          await processWorkspaceImport(
            db,
            job.data,
            {
              encryptionKey: repositoryOptions.encryptionKey,
              gitForgeProviderFactory:
                repositoryOptions.gitForgeProviderFactory,
              repositoryImporter: repositoryOptions.repositoryImporter,
              refsInspector: repositoryOptions.refsInspector,
              snapshotReader: repositoryOptions.snapshotReader,
              batchPublisher: repositoryOptions.batchPublisher,
              canRetryTransient: job.retryCount < job.retryLimit,
              canResumePublication: job.retryCount > 0,
              signal: job.signal,
            },
            job.singletonKey ?? job.data.importId,
          );
        }
      },
    );
    await workWithMetadata<{ workspaceId: string; importId: string }>(
      boss,
      workspaceImportFailureQueue,
      async ([job]) => {
        if (job?.sourceName === "workspace-import")
          await failExhaustedWorkspaceImport(
            db,
            job.data,
            job.singletonKey ?? job.data.importId,
          );
      },
    );
    await work(boss, "schedule-sweep", async () => {
      const dispatchRun = repositoryOptions?.workbenchApiUrl
        ? createHttpScheduleRunDispatcher(
            repositoryOptions.workbenchApiUrl,
            scheduleDispatchToken(repositoryOptions.encryptionKey),
          )
        : async () => {
            throw new Error(
              "Configure INTERNAL_API_URL to dispatch Schedule Runs.",
            );
          };
      await sweepDueSchedules(db, { now: new Date(), dispatchRun });
    });
    if (executionOff) await boss.unschedule("schedule-sweep");
    else await boss.schedule("schedule-sweep", "* * * * *");
    const watchApi = repositoryOptions?.workbenchApiUrl;
    await work(boss, "workbench-watch-sweep", async () => {
      if (!watchApi || !repositoryOptions)
        throw new Error(
          "Configure INTERNAL_API_URL to deliver Workbench notifications.",
        );
      const base = watchApi.replace(/\/+$/, "");
      const response = await fetch(
        `${base}/api/internal/workbench/watches/check`,
        {
          method: "POST",
          redirect: "error",
          headers: {
            Authorization: `Bearer ${workbenchNotificationToken(repositoryOptions.encryptionKey)}`,
          },
          signal: AbortSignal.timeout(60000),
        },
      );
      if (!response.ok)
        throw new Error(`Workbench watch check failed: ${response.status}`);
    });
    if (executionOff) await boss.unschedule("workbench-watch-sweep");
    else await boss.schedule("workbench-watch-sweep", "* * * * *");
    if (repositoryOptions) {
      await work(boss, "context-branch-check", async (jobs) => {
        for (const job of jobs) {
          contextBranchCheckJobSchema.parse(job.data);
          await checkDueContextBranches(
            db,
            repositoryOptions.resolver,
            repositoryOptions.encryptionKey,
            repositoryOptions.snapshotReader,
          );
        }
      });
      await work(boss, "draft-branch-check", async (jobs) => {
        for (const job of jobs)
          await retryDraftBranchCheck(
            db,
            job.data,
            repositoryOptions.resolver,
            repositoryOptions.encryptionKey,
            repositoryOptions.snapshotReader,
          );
      });
      await boss.schedule("context-branch-check", "* * * * *", {});
    }
    await work(boss, "command-source-reconcile", async (jobs) => {
      if (!repositoryOptions?.commandRunner)
        throw new Error("command_runner_unavailable");
      for (const job of jobs)
        await processCommandSourceReconciliation(
          db,
          job.data,
          repositoryOptions.commandRunner,
        );
    });
    await work(boss, "analysis-command-resume", async (jobs) => {
      for (const job of jobs)
        await processCommandContinuation(
          db,
          job.data,
          job.id,
          repositoryOptions?.analysisAdapter ??
            createDeterministicCommandAnalysisAdapter(),
          repositoryOptions,
        );
    });
    const workbenchCommandNotifier =
      repositoryOptions?.workbenchCommandNotifier ??
      (repositoryOptions?.workbenchApiUrl
        ? createHttpWorkbenchCommandNotifier(
            repositoryOptions.workbenchApiUrl,
            workbenchNotificationToken(repositoryOptions.encryptionKey),
          )
        : undefined);
    await workWithMetadata(boss, "command-execute", async (jobs) => {
      for (const job of jobs)
        await processCommandExecution(
          db,
          job.data,
          repositoryOptions?.commandRunner,
          repositoryOptions?.encryptionKey,
          workbenchCommandNotifier,
          job.retryCount,
        );
    });
    await work(boss, "command-cancel", async (jobs) => {
      if (!repositoryOptions?.commandRunner)
        throw new Error("command_runner_unavailable");
      for (const job of jobs)
        await processCommandCancellation(
          db,
          job.data,
          repositoryOptions.commandRunner,
          workbenchCommandNotifier,
        );
    });
    await work(boss, "command-review-expire", async (jobs) => {
      for (const job of jobs) {
        const parsed = commandReviewExpiryJobSchema.parse(job.data);
        const expired = await expireCommandReview(db, parsed);
        if (expired && workbenchCommandNotifier) {
          const [cmd] = await db
            .select({
              workbench: sql<boolean>`${commandRequests.workbenchCapture} is not null`,
            })
            .from(commandRequests)
            .where(eq(commandRequests.id, parsed.commandId))
            .limit(1);
          if (cmd?.workbench) {
            await notifyWorkbenchCommandBestEffort(
              workbenchCommandNotifier,
              parsed.commandId,
              "expired",
            );
          }
        }
      }
    });
    await registerPenpotWorkers(boss, db, repositoryOptions?.penpot);
    await work<WorkspaceJob>(boss, "workspace-created", async (jobs) => {
      const job = jobs[0];
      if (job)
        await processWorkspaceCreated(
          db,
          job.data,
          job.id,
          repositoryOptions?.provisioning &&
            repositoryOptions.gitForgeProviderFactory
            ? {
                ...repositoryOptions.provisioning,
                encryptionKey: repositoryOptions.encryptionKey,
                providerFactory: repositoryOptions.gitForgeProviderFactory,
              }
            : undefined,
        );
    });
    await work<RepositorySynchronizationJob>(
      boss,
      "repository-synchronize",
      async (jobs) => {
        const job = jobs[0];
        if (!job) return;
        if (!repositoryOptions)
          throw new Error("Repository worker configuration is required");
        await processRepositorySynchronization(
          db,
          job.data,
          job.id,
          repositoryOptions.resolver,
          repositoryOptions.encryptionKey,
          repositoryOptions.snapshotReader,
        );
      },
    );
    await work<RepositorySynchronizationJob>(
      boss,
      repositorySynchronizationFailureQueue,
      async ([job]) => {
        if (job)
          await processExhaustedRepositorySynchronization(db, job.data, job.id);
      },
    );
    await work<ContextDraftPublicationJob>(
      boss,
      "context-draft-publish",
      async (jobs) => {
        const job = jobs[0];
        if (job) {
          if (
            !repositoryOptions?.snapshotReader ||
            !repositoryOptions.draftPublisher
          )
            throw new Error(
              "Draft publication worker configuration is required",
            );
          await processContextDraftPublication(
            db,
            job.data,
            job.id,
            repositoryOptions.snapshotReader,
            repositoryOptions.draftPublisher,
            repositoryOptions.encryptionKey,
            repositoryOptions.resolver,
            repositoryOptions.gitForgeProviderFactory,
          );
        }
      },
    );
    await work<ContextReviewOpeningJob>(
      boss,
      "context-review-open",
      async (jobs) => {
        const job = jobs[0];
        if (job) {
          if (!repositoryOptions?.gitForgeProviderFactory)
            throw new Error(
              "Git forge review worker configuration is required",
            );
          await processContextReviewOpening(
            db,
            job.data,
            job.id,
            repositoryOptions.gitForgeProviderFactory,
            repositoryOptions.encryptionKey,
          );
        }
      },
    );
    await work<ContextReindexJob>(boss, "context-reindex", async (jobs) => {
      const job = jobs[0];
      if (job) {
        if (!repositoryOptions?.snapshotReader)
          throw new Error("Context indexing worker configuration is required");
        await processContextIndex(
          db,
          job.data,
          job.id,
          repositoryOptions.snapshotReader,
          repositoryOptions.encryptionKey,
          contextIndexJobAbandoned,
        );
      }
    });
    await work<ApplicationReindexJob>(
      boss,
      "application-reindex",
      async (jobs) => {
        const job = jobs[0];
        if (job) {
          if (!repositoryOptions?.applicationSnapshotReader)
            throw new Error(
              "Application indexing worker configuration is required",
            );
          await processApplicationIndex(
            db,
            job.data,
            job.id,
            repositoryOptions.applicationSnapshotReader,
            repositoryOptions.encryptionKey,
          );
        }
      },
    );
    await work<GitForgeWebhookJob>(boss, "git-forge-webhook", async (jobs) => {
      const job = jobs[0];
      if (job) {
        if (!repositoryOptions)
          throw new Error("Repository worker configuration is required");
        await processForgejoWebhookDelivery(
          db,
          job.data,
          job.id,
          repositoryOptions.resolver,
          repositoryOptions.encryptionKey,
          repositoryOptions.snapshotReader,
        );
      }
    });
    await work(boss, "gap-scan", async (jobs) => {
      for (const job of jobs)
        await processGapScan(db, job.data, repositoryOptions?.encryptionKey);
    });
    await work<AnalysisSessionJob>(boss, "analysis-session", async (jobs) => {
      const job = jobs[0];
      if (!job) return;
      // A redelivery must not reconcile a running checkpoint while its original
      // worker still owns the provider call. A disconnected worker loses its lock.
      const client = await pool.connect();
      const lock = `analysis-dispatch:${job.data.operationId}`;
      let locked = false;
      let discard = false;
      try {
        const result = await client.query<{ owned: boolean }>(
          "select pg_try_advisory_lock(hashtextextended($1, 0)) as owned",
          [lock],
        );
        locked = result.rows[0]?.owned === true;
        if (!locked) throw new Error("analysis_dispatch_in_progress");
        const resolvedAdapter =
          job.data.agentProfileId && repositoryOptions?.encryptionKey
            ? await resolvePiDurableAdapter(
                db,
                job.data,
                repositoryOptions.encryptionKey,
              )
            : null;
        await processAnalysisSession(
          db,
          job.data,
          job.id,
          job.data.agentProfileId
            ? resolvedAdapter
            : repositoryOptions?.analysisAdapter,
          undefined,
          repositoryOptions,
        );
      } finally {
        try {
          if (locked)
            await client.query(
              "select pg_advisory_unlock(hashtextextended($1, 0))",
              [lock],
            );
        } catch {
          discard = true;
        } finally {
          client.release(discard);
        }
      }
    });
    await sweepCommandSourceReconciliation(db);
    if (!executionOff) await recoverWorkbenchCommandJobs(db);
    await dispatchOutbox(
      db,
      boss,
      (await repositoryOptions?.commandRunner?.available()) ?? false,
      fairDispatch,
    );
    let nextSourceSweep = Date.now() + 10_000;
    let dispatchError: unknown;
    healthServer = await createHealthServer(port, async () => {
      if (dispatchError) throw dispatchError;
      await db.select({ id: jobOutbox.id }).from(jobOutbox).limit(1);
    });
    let dispatching: Promise<void> | undefined;
    let remoteFollowDelivery: Promise<void> | undefined;
    outboxInterval = setInterval(() => {
      if (repositoryOptions?.federationOrigin && !remoteFollowDelivery) {
        remoteFollowDelivery = deliverRemoteFollow(
          db,
          repositoryOptions.encryptionKey,
          {
            origin: repositoryOptions.federationOrigin,
            lookup: repositoryOptions.federationLookup,
          },
        )
          .catch(() =>
            reportException(new Error("Remote follow dispatch failed")),
          )
          .finally(() => {
            remoteFollowDelivery = undefined;
          });
      }
      if (dispatching) return;
      dispatching = (async () => {
        if (Date.now() >= nextSourceSweep) {
          await sweepCommandSourceReconciliation(db);
          if (!executionOff) await recoverWorkbenchCommandJobs(db);
          nextSourceSweep = Date.now() + 10_000;
        }
        await dispatchOutbox(
          db,
          boss,
          (await repositoryOptions?.commandRunner?.available()) ?? false,
          fairDispatch,
        );
      })()
        .then(() => {
          dispatchError = undefined;
        })
        .catch((error) => {
          if (!dispatchError) reportException(error);
          dispatchError = error;
          console.error(error);
        })
        .finally(() => {
          dispatching = undefined;
        });
    }, 1000);

    let delivering: Promise<void> | undefined;
    const origin = repositoryOptions?.federationOrigin;
    const federationInterval =
      origin && repositoryOptions
        ? setInterval(() => {
            if (delivering) return;
            delivering = deliverWorkspaceAcceptance(
              db,
              origin,
              repositoryOptions.encryptionKey,
              repositoryOptions.federationLookup,
            )
              .then(() =>
                deliverStoryRemoval(
                  db,
                  origin,
                  repositoryOptions.encryptionKey,
                  repositoryOptions.federationLookup,
                ),
              )
              .then(() =>
                deliverStory(
                  db,
                  origin,
                  repositoryOptions.encryptionKey,
                  decideWorkspaceAction,
                  repositoryOptions.federationLookup,
                ),
              )
              .then(() =>
                deliverStoryReply(
                  db,
                  origin,
                  repositoryOptions.encryptionKey,
                  decideWorkspaceAction,
                  repositoryOptions.federationLookup,
                ),
              )
              .catch(() =>
                console.error("Workspace federation delivery failed"),
              )
              .finally(() => {
                delivering = undefined;
              });
          }, 1000)
        : undefined;
    return async () => {
      clearInterval(federationInterval);
      clearInterval(outboxInterval);
      await delivering;
      await dispatching;
      await remoteFollowDelivery;
      await healthServer?.close();
      await boss.stop({ graceful: true });
      await pool.end();
    };
  } catch (error) {
    if (outboxInterval) clearInterval(outboxInterval);
    await healthServer?.close();
    await boss.stop({ graceful: true });
    await pool.end();
    throw error;
  }
}
