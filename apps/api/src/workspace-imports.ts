import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import {
  browsablePrimaryIndex,
  latestSourceIndex,
} from "./browsable-application.js";
import { recordAudit } from "@concord/audit";
import {
  getSessionUser,
  loadWorkspaceAccess,
  resolveRepositorySource,
  sessionCookieName,
} from "@concord/auth";
import {
  cancellableWorkspaceImportStages,
  createCodeImportRequestSchema,
  createStoryImportRequestSchema,
  idSchema,
  type CodeImportPreflightResponse,
  type WorkspaceImportRun,
  type WorkspaceImportSourceConfig,
} from "@concord/contracts";
import {
  applicationIndexRuns,
  contextIndexRuns,
  createDatabase,
  gitForgeConnections,
  indexedContextArtifacts,
  jobOutbox,
  repositoryConnections,
  repositoryAccessSources,
  repositoryRevisions,
  workspaceImports,
  workspaceProvisioning,
  workspaces,
} from "@concord/database";
import {
  decryptRepositoryCredential,
  encryptRepositoryCredential,
  parseGitForgeType,
  type RepositoryRefsInspector,
} from "@concord/git";
import { decideWorkspaceAction } from "@concord/policy";

type Database = ReturnType<typeof createDatabase>["db"];

const CREDENTIAL_TTL_MS = 30 * 60 * 1_000;
const preparationStages: readonly WorkspaceImportRun["stage"][] =
  cancellableWorkspaceImportStages;
const hasReviewSource = sql`${workspaceImports.summary}->'reviewSource' is not null`;
const hasReviewReceipt = sql`${workspaceImports.summary}->>'pullRequestUrl' is not null`;
const hasUnconfirmedReview = and(
  hasReviewSource,
  sql`${workspaceImports.summary}->>'pullRequestUrl' is null`,
);

function storyImportSource(
  provider: string,
  config: WorkspaceImportSourceConfig,
) {
  const rawUrl = config.baseUrl ?? "";
  const base = URL.canParse(rawUrl)
    ? new URL(rawUrl).href.replace(/\/+$/, "")
    : rawUrl;
  switch (provider) {
    case "github":
      return [
        base === "https://github.com"
          ? "https://api.github.com"
          : base.replace(/\/api\/v3$/, ""),
        config.repository?.toLowerCase(),
      ];
    case "gitlab":
      return [base.replace(/\/api\/v4$/, ""), config.project?.toLowerCase()];
    default:
      return [base, config.projectKey?.toUpperCase()];
  }
}

export interface WorkspaceImportApiOptions {
  provisioningEnabled?: boolean;
  encryptionKey: string;
  gitForgeProviderFactory: (
    provider: import("@concord/git").GitForgeProviderType,
    baseUrl: string,
    token: string,
  ) => import("@concord/git").GitForgeCoreProvider;
  refsInspector?: RepositoryRefsInspector;
}

class ImportHttpError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly errorCode: string,
    message: string,
  ) {
    super(message);
    this.name = "ImportHttpError";
  }
}

function sendError(
  reply: FastifyReply,
  request: FastifyRequest,
  error: unknown,
) {
  if (error instanceof ImportHttpError) {
    return reply.code(error.statusCode).send({
      error: {
        code: error.errorCode,
        message: error.message,
        requestId: request.id,
      },
    });
  }
  const pgCode =
    (error as { code?: string; cause?: { code?: string } })?.code ??
    (error as { cause?: { code?: string } })?.cause?.code;
  if (pgCode === "23505") {
    return reply.code(409).send({
      error: {
        code: "import_already_running",
        message: "An import of this kind is already active for this workspace",
        requestId: request.id,
      },
    });
  }
  throw error;
}

async function requireUser(db: Database, request: FastifyRequest) {
  const token = request.cookies?.[sessionCookieName];
  if (!token)
    throw new ImportHttpError(
      401,
      "authentication_required",
      "Sign in to continue",
    );
  const user = await getSessionUser(db, token);
  if (!user)
    throw new ImportHttpError(
      401,
      "authentication_required",
      "Sign in to continue",
    );
  return user;
}

async function authorize(
  db: Database,
  userId: string,
  workspaceId: string,
  action: "repositories.manage" | "product.use",
) {
  const access = await loadWorkspaceAccess(db, userId, workspaceId);
  if (!access)
    throw new ImportHttpError(
      404,
      "workspace_not_found",
      "Workspace not found",
    );
  const decision = decideWorkspaceAction(
    access.roles,
    access.capabilities,
    action,
    access.archived,
  );
  if (decision.outcome !== "allow") {
    throw new ImportHttpError(
      403,
      decision.reason,
      "You do not have permission to perform this action",
    );
  }
  return access;
}

function serializeImportRow(
  row: typeof workspaceImports.$inferSelect,
  indexInfo?: {
    status: WorkspaceImportRun["applicationIndexStatus"];
    errorCode: string | null;
  } | null,
): WorkspaceImportRun {
  const {
    reviewSource: _reviewSource,
    contextArtifacts: _contextArtifacts,
    reviewRecoveryJobId: _reviewRecoveryJobId,
    reviewCreateStarted: _reviewCreateStarted,
    projectReferences: _projectReferences,
    ...summary
  } = row.summary ?? {};
  const { attemptId: _attemptId, ...progress } = row.progress;
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    kind: row.kind,
    provider: row.provider,
    status: row.status,
    stage: row.stage,
    sourceConfig: row.sourceConfig,
    progress,
    summary: row.summary ? summary : null,
    warnings: row.warnings,
    errorCode: row.errorCode ?? null,
    errorMessage: row.errorMessage ?? null,
    createdByUserId: row.createdByUserId ?? null,
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
    cancelRequestedAt: row.cancelRequestedAt?.toISOString() ?? null,
    canCancel:
      (row.status === "queued" || row.status === "running") &&
      !row.cancelRequestedAt &&
      preparationStages.includes(row.stage),
    canRecoverReview:
      row.status === "failed" && Boolean(row.summary?.reviewSource),
    applicationIndexStatus: indexInfo?.status ?? null,
    applicationIndexErrorCode: indexInfo?.errorCode ?? null,
  };
}

async function requireStoryImportDestination(
  db: Pick<Database, "select">,
  workspaceId: string,
) {
  const [workspace] = await db
    .select({ contextPublicationMode: workspaces.contextPublicationMode })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  if (!workspace)
    throw new ImportHttpError(
      404,
      "workspace_not_found",
      "Workspace not found",
    );

  const [contextRepo] = await db
    .select()
    .from(repositoryConnections)
    .where(
      and(
        eq(repositoryConnections.workspaceId, workspaceId),
        eq(repositoryConnections.kind, "context"),
        isNull(repositoryConnections.deletedAt),
      ),
    )
    .limit(1);
  if (contextRepo?.status !== "current" || !contextRepo.currentRevision) {
    throw new ImportHttpError(
      409,
      "context_repository_not_ready",
      "Context repository must be synchronized before importing stories",
    );
  }
  if (workspace.contextPublicationMode !== "forge_review") return;
  if (!contextRepo.gitForgeConnectionId || !contextRepo.fullName) {
    throw new ImportHttpError(
      409,
      "forge_review_unavailable",
      "Git forge review publication requires an active Git forge connection for the context repository",
    );
  }
  const [forge] = await db
    .select({ status: gitForgeConnections.status })
    .from(gitForgeConnections)
    .where(eq(gitForgeConnections.id, contextRepo.gitForgeConnectionId))
    .limit(1);
  if (forge?.status !== "current") {
    throw new ImportHttpError(
      409,
      "forge_review_unavailable",
      "Git forge connection is not active",
    );
  }
}

async function reviewStillOpen(
  db: Pick<Database, "select">,
  row: typeof workspaceImports.$inferSelect,
  options: WorkspaceImportApiOptions,
) {
  const number = row.summary?.pullRequestNumber;
  if (!number) return true;
  const pinned = row.summary?.reviewSource;
  const source = pinned ?? (await legacyReviewSource(db, row.workspaceId));
  if (!source) return true;
  const [forge] = await db
    .select()
    .from(gitForgeConnections)
    .where(
      and(
        eq(gitForgeConnections.id, source.connectionId),
        eq(gitForgeConnections.workspaceId, row.workspaceId),
        eq(gitForgeConnections.baseUrl, source.forgeUrl),
        eq(gitForgeConnections.provider, parseGitForgeType(source.provider)),
        eq(gitForgeConnections.status, "current"),
      ),
    )
    .limit(1);
  if (!forge) return true;
  try {
    const provider = options.gitForgeProviderFactory(
      parseGitForgeType(forge.provider),
      forge.baseUrl,
      decryptRepositoryCredential(
        forge.apiTokenEncrypted,
        options.encryptionKey,
      ).token,
    );
    const review = await provider.getPullRequest?.(source.fullName, number);
    if (!pinned && review?.url !== row.summary?.pullRequestUrl) return true;
    return review?.state !== "closed";
  } catch {
    return true;
  }
}

async function legacyReviewSource(
  db: Pick<Database, "select">,
  workspaceId: string,
) {
  const [source] = await db
    .select({
      connectionId: gitForgeConnections.id,
      forgeUrl: gitForgeConnections.baseUrl,
      provider: gitForgeConnections.provider,
      fullName: repositoryConnections.fullName,
    })
    .from(repositoryConnections)
    .innerJoin(
      gitForgeConnections,
      eq(repositoryConnections.gitForgeConnectionId, gitForgeConnections.id),
    )
    .where(
      and(
        eq(repositoryConnections.workspaceId, workspaceId),
        eq(repositoryConnections.kind, "context"),
        isNull(repositoryConnections.deletedAt),
      ),
    )
    .limit(1);
  if (!source?.fullName) return null;
  return { ...source, fullName: source.fullName };
}

export function registerWorkspaceImportRoutes(
  app: FastifyInstance,
  db: Database,
  options: WorkspaceImportApiOptions,
) {
  app.get("/api/workspaces/:workspaceId/imports", async (request, reply) => {
    try {
      const user = await requireUser(db, request);
      const workspaceId = idSchema.parse(
        (request.params as { workspaceId: string }).workspaceId,
      );
      const access = await loadWorkspaceAccess(db, user.id, workspaceId);
      if (!access)
        throw new ImportHttpError(
          404,
          "workspace_not_found",
          "Workspace not found",
        );

      const canCode =
        decideWorkspaceAction(
          access.roles,
          access.capabilities,
          "repositories.manage",
          access.archived,
        ).outcome === "allow";
      const canStories =
        decideWorkspaceAction(
          access.roles,
          access.capabilities,
          "product.use",
          access.archived,
        ).outcome === "allow";
      if (!canCode && !canStories) {
        throw new ImportHttpError(
          403,
          "role_forbidden",
          "You do not have permission to view workspace imports",
        );
      }

      const allowedKinds: Array<"code" | "stories"> = [];
      if (canCode) allowedKinds.push("code");
      if (canStories) allowedKinds.push("stories");

      const visibleImports = and(
        eq(workspaceImports.workspaceId, workspaceId),
        inArray(workspaceImports.kind, allowedKinds),
      );
      const recentActivity = desc(
        sql`greatest(${workspaceImports.createdAt}, ${workspaceImports.finishedAt}, ${workspaceImports.updatedAt})`,
      );
      const recentIds = db
        .select({ id: workspaceImports.id })
        .from(workspaceImports)
        .where(visibleImports)
        .orderBy(recentActivity, desc(workspaceImports.id))
        .limit(50);
      const rows = await db
        .select()
        .from(workspaceImports)
        .where(
          and(
            visibleImports,
            or(
              inArray(workspaceImports.id, recentIds),
              inArray(workspaceImports.status, ["queued", "running"]),
              hasUnconfirmedReview,
            ),
          ),
        )
        .orderBy(recentActivity, desc(workspaceImports.id));

      const browsable = browsablePrimaryIndex(db, workspaceId).as("browsable");
      const latest = latestSourceIndex(db, workspaceId);
      const indexRuns = canCode
        ? await db
            .select({
              importId: repositoryRevisions.operationId,
              status: applicationIndexRuns.status,
              errorCode: applicationIndexRuns.errorCode,
              latestStatus: latest.status,
              latestErrorCode: latest.errorCode,
              browsableRevision: browsable.revision,
            })
            .from(repositoryRevisions)
            .leftJoin(
              applicationIndexRuns,
              and(
                eq(applicationIndexRuns.workspaceId, workspaceId),
                eq(
                  repositoryRevisions.connectionId,
                  applicationIndexRuns.connectionId,
                ),
                eq(
                  repositoryRevisions.sourceGeneration,
                  applicationIndexRuns.sourceGeneration,
                ),
                eq(repositoryRevisions.revision, applicationIndexRuns.revision),
              ),
            )
            .leftJoin(
              repositoryConnections,
              and(
                eq(repositoryConnections.id, repositoryRevisions.connectionId),
                eq(repositoryConnections.workspaceId, workspaceId),
                eq(repositoryConnections.kind, "primary_application"),
                eq(
                  repositoryConnections.sourceGeneration,
                  repositoryRevisions.sourceGeneration,
                ),
                isNull(repositoryConnections.pendingUrl),
                isNull(repositoryConnections.deletedAt),
              ),
            )
            .leftJoin(
              browsable,
              and(
                eq(browsable.connectionId, repositoryRevisions.connectionId),
                eq(browsable.sourceUrl, repositoryRevisions.url),
              ),
            )
            .leftJoinLateral(latest, sql`true`)
            .where(
              inArray(
                repositoryRevisions.operationId,
                rows.filter((row) => row.kind === "code").map((row) => row.id),
              ),
            )
            .orderBy(
              asc(applicationIndexRuns.attempts),
              asc(applicationIndexRuns.createdAt),
            )
        : [];

      const indexMap = new Map<string, (typeof indexRuns)[number]>();
      for (const run of indexRuns) {
        if (!indexMap.has(run.importId)) {
          indexMap.set(run.importId, run);
        }
      }

      const directStories = rows.filter(
        (row) =>
          row.kind === "stories" &&
          row.status === "succeeded" &&
          row.summary?.publicationMode === "direct" &&
          row.summary.commitSha,
      );
      const storyIds = directStories.map((row) => row.id);
      const contextAttempt = db
        .select({ status: contextIndexRuns.status })
        .from(contextIndexRuns)
        .where(
          and(
            eq(contextIndexRuns.workspaceId, workspaceId),
            eq(contextIndexRuns.connectionId, repositoryRevisions.connectionId),
            eq(
              contextIndexRuns.revision,
              repositoryConnections.currentRevision,
            ),
          ),
        )
        .orderBy(desc(contextIndexRuns.attempts), desc(contextIndexRuns.id))
        .limit(1)
        .as("context_attempt");
      const missingIds = sql<string[]>`array(
          select imported."stableId"
          from jsonb_to_recordset(${workspaceImports.summary}->'contextArtifacts')
            as imported("stableId" text, "externalId" text, "externalUrl" text, kind text)
          where not exists (
            select 1 from ${indexedContextArtifacts}
            where ${indexedContextArtifacts.runId} = ${contextIndexRuns.id}
              and ${indexedContextArtifacts.stableId} = imported."stableId"
              and ${indexedContextArtifacts.type} = imported.kind
              and ${indexedContextArtifacts.properties}->>'external_source' = ${workspaceImports.provider}::text
              and ${indexedContextArtifacts.properties}->>'external_id' = imported."externalId"
              and ${indexedContextArtifacts.properties}->>'external_url' = imported."externalUrl"
              and ${indexedContextArtifacts.authoritative}
          )
        )`;
      const contextStatuses = new Map(
        storyIds.length
          ? (
              await db
                .select({
                  importId: repositoryRevisions.operationId,
                  missingIds: sql<
                    string[] | null
                  >`case when ${contextIndexRuns.id} is not null and ${workspaceImports.summary}->'contextArtifacts' is not null then ${missingIds} end`,
                  status: sql<
                    "pending" | "completed" | "failed" | "unavailable"
                  >`
                  case
                    when ${repositoryConnections.id} is null then 'unavailable'
                    when (
                        ${contextIndexRuns.revision} = ${repositoryRevisions.revision}
                        and ${workspaceImports.summary}->'contextArtifacts' is null
                      ) then 'completed'
                    when ${contextAttempt.status} = 'completed' then 'unavailable'
                    else coalesce(${contextAttempt.status}::text, 'pending')
                  end
                `,
                })
                .from(repositoryRevisions)
                .innerJoin(
                  workspaceImports,
                  eq(workspaceImports.id, repositoryRevisions.operationId),
                )
                .leftJoin(
                  repositoryConnections,
                  and(
                    eq(repositoryConnections.workspaceId, workspaceId),
                    eq(
                      repositoryConnections.id,
                      repositoryRevisions.connectionId,
                    ),
                    eq(repositoryConnections.kind, "context"),
                    eq(
                      repositoryConnections.sourceGeneration,
                      repositoryRevisions.sourceGeneration,
                    ),
                    isNull(repositoryConnections.deletedAt),
                  ),
                )
                .leftJoin(
                  contextIndexRuns,
                  and(
                    eq(contextIndexRuns.workspaceId, workspaceId),
                    eq(contextIndexRuns.connectionId, repositoryConnections.id),
                    eq(contextIndexRuns.current, true),
                    eq(contextIndexRuns.status, "completed"),
                  ),
                )
                .leftJoinLateral(contextAttempt, sql`true`)
                .where(inArray(repositoryRevisions.operationId, storyIds))
            ).map((run) => [run.importId, run] as const)
          : [],
      );

      return {
        imports: rows.map((row) => {
          const context = contextStatuses.get(row.id);
          const status =
            context?.missingIds?.length === 0
              ? "completed"
              : (context?.status ??
                (storyIds.includes(row.id) ? "unavailable" : null));
          const indexInfo =
            row.kind === "code" &&
            row.summary?.revision &&
            row.summary?.sourceGeneration
              ? (indexMap.get(row.id) ?? null)
              : null;
          return {
            ...serializeImportRow(row, indexInfo),
            currentIndexErrorCode:
              indexInfo?.latestStatus === "failed"
                ? (indexInfo.latestErrorCode ?? "application_index_failed")
                : null,
            browsableRevision: indexInfo?.browsableRevision ?? null,
            missingContextIds:
              status === "unavailable" ? (context?.missingIds ?? null) : null,
            contextIndexStatus: status,
          };
        }),
      };
    } catch (error) {
      return sendError(reply, request, error);
    }
  });

  app.get(
    "/api/workspaces/:workspaceId/imports/code/preflight",
    async (request, reply) => {
      try {
        const user = await requireUser(db, request);
        const workspaceId = idSchema.parse(
          (request.params as { workspaceId: string }).workspaceId,
        );
        await authorize(db, user.id, workspaceId, "repositories.manage");

        const [provisioning] = await db
          .select()
          .from(workspaceProvisioning)
          .where(eq(workspaceProvisioning.workspaceId, workspaceId))
          .limit(1);

        if (!provisioning || provisioning.status !== "ready") {
          const response: CodeImportPreflightResponse = {
            ready: false,
            state: "not_ready",
            reason: provisioning
              ? "provisioning_not_ready"
              : options.provisioningEnabled
                ? "provisioning_not_requested"
                : "provisioning_disabled",
            repositoryId: null,
            repositoryFullName: null,
            defaultBranch: null,
            seedRevision: null,
            branchCount: 0,
            tagCount: 0,
          };
          return response;
        }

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

        if (!repo || !repo.managed) {
          const response: CodeImportPreflightResponse = {
            ready: false,
            state: "not_ready",
            reason: "managed_repository_required",
            repositoryId: repo?.id ?? null,
            repositoryFullName: repo?.fullName ?? null,
            defaultBranch: repo?.defaultBranch ?? null,
            seedRevision: null,
            branchCount: 0,
            tagCount: 0,
          };
          return response;
        }

        const [seedRevRow] = await db
          .select({ revision: repositoryRevisions.revision })
          .from(repositoryRevisions)
          .where(
            and(
              eq(repositoryRevisions.connectionId, repo.id),
              eq(repositoryRevisions.operationId, repo.id),
            ),
          )
          .limit(1);
        const seedRevision =
          seedRevRow?.revision ?? repo.currentRevision ?? null;

        let branches: Array<{ name: string; revision: string }> = [];
        let tags: Array<{ name: string; revision: string }> = [];
        let inspectedRefs = false;

        if (repo.gitForgeConnectionId && repo.fullName) {
          const [fj] = await db
            .select()
            .from(gitForgeConnections)
            .where(eq(gitForgeConnections.id, repo.gitForgeConnectionId))
            .limit(1);
          if (fj) {
            const token = decryptRepositoryCredential(
              fj.apiTokenEncrypted,
              options.encryptionKey,
            ).token;
            const provider = options.gitForgeProviderFactory(
              parseGitForgeType(fj.provider),
              fj.baseUrl,
              token,
            );
            if (
              provider.listRepositoryBranches &&
              provider.listRepositoryTags
            ) {
              branches = await provider.listRepositoryBranches(repo.fullName);
              tags = await provider.listRepositoryTags(repo.fullName);
              inspectedRefs = true;
            }
          }
        } else if (options.refsInspector && repo.url) {
          const cred = repo.credentialEncrypted
            ? decryptRepositoryCredential(
                repo.credentialEncrypted,
                options.encryptionKey,
              )
            : undefined;
          const inspected = await options.refsInspector({
            url: repo.url,
            credential: cred,
          });
          branches = inspected.branches;
          tags = inspected.tags;
          inspectedRefs = true;
        }

        if (!inspectedRefs) {
          const response: CodeImportPreflightResponse = {
            ready: false,
            state: "not_ready",
            reason: "repository_unavailable",
            repositoryId: repo.id,
            repositoryFullName: repo.fullName ?? null,
            defaultBranch: repo.defaultBranch ?? repo.ref,
            seedRevision,
            branchCount: 0,
            tagCount: 0,
          };
          return response;
        }

        const isSeedOnly =
          tags.length === 0 &&
          branches.length <= 1 &&
          (branches.length === 0 ||
            (seedRevision !== null && branches[0]!.revision === seedRevision));

        const response: CodeImportPreflightResponse = {
          ready: true,
          state: isSeedOnly ? "seed_only" : "has_existing_commits",
          reason: null,
          repositoryId: repo.id,
          repositoryFullName: repo.fullName ?? null,
          defaultBranch: repo.defaultBranch ?? repo.ref,
          seedRevision,
          branchCount: branches.length,
          tagCount: tags.length,
        };
        return response;
      } catch (error) {
        return sendError(reply, request, error);
      }
    },
  );

  app.post(
    "/api/workspaces/:workspaceId/imports/code",
    async (request, reply) => {
      try {
        const user = await requireUser(db, request);
        const workspaceId = idSchema.parse(
          (request.params as { workspaceId: string }).workspaceId,
        );
        await authorize(db, user.id, workspaceId, "repositories.manage");
        const input = createCodeImportRequestSchema.parse(request.body);

        const [provisioning] = await db
          .select()
          .from(workspaceProvisioning)
          .where(eq(workspaceProvisioning.workspaceId, workspaceId))
          .limit(1);
        if (!provisioning || provisioning.status !== "ready") {
          throw new ImportHttpError(
            409,
            "provisioning_not_ready",
            "Workspace provisioning must complete before importing code",
          );
        }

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
        if (!repo || !repo.managed) {
          throw new ImportHttpError(
            409,
            "managed_repository_required",
            "Code import requires a managed primary application repository",
          );
        }

        const source = input.token
          ? await resolveRepositorySource(
              db,
              user.id,
              workspaceId,
              input.sourceUrl,
            )
          : null;
        if (input.token && !source)
          throw new ImportHttpError(
            404,
            "repository_unavailable",
            "Repository was not found",
          );
        const credentialEncrypted = input.token
          ? encryptRepositoryCredential(
              {
                ...(input.username ? { username: input.username } : {}),
                token: input.token,
              },
              options.encryptionKey,
            )
          : null;
        const credentialExpiresAt = credentialEncrypted
          ? new Date(Date.now() + CREDENTIAL_TTL_MS)
          : null;

        const sourceConfig: WorkspaceImportSourceConfig = {
          sourceUrl: input.sourceUrl,
          ...(input.username ? { username: input.username } : {}),
          replaceExisting: input.replaceExisting,
        };

        const created = await db.transaction(async (tx) => {
          if (source)
            await tx
              .insert(repositoryAccessSources)
              .values(source)
              .onConflictDoNothing();
          const [inserted] = await tx
            .insert(workspaceImports)
            .values({
              workspaceId,
              kind: "code",
              provider: "git",
              status: "queued",
              stage: "queued",
              sourceConfig,
              progress: {},
              warnings: [],
              createdByUserId: user.id,
              credentialEncrypted,
              credentialExpiresAt,
            })
            .returning();

          await tx.insert(jobOutbox).values({
            id: inserted!.id,
            queue: "workspace-import",
            payload: { workspaceId, importId: inserted!.id },
          });

          return inserted!;
        });

        return reply.code(202).send(serializeImportRow(created));
      } catch (error) {
        return sendError(reply, request, error);
      }
    },
  );

  app.post(
    "/api/workspaces/:workspaceId/imports/stories",
    async (request, reply) => {
      try {
        const user = await requireUser(db, request);
        const workspaceId = idSchema.parse(
          (request.params as { workspaceId: string }).workspaceId,
        );
        await authorize(db, user.id, workspaceId, "product.use");
        const input = createStoryImportRequestSchema.parse(request.body);
        const sourceConfig: WorkspaceImportSourceConfig =
          input.provider === "github"
            ? {
                baseUrl: input.baseUrl ?? "https://api.github.com",
                repository: input.repository,
              }
            : input.provider === "jira"
              ? {
                  deployment: input.deployment,
                  baseUrl: input.baseUrl,
                  projectKey: input.projectKey,
                  ...(input.email ? { email: input.email } : {}),
                }
              : {
                  baseUrl: input.baseUrl ?? "https://gitlab.com",
                  project: input.project,
                };

        const created = await db.transaction(async (tx) => {
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtext(${`story-import:${workspaceId}`}))`,
          );
          const existing = await tx
            .select()
            .from(workspaceImports)
            .where(
              and(
                eq(workspaceImports.workspaceId, workspaceId),
                eq(workspaceImports.kind, "stories"),
                or(
                  inArray(workspaceImports.status, ["queued", "running"]),
                  hasReviewSource,
                  hasReviewReceipt,
                ),
              ),
            )
            .orderBy(workspaceImports.id)
            .for("update");
          const [baseUrl, project] = storyImportSource(
            input.provider,
            sourceConfig,
          );
          for (const row of existing) {
            if (row.provider !== input.provider) continue;
            const [existingUrl, existingProject] = storyImportSource(
              row.provider,
              row.sourceConfig,
            );
            if (
              existingUrl !== baseUrl ||
              (existingProject !== project &&
                !row.summary?.projectReferences?.some(
                  (alias) => alias.toLowerCase() === project,
                ))
            )
              continue;
            if (
              row.status !== "succeeded" ||
              (await reviewStillOpen(tx, row, options))
            ) {
              await tx
                .update(workspaceImports)
                .set({ updatedAt: new Date() })
                .where(eq(workspaceImports.id, row.id));
              return row;
            }
          }

          await requireStoryImportDestination(tx, workspaceId);
          const credentialEncrypted = encryptRepositoryCredential(
            {
              ...(input.provider === "jira" && input.email
                ? { username: input.email }
                : {}),
              token: input.token,
            },
            options.encryptionKey,
          );
          const credentialExpiresAt = new Date(Date.now() + CREDENTIAL_TTL_MS);
          const [inserted] = await tx
            .insert(workspaceImports)
            .values({
              workspaceId,
              kind: "stories",
              provider: input.provider,
              status: "queued",
              stage: "queued",
              sourceConfig,
              progress: {},
              warnings: [],
              createdByUserId: user.id,
              credentialEncrypted,
              credentialExpiresAt,
            })
            .returning();

          await tx.insert(jobOutbox).values({
            id: inserted!.id,
            queue: "workspace-import",
            payload: { workspaceId, importId: inserted!.id },
          });

          return inserted!;
        });

        return reply.code(202).send(serializeImportRow(created));
      } catch (error) {
        return sendError(reply, request, error);
      }
    },
  );

  function importAction(action: "cancel" | "recover-review") {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const user = await requireUser(db, request);
        const params = request.params as {
          workspaceId: string;
          importId: string;
        };
        const workspaceId = idSchema.parse(params.workspaceId);
        const importId = idSchema.parse(params.importId);

        const access = await loadWorkspaceAccess(db, user.id, workspaceId);
        if (!access)
          throw new ImportHttpError(
            404,
            "workspace_not_found",
            "Workspace not found",
          );
        const canCode =
          decideWorkspaceAction(
            access.roles,
            access.capabilities,
            "repositories.manage",
            access.archived,
          ).outcome === "allow";
        const canStories =
          decideWorkspaceAction(
            access.roles,
            access.capabilities,
            "product.use",
            access.archived,
          ).outcome === "allow";
        if (!canCode && !canStories) {
          throw new ImportHttpError(
            403,
            "role_forbidden",
            "You do not have permission to manage workspace imports",
          );
        }

        const updated = await db.transaction(async (tx) => {
          const [existing] = await tx
            .select()
            .from(workspaceImports)
            .where(
              and(
                eq(workspaceImports.workspaceId, workspaceId),
                eq(workspaceImports.id, importId),
              ),
            )
            .limit(1)
            .for("update");
          if (!existing)
            throw new ImportHttpError(
              404,
              "import_not_found",
              "Import run not found",
            );

          if (
            (existing.kind === "code" && !canCode) ||
            (existing.kind === "stories" && !canStories)
          ) {
            throw new ImportHttpError(
              403,
              "role_forbidden",
              "You do not have permission to manage this import",
            );
          }

          const now = new Date();
          if (action === "recover-review") {
            if (
              existing.summary?.pullRequestUrl ||
              (existing.summary?.reviewSource && existing.status === "running")
            ) {
              return existing;
            }
            if (
              existing.status !== "failed" ||
              !existing.summary?.reviewSource
            ) {
              throw new ImportHttpError(
                409,
                "review_recovery_unavailable",
                "This import has no review to recover",
              );
            }
            const recoveryJobId = crypto.randomUUID();
            await tx
              .update(workspaceImports)
              .set({
                status: "running",
                stage: "publishing",
                credentialEncrypted: null,
                errorCode: null,
                errorMessage: null,
                finishedAt: null,
                updatedAt: now,
                summary: {
                  ...existing.summary,
                  reviewRecoveryJobId: recoveryJobId,
                },
              })
              .where(eq(workspaceImports.id, importId));
            await tx.insert(jobOutbox).values({
              id: recoveryJobId,
              queue: "workspace-import",
              payload: { workspaceId, importId },
            });
            await recordAudit(tx, {
              workspaceId,
              actorId: user.id,
              action: "workspace_import.stories.review_recovery_requested",
              targetType: "workspace_import",
              targetId: importId,
              requestId: request.id,
              outcome: "requested",
            });
            return existing;
          }

          if (existing.status === "cancelled") return existing;
          if (existing.status !== "queued" && existing.status !== "running") {
            throw new ImportHttpError(
              409,
              "import_not_active",
              "This import has already finished",
            );
          }
          if (!preparationStages.includes(existing.stage)) {
            throw new ImportHttpError(
              409,
              "import_publication_started",
              "Publication has started. This import can no longer be cancelled",
            );
          }
          if (existing.cancelRequestedAt) return existing;

          const queued = existing.status === "queued";
          const [cancelled] = await tx
            .update(workspaceImports)
            .set({
              cancelRequestedAt: now,
              updatedAt: now,
              credentialEncrypted: null,
              ...(queued
                ? {
                    status: "cancelled" as const,
                    stage: "cancelled" as const,
                    finishedAt: now,
                  }
                : {}),
            })
            .where(eq(workspaceImports.id, importId))
            .returning();
          await recordAudit(tx, {
            workspaceId,
            actorId: user.id,
            action: `workspace_import.${existing.kind}.${queued ? "cancelled" : "cancellation_requested"}`,
            targetType: "workspace_import",
            targetId: importId,
            requestId: request.id,
            outcome: queued ? "cancelled" : "requested",
            metadata: {
              kind: existing.kind,
              provider: existing.provider,
              stage: existing.stage,
            },
          });
          return cancelled!;
        });
        return action === "recover-review"
          ? reply.code(204).send()
          : serializeImportRow(updated);
      } catch (error) {
        return sendError(reply, request, error);
      }
    };
  }
  app.post(
    "/api/workspaces/:workspaceId/imports/:importId/cancel",
    importAction("cancel"),
  );
  app.post(
    "/api/workspaces/:workspaceId/imports/:importId/recover-review",
    importAction("recover-review"),
  );
}
