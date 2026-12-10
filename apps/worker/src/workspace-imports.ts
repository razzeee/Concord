import { createHash } from "node:crypto";
import { and, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { recordAudit } from "@concord/audit";
import {
  omitUndefined,
  type Capability,
  type WorkspaceImportSourceConfig,
  type WorkspaceImportSummary,
} from "@concord/contracts";
import {
  createDatabase,
  gitForgeConnections,
  jobOutbox,
  repositoryConnections,
  repositoryRevisions,
  users,
  workspaceImports,
  workspaceProvisioning,
  workspaces,
} from "@concord/database";
import {
  decryptRepositoryCredential,
  gitForgeCommitUrl,
  parseGitForgeType,
  RepositoryImportError,
  RepositoryPublicationError,
  type ForgejoProvider,
  type RepositoryBatchPublisher,
  type RepositoryImporter,
  type RepositoryRefsInspector,
  type RepositorySnapshotReader,
} from "@concord/git";
import { fetchGitHubIssues } from "./imports/github.js";
import { fetchJiraIssues } from "./imports/jira.js";
import { fetchGitLabIssues } from "./imports/gitlab.js";
import { mapExternalIssuesToContextBatch } from "./imports/mapper.js";
import {
  StoryImportProviderError,
  type ProviderFetchOptions,
} from "./imports/types.js";

type Database = ReturnType<typeof createDatabase>["db"];

export interface WorkspaceImportWorkerDeps {
  encryptionKey: string;
  gitForgeProviderFactory: (
    provider: import("@concord/git").GitForgeProviderType,
    baseUrl: string,
    token: string,
  ) => import("@concord/git").GitForgeCoreProvider;
  repositoryImporter: RepositoryImporter;
  refsInspector?: RepositoryRefsInspector | undefined;
  snapshotReader: RepositorySnapshotReader;
  batchPublisher: RepositoryBatchPublisher;
  providerFetchOptions?: Omit<
    ProviderFetchOptions,
    "isCancelled" | "onProgress"
  >;
  canRetryTransient?: boolean;
}

function deterministicOperationId(
  queue: string,
  connectionId: string,
  revision: string,
): string {
  const hash = createHash("sha256")
    .update(`${queue}:${connectionId}:${revision}`)
    .digest("hex");
  const variant = ((Number.parseInt(hash[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-${variant}${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

export async function sweepExpiredImportCredentials(
  db: Database,
): Promise<number> {
  const now = new Date();
  await db.transaction(async (tx) => {
    const expiredRows = await tx
      .update(workspaceImports)
      .set({
        status: "failed",
        stage: "failed",
        errorCode: "credential_expired",
        errorMessage:
          "One-time import credentials expired before the import could complete",
        credentialEncrypted: null,
        finishedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          inArray(workspaceImports.status, ["queued", "running"]),
          isNotNull(workspaceImports.credentialEncrypted),
          lt(workspaceImports.credentialExpiresAt, now),
        ),
      )
      .returning({
        id: workspaceImports.id,
        workspaceId: workspaceImports.workspaceId,
        kind: workspaceImports.kind,
        provider: workspaceImports.provider,
        createdByUserId: workspaceImports.createdByUserId,
      });

    for (const expired of expiredRows) {
      await recordAudit(tx, {
        workspaceId: expired.workspaceId,
        actorId: expired.createdByUserId,
        action: `workspace_import.${expired.kind}.failed`,
        targetType: "workspace_import",
        targetId: expired.id,
        requestId: expired.id,
        outcome: "failed",
        metadata: {
          kind: expired.kind,
          provider: expired.provider,
          errorCode: "credential_expired",
        },
      });
    }
  });

  const cleared = await db
    .update(workspaceImports)
    .set({
      credentialEncrypted: null,
      updatedAt: now,
    })
    .where(
      and(
        isNotNull(workspaceImports.credentialEncrypted),
        or(
          lt(workspaceImports.credentialExpiresAt, now),
          inArray(workspaceImports.status, [
            "succeeded",
            "failed",
            "cancelled",
          ]),
        ),
      ),
    )
    .returning({ id: workspaceImports.id });

  return cleared.length;
}

class ImportProcessingError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ImportProcessingError";
  }
}

async function isCancelRequested(
  db: Database,
  importId: string,
): Promise<boolean> {
  const [row] = await db
    .select({
      cancelRequestedAt: workspaceImports.cancelRequestedAt,
      status: workspaceImports.status,
    })
    .from(workspaceImports)
    .where(eq(workspaceImports.id, importId))
    .limit(1);
  return !row || row.cancelRequestedAt !== null || row.status === "cancelled";
}

async function failImport(
  db: Database,
  row: typeof workspaceImports.$inferSelect,
  errorCode: string,
  errorMessage: string,
  summaryOverride?: WorkspaceImportSummary | null,
) {
  const now = new Date();
  await db.transaction(async (tx) => {
    await tx
      .update(workspaceImports)
      .set({
        status: "failed",
        stage: "failed",
        errorCode,
        errorMessage,
        ...(summaryOverride !== undefined ? { summary: summaryOverride } : {}),
        credentialEncrypted: null,
        finishedAt: now,
        updatedAt: now,
      })
      .where(eq(workspaceImports.id, row.id));

    await recordAudit(tx, {
      workspaceId: row.workspaceId,
      actorId: row.createdByUserId,
      action: `workspace_import.${row.kind}.failed`,
      targetType: "workspace_import",
      targetId: row.id,
      requestId: row.id,
      outcome: "failed",
      metadata: {
        kind: row.kind,
        provider: row.provider,
        errorCode,
        ...(row.sourceConfig.sourceUrl
          ? { sourceUrl: row.sourceConfig.sourceUrl }
          : {}),
        ...(row.sourceConfig.replaceExisting !== undefined
          ? { replaceExisting: row.sourceConfig.replaceExisting }
          : {}),
      },
    });
  });
}

async function cancelImport(
  db: Database,
  row: typeof workspaceImports.$inferSelect,
) {
  const now = new Date();
  await db.transaction(async (tx) => {
    await tx
      .update(workspaceImports)
      .set({
        status: "cancelled",
        stage: "cancelled",
        credentialEncrypted: null,
        finishedAt: now,
        updatedAt: now,
      })
      .where(eq(workspaceImports.id, row.id));

    await recordAudit(tx, {
      workspaceId: row.workspaceId,
      actorId: row.createdByUserId,
      action: `workspace_import.${row.kind}.cancelled`,
      targetType: "workspace_import",
      targetId: row.id,
      requestId: row.id,
      outcome: "cancelled",
      metadata: {
        kind: row.kind,
        provider: row.provider,
      },
    });
  });
}

async function runCodeImport(
  db: Database,
  row: typeof workspaceImports.$inferSelect,
  deps: WorkspaceImportWorkerDeps,
) {
  const config = row.sourceConfig as WorkspaceImportSourceConfig;
  const sourceUrl = config.sourceUrl;
  if (!sourceUrl) {
    throw new ImportProcessingError(
      "invalid_source_url",
      "Missing external repository URL",
    );
  }
  const replaceExisting = Boolean(config.replaceExisting);

  const [provisioning] = await db
    .select()
    .from(workspaceProvisioning)
    .where(eq(workspaceProvisioning.workspaceId, row.workspaceId))
    .limit(1);
  if (!provisioning || provisioning.status !== "ready") {
    throw new ImportProcessingError(
      "provisioning_not_ready",
      "Workspace provisioning is not ready",
    );
  }

  const [repo] = await db
    .select()
    .from(repositoryConnections)
    .where(
      and(
        eq(repositoryConnections.workspaceId, row.workspaceId),
        eq(repositoryConnections.kind, "primary_application"),
        isNull(repositoryConnections.deletedAt),
      ),
    )
    .limit(1);
  if (!repo || !repo.managed || !repo.url) {
    throw new ImportProcessingError(
      "managed_repository_required",
      "Managed primary application repository is required",
    );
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
    seedRevRow?.revision ?? repo.currentRevision ?? undefined;
  const previousDefaultBranch = repo.defaultBranch ?? repo.ref ?? undefined;
  const previousRevision = repo.currentRevision ?? null;

  let forgejoProvider: ForgejoProvider | null = null;
  if (repo.gitForgeConnectionId) {
    const [fj] = await db
      .select()
      .from(gitForgeConnections)
      .where(eq(gitForgeConnections.id, repo.gitForgeConnectionId))
      .limit(1);
    if (fj) {
      const token = decryptRepositoryCredential(
        fj.apiTokenEncrypted,
        deps.encryptionKey,
      ).token;
      forgejoProvider = deps.gitForgeProviderFactory(
        fj.provider === "gitlab" ? "gitlab" : "forgejo",
        fj.baseUrl,
        token,
      );
    }
  }

  let existingBranches: Array<{ name: string; revision: string }> = [];
  let existingTags: Array<{ name: string; revision: string }> = [];

  await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`repository:${repo.id}`}))`,
    );
    let inspectedRefs = false;
    if (
      forgejoProvider?.listRepositoryBranches &&
      forgejoProvider?.listRepositoryTags &&
      repo.fullName
    ) {
      existingBranches = await forgejoProvider.listRepositoryBranches(
        repo.fullName,
      );
      existingTags = await forgejoProvider.listRepositoryTags(repo.fullName);
      inspectedRefs = true;
    } else if (deps.refsInspector) {
      const targetCred = repo.credentialEncrypted
        ? decryptRepositoryCredential(
            repo.credentialEncrypted,
            deps.encryptionKey,
          )
        : undefined;
      const inspected = await deps.refsInspector({
        url: repo.url!,
        credential: targetCred,
      });
      existingBranches = inspected.branches;
      existingTags = inspected.tags;
      inspectedRefs = true;
    }

    if (!inspectedRefs && !replaceExisting) {
      throw new ImportProcessingError(
        "repository_unavailable",
        "Could not inspect managed repository refs before importing.",
      );
    }

    const isSeedOnly =
      inspectedRefs &&
      existingTags.length === 0 &&
      existingBranches.length <= 1 &&
      (existingBranches.length === 0 ||
        (seedRevision !== undefined &&
          existingBranches[0]!.revision === seedRevision));

    if (!isSeedOnly && !replaceExisting) {
      throw new ImportProcessingError(
        "repository_not_empty",
        "The managed repository already contains commits or extra branches/tags. Confirm destructive replacement to overwrite.",
      );
    }
  });

  if (await isCancelRequested(db, row.id)) {
    await cancelImport(db, row);
    return;
  }

  const sourceCredential = row.credentialEncrypted
    ? decryptRepositoryCredential(row.credentialEncrypted, deps.encryptionKey)
    : undefined;
  const targetCredential = repo.credentialEncrypted
    ? decryptRepositoryCredential(repo.credentialEncrypted, deps.encryptionKey)
    : undefined;

  await db
    .update(workspaceImports)
    .set({
      stage: "fetching",
      updatedAt: new Date(),
    })
    .where(eq(workspaceImports.id, row.id));

  if (await isCancelRequested(db, row.id)) {
    await cancelImport(db, row);
    return;
  }

  const prePushSummary: WorkspaceImportSummary = {
    sourceUrl,
    replaceExisting,
    previousDefaultBranch,
    previousRevision,
    pushStarted: false,
  };
  await db
    .update(workspaceImports)
    .set({
      stage: "pushing",
      summary: prePushSummary,
      updatedAt: new Date(),
    })
    .where(eq(workspaceImports.id, row.id));

  let imported;
  try {
    imported = await deps.repositoryImporter({
      sourceUrl,
      sourceCredential,
      targetUrl: repo.url,
      targetCredential,
      replaceExisting,
      seedBranch: previousDefaultBranch,
      seedRevision,
    });
  } catch (error) {
    const pushFailed =
      !(error instanceof RepositoryImportError) ||
      error.code === "repository_push_failed";
    if (pushFailed) {
      await db
        .update(workspaceImports)
        .set({
          summary: { ...prePushSummary, pushStarted: true },
          updatedAt: new Date(),
        })
        .where(eq(workspaceImports.id, row.id));
    }
    throw error;
  }

  await db
    .update(workspaceImports)
    .set({
      stage: "updating_repository",
      summary: { ...prePushSummary, pushStarted: true },
      progress: {
        branchCount: imported.branchCount,
        tagCount: imported.tagCount,
      },
      updatedAt: new Date(),
    })
    .where(eq(workspaceImports.id, row.id));

  if (
    forgejoProvider?.updateRepositoryDefaultBranch &&
    repo.fullName &&
    imported.defaultBranch !== previousDefaultBranch
  ) {
    await forgejoProvider.updateRepositoryDefaultBranch(
      repo.fullName,
      imported.defaultBranch,
    );
  }

  const now = new Date();
  let nextSourceGeneration = repo.sourceGeneration + 1;
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`repository:${repo.id}`}))`,
    );
    const [current] = await tx
      .select()
      .from(repositoryConnections)
      .where(
        and(
          eq(repositoryConnections.id, repo.id),
          isNull(repositoryConnections.deletedAt),
        ),
      )
      .limit(1)
      .for("update");
    if (!current)
      throw new ImportProcessingError(
        "managed_repository_required",
        "Managed repository no longer exists",
      );

    nextSourceGeneration = current.sourceGeneration + 1;
    const nextGeneration = current.generation + 1;

    await tx
      .update(repositoryConnections)
      .set({
        defaultBranch: imported.defaultBranch,
        ref: imported.defaultBranch,
        currentRevision: imported.revision,
        sourceTimestamp: new Date(imported.sourceTimestamp),
        synchronizedAt: now,
        status: "current",
        errorCode: null,
        sourceGeneration: nextSourceGeneration,
        generation: nextGeneration,
        updatedAt: now,
      })
      .where(eq(repositoryConnections.id, current.id));

    await tx
      .insert(repositoryRevisions)
      .values({
        connectionId: current.id,
        operationId: row.id,
        revision: imported.revision,
        url: current.url!,
        ref: imported.defaultBranch,
        sourceGeneration: nextSourceGeneration,
        sourceTimestamp: new Date(imported.sourceTimestamp),
        synchronizedAt: now,
      })
      .onConflictDoNothing();

    const reindexOpId = deterministicOperationId(
      "application-reindex",
      current.id,
      imported.revision,
    );
    const reindexPayload = {
      workspaceId: current.workspaceId,
      connectionId: current.id,
      generation: nextGeneration,
      revision: imported.revision,
      operationId: reindexOpId,
    };
    await tx
      .insert(jobOutbox)
      .values({
        id: reindexOpId,
        queue: "application-reindex",
        payload: reindexPayload,
      })
      .onConflictDoUpdate({
        target: jobOutbox.id,
        set: {
          queue: "application-reindex",
          payload: reindexPayload,
          dispatchedAt: null,
        },
      });
  });

  if (repo.fullName && forgejoProvider) {
    const importedBranchSet = new Set(imported.branches);
    const importedTagSet = new Set(imported.tags);

    if (
      forgejoProvider.deleteRepositoryBranch &&
      previousDefaultBranch &&
      !importedBranchSet.has(previousDefaultBranch)
    ) {
      await forgejoProvider.deleteRepositoryBranch(
        repo.fullName,
        previousDefaultBranch,
      );
    }

    if (replaceExisting) {
      if (forgejoProvider.deleteRepositoryBranch) {
        for (const b of existingBranches) {
          if (
            !importedBranchSet.has(b.name) &&
            b.name !== previousDefaultBranch
          ) {
            await forgejoProvider.deleteRepositoryBranch(repo.fullName, b.name);
          }
        }
      }
      if (forgejoProvider.deleteRepositoryTag) {
        for (const t of existingTags) {
          if (!importedTagSet.has(t.name)) {
            await forgejoProvider.deleteRepositoryTag(repo.fullName, t.name);
          }
        }
      }
    }
  }

  const finalSummary: WorkspaceImportSummary = {
    sourceUrl,
    replaceExisting,
    previousDefaultBranch,
    defaultBranch: imported.defaultBranch,
    previousRevision,
    revision: imported.revision,
    sourceGeneration: nextSourceGeneration,
    branchCount: imported.branchCount,
    tagCount: imported.tagCount,
    pushStarted: true,
  };

  await db.transaction(async (tx) => {
    await tx
      .update(workspaceImports)
      .set({
        status: "succeeded",
        stage: "completed",
        summary: finalSummary,
        progress: {
          branchCount: imported.branchCount,
          tagCount: imported.tagCount,
        },
        credentialEncrypted: null,
        finishedAt: now,
        updatedAt: now,
      })
      .where(eq(workspaceImports.id, row.id));

    await recordAudit(tx, {
      workspaceId: row.workspaceId,
      actorId: row.createdByUserId,
      action: "workspace_import.code.succeeded",
      targetType: "workspace_import",
      targetId: row.id,
      requestId: row.id,
      outcome: "succeeded",
      metadata: {
        sourceUrl,
        replaceExisting,
        previousDefaultBranch,
        defaultBranch: imported.defaultBranch,
        previousRevision,
        revision: imported.revision,
        sourceGeneration: nextSourceGeneration,
        branchCount: imported.branchCount,
        tagCount: imported.tagCount,
      },
    });
  });
}

async function runStoryImport(
  db: Database,
  row: typeof workspaceImports.$inferSelect,
  deps: WorkspaceImportWorkerDeps,
) {
  const config = row.sourceConfig as WorkspaceImportSourceConfig;
  const [workspace] = await db
    .select({
      capabilities: workspaces.capabilities,
      contextPublicationMode: workspaces.contextPublicationMode,
    })
    .from(workspaces)
    .where(eq(workspaces.id, row.workspaceId))
    .limit(1);
  if (!workspace) {
    throw new ImportProcessingError(
      "workspace_not_found",
      "Workspace not found",
    );
  }
  const enabledCapabilities = workspace.capabilities as Capability[];
  if (!enabledCapabilities.includes("product")) {
    throw new ImportProcessingError(
      "capability_disabled",
      "Product capability is disabled for this workspace",
    );
  }

  const [contextRepo] = await db
    .select()
    .from(repositoryConnections)
    .where(
      and(
        eq(repositoryConnections.workspaceId, row.workspaceId),
        eq(repositoryConnections.kind, "context"),
        isNull(repositoryConnections.deletedAt),
      ),
    )
    .limit(1);
  if (
    !contextRepo ||
    contextRepo.status !== "current" ||
    !contextRepo.currentRevision ||
    !contextRepo.url
  ) {
    throw new ImportProcessingError(
      "context_repository_not_ready",
      "Context repository is not synchronized",
    );
  }

  let forgejoConnection: typeof gitForgeConnections.$inferSelect | null = null;
  if (workspace.contextPublicationMode === "forge_review") {
    if (!contextRepo.gitForgeConnectionId || !contextRepo.fullName) {
      throw new ImportProcessingError(
        "forge_review_unavailable",
        "Git forge review publication is unavailable",
      );
    }
    const [fj] = await db
      .select()
      .from(gitForgeConnections)
      .where(eq(gitForgeConnections.id, contextRepo.gitForgeConnectionId))
      .limit(1);
    if (!fj || fj.status !== "current") {
      throw new ImportProcessingError(
        "forge_review_unavailable",
        "Git forge connection is not active",
      );
    }
    forgejoConnection = fj;
  } else if (contextRepo.gitForgeConnectionId) {
    const [fj] = await db
      .select()
      .from(gitForgeConnections)
      .where(eq(gitForgeConnections.id, contextRepo.gitForgeConnectionId))
      .limit(1);
    forgejoConnection = fj ?? null;
  }

  if (!row.credentialEncrypted) {
    throw new ImportProcessingError(
      "credential_expired",
      "Import credentials are no longer available",
    );
  }
  const credential = decryptRepositoryCredential(
    row.credentialEncrypted,
    deps.encryptionKey,
  );

  let importingUser = "concord-importer";
  let authorName = "Concord Importer";
  let authorEmail = "importer@concord.invalid";
  if (row.createdByUserId) {
    const [u] = await db
      .select({ email: users.email, name: users.name })
      .from(users)
      .where(eq(users.id, row.createdByUserId))
      .limit(1);
    if (u) {
      importingUser = u.email;
      authorName = u.name;
      authorEmail = u.email;
    }
  }

  await db
    .update(workspaceImports)
    .set({ stage: "fetching_issues", updatedAt: new Date() })
    .where(eq(workspaceImports.id, row.id));

  const fetchOpts: ProviderFetchOptions = {
    ...deps.providerFetchOptions,
    isCancelled: () => isCancelRequested(db, row.id),
    onProgress: async (fetchedCount) => {
      await db
        .update(workspaceImports)
        .set({
          progress: { fetchedCount },
          updatedAt: new Date(),
        })
        .where(eq(workspaceImports.id, row.id));
    },
  };

  let records;
  if (row.provider === "github") {
    records = await fetchGitHubIssues(
      {
        baseUrl: config.baseUrl,
        repository: config.repository ?? "",
        token: credential.token,
      },
      fetchOpts,
    );
  } else if (row.provider === "jira") {
    records = await fetchJiraIssues(
      {
        deployment: config.deployment ?? "cloud",
        baseUrl: config.baseUrl ?? "",
        projectKey: config.projectKey ?? "",
        email: config.email ?? credential.username,
        token: credential.token,
      },
      fetchOpts,
    );
  } else if (row.provider === "gitlab") {
    records = await fetchGitLabIssues(
      {
        baseUrl: config.baseUrl,
        project: config.project ?? "",
        token: credential.token,
      },
      fetchOpts,
    );
  } else {
    throw new ImportProcessingError(
      "unsupported_provider",
      "Unsupported story import provider",
    );
  }

  if (await isCancelRequested(db, row.id)) {
    await cancelImport(db, row);
    return;
  }

  await db
    .update(workspaceImports)
    .set({ stage: "mapping", updatedAt: new Date() })
    .where(eq(workspaceImports.id, row.id));

  const contextCred = contextRepo.credentialEncrypted
    ? decryptRepositoryCredential(
        contextRepo.credentialEncrypted,
        deps.encryptionKey,
      )
    : undefined;
  const existingSnapshot = await deps.snapshotReader(
    omitUndefined({
      url: contextRepo.url,
      revision: contextRepo.currentRevision,
      credential: contextCred,
    }),
  );

  const batch = mapExternalIssuesToContextBatch(records, {
    existingFiles: existingSnapshot.files,
    importingUser,
    enabledCapabilities,
  });

  await db
    .update(workspaceImports)
    .set({
      progress: {
        fetchedCount: records.length,
        mappedCount: batch.files.length,
        importedCount: batch.files.length,
        skippedExistingCount: batch.skippedExistingCount,
        warningCount: batch.warnings.length,
      },
      warnings: batch.warnings,
      updatedAt: new Date(),
    })
    .where(eq(workspaceImports.id, row.id));

  if (batch.files.length === 0) {
    if (batch.skippedExistingCount === 0) {
      throw new ImportProcessingError(
        "no_valid_artifacts",
        "No valid Features or Stories were found to import",
      );
    }
    const now = new Date();
    const summary: WorkspaceImportSummary = {
      provider: row.provider,
      baseUrl: config.baseUrl,
      repository: config.repository,
      projectKey: config.projectKey,
      project: config.project,
      publicationMode: workspace.contextPublicationMode,
      importedFeatureCount: 0,
      importedStoryCount: 0,
      skippedExistingCount: batch.skippedExistingCount,
      warningCount: batch.warnings.length,
    };
    await db.transaction(async (tx) => {
      await tx
        .update(workspaceImports)
        .set({
          status: "succeeded",
          stage: "completed",
          summary,
          credentialEncrypted: null,
          finishedAt: now,
          updatedAt: now,
        })
        .where(eq(workspaceImports.id, row.id));

      await recordAudit(tx, {
        workspaceId: row.workspaceId,
        actorId: row.createdByUserId,
        action: "workspace_import.stories.succeeded",
        targetType: "workspace_import",
        targetId: row.id,
        requestId: row.id,
        outcome: "succeeded",
        metadata: {
          provider: row.provider,
          publicationMode: workspace.contextPublicationMode,
          importedFeatureCount: 0,
          importedStoryCount: 0,
          skippedExistingCount: batch.skippedExistingCount,
          warningCount: batch.warnings.length,
        },
      });
    });
    return;
  }

  if (await isCancelRequested(db, row.id)) {
    await cancelImport(db, row);
    return;
  }

  await db
    .update(workspaceImports)
    .set({ stage: "publishing", updatedAt: new Date() })
    .where(eq(workspaceImports.id, row.id));

  const reviewBranch = `concord/imports/${row.id}`;
  const isDirect = workspace.contextPublicationMode === "direct";
  const contextRef = contextRepo.ref ?? contextRepo.defaultBranch ?? "main";
  const published = await deps.batchPublisher({
    url: contextRepo.url,
    ref: contextRef,
    baseRevision: contextRepo.currentRevision,
    operationId: row.id,
    branch: reviewBranch,
    advanceSource: isDirect,
    message: `Import ${batch.importedFeatureCount} features and ${batch.importedStoryCount} stories from ${row.provider}`,
    authorName,
    authorEmail,
    files: batch.files.map((f) => ({ path: f.path, content: f.content })),
    credential: contextCred,
  });

  const now = new Date();
  let pullRequestNumber: number | undefined;
  let pullRequestUrl: string | null = null;
  let commitUrl: string | null = null;

  if (isDirect) {
    if (forgejoConnection && contextRepo.fullName) {
      commitUrl = gitForgeCommitUrl(
        parseGitForgeType(forgejoConnection.provider),
        forgejoConnection.baseUrl,
        contextRepo.fullName,
        published.revision,
      );
    }
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`repository:${contextRepo.id}`}))`,
      );
      const [current] = await tx
        .select()
        .from(repositoryConnections)
        .where(eq(repositoryConnections.id, contextRepo.id))
        .limit(1);
      if (!current) return;
      const nextGeneration = current.generation + 1;
      await tx
        .update(repositoryConnections)
        .set({
          currentRevision: published.revision,
          sourceTimestamp: now,
          synchronizedAt: now,
          status: "current",
          errorCode: null,
          generation: nextGeneration,
          updatedAt: now,
        })
        .where(eq(repositoryConnections.id, current.id));

      await tx
        .insert(repositoryRevisions)
        .values({
          connectionId: current.id,
          operationId: row.id,
          revision: published.revision,
          url: current.url!,
          ref: current.ref ?? contextRef,
          sourceGeneration: current.sourceGeneration,
          sourceTimestamp: now,
          synchronizedAt: now,
        })
        .onConflictDoNothing();

      const reindexOpId = deterministicOperationId(
        "context-reindex",
        current.id,
        published.revision,
      );
      const reindexPayload = {
        workspaceId: current.workspaceId,
        connectionId: current.id,
        generation: nextGeneration,
        revision: published.revision,
        operationId: reindexOpId,
      };
      await tx
        .insert(jobOutbox)
        .values({
          id: reindexOpId,
          queue: "context-reindex",
          payload: reindexPayload,
        })
        .onConflictDoUpdate({
          target: jobOutbox.id,
          set: {
            queue: "context-reindex",
            payload: reindexPayload,
            dispatchedAt: null,
          },
        });
    });
  } else if (forgejoConnection && contextRepo.fullName) {
    const fjToken = decryptRepositoryCredential(
      forgejoConnection.apiTokenEncrypted,
      deps.encryptionKey,
    ).token;
    const provider = deps.gitForgeProviderFactory(
      forgejoConnection.provider === "gitlab" ? "gitlab" : "forgejo",
      forgejoConnection.baseUrl,
      fjToken,
    );
    const pr = await provider.ensurePullRequest({
      fullName: contextRepo.fullName,
      title: `Import ${batch.importedFeatureCount} features and ${batch.importedStoryCount} stories from ${row.provider}`,
      body: [
        `Automated one-time Story import from **${row.provider}**.`,
        "",
        `- Features imported: ${batch.importedFeatureCount}`,
        `- Stories imported: ${batch.importedStoryCount}`,
        `- Already-imported items skipped: ${batch.skippedExistingCount}`,
        `- Warnings: ${batch.warnings.length}`,
      ].join("\n"),
      head: reviewBranch,
      base: contextRef,
      operationId: row.id,
    });
    pullRequestNumber = pr.number;
    pullRequestUrl = pr.url;
  }

  const finalSummary: WorkspaceImportSummary = {
    provider: row.provider,
    baseUrl: config.baseUrl,
    repository: config.repository,
    projectKey: config.projectKey,
    project: config.project,
    publicationMode: workspace.contextPublicationMode,
    importedFeatureCount: batch.importedFeatureCount,
    importedStoryCount: batch.importedStoryCount,
    skippedExistingCount: batch.skippedExistingCount,
    warningCount: batch.warnings.length,
    commitSha: published.revision,
    commitUrl,
    ...(isDirect ? {} : { reviewBranch, pullRequestNumber, pullRequestUrl }),
  };

  await db.transaction(async (tx) => {
    await tx
      .update(workspaceImports)
      .set({
        status: "succeeded",
        stage: "completed",
        summary: finalSummary,
        credentialEncrypted: null,
        finishedAt: now,
        updatedAt: now,
      })
      .where(eq(workspaceImports.id, row.id));

    await recordAudit(tx, {
      workspaceId: row.workspaceId,
      actorId: row.createdByUserId,
      action: "workspace_import.stories.succeeded",
      targetType: "workspace_import",
      targetId: row.id,
      requestId: row.id,
      outcome: "succeeded",
      metadata: {
        provider: row.provider,
        publicationMode: workspace.contextPublicationMode,
        importedFeatureCount: batch.importedFeatureCount,
        importedStoryCount: batch.importedStoryCount,
        skippedExistingCount: batch.skippedExistingCount,
        warningCount: batch.warnings.length,
        commitSha: published.revision,
        ...(pullRequestNumber ? { pullRequestNumber } : {}),
      },
    });
  });
}

export async function processWorkspaceImport(
  db: Database,
  payload: { workspaceId: string; importId: string },
  deps: WorkspaceImportWorkerDeps,
): Promise<void> {
  const [row] = await db
    .select()
    .from(workspaceImports)
    .where(
      and(
        eq(workspaceImports.id, payload.importId),
        eq(workspaceImports.workspaceId, payload.workspaceId),
      ),
    )
    .limit(1);

  if (
    !row ||
    row.status === "succeeded" ||
    row.status === "failed" ||
    row.status === "cancelled"
  ) {
    return;
  }

  if (row.cancelRequestedAt) {
    await cancelImport(db, row);
    return;
  }

  if (
    row.credentialEncrypted &&
    row.credentialExpiresAt &&
    row.credentialExpiresAt < new Date()
  ) {
    await failImport(
      db,
      row,
      "credential_expired",
      "One-time import credentials expired before execution",
    );
    return;
  }

  await db
    .update(workspaceImports)
    .set({
      status: "running",
      stage: "validating",
      startedAt: row.startedAt ?? new Date(),
      updatedAt: new Date(),
    })
    .where(eq(workspaceImports.id, row.id));

  try {
    if (row.kind === "code") {
      await runCodeImport(db, row, deps);
    } else {
      await runStoryImport(db, row, deps);
    }
  } catch (error) {
    if (
      error instanceof StoryImportProviderError &&
      error.code === "import_cancelled"
    ) {
      await cancelImport(db, row);
      return;
    }
    const code =
      error instanceof ImportProcessingError ||
      error instanceof StoryImportProviderError ||
      error instanceof RepositoryImportError ||
      error instanceof RepositoryPublicationError
        ? error.code
        : "import_failed";
    const isTransient =
      code === "provider_unavailable" || code === "repository_unavailable";
    if (deps.canRetryTransient && isTransient) {
      throw error;
    }
    const safeMessage =
      error instanceof ImportProcessingError ||
      error instanceof StoryImportProviderError
        ? error.message
        : `Import failed (${code})`;
    await failImport(db, row, code, safeMessage);
  } finally {
    await db
      .update(workspaceImports)
      .set({ credentialEncrypted: null, updatedAt: new Date() })
      .where(
        and(
          eq(workspaceImports.id, row.id),
          isNotNull(workspaceImports.credentialEncrypted),
          inArray(workspaceImports.status, [
            "succeeded",
            "failed",
            "cancelled",
          ]),
        ),
      );
  }
}
