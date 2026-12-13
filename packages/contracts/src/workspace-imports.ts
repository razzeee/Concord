import { z } from "zod";
import { repositoryCredentialSchema } from "./repository-credential.js";
import { isRepoSkillPath } from "./repository-guidance.js";

const uuidSchema = z.string().uuid();
const revisionSchema = z.string().regex(/^[0-9a-f]{40,64}$/);
const branchNameSchema = z.string().trim().min(1).max(255);

export function hasUnsafeUrlChar(value: string): boolean {
  if (/[\s\\]/.test(value)) return true;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export const externalHttpsUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .superRefine((value, ctx) => {
    if (hasUnsafeUrlChar(value)) {
      ctx.addIssue({
        code: "custom",
        message:
          "URL must not contain whitespace, backslashes, or control characters",
      });
      return;
    }
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      ctx.addIssue({ code: "custom", message: "Must be a valid https:// URL" });
      return;
    }
    if (parsed.protocol !== "https:") {
      ctx.addIssue({ code: "custom", message: "URL must use https://" });
    }
    if (parsed.username || parsed.password) {
      ctx.addIssue({
        code: "custom",
        message: "URL must not contain embedded credentials",
      });
    }
    if (parsed.search || parsed.hash) {
      ctx.addIssue({
        code: "custom",
        message: "URL must not contain query strings or fragments",
      });
    }
  });

export const workspaceImportKindSchema = z.enum(["code", "stories"]);
export const workspaceImportProviderSchema = z.enum([
  "git",
  "github",
  "jira",
  "gitlab",
]);
export const workspaceImportStatusSchema = z.enum([
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
]);
export const workspaceImportStageSchema = z.enum([
  "queued",
  "validating",
  "fetching",
  "pushing",
  "updating_repository",
  "fetching_issues",
  "mapping",
  "publishing",
  "completed",
  "failed",
  "cancelled",
]);
export const jiraDeploymentSchema = z.enum(["cloud", "data_center"]);

export const cancellableWorkspaceImportStages = [
  "queued",
  "validating",
  "fetching",
  "fetching_issues",
  "mapping",
] as const satisfies readonly z.infer<typeof workspaceImportStageSchema>[];

export const workspaceImportWarningSchema = z
  .object({
    externalId: z.string().min(1).max(255),
    code: z.string().min(1).max(120),
    message: z.string().min(1).max(2000),
  })
  .strict();

export const workspaceImportProgressSchema = z
  .object({
    fetchedCount: z.number().int().nonnegative().optional(),
    mappedCount: z.number().int().nonnegative().optional(),
    importedCount: z.number().int().nonnegative().optional(),
    skippedExistingCount: z.number().int().nonnegative().optional(),
    warningCount: z.number().int().nonnegative().optional(),
    branchCount: z.number().int().nonnegative().optional(),
    tagCount: z.number().int().nonnegative().optional(),
  })
  .strict();

export const workspaceImportSourceConfigSchema = z
  .object({
    sourceUrl: z.string().max(2048).optional(),
    username: z.string().max(200).optional(),
    replaceExisting: z.boolean().optional(),
    baseUrl: z.string().max(2048).optional(),
    repository: z.string().max(500).optional(),
    projectKey: z.string().max(200).optional(),
    project: z.string().max(500).optional(),
    deployment: jiraDeploymentSchema.optional(),
    email: z.string().max(320).optional(),
  })
  .strict();

export const workspaceImportSummarySchema = z
  .object({
    sourceUrl: z.string().max(2048).optional(),
    replaceExisting: z.boolean().optional(),
    previousDefaultBranch: z.string().max(255).nullable().optional(),
    defaultBranch: z.string().max(255).optional(),
    previousRevision: revisionSchema.nullable().optional(),
    revision: revisionSchema.optional(),
    sourceGeneration: z.number().int().positive().optional(),
    branchCount: z.number().int().nonnegative().optional(),
    tagCount: z.number().int().nonnegative().optional(),
    pushStarted: z.boolean().optional(),
    applicationIndexRunId: uuidSchema.nullable().optional(),
    provider: workspaceImportProviderSchema.optional(),
    baseUrl: z.string().max(2048).optional(),
    repository: z.string().max(500).optional(),
    projectKey: z.string().max(200).optional(),
    project: z.string().max(500).optional(),
    publicationMode: z.enum(["direct", "forge_review"]).optional(),
    importedFeatureCount: z.number().int().nonnegative().optional(),
    importedStoryCount: z.number().int().nonnegative().optional(),
    skippedExistingCount: z.number().int().nonnegative().optional(),
    warningCount: z.number().int().nonnegative().optional(),
    commitSha: revisionSchema.optional(),
    commitUrl: z.string().max(2048).nullable().optional(),
    reviewBranch: z.string().max(255).optional(),
    pullRequestNumber: z.number().int().positive().optional(),
    pullRequestUrl: z.string().max(2048).nullable().optional(),
  })
  .strict();

export const createCodeImportRequestSchema = z
  .object({
    sourceUrl: externalHttpsUrlSchema,
    username: z.string().trim().min(1).max(200).optional(),
    token: z.string().min(1).max(4096).optional(),
    replaceExisting: z.boolean().optional().default(false),
  })
  .strict();

export const createGitHubStoryImportSchema = z
  .object({
    provider: z.literal("github"),
    baseUrl: externalHttpsUrlSchema.optional(),
    repository: z
      .string()
      .trim()
      .regex(
        /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/,
        "Must be in owner/repo format",
      )
      .max(300),
    token: z.string().min(1).max(4096),
  })
  .strict();

export const createJiraStoryImportSchema = z
  .object({
    provider: z.literal("jira"),
    deployment: jiraDeploymentSchema,
    baseUrl: externalHttpsUrlSchema,
    projectKey: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/, "Invalid Jira project key"),
    email: z.string().trim().min(1).max(320).optional(),
    token: z.string().min(1).max(4096),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.deployment === "cloud" && !value.email) {
      ctx.addIssue({
        code: "custom",
        path: ["email"],
        message: "Account email is required for Jira Cloud imports",
      });
    }
  });

export const createGitLabStoryImportSchema = z
  .object({
    provider: z.literal("gitlab"),
    baseUrl: externalHttpsUrlSchema.optional(),
    project: z.string().trim().min(1).max(500),
    token: z.string().min(1).max(4096),
  })
  .strict();

export const createStoryImportRequestSchema = z.discriminatedUnion("provider", [
  createGitHubStoryImportSchema,
  createJiraStoryImportSchema,
  createGitLabStoryImportSchema,
]);

export const codeImportPreflightStateSchema = z.enum([
  "seed_only",
  "has_existing_commits",
  "not_ready",
]);

export const codeImportPreflightResponseSchema = z
  .object({
    ready: z.boolean(),
    state: codeImportPreflightStateSchema,
    reason: z.string().max(120).nullable(),
    repositoryId: uuidSchema.nullable(),
    repositoryFullName: z.string().max(500).nullable(),
    defaultBranch: z.string().max(255).nullable(),
    seedRevision: revisionSchema.nullable(),
    branchCount: z.number().int().nonnegative(),
    tagCount: z.number().int().nonnegative(),
  })
  .strict();

export const workspaceImportIndexStatusSchema = z.enum([
  "pending",
  "running",
  "completed",
  "failed",
]);

export const workspaceImportRunSchema = z
  .object({
    id: uuidSchema,
    workspaceId: uuidSchema,
    kind: workspaceImportKindSchema,
    provider: workspaceImportProviderSchema,
    status: workspaceImportStatusSchema,
    stage: workspaceImportStageSchema,
    sourceConfig: workspaceImportSourceConfigSchema,
    progress: workspaceImportProgressSchema,
    summary: workspaceImportSummarySchema.nullable(),
    warnings: z.array(workspaceImportWarningSchema),
    errorCode: z.string().max(120).nullable(),
    errorMessage: z.string().max(2000).nullable(),
    createdByUserId: uuidSchema.nullable(),
    createdAt: z.string().datetime(),
    startedAt: z.string().datetime().nullable(),
    finishedAt: z.string().datetime().nullable(),
    cancelRequestedAt: z.string().datetime().nullable(),
    canCancel: z.boolean(),
    canRecoverReview: z.boolean(),
    applicationIndexStatus: workspaceImportIndexStatusSchema.nullable(),
    applicationIndexErrorCode: z.string().max(120).nullable(),
  })
  .strict();

export const workspaceImportListResponseSchema = z
  .object({
    imports: z.array(
      workspaceImportRunSchema.extend({
        currentIndexErrorCode: z.string().max(120).nullable(),
        browsableRevision: revisionSchema.nullable(),
        missingContextIds: z.array(z.string()).nullable(),
        contextIndexStatus: z
          .enum(["pending", "completed", "failed", "unavailable"])
          .nullable(),
      }),
    ),
  })
  .strict();

export const runnerInspectRefsRequestSchema = z
  .object({
    url: z.string().trim().min(1).max(2048),
    credential: repositoryCredentialSchema.optional(),
  })
  .strict();

export const runnerInspectRefsResponseSchema = z
  .object({
    branches: z.array(
      z
        .object({
          name: z.string().min(1),
          revision: revisionSchema,
        })
        .strict(),
    ),
    tags: z.array(
      z
        .object({
          name: z.string().min(1),
          revision: revisionSchema,
        })
        .strict(),
    ),
  })
  .strict();

export const runnerImportRepositoryRequestSchema = z
  .object({
    sourceUrl: z.string().trim().min(1).max(2048),
    sourceCredential: repositoryCredentialSchema.optional(),
    targetUrl: z.string().trim().min(1).max(2048),
    targetCredential: repositoryCredentialSchema.optional(),
    replaceExisting: z.boolean().optional().default(false),
    seedBranch: branchNameSchema.optional(),
    seedRevision: revisionSchema.optional(),
  })
  .strict();

export const runnerImportRepositoryResponseSchema = z
  .object({
    defaultBranch: branchNameSchema,
    revision: revisionSchema,
    sourceTimestamp: z.string().datetime(),
    branches: z.array(branchNameSchema),
    tags: z.array(z.string().min(1)),
    branchCount: z.number().int().nonnegative(),
    tagCount: z.number().int().nonnegative(),
  })
  .strict();

export const runnerPublishBatchFileSchema = z
  .object({
    path: z.string().trim().min(1).max(1000),
    content: z.string().max(2 * 1024 * 1024),
  })
  .strict();

export const runnerPublishBatchRequestSchema = z
  .object({
    url: z.string().trim().min(1).max(2048),
    ref: branchNameSchema,
    baseRevision: revisionSchema,
    operationId: uuidSchema,
    branch: branchNameSchema,
    advanceSource: z.boolean().optional().default(false),
    message: z.string().trim().min(1).max(500),
    authorName: z.string().trim().min(1).max(200),
    authorEmail: z.string().trim().min(1).max(320),
    files: z.array(runnerPublishBatchFileSchema).max(10_000),
    removeSkills: z
      .array(z.string().max(1000).refine(isRepoSkillPath))
      .max(150)
      .optional(),
    credential: repositoryCredentialSchema.optional(),
  })
  .strict()
  .refine(
    (input) => input.files.length > 0 || Boolean(input.removeSkills?.length),
  );

export const runnerPublishBatchResponseSchema = z
  .object({
    branch: branchNameSchema,
    revision: revisionSchema,
    filesWritten: z.number().int().positive(),
  })
  .strict();

export type WorkspaceImportKind = z.infer<typeof workspaceImportKindSchema>;
export type WorkspaceImportProvider = z.infer<
  typeof workspaceImportProviderSchema
>;
export type WorkspaceImportStatus = z.infer<typeof workspaceImportStatusSchema>;
export type WorkspaceImportStage = z.infer<typeof workspaceImportStageSchema>;
export type JiraDeployment = z.infer<typeof jiraDeploymentSchema>;
export type WorkspaceImportWarning = z.infer<
  typeof workspaceImportWarningSchema
>;
export type WorkspaceImportProgress = z.infer<
  typeof workspaceImportProgressSchema
>;
export type WorkspaceImportSourceConfig = z.infer<
  typeof workspaceImportSourceConfigSchema
>;
export type WorkspaceImportSummary = z.infer<
  typeof workspaceImportSummarySchema
>;
export type CreateCodeImportRequest = z.infer<
  typeof createCodeImportRequestSchema
>;
export type CreateStoryImportRequest = z.infer<
  typeof createStoryImportRequestSchema
>;
export type CodeImportPreflightResponse = z.infer<
  typeof codeImportPreflightResponseSchema
>;
export type WorkspaceImportRun = z.infer<typeof workspaceImportRunSchema>;
export type WorkspaceImportListResponse = z.infer<
  typeof workspaceImportListResponseSchema
>;
export type RunnerInspectRefsRequest = z.infer<
  typeof runnerInspectRefsRequestSchema
>;
export type RunnerInspectRefsResponse = z.infer<
  typeof runnerInspectRefsResponseSchema
>;
export type RunnerImportRepositoryRequest = z.infer<
  typeof runnerImportRepositoryRequestSchema
>;
export type RunnerImportRepositoryResponse = z.infer<
  typeof runnerImportRepositoryResponseSchema
>;
export type RunnerPublishBatchRequest = z.infer<
  typeof runnerPublishBatchRequestSchema
>;
export type RunnerPublishBatchResponse = z.infer<
  typeof runnerPublishBatchResponseSchema
>;
