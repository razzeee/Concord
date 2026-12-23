import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { recordAudit } from "@werkli/audit";
import {
  loadWorkspaceAccess,
  loadWorkspaceMembership,
  repositoryWriteAccess,
  verifyRepositoryAccess,
} from "@werkli/auth";
import {
  cancellableWorkspaceImportStages,
  omitUndefined,
  sharedDisplayNameSchema,
  type Capability,
  type WorkspaceImportSourceConfig,
  type WorkspaceImportSummary,
} from "@werkli/contracts";
import {
  createDatabase,
  enqueueRepositoryReindex,
  federationHandles,
  gitForgeConnections,
  personalGitAccounts,
  repositoryConnections,
  repositoryRevisions,
  users,
  workspaceImports,
  workspaceProvisioning,
  workspaces,
} from "@werkli/database";
import {
  decryptRepositoryCredential,
  gitForgeCommitUrl,
  GitForgeError,
  GitForgePullRequestRejectedError,
  parseGitForgeType,
  pullRequestAttribution,
  RepositoryImportError,
  RepositoryPublicationError,
  type ForgejoProvider,
  type GitForgePullRequest,
  type RepositoryBatchPublisher,
  type RepositoryImporter,
  type RepositoryRefsInspector,
  type RepositorySnapshotReader,
} from "@werkli/git";
import { decideWorkspaceAction } from "@werkli/policy";
import { fetchGitHubIssues, normalizeGitHubApiBase } from "./imports/github.js";
import { fetchJiraIssues } from "./imports/jira.js";
import { fetchGitLabIssues, normalizeGitLabApiBase } from "./imports/gitlab.js";
import { mapExternalIssuesToContextBatch } from "./imports/mapper.js";
import {
  StoryImportProviderError,
  type ProviderFetchOptions,
} from "./imports/types.js";

type Database = ReturnType<typeof createDatabase>["db"];
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type ImportRow = typeof workspaceImports.$inferSelect;
type ImportJob = Pick<ImportRow, "workspaceId"> & { importId: string };
const preparationStages: ImportRow["stage"][] = [
  ...cancellableWorkspaceImportStages,
];

function ownedImport(row: ImportRow) {
  return and(
    eq(workspaceImports.id, row.id),
    sql`${workspaceImports.progress}->>'attemptId' is not distinct from ${row.progress.attemptId ?? null}`,
  );
}

export interface WorkspaceImportWorkerDeps {
  encryptionKey: string;
  gitForgeProviderFactory: (
    provider: import("@werkli/git").GitForgeProviderType,
    baseUrl: string,
    token: string,
  ) => import("@werkli/git").GitForgeCoreProvider;
  repositoryImporter: RepositoryImporter;
  refsInspector?: RepositoryRefsInspector | undefined;
  snapshotReader: RepositorySnapshotReader;
  batchPublisher: RepositoryBatchPublisher;
  providerFetchOptions?: Omit<
    ProviderFetchOptions,
    "isCancelled" | "onProgress"
  >;
  canRetryTransient?: boolean;
  canResumePublication?: boolean;
  signal?: AbortSignal;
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
          inArray(workspaceImports.stage, cancellableWorkspaceImportStages),
          isNull(workspaceImports.cancelRequestedAt),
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
  row: ImportRow,
  errorCode: string,
  errorMessage: string,
  summaryOverride?: WorkspaceImportSummary | null,
) {
  const failed = await db.transaction((tx) =>
    writeImportFailure(tx, row, errorCode, errorMessage, summaryOverride),
  );
  if (!failed) await cancelImport(db, row);
}

async function writeImportFailure(
  tx: Transaction,
  row: ImportRow,
  errorCode: string,
  errorMessage: string,
  summaryOverride?: WorkspaceImportSummary | null,
) {
  const now = new Date();
  const [failed] = await tx
    .update(workspaceImports)
    .set({
      status: "failed",
      stage: "failed",
      errorCode,
      errorMessage,
      ...(summaryOverride !== undefined ? { summary: summaryOverride } : {}),
      progress: sql`${workspaceImports.progress} - 'attemptId'`,
      credentialEncrypted: null,
      finishedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        ownedImport(row),
        inArray(workspaceImports.status, ["queued", "running"]),
        or(
          isNull(workspaceImports.cancelRequestedAt),
          notInArray(workspaceImports.stage, preparationStages),
        ),
      ),
    )
    .returning({ id: workspaceImports.id });
  if (!failed) return false;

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
  return true;
}

async function cancelImport(
  db: Database,
  row: typeof workspaceImports.$inferSelect,
) {
  const now = new Date();
  await db.transaction(async (tx) => {
    const [cancelled] = await tx
      .update(workspaceImports)
      .set({
        status: "cancelled",
        stage: "cancelled",
        credentialEncrypted: null,
        finishedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(workspaceImports.id, row.id),
          inArray(workspaceImports.status, ["queued", "running"]),
          inArray(workspaceImports.stage, cancellableWorkspaceImportStages),
          isNotNull(workspaceImports.cancelRequestedAt),
        ),
      )
      .returning({ id: workspaceImports.id });
    if (!cancelled) return;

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

async function beginPublication(
  db: Database,
  row: ImportRow,
  stage: "pushing" | "publishing",
  changes: Partial<Pick<ImportRow, "summary" | "credentialEncrypted">>,
) {
  const [started] = await db
    .update(workspaceImports)
    .set({ ...changes, stage, updatedAt: new Date() })
    .where(
      and(
        ownedImport(row),
        eq(workspaceImports.status, "running"),
        inArray(workspaceImports.stage, cancellableWorkspaceImportStages),
        isNull(workspaceImports.cancelRequestedAt),
      ),
    )
    .returning({ id: workspaceImports.id });
  return Boolean(started);
}

function preparingImport(row: ImportRow) {
  return and(
    ownedImport(row),
    inArray(workspaceImports.status, ["queued", "running"]),
    inArray(workspaceImports.stage, cancellableWorkspaceImportStages),
    isNull(workspaceImports.cancelRequestedAt),
  );
}

async function mutateCodeImportRepository(
  db: Database,
  row: ImportRow,
  signal: AbortSignal | undefined,
  mutate: () => Promise<void>,
) {
  return db.transaction(async (tx) => {
    const [active] = await tx
      .select({ id: workspaceImports.id })
      .from(workspaceImports)
      .where(and(ownedImport(row), eq(workspaceImports.status, "running")))
      .for("update");
    if (!active || signal?.aborted) return false;
    await mutate();
    return true;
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
        parseGitForgeType(fj.provider),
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
    .where(preparingImport(row));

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
  if (
    !(await verifyRepositoryAccess(
      db,
      row.createdByUserId ?? undefined,
      row.workspaceId,
      { encryptionKey: deps.encryptionKey },
    ))
  )
    throw new ImportProcessingError(
      "unauthorized",
      "Repository access unavailable",
    );
  if (
    !(await beginPublication(db, row, "pushing", { summary: prePushSummary }))
  ) {
    await cancelImport(db, row);
    return;
  }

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
    const pushUnconfirmed =
      !(error instanceof RepositoryImportError) ||
      ![
        "blocked_source_host",
        "empty_source_repository",
        "invalid_request",
        "invalid_source_url",
        "repository_not_empty",
        "repository_unavailable",
        "source_capacity_exhausted",
        "unauthorized",
      ].includes(error.code);
    if (pushUnconfirmed) {
      await db
        .update(workspaceImports)
        .set({
          summary: { ...prePushSummary, pushStarted: true },
          updatedAt: new Date(),
        })
        .where(ownedImport(row));
    }
    throw error;
  }

  const [updating] = await db
    .update(workspaceImports)
    .set({
      stage: "updating_repository",
      summary: { ...prePushSummary, pushStarted: true },
      progress: {
        ...row.progress,
        branchCount: imported.branchCount,
        tagCount: imported.tagCount,
      },
      updatedAt: new Date(),
    })
    .where(and(ownedImport(row), eq(workspaceImports.status, "running")))
    .returning({ id: workspaceImports.id });
  if (!updating) return;

  if (
    forgejoProvider?.updateRepositoryDefaultBranch &&
    repo.fullName &&
    imported.defaultBranch !== previousDefaultBranch
  ) {
    const fullName = repo.fullName;
    if (
      !(await mutateCodeImportRepository(db, row, deps.signal, async () => {
        await forgejoProvider?.updateRepositoryDefaultBranch?.(
          fullName,
          imported.defaultBranch,
        );
      }))
    )
      return;
  }

  const now = new Date();
  let nextSourceGeneration = repo.sourceGeneration + 1;
  const updatedRepository = await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`repository:${repo.id}`}))`,
    );
    const [active] = await tx
      .select({ id: workspaceImports.id })
      .from(workspaceImports)
      .where(and(ownedImport(row), eq(workspaceImports.status, "running")))
      .for("update");
    if (!active) return false;
    if (
      !(await verifyRepositoryAccess(
        tx,
        row.createdByUserId ?? undefined,
        row.workspaceId,
        { encryptionKey: deps.encryptionKey },
      ))
    )
      throw new ImportProcessingError(
        "unauthorized",
        "Repository access unavailable",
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

    await enqueueRepositoryReindex(
      tx,
      { ...current, generation: nextGeneration },
      imported.revision,
      true,
      row.createdByUserId ?? undefined,
    );
    return true;
  });
  if (!updatedRepository) return;

  if (repo.fullName && forgejoProvider) {
    const fullName = repo.fullName;
    const importedBranchSet = new Set(imported.branches);
    const importedTagSet = new Set(imported.tags);

    if (
      forgejoProvider.deleteRepositoryBranch &&
      previousDefaultBranch &&
      !importedBranchSet.has(previousDefaultBranch)
    ) {
      if (
        !(await mutateCodeImportRepository(db, row, deps.signal, async () => {
          await forgejoProvider?.deleteRepositoryBranch?.(
            fullName,
            previousDefaultBranch,
          );
        }))
      )
        return;
    }

    if (replaceExisting) {
      if (forgejoProvider.deleteRepositoryBranch) {
        for (const b of existingBranches) {
          if (
            !importedBranchSet.has(b.name) &&
            b.name !== previousDefaultBranch
          ) {
            if (
              !(await mutateCodeImportRepository(
                db,
                row,
                deps.signal,
                async () => {
                  await forgejoProvider?.deleteRepositoryBranch?.(
                    fullName,
                    b.name,
                  );
                },
              ))
            )
              return;
          }
        }
      }
      if (forgejoProvider.deleteRepositoryTag) {
        for (const t of existingTags) {
          if (!importedTagSet.has(t.name)) {
            if (
              !(await mutateCodeImportRepository(
                db,
                row,
                deps.signal,
                async () => {
                  await forgejoProvider?.deleteRepositoryTag?.(
                    fullName,
                    t.name,
                  );
                },
              ))
            )
              return;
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
    const [finished] = await tx
      .update(workspaceImports)
      .set({
        status: "succeeded",
        stage: "completed",
        summary: finalSummary,
        progress: {
          ...row.progress,
          branchCount: imported.branchCount,
          tagCount: imported.tagCount,
        },
        credentialEncrypted: null,
        finishedAt: now,
        updatedAt: now,
      })
      .where(and(ownedImport(row), eq(workspaceImports.status, "running")))
      .returning({ id: workspaceImports.id });
    if (!finished) return;
    deps.signal?.throwIfAborted();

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
    deps.signal?.throwIfAborted();
  });
}

async function verifiedImportAccounts(
  db: Database | Transaction,
  row: ImportRow,
  ids: Set<number>,
  lock: boolean,
) {
  const verified = new Map<number, string>();
  if (!ids.size || (row.provider !== "github" && row.provider !== "gitlab"))
    return verified;
  const apiBase =
    row.provider === "github"
      ? normalizeGitHubApiBase
      : (base?: string) => normalizeGitLabApiBase(base).apiBase;
  const api = apiBase(row.sourceConfig.baseUrl);
  const query = db
    .select({
      userId: personalGitAccounts.userId,
      accountId: personalGitAccounts.accountId,
      baseUrl: personalGitAccounts.baseUrl,
      handle: federationHandles.handle,
      origin: federationHandles.origin,
    })
    .from(personalGitAccounts)
    .innerJoin(users, eq(users.id, personalGitAccounts.userId))
    .innerJoin(federationHandles, eq(federationHandles.userId, users.id))
    .where(
      and(
        eq(personalGitAccounts.workspaceId, row.workspaceId),
        eq(personalGitAccounts.provider, row.provider),
        sql`${personalGitAccounts.accountId} = any(${sql.param([...ids])}::bigint[])`,
        isNull(users.deletedAt),
      ),
    );
  const accounts = await (lock ? query.for("share") : query);
  const seen = new Set<number>();
  for (const { accountId, baseUrl, userId, handle, origin } of accounts) {
    if (apiBase(baseUrl) !== api) continue;
    if (seen.has(accountId)) {
      verified.delete(accountId);
      continue;
    }
    seen.add(accountId);
    if (
      await loadWorkspaceMembership(db, userId, row.workspaceId, {
        forShare: lock,
        includeOrganization: true,
      })
    )
      verified.set(accountId, `@${handle}@${new URL(origin).host}`);
  }
  return verified;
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

  let importingUser = "werkli-importer";
  let storyOwner: string | undefined;
  let authorName = "Werkli Importer";
  if (row.createdByUserId) {
    const [u] = await db
      .select({
        name: users.name,
        handle: federationHandles.handle,
        origin: federationHandles.origin,
      })
      .from(users)
      .leftJoin(federationHandles, eq(federationHandles.userId, users.id))
      .where(eq(users.id, row.createdByUserId))
      .limit(1);
    if (u) {
      importingUser = row.createdByUserId;
      if (u.handle && u.origin)
        storyOwner = `@${u.handle}@${new URL(u.origin).host}`;
      authorName = sharedDisplayNameSchema.parse(u.name);
    }
  }

  await db
    .update(workspaceImports)
    .set({ stage: "fetching_issues", updatedAt: new Date() })
    .where(preparingImport(row));

  const fetchOpts: ProviderFetchOptions = {
    ...deps.providerFetchOptions,
    isCancelled: () => isCancelRequested(db, row.id),
    onProgress: async (fetchedCount) => {
      await db
        .update(workspaceImports)
        .set({
          progress: { ...row.progress, fetchedCount },
          updatedAt: new Date(),
        })
        .where(preparingImport(row));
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
    .where(preparingImport(row));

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

  const ids = new Set(
    records.flatMap((record) =>
      record.kind === "feature"
        ? []
        : record.assignees.flatMap(({ id }) =>
            typeof id === "number" && Number.isSafeInteger(id) && id > 0
              ? [id]
              : [],
          ),
    ),
  );
  const verifiedAccounts = await verifiedImportAccounts(db, row, ids, false);
  const batch = mapExternalIssuesToContextBatch(records, {
    existingFiles: existingSnapshot.files,
    importingUser,
    storyOwner: storyOwner ?? importingUser,
    verifiedAccounts,
    enabledCapabilities,
  });

  await db
    .update(workspaceImports)
    .set({
      progress: {
        ...row.progress,
        fetchedCount: records.length,
        mappedCount: batch.files.length,
        importedCount: batch.files.length,
        skippedExistingCount: batch.skippedExistingCount,
        warningCount: batch.warnings.length,
      },
      warnings: batch.warnings,
      updatedAt: new Date(),
    })
    .where(preparingImport(row));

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
    await finishStoryImport(db, row, summary, now);
    return;
  }

  const reviewBranch = `werkli/imports/${row.id}`;
  const isDirect = workspace.contextPublicationMode === "direct";
  const contextRef = contextRepo.ref ?? contextRepo.defaultBranch ?? "main";
  const title = `Import ${batch.importedFeatureCount} features and ${batch.importedStoryCount} stories from ${row.provider}`;
  const summary: NonNullable<ImportRow["summary"]> = {
    contextArtifacts: batch.files.map(
      ({ stableId, externalId, externalUrl, kind, workflow }) => ({
        stableId,
        externalId,
        externalUrl,
        kind,
        ...(workflow && { workflow }),
      }),
    ),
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
  };
  const published = await db.transaction(async (tx) => {
    const access = row.createdByUserId
      ? await loadWorkspaceAccess(tx, row.createdByUserId, row.workspaceId, {
          forUpdate: "no key",
        })
      : null;
    const decision = decideWorkspaceAction(
      access?.roles ?? null,
      access?.capabilities ?? [],
      "product.use",
      access?.archived,
    );
    const [policy] = await tx
      .select({ mode: workspaces.contextPublicationMode })
      .from(workspaces)
      .where(eq(workspaces.id, row.workspaceId))
      .limit(1);
    const writeAccess =
      decision.outcome === "allow" &&
      policy?.mode === workspace.contextPublicationMode &&
      (await repositoryWriteAccess(
        tx,
        row.createdByUserId ?? undefined,
        row.workspaceId,
        { writeUrl: contextRepo.url!, encryptionKey: deps.encryptionKey },
      ));
    const currentAccounts = await verifiedImportAccounts(
      tx,
      row,
      new Set(verifiedAccounts.keys()),
      true,
    );
    if (
      !writeAccess ||
      [...verifiedAccounts].some(
        ([id, handle]) => currentAccounts.get(id) !== handle,
      )
    ) {
      throw new ImportProcessingError(
        "import_publication_changed",
        "Workspace access or publication settings changed. Retry the import.",
      );
    }

    const [forge] = forgejoConnection
      ? await tx
          .select()
          .from(gitForgeConnections)
          .where(eq(gitForgeConnections.id, forgejoConnection.id))
          .limit(1)
          .for("update")
      : [];
    const [source] = await tx
      .select()
      .from(repositoryConnections)
      .where(eq(repositoryConnections.id, contextRepo.id))
      .limit(1)
      .for("update");
    if (
      !source ||
      source.deletedAt ||
      source.pendingUrl ||
      source.sourceGeneration !== contextRepo.sourceGeneration ||
      source.currentRevision !== contextRepo.currentRevision ||
      source.gitForgeConnectionId !== contextRepo.gitForgeConnectionId ||
      source.credentialEncrypted !== contextRepo.credentialEncrypted ||
      (!isDirect &&
        (forge?.status !== "current" ||
          forge.generation !== forgejoConnection?.generation))
    ) {
      throw new ImportProcessingError(
        "context_repository_changed",
        "The context source changed. Retry the import.",
      );
    }
    if (
      !(await beginPublication(db, row, "publishing", {
        credentialEncrypted: null,
      }))
    )
      return null;

    const result = await deps.batchPublisher({
      url: contextRepo.url!,
      ref: contextRef,
      baseRevision: contextRepo.currentRevision!,
      operationId: row.id,
      branch: reviewBranch,
      advanceSource: isDirect,
      message: title,
      authorName,
      authorEmail: "importer@werkli.invalid",
      files: batch.files.map((f) => ({ path: f.path, content: f.content })),
      credential: contextCred,
    });
    if (!isDirect && forgejoConnection && contextRepo.fullName) {
      const provider =
        writeAccess.personalProvider ??
        storyImportForge(forgejoConnection, deps);
      const reviewSummary = {
        ...summary,
        commitSha: result.revision,
        reviewBranch,
        reviewCreateStarted: false,
        ...(row.provider === "gitlab" && {
          projectReferences: [
            ...new Set(
              records.flatMap((record) => record.projectReferences ?? []),
            ),
          ],
        }),
        reviewSource: {
          connectionId: forgejoConnection.id,
          forgeUrl: forgejoConnection.baseUrl,
          provider: forgejoConnection.provider,
          fullName: contextRepo.fullName,
          ref: contextRef,
        },
      };
      const [checkpoint] = await db
        .update(workspaceImports)
        .set({ summary: reviewSummary, updatedAt: new Date() })
        .where(and(ownedImport(row), eq(workspaceImports.status, "running")))
        .returning({ id: workspaceImports.id });
      if (!checkpoint) return null;

      const pr = await provider
        .ensurePullRequest({
          fullName: contextRepo.fullName,
          title,
          body: [
            `Automated one-time Story import from **${row.provider}**.`,
            "",
            `- Features imported: ${batch.importedFeatureCount}`,
            `- Stories imported: ${batch.importedStoryCount}`,
            `- Already-imported items skipped: ${batch.skippedExistingCount}`,
            `- Warnings: ${batch.warnings.length}`,
            "",
            pullRequestAttribution(
              forgejoConnection.managed ? authorName : undefined,
            ),
          ].join("\n"),
          head: reviewBranch,
          base: contextRef,
          operationId: row.id,
          matchOperationOnly: true,
          beforeCreate: async () => {
            const [sending] = await db
              .update(workspaceImports)
              .set({
                summary: { ...reviewSummary, reviewCreateStarted: true },
                updatedAt: new Date(),
              })
              .where(
                and(ownedImport(row), eq(workspaceImports.status, "running")),
              )
              .returning({ id: workspaceImports.id });
            if (!sending)
              throw new ImportProcessingError(
                "import_interrupted",
                "The import stopped before creating the pull request.",
              );
          },
        })
        .catch((error: unknown) => {
          if (
            error instanceof GitForgePullRequestRejectedError ||
            (error instanceof GitForgeError &&
              (error.code === "git_forge_permission_denied" ||
                error.code === "git_forge_credential_revoked"))
          ) {
            throw new ImportProcessingError(
              "review_rejected",
              "The Git forge rejected the pull request. Check the Git host and branch settings before retrying.",
            );
          }
          throw error;
        });
      await writeStoryImportReceipt(
        tx,
        row,
        reviewReceipt(reviewSummary, pr),
        new Date(),
      );
    }
    return result;
  });
  if (!published) {
    await cancelImport(db, row);
    return;
  }

  const now = new Date();
  summary.commitSha = published.revision;

  if (isDirect) {
    const commitUrl =
      forgejoConnection && contextRepo.fullName
        ? gitForgeCommitUrl(
            parseGitForgeType(forgejoConnection.provider),
            forgejoConnection.baseUrl,
            contextRepo.fullName,
            published.revision,
          )
        : null;
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`repository:${contextRepo.id}`}))`,
      );
      const finished = await writeStoryImportReceipt(
        tx,
        row,
        {
          ...summary,
          commitUrl,
        },
        now,
      );
      if (!finished) return;
      const [current] = await tx
        .select()
        .from(repositoryConnections)
        .where(eq(repositoryConnections.id, contextRepo.id))
        .limit(1)
        .for("update");
      if (!current) return;

      await tx
        .insert(repositoryRevisions)
        .values({
          connectionId: current.id,
          operationId: row.id,
          revision: published.revision,
          url: contextRepo.url!,
          ref: contextRef,
          sourceGeneration: contextRepo.sourceGeneration,
          sourceTimestamp: now,
          synchronizedAt: now,
        })
        .onConflictDoNothing();

      if (
        current.deletedAt ||
        current.pendingUrl ||
        current.sourceGeneration !== contextRepo.sourceGeneration ||
        (current.currentRevision !== contextRepo.currentRevision &&
          current.currentRevision !== published.revision)
      )
        return;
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
      await enqueueRepositoryReindex(
        tx,
        { ...current, generation: nextGeneration },
        published.revision,
        true,
        row.createdByUserId ?? undefined,
        "product.use",
      );
    });
  }
}

function storyImportForge(
  connection: typeof gitForgeConnections.$inferSelect,
  deps: WorkspaceImportWorkerDeps,
) {
  return deps.gitForgeProviderFactory(
    parseGitForgeType(connection.provider),
    connection.baseUrl,
    decryptRepositoryCredential(
      connection.apiTokenEncrypted,
      deps.encryptionKey,
    ).token,
  );
}

async function recoverStoryReview(
  db: Database,
  row: ImportRow,
  deps: WorkspaceImportWorkerDeps,
) {
  const summary = row.summary;
  if (!summary?.reviewSource || !summary.reviewBranch) {
    throw new ImportProcessingError(
      "review_result_uncertain",
      "The original review source is unavailable.",
    );
  }
  const source = summary.reviewSource;
  const [connection] = await db
    .select()
    .from(gitForgeConnections)
    .where(
      and(
        eq(gitForgeConnections.id, source.connectionId),
        eq(gitForgeConnections.workspaceId, row.workspaceId),
        eq(gitForgeConnections.baseUrl, source.forgeUrl),
        eq(gitForgeConnections.status, "current"),
      ),
    )
    .limit(1);
  const pr =
    connection?.provider === source.provider
      ? await storyImportForge(connection, deps).findOperationPullRequest?.({
          fullName: source.fullName,
          base: source.ref,
          head: summary.reviewBranch,
          operationId: row.id,
        })
      : null;
  if (!pr)
    throw new ImportProcessingError(
      "review_result_uncertain",
      "The original review could not be confirmed.",
    );
  await finishStoryImport(db, row, reviewReceipt(summary, pr), new Date());
}

function reviewReceipt(
  summary: NonNullable<ImportRow["summary"]>,
  pr: GitForgePullRequest,
) {
  const {
    reviewRecoveryJobId: _reviewRecoveryJobId,
    reviewCreateStarted: _reviewCreateStarted,
    ...receipt
  } = summary;
  return { ...receipt, pullRequestNumber: pr.number, pullRequestUrl: pr.url };
}

async function finishStoryImport(
  db: Database,
  row: ImportRow,
  summary: NonNullable<ImportRow["summary"]>,
  now: Date,
) {
  const finished = await db.transaction((tx) =>
    writeStoryImportReceipt(tx, row, summary, now),
  );
  if (!finished) await cancelImport(db, row);
}

async function writeStoryImportReceipt(
  tx: Transaction,
  row: ImportRow,
  summary: NonNullable<ImportRow["summary"]>,
  now: Date,
) {
  const [finished] = await tx
    .update(workspaceImports)
    .set({
      status: "succeeded",
      stage: "completed",
      summary,
      errorCode: null,
      errorMessage: null,
      credentialEncrypted: null,
      finishedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        ownedImport(row),
        eq(workspaceImports.status, "running"),
        isNull(workspaceImports.cancelRequestedAt),
      ),
    )
    .returning({ id: workspaceImports.id });
  if (!finished) return false;

  await recordAudit(tx, {
    workspaceId: row.workspaceId,
    actorId: row.createdByUserId,
    action: "workspace_import.stories.succeeded",
    targetType: "workspace_import",
    targetId: row.id,
    requestId: row.id,
    outcome: "succeeded",
    metadata: omitUndefined({
      provider: row.provider,
      publicationMode: summary.publicationMode,
      importedFeatureCount: summary.importedFeatureCount,
      importedStoryCount: summary.importedStoryCount,
      skippedExistingCount: summary.skippedExistingCount,
      warningCount: summary.warningCount,
      commitSha: summary.commitSha,
      pullRequestNumber: summary.pullRequestNumber,
    }),
  });
  return true;
}

function activeImportJob(db: Pick<Database, "select">, payload: ImportJob) {
  return db
    .select()
    .from(workspaceImports)
    .where(
      and(
        eq(workspaceImports.id, payload.importId),
        eq(workspaceImports.workspaceId, payload.workspaceId),
        inArray(workspaceImports.status, ["queued", "running"]),
      ),
    )
    .limit(1);
}

function interruptedPublication(
  row: ImportRow,
): [
  errorCode: string,
  errorMessage: string,
  summaryOverride?: WorkspaceImportSummary | undefined,
] {
  if (row.summary?.reviewSource) {
    if (row.summary.reviewCreateStarted === false) {
      const { reviewSource: _reviewSource, ...receipt } = row.summary;
      return [
        "review_not_submitted",
        "The pull request was not submitted. Retry the import.",
        receipt,
      ];
    }
    return [
      "review_result_uncertain",
      "The forge may have opened a review. Check for the original pull request.",
    ];
  }
  return [
    "publication_result_uncertain",
    "The import stopped during publication. Check the destination repository before importing again.",
    row.kind === "code" ? { ...row.summary, pushStarted: true } : undefined,
  ];
}

export async function failExhaustedWorkspaceImport(
  db: Database,
  payload: ImportJob,
  jobKey: string,
) {
  const cancelled = await db.transaction(async (tx) => {
    const [row] = await activeImportJob(tx, payload).for("update");
    if (!row || (row.summary?.reviewRecoveryJobId ?? row.id) !== jobKey)
      return null;
    const failed = preparationStages.includes(row.stage)
      ? await writeImportFailure(
          tx,
          row,
          "import_interrupted",
          "The import stopped before publication. Retry the import.",
        )
      : await writeImportFailure(tx, row, ...interruptedPublication(row));
    return failed ? null : row;
  });
  if (cancelled) await cancelImport(db, cancelled);
}

export async function processWorkspaceImport(
  db: Database,
  payload: ImportJob,
  deps: WorkspaceImportWorkerDeps,
  jobKey?: string,
): Promise<void> {
  const [queued] = await activeImportJob(db, payload);
  if (
    !queued ||
    (jobKey && (queued.summary?.reviewRecoveryJobId ?? queued.id) !== jobKey)
  )
    return;

  const preparing = preparationStages.includes(queued.stage);
  if (preparing && queued.cancelRequestedAt) {
    await cancelImport(db, queued);
    return;
  }
  if (
    !preparing &&
    !queued.summary?.reviewRecoveryJobId &&
    deps.canResumePublication === false
  )
    return;

  const [row] = await db
    .update(workspaceImports)
    .set({
      status: "running",
      stage: preparing ? "validating" : queued.stage,
      progress: { ...queued.progress, attemptId: crypto.randomUUID() },
      startedAt: queued.startedAt ?? new Date(),
      updatedAt: new Date(),
    })
    .where(
      preparing
        ? preparingImport(queued)
        : and(
            ownedImport(queued),
            eq(workspaceImports.status, "running"),
            eq(workspaceImports.stage, queued.stage),
          ),
    )
    .returning();
  if (!row) {
    await cancelImport(db, queued);
    return;
  }

  try {
    if (
      !(await verifyRepositoryAccess(
        db,
        row.createdByUserId ?? undefined,
        row.workspaceId,
        { encryptionKey: deps.encryptionKey },
      ))
    )
      throw new ImportProcessingError(
        "unauthorized",
        "Repository access unavailable",
      );
    if (!preparing) {
      if (
        row.summary?.reviewSource &&
        row.summary.reviewCreateStarted !== false
      ) {
        await recoverStoryReview(db, row, deps);
      } else {
        await failImport(db, row, ...interruptedPublication(row));
      }
      return;
    }

    if (
      row.credentialEncrypted &&
      row.credentialExpiresAt &&
      row.credentialExpiresAt < new Date()
    ) {
      throw new ImportProcessingError(
        "credential_expired",
        "One-time import credentials expired before execution",
      );
    }
    if (row.kind === "code") {
      await runCodeImport(db, row, deps);
    } else {
      await runStoryImport(db, row, deps);
    }
  } catch (error) {
    const [current] = await db
      .select()
      .from(workspaceImports)
      .where(ownedImport(row))
      .limit(1);
    if (current?.status !== "running") return;
    if (
      row.kind === "code" &&
      deps.signal?.aborted &&
      current.summary?.pushStarted
    ) {
      await failImport(db, current, ...interruptedPublication(current));
      return;
    }
    if (current.summary?.reviewSource) {
      if (
        error instanceof ImportProcessingError &&
        error.code === "review_rejected"
      ) {
        const { reviewSource: _reviewSource, ...summary } = current.summary;
        await failImport(db, current, error.code, error.message, summary);
        return;
      }
      if (preparing && current.summary.reviewCreateStarted === false) {
        await failImport(db, current, ...interruptedPublication(current));
        return;
      }
      if (deps.canRetryTransient) throw error;
      await failImport(db, current, ...interruptedPublication(current));
      return;
    }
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
    if (
      deps.canRetryTransient &&
      isTransient &&
      current &&
      preparationStages.includes(current.stage) &&
      !current.cancelRequestedAt
    ) {
      throw error;
    }
    if (
      row.kind === "stories" &&
      current?.stage === "publishing" &&
      ![
        "invalid_request",
        "invalid_snapshot",
        "publication_preparation_failed",
        "stale_base",
        "unauthorized",
      ].includes(code)
    ) {
      await failImport(
        db,
        row,
        "publication_result_uncertain",
        "The publication could not be confirmed. Check the destination repository before importing again.",
      );
      return;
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
          ownedImport(row),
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
