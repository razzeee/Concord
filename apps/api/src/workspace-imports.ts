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
  sessionCookieName,
} from "@concord/auth";
import {
  createCodeImportRequestSchema,
  createStoryImportRequestSchema,
  idSchema,
  type CodeImportPreflightResponse,
  type WorkspaceImportRun,
  type WorkspaceImportSourceConfig,
} from "@concord/contracts";
import {
  applicationIndexRuns,
  createDatabase,
  gitForgeConnections,
  jobOutbox,
  repositoryConnections,
  repositoryRevisions,
  workspaceImports,
  workspaceProvisioning,
  workspaces,
} from "@concord/database";
import {
  decryptRepositoryCredential,
  encryptRepositoryCredential,
  type RepositoryRefsInspector,
} from "@concord/git";
import { decideWorkspaceAction } from "@concord/policy";

type Database = ReturnType<typeof createDatabase>["db"];

const CREDENTIAL_TTL_MS = 30 * 60 * 1_000;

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
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    kind: row.kind,
    provider: row.provider,
    status: row.status,
    stage: row.stage,
    sourceConfig: row.sourceConfig,
    progress: row.progress,
    summary: row.summary ?? null,
    warnings: row.warnings,
    errorCode: row.errorCode ?? null,
    errorMessage: row.errorMessage ?? null,
    createdByUserId: row.createdByUserId ?? null,
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
    cancelRequestedAt: row.cancelRequestedAt?.toISOString() ?? null,
    applicationIndexStatus: indexInfo?.status ?? null,
    applicationIndexErrorCode: indexInfo?.errorCode ?? null,
  };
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
      const recentIds = db
        .select({ id: workspaceImports.id })
        .from(workspaceImports)
        .where(visibleImports)
        .orderBy(desc(workspaceImports.createdAt), desc(workspaceImports.id))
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
            ),
          ),
        )
        .orderBy(desc(workspaceImports.createdAt), desc(workspaceImports.id));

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

      return {
        imports: rows.map((row) => {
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
              fj.provider === "gitlab" ? "gitlab" : "forgejo",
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

        if (
          !contextRepo ||
          contextRepo.status !== "current" ||
          !contextRepo.currentRevision
        ) {
          throw new ImportHttpError(
            409,
            "context_repository_not_ready",
            "Context repository must be synchronized before importing stories",
          );
        }

        if (workspace.contextPublicationMode === "forge_review") {
          if (!contextRepo.gitForgeConnectionId || !contextRepo.fullName) {
            throw new ImportHttpError(
              409,
              "forge_review_unavailable",
              "Git forge review publication requires an active Git forge connection for the context repository",
            );
          }
          const [fj] = await db
            .select({ status: gitForgeConnections.status })
            .from(gitForgeConnections)
            .where(eq(gitForgeConnections.id, contextRepo.gitForgeConnectionId))
            .limit(1);
          if (!fj || fj.status !== "current") {
            throw new ImportHttpError(
              409,
              "forge_review_unavailable",
              "Git forge connection is not active",
            );
          }
        }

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

  app.post(
    "/api/workspaces/:workspaceId/imports/:importId/cancel",
    async (request, reply) => {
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
            "You do not have permission to cancel workspace imports",
          );
        }

        const [existing] = await db
          .select()
          .from(workspaceImports)
          .where(
            and(
              eq(workspaceImports.workspaceId, workspaceId),
              eq(workspaceImports.id, importId),
            ),
          )
          .limit(1);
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
            "You do not have permission to cancel this import",
          );
        }

        if (
          existing.status === "succeeded" ||
          existing.status === "failed" ||
          existing.status === "cancelled"
        ) {
          return serializeImportRow(existing);
        }

        const now = new Date();
        if (existing.status === "queued") {
          const updated = await db.transaction(async (tx) => {
            const [row] = await tx
              .update(workspaceImports)
              .set({
                status: "cancelled",
                stage: "cancelled",
                cancelRequestedAt: now,
                finishedAt: now,
                credentialEncrypted: null,
                updatedAt: now,
              })
              .where(
                and(
                  eq(workspaceImports.id, importId),
                  eq(workspaceImports.status, "queued"),
                ),
              )
              .returning();
            if (row) {
              await recordAudit(tx, {
                workspaceId,
                actorId: user.id,
                action: `workspace_import.${row.kind}.cancelled`,
                targetType: "workspace_import",
                targetId: row.id,
                requestId: request.id,
                outcome: "cancelled",
                metadata: {
                  kind: row.kind,
                  provider: row.provider,
                  stage: "queued",
                },
              });
              return row;
            }
            const [current] = await tx
              .select()
              .from(workspaceImports)
              .where(eq(workspaceImports.id, importId))
              .limit(1);
            return current!;
          });
          return serializeImportRow(updated);
        }

        const [updated] = await db
          .update(workspaceImports)
          .set({
            cancelRequestedAt: now,
            updatedAt: now,
          })
          .where(eq(workspaceImports.id, importId))
          .returning();
        return serializeImportRow(updated ?? existing);
      } catch (error) {
        return sendError(reply, request, error);
      }
    },
  );
}
