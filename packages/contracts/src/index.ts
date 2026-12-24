import { z } from "zod";
import { sharedDisplayNameSchema } from "./shared-identity.js";
export { sharedDisplayNameSchema } from "./shared-identity.js";
export * from "./remote-catalog.js";
import { workspaceTokenPrefixPattern } from "./remote-catalog.js";
export * from "./gaps.js";
import { adminUserOidcIdentitySchema, handleSchema } from "./admin.js";
import {
  commandDestinationSchema,
  commandSecretNameSchema,
} from "./commands.js";
import { repositoryCredentialSchema } from "./repository-credential.js";
import {
  isRepositoryGuidancePath,
  repositorySnapshotLimits,
} from "./repository-guidance.js";
import {
  workbenchProfileRestrictionSchema,
  workbenchThreadStatusSchema,
} from "./delivery.js";
import {
  questionResponseSchema,
  questionParametersSchema,
} from "./workbench-question.js";
import { themeConfigSchema, themePreferenceSchema } from "./theme.js";
import {
  workbenchMessageAttachmentIdsSchema,
  workbenchTranscriptAttachmentSchema,
} from "./workbench-files.js";
import {
  workbenchImagesInputSchema,
  workbenchTranscriptImageSchema,
} from "./workbench-images.js";

export { omitUndefined } from "./omit-undefined.js";
export * from "./admin.js";
export * from "./browser-checks.js";
export * from "./workbench-preview.js";
export * from "./commands.js";
import {
  commitShaSchema,
  draftMergeReceiptSchema,
  connectedRepositoryKindSchema,
  gitForgeProviderSchema,
  workbenchPermissionModeSchema,
} from "./delivery.js";
export * from "./delivery.js";
export * from "./diff-review.js";
export * from "./command-execution.js";
export * from "./command-source-preparation.js";
export { repositoryCredentialSchema } from "./repository-credential.js";
export * from "./penpot.js";
export * from "./theme.js";
export * from "./schedules.js";
export * from "./workspace-access-tokens.js";

export const idSchema = z.string().uuid();

export const pairRunnerSchema = z
  .object({
    name: z.string().trim().min(1).max(64),
    key: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
  })
  .strict();
const pairingCodeSchema = z
  .object({ code: z.string().regex(/^[a-f0-9]{32}$/) })
  .strict();
export const confirmRunnerSchema = pairingCodeSchema.extend({
  organizationId: idSchema.optional(),
});
export const runnerPairingSchema = pairingCodeSchema.extend({ id: idSchema });
const runnerModelSchema = z.string().min(1).max(160);
const runnerCredential = new RegExp(
  String.raw`\b(?:Basic|Bearer)\s+\S+|\b(?:sk-|${workspaceTokenPrefixPattern}|ghp_|github_pat_|glpat-)[\w.~-]+`,
  "gi",
);
export function sanitizeRunnerText(text: string) {
  return text
    .replace(runnerCredential, "[redacted]")
    .replace(
      /\b(?:[\w-]*token|password|secret|[\w-]*api[_-]?key)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
      "[redacted]",
    )
    .replace(/:\/\/[^/\s@]+@/g, "://[redacted]@")
    .replace(
      /(?:file:\/\/)?(?:\/(?:home|root|tmp|var|Users|mnt|opt|srv|run)\/|~\/|[A-Za-z]:\\)[^\s"'`]+/g,
      "[local path]",
    )
    .slice(0, 64000);
}
const journalDigest = z.string().regex(/^[a-f0-9]{64}$/);
export const runnerQuestionSchema = questionParametersSchema.extend({
  digest: journalDigest,
});
export type RunnerQuestion = z.infer<typeof runnerQuestionSchema>;
export const runnerTurnSchema = z
  .object({
    id: idSchema,
    workspaceId: idSchema.optional(),
    threadId: idSchema,
    model: runnerModelSchema,
    actorId: idSchema.optional(),
    resume: z
      .object({ digest: journalDigest, response: questionResponseSchema })
      .optional(),
    messages: z
      .array(
        z.object({
          role: z.enum(["user", "assistant"]),
          content: z.string().max(200000),
        }),
      )
      .max(256),
  })
  .refine((turn) =>
    turn.resume
      ? !!turn.actorId && !turn.messages.length
      : turn.messages.length > 0,
  );
const tokenCount = z.number().int().nonnegative().nullable();
const runnerUsageSchema = z
  .object({
    workspaceId: idSchema,
    revision: z.number().int().positive().max(2147483647),
    inputTokens: tokenCount,
    outputTokens: tokenCount,
    cacheReadTokens: tokenCount,
    cacheWriteTokens: tokenCount,
    costUsd: z.number().nonnegative().nullable(),
  })
  .strict();
export const runnerPulseSchema = z
  .object({
    id: idSchema,
    connectionId: idSchema.nullable(),
    worktree: z.literal(true).optional(),
    model: runnerModelSchema.optional(),
    journals: z.array(journalDigest).max(1024).optional(),
    result: z
      .object({
        id: idSchema,
        text: z.string().min(1).max(64000).nullable(),
        parked: runnerQuestionSchema.optional(),
        usage: runnerUsageSchema.optional(),
      })
      .strict()
      .optional(),
    at: z.number().int().positive(),
    signature: pairRunnerSchema.shape.signature,
  })
  .strict();
export const runnerLeaseSchema = z.union([
  z.object({ state: z.literal("pending") }),
  z.object({
    state: z.literal("connected"),
    connectionId: idSchema,
    acceptsWorktree: z.boolean().optional(),
    acceptsTurns: z.boolean().optional(),
    acknowledged: idSchema.optional(),
    rejected: idSchema.optional(),
    turn: runnerTurnSchema.optional(),
  }),
]);
export const runnerLimitsSchema = z
  .strictObject({
    cpu: z.int().min(1).max(256),
    memoryMiB: z.int().min(1).max(1048576),
    diskMiB: z.int().min(1).max(16777216),
    concurrency: z.int().min(1).max(64),
    startUtc: z.int().min(0).max(23),
    endUtc: z.int().min(1).max(24),
    paused: z.boolean(),
  })
  .refine(
    (l) => l.startUtc !== l.endUtc,
    "Choose different start and end hours.",
  );
export const changeRunnerLimitsSchema = z.strictObject({
  limits: runnerLimitsSchema,
  revision: z.int().nonnegative(),
});
export type RunnerSettings = z.infer<typeof changeRunnerLimitsSchema>;
export const defaultRunnerSettings: RunnerSettings = {
  revision: 0,
  limits: {
    cpu: 2,
    memoryMiB: 1024,
    diskMiB: 2048,
    concurrency: 1,
    startUtc: 0,
    endUtc: 24,
    paused: false,
  },
};
export const runnerReservation = {
  worktree: { cpu: 1, memoryMiB: 256, diskMiB: 512 },
  turn: { cpu: 1, memoryMiB: 128, diskMiB: 16 },
};
const runnerJobSchema = z.enum(["turn", "worktree"]);
export type RunnerJob = z.infer<typeof runnerJobSchema>;
const runnerBlockSchema = z.enum([
  "paused",
  "hours",
  "cpu",
  "memory",
  "disk",
  "concurrency",
]);
export const runnerWaitMessage = {
  paused: "The runner is paused.",
  hours: "The runner is outside its available hours.",
  cpu: "The runner has no CPU available for this job.",
  memory: "The runner has too little memory available for this job.",
  disk: "The runner has too little disk space available for this job.",
  concurrency: "The runner has reached its concurrent job limit.",
};
const runnerFailureSchema = z.object({
  kind: runnerJobSchema,
  at: z.iso.datetime(),
});
export type RunnerFailure = z.infer<typeof runnerFailureSchema>;
export const personalRunnersSchema = z.array(
  z.object({
    id: idSchema,
    name: z.string(),
    state: z.enum(["offline", "websocket", "https", "revoked"]),
    capacity: changeRunnerLimitsSchema
      .extend({
        active: z.array(runnerJobSchema),
        failures: z.array(runnerFailureSchema),
        blocked: runnerBlockSchema.nullable(),
      })
      .optional(),
    organization: z
      .object({
        id: idSchema,
        name: z.string(),
        workspaces: z.array(
          z.object({
            id: idSchema,
            name: z.string(),
            grantId: idSchema.nullable(),
            schedules: z.array(z.string()),
          }),
        ),
      })
      .optional(),
  }),
);

export const organizationRunnerAccessSchema = z.strictObject({
  workspaceId: idSchema,
  grantId: idSchema.nullable(),
});
export const personalRunnerGrantSchema = z.strictObject({
  runnerId: idSchema,
  email: z.string().email().nullable(),
});
export const requestRunnerWorktreeSchema = z.strictObject({
  runnerId: idSchema,
});
export const runnerWorktreeSchema = z.strictObject({ threadId: idSchema });
export const claimRunnerWorktreeSchema = runnerWorktreeSchema.extend({
  id: idSchema,
  attemptId: idSchema.optional(),
  signature: pairRunnerSchema.shape.signature,
});
export const finishRunnerWorktreeSchema = claimRunnerWorktreeSchema.extend({
  attemptId: idSchema,
  success: z.boolean(),
});
export const personalRunnerPreferenceSchema = z.strictObject({
  runnerId: idSchema.nullable(),
});
export const personalRunnerChoicesSchema = z.object({
  grants: z.array(
    z.object({
      id: idSchema,
      runnerId: idSchema,
      memberName: sharedDisplayNameSchema.nullable(),
    }),
  ),
  available: z.array(
    z.object({
      id: idSchema,
      name: z.string(),
      owner: z.string(),
      online: z.boolean(),
      worktree: z.boolean(),
    }),
  ),
  preferred: idSchema.nullable(),
  blocked: z
    .enum(["access", "offline", "capability", ...runnerBlockSchema.options])
    .nullable(),
});

export const errorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    requestId: z.string(),
  }),
});

export const healthSchema = z.object({
  status: z.enum(["ok", "degraded"]),
  service: z.enum(["api", "worker", "runner"]),
});

export const actorSchema = z.object({
  id: z.string(),
  name: sharedDisplayNameSchema,
});
export type Actor = z.infer<typeof actorSchema>;
export const userSchema = z.object({
  id: idSchema,
  email: z.string().email(),
  name: z.string().min(1),
  isAdministrator: z.boolean(),
  themePreference: themePreferenceSchema,
  themeConfig: themeConfigSchema.optional(),
  avatarUrl: z.string().nullable().optional(),
});

export const impersonationActorSchema = z.object({
  id: idSchema,
  email: z.string().email(),
  name: z.string().min(1),
});

export const sessionImpersonationSchema = z.object({
  impersonator: impersonationActorSchema,
  expiresAt: z.string().datetime(),
});

export const sessionSchema = z.object({
  user: userSchema,
  impersonation: sessionImpersonationSchema.nullable(),
});
const operatorLinksSchema = z.object({
  privacy: z.url().optional(),
  terms: z.url().optional(),
  acceptableUse: z.url().optional(),
  abuse: z.url().optional(),
  imprint: z.url().optional(),
});
export type OperatorLinks = z.infer<typeof operatorLinksSchema>;
export const loginOptionsSchema = z.object({
  githubEnabled: z.boolean().optional(),
  oidcEnabled: z.boolean(),
  operatorLinks: operatorLinksSchema.optional(),
});
export const updateAvatarSchema = z
  .object({
    avatarDataUrl: z
      .string()
      .max(400_000)
      .refine(
        (value) =>
          /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(value),
        "Avatar must be a base64-encoded PNG, JPEG, or WebP image",
      )
      .nullable(),
  })
  .strict();
export const updateAccountProfileSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
  })
  .strict();
export const deleteAccountSchema = z
  .object({ email: z.string().email() })
  .strict();
export const changeAccountPasswordSchema = z
  .object({
    currentPassword: z.string().min(1).max(256),
    newPassword: z.string().min(12).max(256),
  })
  .strict();
export const confirmGithubSchema = z
  .object({ confirm: z.literal(true) })
  .strict();
export const unlinkGithubSchema = confirmGithubSchema.extend({
  subject: z.string().regex(/^[1-9]\d*$/),
});
export const accountIdentitiesResponseSchema = z
  .object({
    github: z
      .object({ subject: z.string().nullable(), enabled: z.boolean() })
      .optional(),
    hasLocalPassword: z.boolean(),
    oidcIdentities: z.array(adminUserOidcIdentitySchema),
  })
  .strict();
export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1).max(256),
});

export const capabilitySchema = z.enum([
  "core",
  "product",
  "design",
  "delivery",
]);
export const contextPublicationModeSchema = z.enum(["direct", "forge_review"]);
export const commandAccessPolicySchema = z
  .object({
    destinations: z.array(commandDestinationSchema).max(64),
    secretNames: z.array(commandSecretNameSchema).max(64),
  })
  .strict()
  .refine(
    (policy) =>
      [policy.destinations, policy.secretNames].every(
        (list) => list.length === new Set(list).size,
      ),
    {
      message: "Policy entries must be unique.",
    },
  );
export type CommandAccessPolicy = z.infer<typeof commandAccessPolicySchema>;
export const workspaceRoleSchema = z.enum([
  "admin",
  "product_owner",
  "designer",
  "engineer",
  "viewer",
]);
export const workspaceRolesSchema = z
  .array(workspaceRoleSchema)
  .min(1)
  .max(workspaceRoleSchema.options.length)
  .refine(
    (roles) => new Set(roles).size === roles.length,
    "Roles must be unique",
  );
export const workspaceActionSchema = z.enum([
  "workspace.view",
  "workspace.setup",
  "members.manage",
  "repositories.manage",
  "product.use",
  "design.use",
  "delivery.use",
  "engineering.use",
  "reviews.manage",
  "schedules.manage",
]);
export const workspaceModuleSchema = z.enum(["product", "design", "delivery"]);
export const systemActionSchema = z.literal("system.operate");
export const policyDecisionSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("allow") }),
  z.object({
    outcome: z.literal("deny"),
    reason: z.enum([
      "membership_required",
      "role_forbidden",
      "capability_disabled",
      "workspace_archived",
    ]),
  }),
  z.object({ outcome: z.literal("approval_required") }),
]);
const capabilitiesSchema = z
  .array(capabilitySchema)
  .refine((value) => value.includes("core"), {
    message: "Core capability is required",
  })
  .refine((value) => new Set(value).size === value.length, {
    message: "Capabilities must be unique",
  });
export const reservedWorkspaceSlugs = [
  "login",
  "admin",
  "workspaces",
  "api",
  "health",
  "assets",
] as const;
const reservedWorkspaceSlugSet = new Set<string>(reservedWorkspaceSlugs);
export const workspaceSlugSchema = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .refine((slug) => !reservedWorkspaceSlugSet.has(slug), {
    message: "Workspace slug is reserved",
  });
export const forgeReceiptSchema = z.union([
  z.object({ runId: z.int().positive(), requested: z.literal(true) }),
  z.object({ number: z.int(), html_url: z.string() }),
  z.object({ id: z.int(), html_url: z.string().optional() }),
]);
export const forgeIssueSelectionSchema = z.strictObject({
  kind: z.enum(["thread", "story"]),
  id: z.string().min(1).max(255),
});
export type ForgeIssueSelection = z.infer<typeof forgeIssueSelectionSchema>;
export type ForgeReceipt = z.infer<typeof forgeReceiptSchema>;
const prNumber = z.int().positive().max(2147483647);
export const orderPrStackSchema = z.strictObject({
  version: z.int().nonnegative(),
  numbers: z
    .array(prNumber)
    .max(12)
    .refine((values) => new Set(values).size === values.length),
});
export const requestPrGuideSchema = z.strictObject({
  version: z.int().nonnegative(),
  guideNumber: prNumber,
});
export const editPrStackSchema = z.union([
  orderPrStackSchema,
  requestPrGuideSchema,
]);
const prGuideSchema = z.object({
  base: commitShaSchema,
  head: commitShaSchema,
  files: z.array(
    z.object({ path: z.string(), changes: z.int(), reason: z.string() }),
  ),
  partial: z.boolean(),
});
export type PrGuide = z.infer<typeof prGuideSchema>;
const linkedPullRequestSchema = z.object({ number: prNumber, url: z.string() });
export const linkedPullRequestsSchema = z.array(linkedPullRequestSchema);
export const prStackSchema = z.object({
  version: z.int(),
  repository: z.string(),
  pullRequestsUrl: z.string(),
  unavailable: z.string().nullable(),
  items: z.array(
    linkedPullRequestSchema.extend({
      title: z.string().nullable(),
      unavailable: z.string().nullable(),
      guide: prGuideSchema.nullable(),
      stale: z.boolean(),
      needsRecheck: z.array(z.object({ id: idSchema, title: z.string() })),
    }),
  ),
});

export const workbenchIssueSchema = z.strictObject({
  connectionId: idSchema,
  sourceGeneration: z.int().positive(),
  number: z.int().positive(),
});
export const workbenchWaitResultSchema = z.union([
  z.looseObject({ waiting: z.boolean() }),
  z
    .looseObject({ headChanged: z.literal(true), sha: commitShaSchema })
    .transform((result) => ({ ...result, waiting: false })),
]);
export const workbenchWaitLimits = {
  thread: 300_000,
  pullRequest: 86_400_000,
} as const;
export const childWaitPurposeSchema = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .optional();
export const workbenchWatchTargetSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("analysis"), sessionId: idSchema }),
  z.strictObject({
    kind: z.literal("thread"),
    threadId: idSchema,
    purpose: childWaitPurposeSchema,
  }),
  workbenchIssueSchema.extend({
    kind: z.literal("pull_request"),
    expectedHeadRevision: commitShaSchema,
    endCondition: z.enum(["checks", "lifecycle"]).optional(),
    reviewDigest: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  }),
]);
export type WorkbenchWatchTarget = z.infer<typeof workbenchWatchTargetSchema>;
export const childWaitOutcomeSchema = z.enum([
  "Cancelled",
  "Needs input",
  "Finished",
  "Failed",
  "Timed out",
  "Wait ended",
]);
export type ChildWaitOutcome = z.infer<typeof childWaitOutcomeSchema>;
export const workbenchTaskSchema = z.strictObject({
  id: idSchema,
  kind: z.enum(["child", "Run", "command", "watch"]),
  title: z.string(),
  owner: z.string(),
  updatedAt: z.iso.datetime(),
  state: z.enum([
    "Running",
    "Waiting for input",
    "Blocked",
    "Completed",
    "Cancelled",
  ]),
  threadNumber: z.int().positive().optional(),
  sessionId: idSchema.optional(),
  pullRequestUrl: z.url().optional(),
  detail: z.string().optional(),
  answeredBy: z.string().optional(),
});
export type WorkbenchTask = z.infer<typeof workbenchTaskSchema>;
export const workbenchWaitSchema = z.strictObject({
  deliveryStatus: z
    .enum(["delivering", "retrying", "failed", "missing_journal"])
    .optional(),
  id: idSchema,
  childNumber: z.int().positive().optional(),
  childTitle: z.string().optional(),
  purpose: childWaitPurposeSchema,
  actorName: z.string(),
  outcome: z
    .enum([
      ...childWaitOutcomeSchema.options,
      "Merged",
      "Closed",
      "Access changed",
    ])
    .optional(),
  cancelledBy: z.string().optional(),
  label: z.string().optional(),
  actorId: idSchema,
  deadline: z.iso.datetime(),
});
export const workbenchThreadPathSchema = z
  .string()
  .regex(/^\/[a-z0-9]+(?:-[a-z0-9]+)*\/workbench\/[1-9]\d*$/);
export const workbenchThreadSchema = z.object({
  id: idSchema,
  number: z.number().int().positive(),
  title: z.string(),
  branch: z.string(),
  baseBranch: z.string(),
  status: workbenchThreadStatusSchema,
  permissionMode: workbenchPermissionModeSchema,
  storyArtifactId: z.string().nullable().optional(),
  storyPath: z.string().nullable().optional(),
  storyRevision: z.string().nullable().optional(),
  storyMatchesCurrent: z.boolean().optional(),
});
export const workbenchThreadCreatedSchema = workbenchThreadSchema.extend({
  url: workbenchThreadPathSchema,
});
export const workbenchThreadSummarySchema = workbenchThreadCreatedSchema.extend(
  {
    applicationRepositoryUrl: z.string().nullable().optional(),
    applicationConnectionId: idSchema.nullable().optional(),
    applicationSourceGeneration: z
      .number()
      .int()
      .positive()
      .nullable()
      .optional(),
    workspaceId: idSchema,
    agentProfileId: idSchema,
    profileRestriction: workbenchProfileRestrictionSchema.optional(),
    canReadTranscript: z.boolean().optional(),
    activeProvider: z.string().nullable(),
    activeModel: z.string().nullable(),
    modelOverride: z.string().nullable(),
    scheduleId: idSchema.nullable().optional(),
    scheduleName: z.string().nullable().optional(),
    scheduleRunId: idSchema.nullable().optional(),
    parentThreadId: idSchema.nullable().optional(),
    hasClarificationSource: z.boolean().optional(),
    createdBy: actorSchema.optional(),
    pullRequestNumber: z.number().nullable(),
    pullRequestUrl: z.string().nullable(),
    mergeRevision: z.string().nullable().optional(),
    pullRequestClosed: z.boolean().nullable().optional(),
    reviewHandoff: z.boolean().optional(),
    reviewPushAvailable: z.boolean().optional(),
    busy: z.boolean(),
    pendingQuestionCount: z.number().int().nonnegative(),
    pendingApprovalCount: z.number().int().nonnegative(),
    createdAt: z.string(),
    updatedAt: z.string(),
  },
);
export const workbenchThreadListSchema = z.array(workbenchThreadSummarySchema);
export const workbenchThreadNextCursorHeader = "x-werkli-next-cursor";
export const workbenchMessageRequestIdSchema = idSchema
  .toLowerCase()
  .describe("Reuse this ID when retrying the same message in this thread.");
export const findingRequestSchema = z.object({
  findingId: idSchema,
  expectedHeadRevision: commitShaSchema,
  expectedDecisionVersion: z.number().int().nonnegative(),
});
export const postWorkbenchMessageSchema = z.object({
  content: z.string().optional(),
  images: workbenchImagesInputSchema.optional(),
  attachmentIds: workbenchMessageAttachmentIdsSchema.optional(),
  requestId: workbenchMessageRequestIdSchema.optional(),
  finding: findingRequestSchema.optional(),
  mode: z.enum(["steer", "follow-up"]).optional(),
  agentProfileId: z.string().optional(),
  model: z.string().optional(),
});
export type PostWorkbenchMessageInput = z.infer<
  typeof postWorkbenchMessageSchema
>;
export const postWorkbenchMessageResponseSchema = z.object({
  submissionId: z.string(),
  mode: z.string(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
});
export type PostWorkbenchMessageResponse = z.infer<
  typeof postWorkbenchMessageResponseSchema
>;
export type WorkbenchThread = z.infer<typeof workbenchThreadSchema>;
export type WorkbenchThreadCreated = z.infer<
  typeof workbenchThreadCreatedSchema
>;
export type WorkbenchThreadSummary = z.infer<
  typeof workbenchThreadSummarySchema
>;

const organizationRoleSchema = z.enum(["member", "admin", "owner"]);
const memberTargetJsonSchema = {
  anyOf: [{ required: ["email"] }, { required: ["userId"] }],
};
export type OrganizationRole = z.infer<typeof organizationRoleSchema>;
export const changeOrganizationRoleSchema = z
  .object({
    email: z.string().trim().email().toLowerCase().optional(),
    userId: idSchema.optional(),
    role: organizationRoleSchema.nullable(),
    expectedRole: organizationRoleSchema.nullable(),
    retainWorkspaceIds: z.array(idSchema).optional(),
  })
  .strict()
  .refine((value) => value.userId || value.email, {
    message: "An account is required",
  })
  .meta(memberTargetJsonSchema);
export const createOrganizationSchema = z
  .object({ name: z.string().trim().min(2).max(100) })
  .strict();
export const organizationSchema = createOrganizationSchema.extend({
  id: idSchema,
});
export const organizationListSchema = z.object({
  canCreate: z.boolean(),
  organizations: z.array(
    organizationSchema.extend({
      role: organizationRoleSchema,
      members: z.array(
        z.object({
          id: idSchema,
          name: sharedDisplayNameSchema,
          role: organizationRoleSchema,
          directAssignments: z.array(
            z.object({
              id: idSchema,
              name: z.string(),
              roles: workspaceRolesSchema,
            }),
          ),
        }),
      ),
    }),
  ),
});

export const workspaceStorageSchema = z.object({
  bytes: z.number().int().nonnegative(),
  warning: z.enum(["near", "reached"]).nullable(),
});

export const ownedWorkspaceSchema = z.object({
  id: idSchema,
  name: z.string(),
  slug: z.string(),
  expiresAt: z.string().datetime().nullable(),
});

export const workspaceSchema = z.object({
  id: idSchema,
  organizationName: z.string().optional(),
  organizationRole: organizationRoleSchema.optional(),
  inheritedOnly: z.boolean().optional(),
  name: z.string().min(2).max(100),
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  capabilities: capabilitiesSchema,
  roles: workspaceRolesSchema,
  actions: z.array(workspaceActionSchema),
  aiValidationEnabled: z.boolean().optional(),
  contextPublicationMode: contextPublicationModeSchema,
  workbenchPermissionMode: workbenchPermissionModeSchema,
  archivedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});
export const createWorkspaceSchema = workspaceSchema
  .pick({
    name: true,
    capabilities: true,
  })
  .extend({
    slug: workspaceSlugSchema,
    organizationId: idSchema.optional(),
  });
export const updateWorkspaceSchema = z
  .object({
    name: z.string().trim().min(2).max(100).optional(),
    capabilities: capabilitiesSchema.optional(),
    contextPublicationMode: contextPublicationModeSchema.optional(),
    workbenchPermissionMode: workbenchPermissionModeSchema.optional(),
    archived: z.boolean().optional(),
  })
  .strict()
  .refine(
    (value) => Object.values(value).some((field) => field !== undefined),
    {
      message: "At least one workspace setting must be provided",
    },
  );

export const workspaceMemberSchema = userSchema
  .pick({ id: true, avatarUrl: true })
  .extend({
    name: sharedDisplayNameSchema,
    roles: workspaceRolesSchema,
    organizationRole: organizationRoleSchema.nullable().optional(),
    inheritedOnly: z.boolean().optional(),
    actions: z.array(workspaceActionSchema).optional(),
    aiValidationEnabled: z.boolean(),
    isAdministrator: z.boolean().optional(),
  });
export const memberSearchSchema = z.object({
  query: z.string().trim().max(320),
  roster: z.boolean().optional(),
});
export const memberOptionSchema = userSchema
  .pick({ id: true })
  .extend({ name: sharedDisplayNameSchema, pending: z.boolean() });
const workspaceMemberTarget = z.object({
  userId: idSchema.optional(),
  email: z.string().trim().toLowerCase().email().optional(),
});
const hasMemberTarget = (value: z.infer<typeof workspaceMemberTarget>) =>
  Boolean(value.userId || value.email);
export const addWorkspaceMemberSchema = workspaceMemberTarget
  .extend({ roles: workspaceRolesSchema })
  .refine(hasMemberTarget, { message: "An account is required" })
  .meta(memberTargetJsonSchema);
export const revokeWorkspaceInvitationSchema = workspaceMemberTarget
  .refine(hasMemberTarget, { message: "An account is required" })
  .meta(memberTargetJsonSchema);
export const workspaceInvitationSchema = z.object({
  id: idSchema,
  workspaceId: idSchema,
  name: z.string(),
  slug: z.string(),
  roles: workspaceRolesSchema,
  invitedBy: sharedDisplayNameSchema,
});
export const changeWorkspaceMemberRoleSchema = z.object({
  expectedRoles: workspaceRolesSchema,
  roles: workspaceRolesSchema,
});
export const updateWorkspaceMemberSchema = z.union([
  changeWorkspaceMemberRoleSchema.strict(),
  z.object({ aiValidationEnabled: z.boolean() }).strict(),
]);
export const workspaceModuleResponseSchema = z.object({
  module: workspaceModuleSchema,
  status: z.literal("available"),
});
export const workspaceJobSchema = z.object({
  workspaceId: idSchema,
  operationId: idSchema,
  requestedByUserId: idSchema,
  action: z.literal("workspace.setup"),
  systemOperation: z.literal(true).optional(),
});

export const repositoryKindSchema = z.enum(["context", "primary_application"]);
export const repositoryStatusSchema = z.enum([
  "current",
  "stale",
  "unavailable",
  "never_synchronized",
]);
export const gitForgeConnectionStatusSchema = z.enum([
  "current",
  "unavailable",
]);
export const gitForgeErrorCodeSchema = z.enum([
  "git_forge_credential_revoked",
  "git_forge_rate_limited",
  "git_forge_unavailable",
  "git_forge_invalid_webhook_signature",
  "git_forge_invalid_webhook_payload",
  "git_forge_permission_denied",
  "git_forge_webhook_blocked",
]);
const gitForgeBaseUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .transform((value, context) => {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      context.addIssue({
        code: "custom",
        message: "Git forge base URL must be a valid URL",
      });
      return z.NEVER;
    }
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      context.addIssue({
        code: "custom",
        message:
          "Git forge base URL must be an HTTP(S) URL without credentials, query, or fragment",
      });
      return z.NEVER;
    }
    url.pathname = url.pathname.replace(/\/+$/, "");
    return url.toString().replace(/\/$/, "");
  });
export const saveGitForgeConnectionSchema = z
  .object({
    provider: gitForgeProviderSchema.default("forgejo"),
    baseUrl: gitForgeBaseUrlSchema,
    token: z.string().min(1).max(4096),
  })
  .strict();
export const testGitForgeConnectionSchema = saveGitForgeConnectionSchema;
export const gitForgeAccountSchema = z
  .object({
    id: z.number().int().positive().safe(),
    username: z.string().trim().min(1).max(255),
  })
  .strict();
export const gitForgeConnectionSchema = z
  .object({
    id: idSchema,
    workspaceId: idSchema,
    provider: gitForgeProviderSchema,
    baseUrl: gitForgeBaseUrlSchema,
    account: gitForgeAccountSchema,
    status: gitForgeConnectionStatusSchema,
    errorCode: gitForgeErrorCodeSchema.nullable(),
    credentialConfigured: z.boolean(),
    generation: z.number().int().positive(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .strict();
export const gitForgeWebhookDeliveryStatusSchema = z.enum([
  "pending",
  "processed",
  "ignored",
  "failed",
]);
export const gitForgeWebhookDeliveryKeySchema = z
  .object({
    connectionId: idSchema,
    deliveryId: z.string().trim().min(1).max(255),
  })
  .strict();
export const gitForgeWebhookJobSchema = gitForgeWebhookDeliveryKeySchema;
export function gitForgeWebhookDeliveryDedupeKey(
  value: z.input<typeof gitForgeWebhookDeliveryKeySchema>,
): string {
  const delivery = gitForgeWebhookDeliveryKeySchema.parse(value);
  return `${delivery.connectionId}:${delivery.deliveryId}`;
}
export const saveRepositoryConnectionSchema = z
  .object({
    url: z
      .string()
      .trim()
      .min(1)
      .max(2048)
      .refine(
        (value) => !/^[a-z][a-z\d+.-]*:\/\/[^/]*@/i.test(value),
        "Repository URL must not contain credentials",
      ),
    ref: z.string().trim().min(1).max(255).default("HEAD"),
    credential: repositoryCredentialSchema.optional(),
    clearCredential: z.boolean().optional(),
    project: z
      .strictObject({
        connectionId: idSchema,
        generation: z.int().positive(),
        externalRepositoryId: z.int().positive(),
      })
      .optional(),
  })
  .strict();
export const repositoryFullNameSchema = z
  .string()
  .trim()
  .min(3)
  .max(512)
  .regex(/^[^/\s]+(?:\/[^/\s]+)+$/)
  .refine(
    (value) =>
      value.split("/").every((segment) => segment !== "." && segment !== ".."),
    "Repository full name must not contain dot segments",
  );
const gitForgeRepositoryIdSchema = z.number().int().positive().safe();
export const forgeIssueListSchema = z.strictObject({
  issues: z.array(
    z.strictObject({
      repository: repositoryFullNameSchema,
      number: z.int().positive(),
      url: z.url(),
    }),
  ),
});
export const gitForgeRepositorySummarySchema = z
  .object({
    externalRepositoryId: gitForgeRepositoryIdSchema,
    fullName: repositoryFullNameSchema,
    defaultBranch: z.string().trim().min(1).max(255),
  })
  .strict();
export const projectScopeSchema = z.strictObject({
  connectionId: idSchema,
  generation: z.int().positive(),
  accessible: z.int().nonnegative(),
  repositories: z.array(
    gitForgeRepositorySummarySchema.extend({
      push: z.boolean(),
      admin: z.boolean(),
      url: saveRepositoryConnectionSchema.shape.url,
    }),
  ),
});
export const gitForgeRepositorySelectionSchema = z
  .object({
    kind: connectedRepositoryKindSchema,
    externalRepositoryId: gitForgeRepositoryIdSchema,
  })
  .strict();
export const repositoryProviderSchema = gitForgeRepositorySummarySchema
  .extend({
    type: gitForgeProviderSchema,
    connectionId: idSchema,
  })
  .strict();
const repositoryDescription = z.string().trim().min(1).max(500).nullable();
export const removeRepositoryQuerySchema = z
  .object({
    connectionId: idSchema.optional(),
    generation: z.coerce.number().int().positive().optional(),
  })
  .refine(
    (query) =>
      (query.connectionId === undefined) === (query.generation === undefined),
    "Supply both connectionId and generation to check the repository before removal.",
  );
export const updateRepositoryDescriptionSchema = z
  .object({
    connectionId: idSchema,
    url: z.string(),
    previousDescription: repositoryDescription,
    description: repositoryDescription,
  })
  .strict();
export const repositoryConnectionSchema = z
  .object({
    id: idSchema,
    workspaceId: idSchema,
    kind: connectedRepositoryKindSchema,
    sourceGeneration: z.number().int().positive().optional(),
    url: z.string(),
    ref: z.string(),
    generation: z.number().int().positive(),
    status: repositoryStatusSchema,
    revision: z.string().nullable(),
    sourceTimestamp: z.string().datetime().nullable(),
    synchronizedAt: z.string().datetime().nullable(),
    errorCode: z.string().nullable(),
    provider: repositoryProviderSchema.nullable(),
    activeGitHost: z.boolean().optional(),
    activeGitHostCurrent: z.boolean().optional(),
    activeRepository: z
      .object({
        connectionId: idSchema,
        externalRepositoryId: gitForgeRepositoryIdSchema,
        fullName: repositoryFullNameSchema,
        description: repositoryDescription,
      })
      .optional(),
    description: repositoryDescription.optional(),
  })
  .strict();
export const repositorySynchronizationJobSchema = z
  .object({
    workspaceId: idSchema,
    connectionId: idSchema,
    generation: z.number().int().positive(),
    operationId: idSchema,
    requestedByUserId: idSchema,
    action: z.literal("repositories.manage"),
  })
  .strict();
export const repositoryRevisionSchema = z
  .object({
    id: idSchema,
    connectionId: idSchema,
    revision: z.string().regex(/^[0-9a-f]{40,64}$/),
    url: z.string(),
    ref: z.string(),
    sourceTimestamp: z.string().datetime(),
    synchronizedAt: z.string().datetime(),
  })
  .strict();
export const runnerRepositorySchema = saveRepositoryConnectionSchema
  .pick({ url: true, ref: true, credential: true })
  .strict();
export const runnerResolveResponseSchema = z
  .object({
    revision: z.string().regex(/^[0-9a-f]{40,64}$/),
    sourceTimestamp: z.string().datetime(),
  })
  .strict();
export const runnerCheckoutSchema = z
  .object({
    url: saveRepositoryConnectionSchema.shape.url,
    revision: z.string().regex(/^[0-9a-f]{40,64}$/),
    credential: repositoryCredentialSchema.optional(),
  })
  .strict();
export const runnerCheckoutResponseSchema = z
  .object({
    checkoutId: idSchema,
    revision: z.string().regex(/^[0-9a-f]{40,64}$/),
  })
  .strict();
export * from "./repository-guidance.js";
export const attachmentLimits = { count: 8, bytes: 512 * 1024 };
export const attachmentPathSchema = z
  .string()
  .max(512)
  .regex(
    /^context\/product\/(?:[a-z0-9_-][a-z0-9_.-]*\/)+[a-z0-9_-][a-z0-9_.-]*\.(?:png|jpe?g|webp)$/i,
  );
export const runnerSnapshotSchema = runnerCheckoutSchema.extend({
  firstParentCandidates: z
    .array(runnerCheckoutSchema.shape.revision)
    .min(1)
    .max(repositorySnapshotLimits.maxFirstParents)
    .optional(),
  includeStoryDates: z.boolean().optional(),
  guidanceRepositoryId: idSchema.optional(),
  attachmentPaths: z
    .array(attachmentPathSchema)
    .min(1)
    .max(attachmentLimits.count)
    .optional(),
});
export const snapshotAttachmentSchema = z.object({
  path: attachmentPathSchema,
  base64: z
    .string()
    .max(4 * Math.ceil(attachmentLimits.bytes / 3))
    .base64(),
});
export type SnapshotAttachment = z.infer<typeof snapshotAttachmentSchema>;
const storyDatesSchema = z
  .object({
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .strict();
export const repositorySnapshotFileSchema = z
  .object({
    storyAssignmentHistory: z
      .array(
        z.strictObject({
          revision: runnerCheckoutSchema.shape.revision,
          added: z.array(z.string()),
          removed: z.array(z.string()).optional(),
        }),
      )
      .max(repositorySnapshotLimits.maxPriorStoryVersions)
      .optional(),
    storyDecisionRevision: runnerCheckoutSchema.shape.revision.optional(),
    storyStatusRevision: runnerCheckoutSchema.shape.revision.optional(),
    storyReviewStatusRevision: runnerCheckoutSchema.shape.revision.optional(),
    storyRevision: runnerCheckoutSchema.shape.revision.optional(),
    storyDates: storyDatesSchema.optional(),
    path: z.string().regex(/^context\/(?:product|design|delivery)\/.+\.md$/),
    content: z.string().max(repositorySnapshotLimits.maxFileBytes),
  })
  .strict();
export const runnerSnapshotResponseSchema = z
  .object({
    firstParents: z
      .array(runnerCheckoutSchema.shape.revision)
      .max(repositorySnapshotLimits.maxFirstParents)
      .optional(),
    attachments: z
      .array(snapshotAttachmentSchema)
      .max(attachmentLimits.count)
      .optional(),
    revision: z.string().regex(/^[0-9a-f]{40,64}$/),
    files: z
      .array(repositorySnapshotFileSchema)
      .max(repositorySnapshotLimits.maxFiles),
  })
  .strict();
export const runnerGuidanceResponseSchema = runnerSnapshotResponseSchema.extend(
  {
    files: z
      .array(
        repositorySnapshotFileSchema.extend({
          path: z.string().refine(isRepositoryGuidancePath),
        }),
      )
      .max(repositorySnapshotLimits.maxFiles),
  },
);

export const applicationRepositoryPathSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (path) =>
      !path.startsWith("/") &&
      !path.includes("\\") &&
      [...path].every((char) => {
        const code = char.charCodeAt(0);
        return code >= 0x20 && code !== 0x7f;
      }) &&
      path
        .split("/")
        .every(
          (segment) => segment !== "" && segment !== "." && segment !== "..",
        ),
    "Application repository path must be relative and traversal-safe",
  );
export const applicationRepositorySnapshotRequestSchema = z
  .object({
    url: saveRepositoryConnectionSchema.shape.url,
    revision: runnerCheckoutSchema.shape.revision,
    isolationKey: idSchema,
    credential: repositoryCredentialSchema.optional(),
  })
  .strict();
export const applicationRepositorySnapshotFileSchema = z
  .object({
    path: applicationRepositoryPathSchema,
    content: z.string().max(1024 * 1024),
    byteCount: z
      .number()
      .int()
      .nonnegative()
      .max(1024 * 1024),
    language: z.string().trim().min(1).max(100).nullable(),
  })
  .strict()
  .superRefine((file, context) => {
    if (new TextEncoder().encode(file.content).byteLength > 1024 * 1024) {
      context.addIssue({
        code: "custom",
        path: ["content"],
        message: "Snapshot file content must not exceed 1 MiB",
      });
    }
  });
export const coverageExclusionReasonSchema = z.enum([
  "binary",
  "oversized",
  "generated",
  "ignored",
  "policyDenied",
  "symlink",
]);
export const applicationCoverageExclusionSchema = z
  .object({
    path: applicationRepositoryPathSchema,
    reason: coverageExclusionReasonSchema,
  })
  .strict();
export const applicationCoverageExclusionCountsSchema = z
  .object({
    binary: z.number().int().nonnegative(),
    oversized: z.number().int().nonnegative(),
    generated: z.number().int().nonnegative(),
    ignored: z.number().int().nonnegative(),
    policyDenied: z.number().int().nonnegative(),
    symlink: z.number().int().nonnegative(),
  })
  .strict();
export const applicationIndexCoverageSchema = z
  .object({
    totalFileCount: z.number().int().nonnegative(),
    indexedFileCount: z.number().int().nonnegative(),
    excludedFileCount: z.number().int().nonnegative(),
    exclusionCounts: applicationCoverageExclusionCountsSchema,
  })
  .strict()
  .superRefine((coverage, context) => {
    const countedExclusions = Object.values(coverage.exclusionCounts).reduce(
      (total, count) => total + count,
      0,
    );
    if (countedExclusions !== coverage.excludedFileCount) {
      context.addIssue({
        code: "custom",
        path: ["excludedFileCount"],
        message: "Excluded file count must match exclusion counts",
      });
    }
    if (
      coverage.indexedFileCount + coverage.excludedFileCount !==
      coverage.totalFileCount
    ) {
      context.addIssue({
        code: "custom",
        path: ["totalFileCount"],
        message: "Total file count must equal indexed and excluded files",
      });
    }
  });
export const applicationRepositorySnapshotResponseSchema = z
  .object({
    revision: runnerCheckoutSchema.shape.revision,
    files: z.array(applicationRepositorySnapshotFileSchema).max(10_000),
    coverage: applicationIndexCoverageSchema,
  })
  .strict();
export const applicationReindexJobSchema = z
  .object({
    requestedByUserId: idSchema.optional(),
    action: z.literal("repositories.manage").optional(),
    workspaceId: idSchema,
    connectionId: idSchema,
    generation: z.number().int().positive(),
    revision: runnerCheckoutSchema.shape.revision,
    operationId: idSchema,
  })
  .strict();
export const applicationSymbolKindSchema = z.enum([
  "function",
  "class",
  "interface",
  "type_alias",
  "enum",
  "variable",
  "method",
]);
export const codeSearchFiltersSchema = z
  .object({
    q: z.string().max(200),
  })
  .strict();
export const repositoryProvenanceSchema = z
  .object({
    connectionId: idSchema,
    kind: z.enum(["primary_application", "application"]),
    url: saveRepositoryConnectionSchema.shape.url,
    ref: z.string().trim().min(1).max(255),
    fullName: repositoryFullNameSchema.nullable(),
  })
  .strict();
const revisionPinnedPathSchema = z
  .object({
    connectionId: idSchema,
    sourceGeneration: z.number().int().positive(),
    revision: runnerCheckoutSchema.shape.revision,
    path: applicationRepositoryPathSchema,
  })
  .strict();
export const fileSearchResultSchema = revisionPinnedPathSchema
  .extend({
    checksum: z.string().regex(/^[0-9a-f]{64}$/),
    byteCount: z
      .number()
      .int()
      .nonnegative()
      .max(1024 * 1024),
    language: z.string().trim().min(1).max(100).nullable(),
  })
  .strict();
export const applicationIndexStatusSchema = z.enum([
  "current",
  "stale",
  "failed",
]);
const applicationIndexMetadataSchema = z
  .object({
    repository: repositoryProvenanceSchema,
    indexedRevision: runnerCheckoutSchema.shape.revision,
    sourceRevision: runnerCheckoutSchema.shape.revision.nullable(),
    sourceStatus: repositoryStatusSchema,
    sourceErrorCode: z.string().nullable(),
    indexStatus: applicationIndexStatusSchema,
    coverage: applicationIndexCoverageSchema,
  })
  .strict();
export const codeSearchCollectionSchema = z
  .object({
    ...applicationIndexMetadataSchema.shape,
    filters: codeSearchFiltersSchema,
    fileMatchCount: z.number().int().nonnegative(),
    files: z.array(fileSearchResultSchema),
    folders: z.array(applicationRepositoryPathSchema),
    sourceGeneration: z.number().int().positive(),
  })
  .strict()
  .superRefine((collection, context) => {
    if (collection.fileMatchCount < collection.files.length)
      context.addIssue({
        code: "custom",
        path: ["fileMatchCount"],
        message: "File match count must include every returned file",
      });
  });
export const applicationFileDetailSchema = applicationIndexMetadataSchema
  .extend({
    ...fileSearchResultSchema.shape,
    content: z.string().max(1024 * 1024),
  })
  .strict();
export const codeMentionItemSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("file"),
      path: applicationRepositoryPathSchema,
      language: z.string().trim().min(1).max(100).nullable(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("symbol"),
      name: z.string().min(1).max(512),
      symbolKind: applicationSymbolKindSchema,
      path: applicationRepositoryPathSchema,
      startLine: z.number().int().positive(),
    })
    .strict(),
]);
export const codeMentionCollectionSchema = z
  .object({
    items: z.array(codeMentionItemSchema).max(30),
  })
  .strict();

export const artifactTypeSchema = z.enum([
  "initiative",
  "feature",
  "story",
  "requirement",
  "decision",
  "persona",
  "journey",
  "flow",
  "screen",
  "component",
  "research",
  "plan",
  "impact-review",
  "acceptance-evidence",
]);
export const artifactStatusSchema = z.enum([
  "proposed",
  "active",
  "approved",
  "deprecated",
  "superseded",
  "archived",
]);
export const artifactRelationshipTypeSchema = z.enum([
  "implements",
  "verified-by",
  "represented-by",
  "depends-on",
  "supersedes",
  "part-of",
]);
export const projectProgressSchema = z.strictObject({
  delivery: z.enum(["Planned", "In progress", "Delivered"]).nullable(),
});
export type ProjectProgress = z.infer<typeof projectProgressSchema>;
export const publicationPreviewInputSchema = z
  .object({
    project: projectProgressSchema.optional(),
    selection: z.array(idSchema).optional(),
    approval: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .strict();
export const publicationPreviewSchema = z.object({
  visibility: z.literal("private"),
  publicContext: z.boolean(),
  choices: z.array(
    z.object({ id: idSchema, title: z.string(), selected: z.boolean() }),
  ),
  warnings: z.array(z.enum(["personal", "references", "secret", "attachment"])),
  fingerprint: z.string().nullable(),
  documents: z.array(
    z.object({
      title: z.string(),
      type: artifactTypeSchema,
      status: artifactStatusSchema,
      text: z.string(),
      attachments: z.array(
        z.object({
          label: z.string(),
          text: z.string(),
          png: z.string().optional(),
        }),
      ),
      relationships: z.array(
        z.object({ type: artifactRelationshipTypeSchema, title: z.string() }),
      ),
      contributors: z.array(
        z.object({ name: z.string(), avatarUrl: z.string().nullable() }),
      ),
    }),
  ),
});
export type PublicationPreview = z.infer<typeof publicationPreviewSchema>;
export const publishStorySchema = publicationPreviewInputSchema
  .omit({ project: true })
  .required()
  .extend({
    selection: z.array(idSchema).length(1),
    confirm: z.literal(true),
  });
export const publishProjectSchema = publicationPreviewInputSchema
  .required()
  .extend({
    confirm: z.literal(true),
  });
export const publicProjectSchema = z.object({
  revision: idSchema,
  url: z.string(),
});
export const workspaceLookupSchema = z.strictObject({
  address: z.string().trim().min(1).max(2048),
});
export const remoteWorkspaceSchema = z.strictObject({
  actor: z.string().max(2048),
  inbox: z.string().max(2048),
  handle: z.string().max(300),
  name: z.string().min(1).max(200),
});

export const changeFollowingSchema = z.strictObject({
  action: z.enum(["follow", "unfollow", "retry"]),
  previous: idSchema.nullable(),
  workspace: remoteWorkspaceSchema,
});
const remoteStorySchema = z.object({
  objectUri: z.string(),
  title: z.string(),
  summary: z.string(),
  permalink: z.string(),
});
export type RemoteStory = z.infer<typeof remoteStorySchema>;
export const withdrawReplySchema = z.strictObject({
  id: idSchema,
  source: z.enum(["local", "home"]),
  retry: z.literal(true).optional(),
});
const withdrawals = z
  .array(
    z.object({
      id: idSchema,
      status: z.enum(["local", "pending", "failed", "sent"]),
    }),
  )
  .optional();
export const sendRemoteReplySchema = z.strictObject({
  id: idSchema,
  followId: idSchema,
  parent: z.string().url().max(2048),
  identity: z.string().max(300),
  audience: z.literal("public"),
  text: z
    .string()
    .trim()
    .min(1)
    .max(4000)
    .refine((text) => !text.includes("\0")),
  retry: z.boolean().optional(),
});
export const remoteReplySchema = z.object({
  id: idSchema,
  objectUri: z.string(),
  parent: z.string().nullable(),
  author: z.string(),
  text: z.string(),
  mentioned: z.boolean(),
  delivery: z.enum(["queued", "sent", "failed"]).nullable(),
});
export const followingSchema = z.array(
  z.object({
    id: idSchema,
    workspace: remoteWorkspaceSchema,
    stories: z.array(
      remoteStorySchema.extend({
        replies: z.array(remoteReplySchema),
        withdrawals,
      }),
    ),
    status: z.enum(["pending", "accepted", "rejected", "unfollowed"]),
    delivery: z.enum(["queued", "sent", "failed"]),
  }),
);
const federationBlock = z.object({
  kind: z.enum(["actor", "domain"]),
  target: z.string().trim().min(1).max(2048),
});
export const federationPauseSchema = z.object({
  paused: z.boolean(),
  installationPaused: z.boolean(),
  version: z.string(),
  changedBy: z.string().nullable(),
});
export const changeFederationPauseSchema = z.strictObject({
  paused: z.boolean(),
  previous: z.string().max(73),
});

export const changeFederationBlockSchema = z.strictObject({
  ...federationBlock.shape,
  blocked: z.boolean(),
  previous: z.number().int().nonnegative(),
  reason: z.string().trim().min(1).max(500),
});
export const federationBlocksSchema = z.object({
  version: z.number().int().nonnegative(),
  active: z.array(
    federationBlock.extend({
      scope: z.enum(["workspace", "installation"]),
    }),
  ),
  history: z.array(
    federationBlock.extend({
      actorId: idSchema.nullable(),
      name: z.string().nullable(),
      reason: z.string(),
      blocked: z.boolean(),
      at: z.string(),
    }),
  ),
});

export const approveStoryShareSchema = z.strictObject({
  approval: z.string().length(64),
});
export const storyShareSchema = z.object({
  postId: idSchema.nullable(),
  actor: z.string(),
  handle: z.string(),
  title: z.string(),
  summary: z.string(),
  permalink: z.string(),
  audience: z.literal("Public"),
  approval: z.string().nullable(),
  update: approveStoryShareSchema
    .extend({
      title: z.string(),
      summary: z.string(),
      permalink: z.string(),
    })
    .optional(),
  delivery: z
    .object({
      pending: z.number(),
      retrying: z.number(),
      sent: z.number(),
      cancelled: z.number(),
    })
    .nullable(),
});
export const changeStoryRemovalSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("remove"), postId: idSchema }),
  z.strictObject({
    action: z.literal("retry"),
    postId: idSchema,
    followId: idSchema,
  }),
]);
export const storyRemovalsSchema = z.array(
  z.object({
    postId: idSchema,
    title: z.string(),
    retiredAt: z.string(),
    recipients: z.array(
      z.object({
        followId: idSchema,
        actor: z.string(),
        status: z.enum(["pending", "failed", "accepted"]),
      }),
    ),
  }),
);
export const federationStatusSchema = z.object({
  followers: z.array(
    z.object({
      actor: z.string(),
      acceptance: z.enum(["pending", "sent", "retrying", "cancelled"]),
    }),
  ),
  operatorEnabled: z.boolean(),
  originReady: z.boolean(),
  proxyReady: z.boolean(),
  publicWorkspace: z.boolean(),
  domain: z.string().nullable(),
  handle: z.string().nullable(),
  enabled: z.boolean(),
  version: idSchema.nullable(),
});
export const changeFederationSchema = z.strictObject({
  handle: handleSchema,
  enabled: z.boolean(),
  previous: idSchema.nullable(),
});
export const personalIdentitySchema = federationStatusSchema
  .omit({ publicWorkspace: true, followers: true })
  .extend({
    workspaces: z.array(
      z.object({
        id: idSchema,
        name: z.string(),
        allowed: z.boolean(),
        available: z.boolean(),
      }),
    ),
  });
export const changePersonalIdentitySchema = changeFederationSchema.extend({
  workspaceId: idSchema.optional(),
});

export const suggestionPolicySchema = z.object({
  mode: z.enum(["disabled", "first-post", "review-all", "immediate"]),
});
export const changeSuggestionPolicySchema = suggestionPolicySchema
  .extend({
    previous: suggestionPolicySchema.shape.mode,
  })
  .strict();
export type SuggestionPolicy = z.infer<typeof suggestionPolicySchema>;
const suggestionVersion = z.number().int().nonnegative();
const plainSuggestionText = (maxLength: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(maxLength)
    .refine(
      (value) =>
        !/[<`]|~~~|^\s*(?:#!|---\s*$)|(?:javascript|vbscript|data)\s*:/im.test(
          value,
        ) &&
        !/\p{Cc}/u.test(
          value.replaceAll("\n", "").replaceAll("\r", "").replaceAll("\t", ""),
        ),
      "Suggest plain text without markup or executable content.",
    );
const suggestionText = plainSuggestionText(20000);
export const editSuggestionSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("save"),
    version: suggestionVersion,
    text: suggestionText,
  }),
  z.strictObject({
    action: z.literal("submit"),
    version: suggestionVersion,
    text: suggestionText,
    mode: suggestionPolicySchema.shape.mode,
  }),
  z.strictObject({ action: z.literal("withdraw"), version: suggestionVersion }),
]);
const proposalSchema = z.object({
  publication: z.enum(["pending", "published"]).nullable(),
  status: z.enum([
    "draft",
    "submitted",
    "withdrawn",
    "changes_requested",
    "declined",
    "accepted",
  ]),
  feedback: z.string().nullable(),
  version: suggestionVersion,
  text: z.string(),
  posted: z.boolean(),
});
export const documentSuggestionSchema = suggestionPolicySchema.extend({
  revision: idSchema,
  url: z.string(),
  title: z.string(),
  original: z.string(),
  proposal: proposalSchema.nullable(),
  lastSubmission: proposalSchema.nullable(),
});
export type DocumentSuggestion = z.infer<typeof documentSuggestionSchema>;

export const commentPolicySchema = z.enum([
  "disabled",
  "first-post",
  "review-all",
  "immediate",
]);
const publicAnswerSchema = z.strictObject({
  identity: z.string(),
  audience: z.literal("Public"),
  post: z.string().url(),
});
export const postCommentSchema = z.strictObject({
  publish: publicAnswerSchema.extend({ id: idSchema }).optional(),
  replyTo: idSchema.optional(),
  text: z.string().trim().min(1).max(4000),
});
export const commentDecisionSchema = z.union([
  z.strictObject({
    action: z.enum(["policy", "remote-policy"]),
    policy: commentPolicySchema,
  }),
  z.strictObject({ action: z.enum(["approve", "hide"]), commentId: idSchema }),
  z.strictObject({ action: z.enum(["block", "unblock"]), authorId: idSchema }),
  z.strictObject({ action: z.enum(["lock", "unlock"]) }),
]);
export const moderateDiscussionSchema = z.strictObject({
  version: idSchema.nullable(),
  reason: z.string().trim().min(1).max(1000),
  change: commentDecisionSchema,
});
export type CommentDecision = z.infer<typeof commentDecisionSchema>;
export const storyCommentSchema = z.object({
  id: idSchema,
  remoteRevision: idSchema.optional(),
  replyTo: idSchema.optional(),
  author: sharedDisplayNameSchema,
  text: z.string(),
  createdAt: z.string(),
});
export const commentStatusSchema = z.enum(["pending", "approved", "hidden"]);
export type CommentStatus = z.infer<typeof commentStatusSchema>;
export const discussionSchema = z.object({
  withdrawals,
  publicSend: publicAnswerSchema
    .extend({ parents: idSchema.array() })
    .optional(),
  outgoing: z
    .array(
      z.object({
        id: idSchema,
        text: z.string(),
        status: z.enum([
          "review",
          "pending",
          "retrying",
          "sent",
          "published",
          "cancelled",
        ]),
      }),
    )
    .optional(),
  title: z.string(),
  policy: commentPolicySchema,
  locked: z.boolean(),
  blocked: z.boolean(),
  comments: storyCommentSchema.array(),
  moderation: z
    .object({
      version: idSchema.nullable(),
      remotePolicy: commentPolicySchema.optional(),
      blockedAuthors: z.array(z.object({ id: idSchema, name: z.string() })),
      queue: z.array(
        storyCommentSchema.extend({
          authorId: idSchema.nullable(),
          status: commentStatusSchema,
        }),
      ),
      history: z.array(
        z.object({
          actor: z.string(),
          actorId: idSchema,
          storyId: idSchema,
          createdAt: z.string(),
          reason: z.string(),
          change: commentDecisionSchema,
        }),
      ),
    })
    .nullable(),
});
export const publicStorySchema = z.object({
  id: idSchema,
  revision: idSchema,
  title: z.string(),
  url: z.string(),
});
export const publicStoryNotificationJobSchema = z
  .object({
    workspaceId: idSchema,
    storyId: idSchema,
    revision: idSchema,
    followId: idSchema,
  })
  .strict();
export const publicStoryQuerySchema = z
  .object({
    revision: z.string().optional(),
    compare: z.string().optional(),
  })
  .strict();

export const artifactValidationErrorSchema = z
  .object({
    code: z.string(),
    field: z.string().optional(),
    message: z.string(),
  })
  .strict();
export const artifactLinkSchema = z
  .object({
    kind: z.enum(["markdown", "markdown-image", "wikilink", "embed"]),
    label: z.string(),
    target: z.string(),
    targetPath: z.string().nullable(),
    start: z.number().int().nonnegative(),
    end: z.number().int().positive(),
  })
  .strict();
export const artifactRelationshipSchema = z
  .object({
    type: artifactRelationshipTypeSchema,
    target: z.string(),
    targetPath: z.string().nullable(),
  })
  .strict();
export const contextArtifactSchema = z
  .object({
    path: z.string(),
    id: z.string().nullable(),
    type: artifactTypeSchema.nullable(),
    title: z.string().nullable(),
    status: artifactStatusSchema.nullable(),
    owners: z.array(z.string()),
    capabilities: z.array(capabilitySchema),
    properties: z.record(z.string(), z.unknown()),
    markdown: z.string(),
    links: z.array(artifactLinkSchema),
    relationships: z.array(artifactRelationshipSchema),
    errors: z.array(artifactValidationErrorSchema),
    authoritative: z.boolean(),
  })
  .strict();
export const artifactIndexStatusSchema = z.enum(["current", "stale", "failed"]);
export const indexedArtifactLinkSchema = artifactLinkSchema
  .extend({ resolvedTargetArtifactId: idSchema.nullable() })
  .strict();
export const indexedArtifactReferenceSchema = artifactRelationshipSchema
  .extend({ resolvedTargetArtifactId: idSchema.nullable() })
  .strict();
export const indexedContextArtifactSchema = contextArtifactSchema
  .extend({
    artifactId: idSchema,
    links: z.array(indexedArtifactLinkSchema),
    relationships: z.array(indexedArtifactReferenceSchema),
  })
  .strict();
export const artifactSearchFiltersSchema = z
  .object({
    feature: z
      .string()
      .max(200)
      .regex(/^(?:@unlinked|[a-z0-9]+(?:-[a-z0-9]+)*)$/)
      .optional(),
    q: z.string().max(200),
    types: z.array(artifactTypeSchema).max(20),
    statuses: z.array(artifactStatusSchema).max(20),
    owners: z.array(z.string()).max(20),
    capabilities: z.array(capabilitySchema).max(20),
  })
  .strict();
const artifactIndexMetadataSchema = z
  .object({
    revision: runnerCheckoutSchema.shape.revision,
    indexedRevision: runnerCheckoutSchema.shape.revision,
    sourceRevision: runnerCheckoutSchema.shape.revision.nullable(),
    sourceStatus: repositoryStatusSchema,
    sourceErrorCode: z.string().nullable(),
    indexStatus: artifactIndexStatusSchema,
  })
  .strict();
export const storyViewSchema = z.object({ view: z.enum(["list", "board"]) });
export const storyPrioritySchema = z.object({
  position: z.number().int().positive(),
  version: idSchema,
  failedPlacement: idSchema.optional(),
  reviewedPlacement: z
    .object({
      version: idSchema,
      revision: runnerCheckoutSchema.shape.revision,
      applied: z.boolean(),
      until: z.string().datetime(),
    })
    .optional(),
});

export const storyDeliverySchema = z.object({
  status: z.enum(["not-started", "in-progress", "in-review", "done"]),
  assignees: z.array(z.string()).default([]),
});
export const reorderStorySchema = z.strictObject({
  id: z.string().min(1).max(500),
  status: storyDeliverySchema.shape.status,
  version: idSchema,
  side: z.enum(["before", "after", "undo"]),
  anchor: z.string().min(1).max(500).optional(),
});
export const artifactCollectionSchema = z
  .object({
    ...artifactIndexMetadataSchema.shape,
    filters: artifactSearchFiltersSchema,
    artifacts: z.array(
      indexedContextArtifactSchema.extend({
        priority: storyPrioritySchema.optional(),
        scopeChanged: z.boolean().optional(),
        delivery: storyDeliverySchema
          .extend({
            uncertain: z.boolean().optional(),
            pending: z.boolean().optional(),
            cleanup: z.boolean().optional(),
          })
          .optional(),
        activeThread: z.number().int().positive().optional(),
        mergedThread: z.number().int().positive().optional(),
        mergedPr: z.number().int().positive().optional(),
        implementationUnavailable: z.boolean().optional(),
        openPr: z
          .object({
            number: z.number().int().positive(),
            url: z.string(),
            provider: gitForgeProviderSchema.nullable(),
            connectionId: idSchema.optional(),
            sourceGeneration: z.number().int().positive().optional(),
          })
          .optional(),
        storyDates: storyDatesSchema.optional(),
      }),
    ),
  })
  .strict();
export const artifactBacklinkSchema = artifactLinkSchema
  .extend({
    sourceArtifactId: idSchema,
    sourcePath: z.string(),
  })
  .strict();
export const indexedArtifactRelationshipSchema = artifactRelationshipSchema
  .extend({
    sourceArtifactId: idSchema,
    sourcePath: z.string(),
    resolvedTargetArtifactId: idSchema.nullable(),
  })
  .strict();
export const manualDeliveryActionSchema = z.enum([
  "assign",
  "start",
  "reopen",
  ...storyDeliverySchema.shape.status.options,
]);
const deliveryActionSchema = z.enum([
  "undo",
  ...manualDeliveryActionSchema.options,
]);
export const deliveryEventSchema = z.object({
  scopeChanged: z.boolean().optional(),
  mergeOutcome: z
    .enum(["open-work", "unverified", "requires-review", "write-failed"])
    .optional(),
  cause: z.enum([
    "git",
    "coding",
    "departure",
    "linked-review",
    ...deliveryActionSchema.options,
  ]),
  actor: z.string().nullable(),
  at: z.string().datetime(),
  from: storyDeliverySchema.shape.status,
  to: storyDeliverySchema.shape.status,
  added: z.array(z.string()),
  removed: z.array(z.string()),
});
const boardPlacementSchema = z.strictObject({
  version: idSchema,
  side: z.enum(["before", "after"]).optional(),
  anchor: reorderStorySchema.shape.anchor,
  anchorVersion: idSchema.optional(),
});
export const acceptedPlacementSchema = boardPlacementSchema.extend({
  acceptedVersion: idSchema,
  restore: boardPlacementSchema.omit({ version: true }).extend({
    anchorStatus: storyDeliverySchema.shape.status.optional(),
  }),
});
export const deliveryProposalSchema = z.object({
  scopeRevision: runnerCheckoutSchema.shape.revision.optional(),
  placement: acceptedPlacementSchema.optional(),
  storyId: z.string(),
  actorId: idSchema.optional(),
  threadId: z.string().optional(),
  proposal: storyDeliverySchema,
  event: deliveryEventSchema.omit({ at: true, mergeOutcome: true }),
});
export const artifactDetailSchema = artifactIndexMetadataSchema
  .extend({
    deliveryReview: storyDeliverySchema
      .extend({
        state: z.enum([
          "pending",
          "closed",
          "conflict",
          "unavailable",
          "merged",
          "rejected",
          "changes-requested",
        ]),
        url: z.string().url().nullable(),
      })
      .optional(),
    deliveryHistory: z.array(deliveryEventSchema).optional(),
    reviewedUndoUntil: z.string().datetime().optional(),
    reviewedPlacement: storyPrioritySchema.shape.reviewedPlacement,
    reviewedUndoRevision: runnerCheckoutSchema.shape.revision.optional(),
    reviewedUndoPlacementVersion: idSchema.optional(),
    priorityVersion: idSchema.optional(),
    deliveryCleanup: z.array(z.string()).optional(),
    assignedBy: z.string().optional(),
    delivery: storyDeliverySchema
      .extend({
        uncertain: z.boolean().optional(),
        canRetry: z.boolean().optional(),
        needsRedelivery: z.boolean().optional(),
        scopeChanged: z.boolean().optional(),
      })
      .optional(),
    connectionId: idSchema,
    historical: z.boolean().optional(),
    artifact: indexedContextArtifactSchema,
    backlinks: z.array(artifactBacklinkSchema),
    incomingRelationships: z.array(indexedArtifactRelationshipSchema),
    outgoingRelationships: z.array(indexedArtifactRelationshipSchema),
  })
  .strict();
export const artifactNeighborhoodNodeSchema = z
  .object({
    artifact: indexedContextArtifactSchema,
    distance: z.number().int().min(0).max(3),
  })
  .strict();
export const artifactNeighborhoodEdgeSchema = indexedArtifactRelationshipSchema
  .extend({ key: z.string() })
  .strict();
export const artifactNeighborhoodSchema = artifactIndexMetadataSchema
  .extend({
    rootArtifactId: idSchema,
    depth: z.number().int().min(1).max(3),
    relationshipTypes: z.array(artifactRelationshipTypeSchema).max(20),
    nodes: z.array(artifactNeighborhoodNodeSchema).max(500),
    edges: z.array(artifactNeighborhoodEdgeSchema).max(1_000),
  })
  .strict();

export const draftStatusSchema = z.enum([
  "draft",
  "publishing",
  "reviewing",
  "published",
  "stale",
  "conflicted",
  "abandoned",
]);
export const documentDirectories = {
  initiative: { folder: "context/product/initiatives", capability: "product" },
  feature: { folder: "context/product/features", capability: "product" },
  story: { folder: "context/product/stories", capability: "product" },
  requirement: {
    folder: "context/product/requirements",
    capability: "product",
  },
  decision: { folder: "context/product/decisions", capability: "product" },
  persona: { folder: "context/product/personas", capability: "product" },
  journey: { folder: "context/product/journeys", capability: "product" },
  flow: { folder: "context/design/flows", capability: "design" },
  screen: { folder: "context/design/screens", capability: "design" },
  component: { folder: "context/design/components", capability: "design" },
  research: { folder: "context/design/research", capability: "design" },
  plan: { folder: "context/delivery/plans", capability: "delivery" },
  "impact-review": {
    folder: "context/delivery/impact-reviews",
    capability: "delivery",
  },
  "acceptance-evidence": {
    folder: "context/delivery/acceptance-evidence",
    capability: "delivery",
  },
} as const satisfies Record<
  ArtifactType,
  { folder: string; capability: Exclude<Capability, "core"> }
>;

export function defaultMarkdownForType(type: ArtifactType): string {
  switch (type) {
    case "feature":
      return "## Overview\n\nDescribe the user problem and goal this feature addresses.\n\n## Scope\n\n- In scope:\n- Out of scope:\n\n## Success criteria\n\n- ";
    case "requirement":
      return "## Rule\n\nState the invariant or constraint clearly and unambiguously.\n\n## Rationale\n\nWhy this rule exists.\n\n## Verification\n\nHow compliance is verified.\n";
    case "decision":
      return "## Context\n\nWhat problem or force prompted this decision?\n\n## Decision\n\nWhat we decided to do.\n\n## Consequences\n\n- Positive:\n- Trade-offs:\n";
    case "plan":
      return "## Goal\n\nWhat this plan delivers.\n\n## Milestones\n\n1. \n2. \n\n## Risks & rollback\n\n- ";
    default:
      return `## Overview\n\nDescribe this ${type.replaceAll("-", " ")}.\n\n## Details\n\n- \n`;
  }
}

const draftFolders = Object.values(documentDirectories)
  .map(({ folder }) => folder)
  .join("|");
export const contextDraftPathSchema = z
  .string()
  .regex(new RegExp(`^(?:${draftFolders})/[a-z0-9]+(?:-[a-z0-9]+)*\\.md$`));
export const draftArtifactInputSchema = z
  .object({
    targetRepositoryId: idSchema.nullable().optional(),
    id: z.string(),
    type: artifactTypeSchema,
    title: z.string(),
    status: artifactStatusSchema,
    owners: z.array(z.string()),
    capabilities: z.array(capabilitySchema),
    relationships: z.array(
      artifactRelationshipSchema.pick({ type: true, target: true }),
    ),
    markdown: z.string().max(512 * 1024),
  })
  .strict();
export const bulkStoryEditSchema = z
  .object({
    baseRevision: runnerCheckoutSchema.shape.revision,
    publicationMode: contextPublicationModeSchema,
    paths: z.array(contextDraftPathSchema).min(1).max(10_000),
    changes: z
      .object({
        status: artifactStatusSchema.optional(),
        owners: draftArtifactInputSchema.shape.owners.min(1).optional(),
        feature: z.string().min(1).nullable().optional(),
      })
      .strict(),
  })
  .strict();
export type BulkStoryEdit = z.infer<typeof bulkStoryEditSchema>;
export const changeStoryDeliverySchema = z
  .object({
    placement: boardPlacementSchema.optional(),
    baseRevision: runnerCheckoutSchema.shape.revision,
    path: contextDraftPathSchema,
    action: z.enum([...deliveryActionSchema.options, "reconcile"]),
    assignIfUnassigned: z.boolean().optional(),
    assignees: z.array(z.string().min(1)).optional(),
    confirmOpenWork: z.boolean().optional(),
  })
  .strict();
export const bulkStoryResultSchema = z.object({
  revision: runnerCheckoutSchema.shape.revision,
  reviewUrl: z.string().url().nullable(),
});
const reviewUpdateSchema = z.object({
  draftId: idSchema,
  head: runnerCheckoutSchema.shape.revision,
});
const findingSelectionSchema = z
  .object({
    sessionId: idSchema,
    findingIds: z.array(idSchema).min(1).max(100),
  })
  .strict();
export const storyNotesSchema = z
  .object({
    requestId: idSchema,
    baseRevision: runnerCheckoutSchema.shape.revision,
    title: z.string().max(1000),
    description: z.string().max(32000),
    acceptanceCriteria: z.string().max(32000),
    feature: z.string().optional(),
    references: z.array(contextDraftPathSchema).max(8).optional(),
  })
  .strict();
export const storySuggestionSchema = z
  .object({
    title: z.string().trim().min(1).max(250),
    description: z.string().trim().min(1).max(16000),
    acceptanceCriteria: z.string().trim().min(1).max(16000),
    questions: z.array(z.string().trim().min(1).max(500)).max(10),
    citations: z.array(z.string()).max(16),
  })
  .strict();
const storySourcesSchema = z.object({
  runId: idSchema,
  revision: runnerCheckoutSchema.shape.revision,
  sources: z.array(z.string().max(1024)).max(16),
});
export const storyAssistanceSchema = storySourcesSchema.extend({
  signature: z.string().regex(/^[a-f0-9]{64}$/),
});
export type StoryAssistance = z.infer<typeof storyAssistanceSchema>;
const relatedWorkSchema = z.object({
  version: z.string(),
  gaps: z
    .array(z.object({ path: z.string(), title: z.string(), quote: z.string() }))
    .optional(),
  matches: z.array(
    z.object({
      kind: z.enum(["published", "draft", "review"]),
      title: z.string(),
      path: z.string(),
      number: z.number().int().nullable(),
    }),
  ),
});
export type RelatedWork = z.infer<typeof relatedWorkSchema>;
export const linkedProposalSchema = z.strictObject({
  type: z.enum(["feature", "story", "requirement"]),
  title: storySuggestionSchema.shape.title,
  description: storySuggestionSchema.shape.description,
  criteria: storySuggestionSchema.shape.acceptanceCriteria.optional(),
  feature: z.number().int().min(0).max(7).optional(),
});
export const draftStoryResponseSchema = storySuggestionSchema.extend({
  breakdown: z
    .array(
      linkedProposalSchema.extend({
        requestId: idSchema,
        signature: storyAssistanceSchema.shape.signature,
      }),
    )
    .max(8)
    .optional(),
  assistance: storyAssistanceSchema,
  related: relatedWorkSchema,
});
export const documentNotesSchema = storyNotesSchema
  .pick({ requestId: true, baseRevision: true, title: true, references: true })
  .extend({
    type: artifactTypeSchema.exclude(["story"]),
    markdown: z.string().max(64000),
  });
export const draftDocumentResponseSchema = draftStoryResponseSchema
  .omit({ description: true, acceptanceCriteria: true })
  .extend({ markdown: z.string().max(64000) });
const editableTextSchema = storyNotesSchema
  .pick({ title: true, description: true, acceptanceCriteria: true })
  .extend({ markdown: documentNotesSchema.shape.markdown })
  .partial();
export const suggestChangesSchema = storyNotesSchema
  .pick({ requestId: true, baseRevision: true, references: true })
  .extend({
    type: artifactTypeSchema,
    fields: editableTextSchema,
    refinement: z
      .strictObject({
        instruction: z.string().trim().min(1).max(2000),
        questions: storySuggestionSchema.shape.questions,
        current: editableTextSchema,
      })
      .optional(),
  });
export const proposedChangesSchema = storySuggestionSchema
  .pick({ citations: true })
  .extend({
    questions: storySuggestionSchema.shape.questions.optional(),
    edits: z
      .array(
        z.strictObject({
          field: editableTextSchema.keyof(),
          before: z.string().min(1).max(4000),
          after: z.string().max(4000),
        }),
      )
      .max(30),
    assistance: storyAssistanceSchema,
  });
export const authoringContextInputSchema = documentNotesSchema
  .pick({ baseRevision: true })
  .extend({
    type: artifactTypeSchema,
    outcome: draftArtifactInputSchema
      .pick({ title: true, markdown: true })
      .optional(),
  });
export const authoringContextSchema = z.object({
  references: z.array(z.object({ path: z.string(), title: z.string() })),
  related: relatedWorkSchema,
});
export const createContextDraftSchema = z
  .object({
    gap: z
      .strictObject({ id: idSchema, version: z.string().length(64) })
      .optional(),
    assistance: storyAssistanceSchema.optional(),
    confirmedRelated: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    findingSelection: findingSelectionSchema.optional(),
    requestId: idSchema.optional(),
    path: contextDraftPathSchema,
    baseRevision: runnerCheckoutSchema.shape.revision.optional(),
    sourceDraftId: idSchema.optional(),
    reviewUpdate: reviewUpdateSchema.optional(),
    mergeReceiptId: z.number().int().positive().optional(),
    restoreDeleted: z.boolean().optional(),
    existing: z.literal(true).optional(),
    artifact: draftArtifactInputSchema.optional(),
  })
  .strict();
export const impactReportDraftSchema = draftArtifactInputSchema
  .pick({ title: true, owners: true, capabilities: true, markdown: true })
  .extend({ target: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) });
export const updateContextDraftSchema = draftArtifactInputSchema.extend({
  rebase: z
    .object({
      baseRevision: runnerCheckoutSchema.shape.revision,
      existing: z.boolean(),
    })
    .optional(),
  assistance: storyAssistanceSchema.optional(),
  mergeReceiptId: z.number().int().positive().optional(),
  findingSelection: findingSelectionSchema.optional(),
  expectedUpdatedAt: z.string().datetime(),
});
export const contextChangeSchema = z
  .object({
    requestId: idSchema,
    path: contextDraftPathSchema,
    existing: z.boolean(),
    mergeReceiptId: z.number().int().positive().optional(),
    baseRevision: runnerCheckoutSchema.shape.revision,
    artifact: draftArtifactInputSchema,
    savedDraft: z
      .object({ id: idSchema, updatedAt: z.string().datetime() })
      .optional(),
    reviewUpdate: reviewUpdateSchema.optional(),
  })
  .strict();
const suggestionPin = z.object({
  id: idSchema,
  baseRevision: runnerCheckoutSchema.shape.revision,
  latest: idSchema,
  source: z
    .object({
      connectionId: idSchema,
      generation: z.number().int().positive(),
    })
    .strict(),
});
export const decideSuggestionSchema = z.discriminatedUnion("decision", [
  suggestionPin
    .extend({
      decision: z.literal("accepted"),
      markdown: draftArtifactInputSchema.shape.markdown,
    })
    .strict(),
  suggestionPin
    .extend({
      decision: z.literal("changes_requested"),
      feedback: plainSuggestionText(1000),
    })
    .strict(),
  suggestionPin.extend({ decision: z.literal("declined") }).strict(),
]);
export const reviewSuggestionSchema = proposalSchema.extend({
  pin: suggestionPin,
  title: z.string(),
  original: z.string(),
  latest: z.string(),
  contributor: sharedDisplayNameSchema,
  reviewer: sharedDisplayNameSchema.nullable(),
  publisher: sharedDisplayNameSchema.nullable(),
  publication: draftStatusSchema.nullable(),
  change: contextChangeSchema.nullable(),
  stale: z.boolean(),
  publicationMode: contextPublicationModeSchema,
  disabled: z.boolean(),
  current: z.string().nullable(),
});
export type ReviewSuggestion = z.infer<typeof reviewSuggestionSchema>;
const deliveryDecisionSchema = z.enum(["keep-done", "reopen"]).optional();
export type DeliveryDecision = z.infer<typeof deliveryDecisionSchema>;
export const submitContextChangeSchema = contextChangeSchema.extend({
  deliveryDecision: deliveryDecisionSchema,
  suggestionId: idSchema.optional(),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  publicationMode: contextPublicationModeSchema,
});
export const startImplementationPlanSchema = z
  .object({
    requirementPath: contextDraftPathSchema,
    designPath: contextDraftPathSchema.optional(),
    baseRevision: runnerCheckoutSchema.shape.revision,
  })
  .strict();
export const createStoryDraftSchema = z
  .object({
    requestId: idSchema,
    artifact: draftArtifactInputSchema.omit({
      id: true,
      type: true,
      capabilities: true,
    }),
  })
  .strict();
export const contextDraftConflictSchema = z
  .object({
    field: z.enum([
      "artifact",
      "targetRepositoryId",
      "id",
      "type",
      "title",
      "status",
      "owners",
      "capabilities",
      "relationships",
      "markdown",
    ]),
    base: z.unknown(),
    draft: z.unknown(),
    current: z.unknown(),
  })
  .strict();
export const contextReviewStateSchema = z.enum([
  "open",
  "approved",
  "merged",
  "closed",
  "stale",
  "unavailable",
]);
const contextReviewRevisionSchema = z.string().regex(/^[0-9a-f]{40,64}$/);
export const contextReviewSchema = z
  .object({
    updates: z
      .array(
        z.object({
          previous: contextReviewRevisionSchema,
          revision: contextReviewRevisionSchema,
          author: sharedDisplayNameSchema.nullable(),
          at: z.string().datetime(),
        }),
      )
      .optional(),
    id: idSchema,
    state: contextReviewStateSchema,
    generation: z.number().int().positive(),
    target: z
      .object({
        branch: z.string().min(1).max(255),
        revision: contextReviewRevisionSchema,
      })
      .strict(),
    head: z
      .object({
        branch: z.string().min(1).max(255),
        revision: contextReviewRevisionSchema.nullable(),
      })
      .strict(),
    pullRequest: z
      .object({
        id: z.number().int().positive().safe(),
        number: z.number().int().positive().safe(),
        url: z.string().url(),
      })
      .strict()
      .nullable(),
    approval: z
      .object({
        approvedAt: z.string().datetime(),
        approvedBy: z.string().min(1).max(255),
      })
      .strict()
      .nullable(),
    merge: z
      .object({
        revision: contextReviewRevisionSchema,
        mergedAt: z.string().datetime(),
      })
      .strict()
      .nullable(),
    closedAt: z.string().datetime().nullable(),
    error: z
      .object({
        code: z.string().min(1),
        message: z.string().min(1),
        details: z.record(z.string(), z.unknown()).nullable(),
      })
      .strict()
      .nullable(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .strict();
export const publicationFailureCodeSchema = z.enum([
  "invalid_snapshot",
  "stale_base",
  "publication_conflict",
  "repository_unavailable",
]);
export const contextDraftSchema = z
  .object({
    assistance: storySourcesSchema
      .extend({ requester: sharedDisplayNameSchema })
      .optional(),
    findingSources: z
      .array(
        findingSelectionSchema.extend({
          revision: runnerCheckoutSchema.shape.revision,
        }),
      )
      .optional(),
    mergeReceipt: draftMergeReceiptSchema.optional(),
    savedBy: sharedDisplayNameSchema.nullable().optional(),
    existing: z.boolean().optional(),
    updatedReviewNumber: z.number().int().positive().optional(),
    reviewUpdate: reviewUpdateSchema.optional(),
    submitted: z.boolean().optional(),
    id: idSchema,
    number: z.number().int().positive(),
    workspaceId: idSchema,
    path: contextDraftPathSchema,
    baseRevision: runnerCheckoutSchema.shape.revision,
    status: draftStatusSchema,
    artifact: draftArtifactInputSchema,
    markdown: z.string(),
    conflictRevision: runnerCheckoutSchema.shape.revision.nullable(),
    conflicts: z.array(contextDraftConflictSchema),
    publicationOperationId: idSchema.nullable(),
    publicationError: z
      .enum([
        "branch_unavailable",
        "checking_branch",
        "publication_rejected",
        "repository_change_pending",
        ...publicationFailureCodeSchema.options,
      ])
      .optional(),
    branch: z.string().nullable(),
    publishedRevision: runnerCheckoutSchema.shape.revision.nullable(),
    publishedMarkdown: z.string().nullable(),
    review: contextReviewSchema.nullable(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .strict();
export const contextDraftPreviewSchema = z
  .object({
    reopenDiff: z.string().optional(),
    previousArtifact: draftArtifactInputSchema.nullable().optional(),
    contentHash: z.string().regex(/^[0-9a-f]{64}$/),
    markdown: z.string(),
    diff: z.string(),
    errors: z.array(artifactValidationErrorSchema),
  })
  .strict();
export const contextDraftCollectionSchema = z
  .object({ drafts: z.array(contextDraftSchema) })
  .strict();
export const storyDraftCollectionSchema = contextDraftCollectionSchema;
export const publishContextDraftSchema = z
  .object({
    contentHash: z.string().regex(/^[0-9a-f]{64}$/),
    deliveryDecision: deliveryDecisionSchema,
  })
  .strict();
export const resolveContextDraftSchema = z
  .object({
    targetRevision: runnerCheckoutSchema.shape.revision,
    artifact: draftArtifactInputSchema,
    restoreDeleted: z.boolean().optional(),
  })
  .strict();
export const retryDraftBranchCheckJobSchema = z
  .object({
    draftId: idSchema,
    publicationOperationId: idSchema,
    requestId: idSchema,
  })
  .strict();
export const contextBranchCheckJobSchema = z.object({}).strict();
export const contextDraftPublicationJobSchema = z
  .object({
    workspaceId: idSchema,
    draftId: idSchema,
    suggestionId: idSchema.optional(),
    reviewUpdate: contextChangeSchema.shape.reviewUpdate,
    publicationMode: contextPublicationModeSchema.optional(),
    operationId: idSchema,
    requestedByUserId: idSchema,
    action: z.enum(["product.use", "design.use", "delivery.use"]),
  })
  .strict();
export const contextReviewOpeningJobSchema = z
  .object({
    workspaceId: idSchema,
    draftId: idSchema,
    reviewId: idSchema,
    generation: z.number().int().positive(),
    operationId: idSchema,
    requestedByUserId: idSchema,
    action: z.enum(["product.use", "design.use", "delivery.use"]),
  })
  .strict();
export const contextReindexJobSchema = z
  .object({
    requestedByUserId: idSchema.optional(),
    action: z
      .enum([
        "repositories.manage",
        "engineering.use",
        "product.use",
        "design.use",
        "delivery.use",
        "workspace.setup",
      ])
      .optional(),
    workspaceId: idSchema,
    connectionId: idSchema,
    generation: z.number().int().positive(),
    revision: contextReviewRevisionSchema,
    operationId: idSchema,
  })
  .strict();
export const runnerDraftPreviewSchema = z
  .object({
    path: contextDraftPathSchema,
    baseContent: z
      .string()
      .max(512 * 1024)
      .nullable(),
    content: z.string().max(512 * 1024),
  })
  .strict();
export const runnerDraftPreviewResponseSchema = z
  .object({ diff: z.string() })
  .strict();
export const runnerDraftPublicationSchema = runnerCheckoutSchema
  .extend({
    advanceSource: z.boolean().optional(),
    reviewTargetRevision: runnerCheckoutSchema.shape.revision.optional(),
    ref: z.string().min(1),
    draftId: idSchema,
    operationId: idSchema,
    path: contextDraftPathSchema,
    content: z.string().max(512 * 1024),
    authoredAt: z.string().datetime(),
    authorName: z.string().min(1),
    authorEmail: z.string().email(),
  })
  .strict();
export const runnerDraftPublicationResponseSchema = z
  .object({
    branch: z.string(),
    revision: runnerCheckoutSchema.shape.revision,
    path: contextDraftPathSchema,
    content: z.string(),
  })
  .strict();

export const analysisSessionLifecycleSchema = z.enum([
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
  "waiting_for_approval",
]);
export const analysisSessionSourceKindSchema = z.enum(["context", "code"]);
export const analysisSessionUncertaintySchema = z.enum([
  "low",
  "medium",
  "high",
]);
export const analysisSessionRelationshipProvenanceSchema = z.enum([
  "human_confirmed",
  "agent_discovered",
]);
export const analysisExecutionProvenanceSchema = z
  .object({
    agent: z.string().trim().min(1).max(255),
    adapter: z.string().trim().min(1).max(255),
    model: z.string().trim().min(1).max(255),
    provider: z.string().trim().min(1).max(255),
  })
  .strict();
export const analysisSessionOriginSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("artifact"),
      artifactId: z.string().trim().min(1).max(255),
    })
    .strict(),
  z
    .object({
      kind: z.literal("task"),
      taskId: z.string().trim().min(1).max(255),
    })
    .strict(),
]);
const analysisSessionAvailableSourceSchema = z
  .object({
    kind: analysisSessionSourceKindSchema,
    availability: z.literal("available"),
    snapshotId: idSchema,
    connectionId: idSchema,
    sourceGeneration: z.number().int().positive(),
    revision: runnerCheckoutSchema.shape.revision,
  })
  .strict();
const analysisSessionUnavailableSourceSchema = z
  .object({
    kind: analysisSessionSourceKindSchema,
    availability: z.literal("unavailable"),
    connectionId: idSchema.nullable(),
    sourceGeneration: z.number().int().positive().nullable(),
    revision: runnerCheckoutSchema.shape.revision.nullable(),
    reason: z.string().trim().min(1).max(1_000),
  })
  .strict()
  .superRefine((source, context) => {
    const provenance = [
      source.connectionId,
      source.sourceGeneration,
      source.revision,
    ];
    if (
      provenance.some((value) => value === null) &&
      provenance.some((value) => value !== null)
    ) {
      context.addIssue({
        code: "custom",
        path: ["revision"],
        message: "Unavailable source provenance must be complete or absent",
      });
    }
  });
export const analysisSessionPinnedSourceSchema = z.discriminatedUnion(
  "availability",
  [
    analysisSessionAvailableSourceSchema,
    analysisSessionUnavailableSourceSchema,
  ],
);
export const analysisSessionEvidenceReferenceSchema = z
  .object({
    source: analysisSessionSourceKindSchema,
    revision: runnerCheckoutSchema.shape.revision,
    reference: z.string().trim().min(1).max(4_096),
  })
  .strict();
const unavailableAnalysisSessionSourceSchema = z
  .object({
    source: analysisSessionSourceKindSchema,
    reason: z.string().trim().min(1).max(1_000),
  })
  .strict();
export const analysisSessionEvidenceCoverageSchema = z
  .object({
    level: z.enum(["complete", "partial", "none"]),
    availableSources: z
      .array(analysisSessionSourceKindSchema)
      .max(analysisSessionSourceKindSchema.options.length),
    unavailableSources: z
      .array(unavailableAnalysisSessionSourceSchema)
      .max(analysisSessionSourceKindSchema.options.length),
    evidenceCount: z.number().int().nonnegative(),
  })
  .strict()
  .superRefine((coverage, context) => {
    const sources = [
      ...coverage.availableSources,
      ...coverage.unavailableSources.map(({ source }) => source),
    ];
    if (new Set(sources).size !== sources.length) {
      context.addIssue({
        code: "custom",
        path: ["availableSources"],
        message: "Coverage sources must be unique",
      });
    }
    if (sources.length !== analysisSessionSourceKindSchema.options.length) {
      context.addIssue({
        code: "custom",
        path: ["unavailableSources"],
        message: "Coverage must account for context and code sources",
      });
    }
    // Available sources do not imply every relevant item was examined.
    const validLevel =
      coverage.evidenceCount === 0
        ? coverage.level === "none"
        : coverage.availableSources.length > 0 &&
          (coverage.level === "partial" ||
            (coverage.level === "complete" &&
              coverage.availableSources.length ===
                analysisSessionSourceKindSchema.options.length));
    if (!validLevel) {
      context.addIssue({
        code: "custom",
        path: ["level"],
        message:
          "Coverage level must match evidence count and source availability",
      });
    }
  });
export const analysisSessionFindingRelationshipSchema = z
  .object({
    type: artifactRelationshipTypeSchema,
    source: z.string().trim().min(1).max(512),
    target: z.string().trim().min(1).max(512),
    provenance: analysisSessionRelationshipProvenanceSchema,
  })
  .strict();
export const analysisSessionFindingSchema = z
  .object({
    id: idSchema,
    title: z.string().trim().min(1).max(500),
    summary: z.string().trim().min(1).max(20_000),
    evidenceReferences: z
      .array(analysisSessionEvidenceReferenceSchema)
      .max(1_000),
    evidenceCoverage: analysisSessionEvidenceCoverageSchema,
    uncertainty: analysisSessionUncertaintySchema,
    relationships: z.array(analysisSessionFindingRelationshipSchema).max(1_000),
    executionProvenance: analysisExecutionProvenanceSchema,
  })
  .strict()
  .superRefine((finding, context) => {
    if (
      finding.evidenceCoverage.evidenceCount !==
      finding.evidenceReferences.length
    ) {
      context.addIssue({
        code: "custom",
        path: ["evidenceCoverage", "evidenceCount"],
        message: "Evidence count must match evidence references",
      });
    }
  });
export const createAnalysisSessionRequestSchema = z
  .object({
    origin: analysisSessionOriginSchema,
    expectedContextRevision: commitShaSchema.optional(),
    instruction: z.string().trim().min(1).max(20_000),
    capabilities: capabilitiesSchema,
    agentProfileId: idSchema.optional(),
    model: z.string().trim().min(1).max(160).optional(),
  })
  .strict();
export const cancelAnalysisSessionRequestSchema = z
  .object({
    reason: z.string().trim().min(1).max(1_000).optional(),
  })
  .strict();
export const retryAnalysisSessionRequestSchema = z.union([
  z.object({}).strict(),
  z
    .object({
      reason: z.string().trim().min(1).max(1000),
      expectedAttemptNumber: z.number().int().positive(),
    })
    .strict(),
]);
export const analysisSessionErrorSchema = z
  .object({
    code: z.string().trim().min(1).max(255),
    message: z.string().trim().min(1).max(2_000),
    retryable: z.boolean(),
  })
  .strict();
const analysisSessionCancellationSchema = z
  .object({
    requestedAt: z.string().datetime(),
    requestedByUserId: idSchema,
    reason: z.string().max(1_000).nullable(),
  })
  .strict();
export const analysisSessionSchema = z
  .object({
    id: idSchema,
    number: z.number().int().positive(),
    workspaceId: idSchema,
    requestedByUserId: idSchema,
    origin: analysisSessionOriginSchema,
    instruction: z.string().min(1).max(20_000),
    capabilities: capabilitiesSchema,
    status: analysisSessionLifecycleSchema,
    sources: z
      .array(analysisSessionPinnedSourceSchema)
      .length(analysisSessionSourceKindSchema.options.length),
    stale: z.boolean(),
    attemptCount: z.number().int().nonnegative(),
    cancellation: analysisSessionCancellationSchema.nullable(),
    error: analysisSessionErrorSchema.nullable(),
    executionProvenance: analysisExecutionProvenanceSchema,
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    startedAt: z.string().datetime().nullable(),
    completedAt: z.string().datetime().nullable(),
  })
  .strict()
  .superRefine((session, context) => {
    const kinds = session.sources.map(({ kind }) => kind);
    if (
      new Set(kinds).size !== analysisSessionSourceKindSchema.options.length
    ) {
      context.addIssue({
        code: "custom",
        path: ["sources"],
        message: "Context and code source states are required",
      });
    }
  });
export const analysisSessionResponseSchema = z
  .object({ session: analysisSessionSchema })
  .strict();
export const analysisSessionJobSchema = z
  .object({
    workspaceId: idSchema,
    analysisSessionId: idSchema,
    attemptId: idSchema,
    attemptNumber: z.number().int().positive(),
    operationId: idSchema,
    requestedByUserId: idSchema,
    action: z.enum([
      "product.use",
      "design.use",
      "delivery.use",
      "engineering.use",
    ]),
    agentProfileId: idSchema.optional(),
  })
  .strict();
const analysisSessionEventEnvelopeShape = {
  id: z.coerce.number().int().positive(),
  workspaceId: idSchema,
  analysisSessionId: idSchema,
  sequence: z.number().int().positive(),
  attemptNumber: z.number().int().positive().nullable(),
  createdAt: z.string().datetime(),
};
const analysisSessionLifecycleEventPayloadSchema = z
  .object({
    type: z.literal("lifecycle"),
    status: analysisSessionLifecycleSchema,
    message: z.string().trim().min(1).max(2_000),
  })
  .strict();
const analysisSessionProgressEventPayloadSchema = z
  .object({
    type: z.literal("progress"),
    message: z.string().trim().min(1).max(2_000),
  })
  .strict();
const analysisSessionConversationEventPayloadSchema = z
  .object({
    type: z.literal("conversation"),
    role: z.enum(["system", "user", "assistant"]),
    message: z.string().min(1).max(100_000),
  })
  .strict();
const analysisSessionFindingEventPayloadSchema = z
  .object({
    type: z.literal("finding"),
    finding: analysisSessionFindingSchema,
  })
  .strict();
const analysisSessionFailureEventPayloadSchema = z
  .object({
    type: z.literal("failure"),
    ...analysisSessionErrorSchema.shape,
  })
  .strict();
export const analysisSessionEventPayloadSchema = z.discriminatedUnion("type", [
  analysisSessionLifecycleEventPayloadSchema,
  analysisSessionProgressEventPayloadSchema,
  analysisSessionConversationEventPayloadSchema,
  analysisSessionFindingEventPayloadSchema,
  analysisSessionFailureEventPayloadSchema,
]);
const analysisSessionLifecycleEventSchema = z
  .object({
    ...analysisSessionEventEnvelopeShape,
    ...analysisSessionLifecycleEventPayloadSchema.shape,
  })
  .strict();
const analysisSessionProgressEventSchema = z
  .object({
    ...analysisSessionEventEnvelopeShape,
    ...analysisSessionProgressEventPayloadSchema.shape,
  })
  .strict();
const analysisSessionConversationEventSchema = z
  .object({
    ...analysisSessionEventEnvelopeShape,
    ...analysisSessionConversationEventPayloadSchema.shape,
  })
  .strict();
const analysisSessionFindingEventSchema = z
  .object({
    ...analysisSessionEventEnvelopeShape,
    ...analysisSessionFindingEventPayloadSchema.shape,
  })
  .strict();
const analysisSessionFailureEventSchema = z
  .object({
    ...analysisSessionEventEnvelopeShape,
    ...analysisSessionFailureEventPayloadSchema.shape,
  })
  .strict();
export const analysisSessionEventSchema = z.discriminatedUnion("type", [
  analysisSessionLifecycleEventSchema,
  analysisSessionProgressEventSchema,
  analysisSessionConversationEventSchema,
  analysisSessionFindingEventSchema,
  analysisSessionFailureEventSchema,
]);

export const eventSchema = z.object({
  id: z.coerce.number().int().positive(),
  workspaceId: idSchema,
  type: z.string(),
  payload: z.record(z.string(), z.unknown()),
  createdAt: z.string().datetime(),
});

export type Login = z.infer<typeof loginSchema>;
export type User = z.infer<typeof userSchema>;
export type ImpersonationActor = z.infer<typeof impersonationActorSchema>;
export type Session = z.infer<typeof sessionSchema>;
export type Capability = z.infer<typeof capabilitySchema>;
export type ContextPublicationMode = z.infer<
  typeof contextPublicationModeSchema
>;
export type WorkspaceRole = z.infer<typeof workspaceRoleSchema>;
export type WorkspaceAction = z.infer<typeof workspaceActionSchema>;
export type SystemAction = z.infer<typeof systemActionSchema>;
export type WorkspaceMember = z.infer<typeof workspaceMemberSchema>;
export type AddWorkspaceMember = z.infer<typeof addWorkspaceMemberSchema>;
export type Workspace = z.infer<typeof workspaceSchema>;
export type CreateWorkspace = z.infer<typeof createWorkspaceSchema>;
export type UpdateWorkspace = z.infer<typeof updateWorkspaceSchema>;
export type WorkspaceJob = z.infer<typeof workspaceJobSchema>;
export type ConnectedRepositoryKind = z.infer<
  typeof connectedRepositoryKindSchema
>;
export type RepositoryKind = z.infer<typeof repositoryKindSchema>;
export type RepositoryStatus = z.infer<typeof repositoryStatusSchema>;
export type GitForgeProviderType = z.infer<typeof gitForgeProviderSchema>;
export type GitForgeConnectionStatus = z.infer<
  typeof gitForgeConnectionStatusSchema
>;
export type GitForgeErrorCode = z.infer<typeof gitForgeErrorCodeSchema>;
export type SaveGitForgeConnection = z.infer<
  typeof saveGitForgeConnectionSchema
>;
export type TestGitForgeConnection = z.infer<
  typeof testGitForgeConnectionSchema
>;
export type GitForgeAccount = z.infer<typeof gitForgeAccountSchema>;
export type GitForgeConnection = z.infer<typeof gitForgeConnectionSchema>;
export type GitForgeWebhookDeliveryStatus = z.infer<
  typeof gitForgeWebhookDeliveryStatusSchema
>;
export type GitForgeWebhookDeliveryKey = z.infer<
  typeof gitForgeWebhookDeliveryKeySchema
>;
export type GitForgeWebhookJob = z.infer<typeof gitForgeWebhookJobSchema>;
export type RepositoryCredential = z.infer<typeof repositoryCredentialSchema>;
export type GitForgeRepositorySummary = z.infer<
  typeof gitForgeRepositorySummarySchema
>;
export type GitForgeRepositorySelection = z.infer<
  typeof gitForgeRepositorySelectionSchema
>;
export type RepositoryProvider = z.infer<typeof repositoryProviderSchema>;
export type SaveRepositoryConnection = z.infer<
  typeof saveRepositoryConnectionSchema
>;
export type RepositoryConnection = z.infer<typeof repositoryConnectionSchema>;
export type RepositorySynchronizationJob = z.infer<
  typeof repositorySynchronizationJobSchema
>;
export type RepositoryRevision = z.infer<typeof repositoryRevisionSchema>;
export type RepositorySnapshotFile = z.infer<
  typeof repositorySnapshotFileSchema
>;
export type ApplicationRepositorySnapshotRequest = z.infer<
  typeof applicationRepositorySnapshotRequestSchema
>;
export type ApplicationRepositorySnapshotFile = z.infer<
  typeof applicationRepositorySnapshotFileSchema
>;
export type ApplicationRepositorySnapshotResponse = z.infer<
  typeof applicationRepositorySnapshotResponseSchema
>;
export type CoverageExclusionReason = z.infer<
  typeof coverageExclusionReasonSchema
>;
export type ApplicationCoverageExclusion = z.infer<
  typeof applicationCoverageExclusionSchema
>;
export type ApplicationCoverageExclusionCounts = z.infer<
  typeof applicationCoverageExclusionCountsSchema
>;
export type ApplicationIndexCoverage = z.infer<
  typeof applicationIndexCoverageSchema
>;
export type ApplicationReindexJob = z.infer<typeof applicationReindexJobSchema>;
export type ApplicationSymbolKind = z.infer<typeof applicationSymbolKindSchema>;
export type ApplicationIndexStatus = z.infer<
  typeof applicationIndexStatusSchema
>;
export type CodeSearchFilters = z.infer<typeof codeSearchFiltersSchema>;
export type RepositoryProvenance = z.infer<typeof repositoryProvenanceSchema>;
export type FileSearchResult = z.infer<typeof fileSearchResultSchema>;
export type CodeSearchCollection = z.infer<typeof codeSearchCollectionSchema>;
export type ApplicationFileDetail = z.infer<typeof applicationFileDetailSchema>;
export type CodeMentionItem = z.infer<typeof codeMentionItemSchema>;
export type CodeMentionCollection = z.infer<typeof codeMentionCollectionSchema>;
export type ArtifactType = z.infer<typeof artifactTypeSchema>;
export type ArtifactStatus = z.infer<typeof artifactStatusSchema>;
export type ArtifactRelationshipType = z.infer<
  typeof artifactRelationshipTypeSchema
>;
export type ArtifactValidationError = z.infer<
  typeof artifactValidationErrorSchema
>;
export type ArtifactLink = z.infer<typeof artifactLinkSchema>;
export type ArtifactRelationship = z.infer<typeof artifactRelationshipSchema>;
export type ContextArtifact = z.infer<typeof contextArtifactSchema>;
export type ArtifactIndexStatus = z.infer<typeof artifactIndexStatusSchema>;
export type IndexedArtifactLink = z.infer<typeof indexedArtifactLinkSchema>;
export type IndexedArtifactReference = z.infer<
  typeof indexedArtifactReferenceSchema
>;
export type IndexedContextArtifact = z.infer<
  typeof indexedContextArtifactSchema
>;
export type ArtifactSearchFilters = z.infer<typeof artifactSearchFiltersSchema>;
export type ArtifactCollection = z.infer<typeof artifactCollectionSchema>;
export type ArtifactBacklink = z.infer<typeof artifactBacklinkSchema>;
export type IndexedArtifactRelationship = z.infer<
  typeof indexedArtifactRelationshipSchema
>;
export type ArtifactDetail = z.infer<typeof artifactDetailSchema>;
export type ArtifactNeighborhood = z.infer<typeof artifactNeighborhoodSchema>;
export type DraftArtifactInput = z.infer<typeof draftArtifactInputSchema>;
export type ContextDraftConflict = z.infer<typeof contextDraftConflictSchema>;
export type ContextReviewState = z.infer<typeof contextReviewStateSchema>;
export type ContextReview = z.infer<typeof contextReviewSchema>;
export type ContextDraft = z.infer<typeof contextDraftSchema>;
export type ContextDraftCollection = z.infer<
  typeof contextDraftCollectionSchema
>;
export type ContextDraftPreview = z.infer<typeof contextDraftPreviewSchema>;
export type ContextDraftPublicationJob = z.infer<
  typeof contextDraftPublicationJobSchema
>;
export type ContextReviewOpeningJob = z.infer<
  typeof contextReviewOpeningJobSchema
>;
export type ContextReindexJob = z.infer<typeof contextReindexJobSchema>;
export type RunnerDraftPublication = z.infer<
  typeof runnerDraftPublicationSchema
>;
export type AnalysisSessionLifecycle = z.infer<
  typeof analysisSessionLifecycleSchema
>;
export type AnalysisSessionSourceKind = z.infer<
  typeof analysisSessionSourceKindSchema
>;
export type AnalysisSessionUncertainty = z.infer<
  typeof analysisSessionUncertaintySchema
>;
export type AnalysisSessionRelationshipProvenance = z.infer<
  typeof analysisSessionRelationshipProvenanceSchema
>;
export type AnalysisExecutionProvenance = z.infer<
  typeof analysisExecutionProvenanceSchema
>;
export type AnalysisSessionOrigin = z.infer<typeof analysisSessionOriginSchema>;
export type AnalysisSessionPinnedSource = z.infer<
  typeof analysisSessionPinnedSourceSchema
>;
export type AnalysisSessionEvidenceReference = z.infer<
  typeof analysisSessionEvidenceReferenceSchema
>;
export type AnalysisSessionEvidenceCoverage = z.infer<
  typeof analysisSessionEvidenceCoverageSchema
>;
export type AnalysisSessionFindingRelationship = z.infer<
  typeof analysisSessionFindingRelationshipSchema
>;
export type AnalysisSessionFinding = z.infer<
  typeof analysisSessionFindingSchema
>;
export type CreateAnalysisSessionRequest = z.infer<
  typeof createAnalysisSessionRequestSchema
>;
export type CancelAnalysisSessionRequest = z.infer<
  typeof cancelAnalysisSessionRequestSchema
>;
export type RetryAnalysisSessionRequest = z.infer<
  typeof retryAnalysisSessionRequestSchema
>;
export type AnalysisSessionError = z.infer<typeof analysisSessionErrorSchema>;
export type AnalysisSession = z.infer<typeof analysisSessionSchema>;
export type AnalysisSessionResponse = z.infer<
  typeof analysisSessionResponseSchema
>;
export type AnalysisSessionJob = z.infer<typeof analysisSessionJobSchema>;
export type AnalysisSessionEventPayload = z.infer<
  typeof analysisSessionEventPayloadSchema
>;
export type AnalysisSessionEvent = z.infer<typeof analysisSessionEventSchema>;
export type Event = z.infer<typeof eventSchema>;

// Workspace Bot & User-Specific Agent Profiles (Issue 27)
export const agentProfileScopeSchema = z.enum(["workspace_bot", "user_agent"]);
export const aiUsageKindSchema = z.enum([
  "authoring",
  "analysis",
  "workbench",
  "code_review",
  "implementation",
  "mockup",
]);
export const aiUsageQuerySchema = z.object({
  scope: agentProfileScopeSchema,
  runId: idSchema.optional(),
});
const aiUsageTotalsSchema = z.object({
  calls: z.number().int(),
  cacheReadTokens: z.number().int().nullable(),
  cacheWriteTokens: z.number().int().nullable(),
  missingCacheRead: z.number().int(),
  missingCacheWrite: z.number().int(),
  inputTokens: z.number().int().nullable(),
  outputTokens: z.number().int().nullable(),
  costUsd: z.number().nullable(),
  missingInput: z.number().int(),
  missingOutput: z.number().int(),
  missingCost: z.number().int(),
});
export const aiUsageResponseSchema = z.object({
  totals: aiUsageTotalsSchema,
  runs: z.array(
    aiUsageTotalsSchema.extend({
      runId: idSchema,
      runNumber: z.number().int().positive().nullable().optional(),
      kind: aiUsageKindSchema,
      lastCallAt: z.string().datetime(),
      models: z.array(z.string()),
    }),
  ),
});
export type AiUsageResponse = z.infer<typeof aiUsageResponseSchema>;
export type AiUsageKind = z.infer<typeof aiUsageKindSchema>;
export type ProviderUsageReport = {
  callId: string;
  revision: number;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  provider: string;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
};
export const agentProfileSchema = z
  .object({
    id: idSchema,
    workspaceId: idSchema,
    scope: agentProfileScopeSchema,
    ownerUserId: idSchema.nullable(),
    name: z.string().trim().min(1).max(120),
    provider: z.string().trim().min(1).max(80),
    model: z.string().trim().min(1).max(160),
    baseUrl: z.string().url().max(500).nullable(),
    enabled: z.boolean(),
    allowedCapabilities: z.array(capabilitySchema).min(1),
    hasCredential: z.boolean(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .strict();
export const createAgentProfileSchema = z
  .object({
    scope: agentProfileScopeSchema,
    name: z.string().trim().min(1).max(120),
    provider: z.string().trim().min(1).max(80),
    model: z.string().trim().min(1).max(160),
    baseUrl: z.string().url().max(500).nullable().optional(),
    credential: z.string().min(1).max(4096).optional(),
    enabled: z.boolean().optional().default(true),
    allowedCapabilities: z
      .array(capabilitySchema)
      .min(1)
      .optional()
      .default(["core"]),
  })
  .strict();
export const updateAgentProfileSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    provider: z.string().trim().min(1).max(80).optional(),
    model: z.string().trim().min(1).max(160).optional(),
    baseUrl: z.string().url().max(500).nullable().optional(),
    credential: z.string().min(1).max(4096).nullable().optional(),
    enabled: z.boolean().optional(),
    allowedCapabilities: z.array(capabilitySchema).min(1).optional(),
  })
  .strict();

// Automated Code Reviews & Inline Comments
export const codeReviewModeSchema = z.enum(["human", "agent"]);
export const codeReviewSourceQuerySchema = z.object({
  repositoryKind: connectedRepositoryKindSchema.optional(),
  connectionId: idSchema.optional(),
  sourceGeneration: z.coerce.number().int().positive().optional(),
});
const reviewHistorySourceQuerySchema = codeReviewSourceQuerySchema.extend({
  unversionedOnly: z.literal("true").optional(),
});
const reviewPrNumber = z.coerce.number().int().positive().max(2147483647);
export const reviewHistoryQuerySchema = reviewHistorySourceQuerySchema.extend({
  sessionId: idSchema.optional(),
  pullRequestNumber: reviewPrNumber.optional(),
  pullRequestUrl: z.string().min(1).optional(),
});
export const reviewQueueQuerySchema = reviewHistorySourceQuerySchema.extend({
  pullRequestNumbers: z.union([
    reviewPrNumber,
    z.array(reviewPrNumber).min(1).max(30),
  ]),
});
export const reviewQueueSummarySchema = z.object({
  pullRequestNumber: z.number().int().positive(),
  pullRequestUrl: z.string(),
  openFindings: z.number().int().nonnegative(),
});
export const codeReviewSeveritySchema = z.enum([
  "low",
  "medium",
  "high",
  "critical",
]);
export const codeReviewFindingDecisionSchema = z.enum([
  "open",
  "fixed",
  "dismissed",
]);
export const reviewCitationSideSchema = z.enum(["base", "head"]);
export const reviewRecheckVerdictSchema = z.enum([
  "fixed",
  "partly_fixed",
  "open",
  "insufficient_evidence",
]);
export function findingDecisionRequiresNote(
  decision: z.infer<typeof codeReviewFindingDecisionSchema>,
  verdict?: z.infer<typeof reviewRecheckVerdictSchema>,
) {
  return (
    decision === "dismissed" ||
    (decision === "fixed" && verdict !== undefined && verdict !== "fixed")
  );
}
const findingDecisionEventSchema = z.object({
  decision: codeReviewFindingDecisionSchema,
  note: z.string().max(2_000).nullable(),
  actorId: idSchema.nullable(),
  actorName: z.string().nullable(),
  decidedAt: z.iso.datetime().nullable(),
  inspectedRevision: commitShaSchema.nullable(),
  recheckRunId: idSchema.nullable(),
});
export const codeReviewFindingSchema = z
  .object({
    id: idSchema,
    reviewId: idSchema,
    filePath: z.string().trim().min(1).max(1000),
    startLine: z.number().int().positive(),
    endLine: z.number().int().positive(),
    severity: codeReviewSeveritySchema,
    verifiersConfirmed: z.number().int().nonnegative(),
    verificationReason: z.string().max(2000).nullish(),
    citationVerified: z.boolean().nullable().optional(),
    citation: z
      .object({
        side: reviewCitationSideSchema,
        revision: commitShaSchema,
        passage: z.string(),
      })
      .nullish(),
    rechecks: z
      .array(
        z.object({
          headRevision: commitShaSchema,
          verdict: reviewRecheckVerdictSchema,
          reason: z.string(),
          runId: idSchema,
        }),
      )
      .optional(),
    title: z.string().trim().min(1).max(300),
    body: z.string().trim().min(1).max(10_000),
    decision: codeReviewFindingDecisionSchema,
    decisionNote: z.string().max(2_000).nullable(),
    decidedByUserId: idSchema.nullable(),
    decidedAt: z.string().datetime().nullable(),
    decisionHistory: z.array(findingDecisionEventSchema).optional(),
    createdAt: z.string().datetime(),
  })
  .strict();
export const codeReviewSchema = z
  .object({
    id: idSchema,
    workspaceId: idSchema,
    analysisSessionId: idSchema.nullable(),
    mode: codeReviewModeSchema,
    baseRevision: z.string().regex(/^[0-9a-f]{40,64}$/),
    headRevision: z.string().regex(/^[0-9a-f]{40,64}$/),
    pullRequestNumber: z.number().int().positive().nullable(),
    pullRequestUrl: z.string().nullable().optional(),
    mergeAdvice: z.string().trim().min(1).max(500),
    repositoryKind: connectedRepositoryKindSchema.nullable().optional(),
    connectionId: idSchema.optional(),
    sourceGeneration: z.number().int().positive().optional(),
    summary: z.string().trim().min(1).max(20_000),
    model: z.string().trim().min(1).max(160),
    verifierModel: z.string().trim().min(1).max(160).nullable(),
    status: z.enum(["completed", "failed"]),
    findings: z.array(codeReviewFindingSchema),
    createdAt: z.string().datetime(),
  })
  .strict();
export const createCodeReviewSchema = z
  .object({
    analysisSessionId: idSchema.nullable().optional(),
    mode: codeReviewModeSchema.optional().default("human"),
    baseRevision: z.string().regex(/^[0-9a-f]{40,64}$/),
    headRevision: z.string().regex(/^[0-9a-f]{40,64}$/),
    pullRequestNumber: z.number().int().positive().nullable().optional(),
    mergeAdvice: z.string().trim().min(1).max(500),
    summary: z.string().trim().min(1).max(20_000),
    model: z.string().trim().min(1).max(160),
    verifierModel: z.string().trim().min(1).max(160).nullable().optional(),
    findings: z
      .array(
        z
          .object({
            filePath: z.string().trim().min(1).max(1000),
            startLine: z.number().int().positive(),
            endLine: z.number().int().positive(),
            severity: codeReviewSeveritySchema,
            verifiersConfirmed: z
              .number()
              .int()
              .nonnegative()
              .optional()
              .default(1),
            title: z.string().trim().min(1).max(300),
            body: z.string().trim().min(1).max(10_000),
          })
          .strict(),
      )
      .max(80)
      .default([]),
  })
  .strict();
export const decideCodeReviewFindingSchema = z
  .object({
    decision: codeReviewFindingDecisionSchema,
    note: z.string().trim().max(2_000).nullable().optional(),
    expectedDecisionVersion: z.number().int().nonnegative(),
    expectedRecheckRunId: idSchema.optional(),
  })
  .strict();

// Session Analytics & Sanitized Archive Export
export const sessionAnalyticsSchema = z
  .object({
    workspaceId: idSchema,
    generatedAt: z.string().datetime(),
    totals: z
      .object({
        sessions: z.number().int().nonnegative(),
        completed: z.number().int().nonnegative(),
        failed: z.number().int().nonnegative(),
        cancelled: z.number().int().nonnegative(),
        active: z.number().int().nonnegative(),
        findings: z.number().int().nonnegative(),
        commandsApproved: z.number().int().nonnegative(),
        commandsDenied: z.number().int().nonnegative(),
        codeReviews: z.number().int().nonnegative(),
        codeReviewOpenFindings: z.number().int().nonnegative(),
        codeReviewFixedFindings: z.number().int().nonnegative(),
        codeReviewDismissedFindings: z.number().int().nonnegative(),
      })
      .strict(),
    byModel: z.array(
      z
        .object({
          agent: z.string(),
          provider: z.string(),
          model: z.string(),
          sessions: z.number().int().nonnegative(),
          completed: z.number().int().nonnegative(),
          failed: z.number().int().nonnegative(),
        })
        .strict(),
    ),
    hotspots: z.array(
      z
        .object({
          kind: z.enum([
            "session_failure",
            "command_denied",
            "code_review_high",
          ]),
          label: z.string(),
          count: z.number().int().positive(),
          sessionIds: z.array(idSchema),
        })
        .strict(),
    ),
  })
  .strict();

export type AgentProfileScope = z.infer<typeof agentProfileScopeSchema>;
export type AgentProfile = z.infer<typeof agentProfileSchema>;
export type CreateAgentProfile = z.infer<typeof createAgentProfileSchema>;
export type UpdateAgentProfile = z.infer<typeof updateAgentProfileSchema>;

export const discoverAgentModelsSchema = z
  .object({
    agentId: idSchema.nullable().optional(),
    baseUrl: z.string().url().max(500).nullable().optional(),
    provider: z.string().trim().min(1).max(80).nullable().optional(),
    credential: z.string().min(1).max(4096).nullable().optional(),
  })
  .strict();
export const discoveredAgentModelsSchema = z
  .object({
    provider: z.string().trim().min(1).max(80),
    baseUrl: z.string().url().max(500),
    models: z.array(
      z
        .object({
          id: z.string().min(1).max(200),
          name: z.string().min(1).max(200),
        })
        .strict(),
    ),
  })
  .strict();
export type DiscoverAgentModels = z.infer<typeof discoverAgentModelsSchema>;
export type DiscoveredAgentModels = z.infer<typeof discoveredAgentModelsSchema>;
export type CodeReviewMode = z.infer<typeof codeReviewModeSchema>;
export type CodeReviewSeverity = z.infer<typeof codeReviewSeveritySchema>;
export type CodeReviewFindingDecision = z.infer<
  typeof codeReviewFindingDecisionSchema
>;
export type CodeReviewFinding = z.infer<typeof codeReviewFindingSchema>;
export type CodeReview = z.infer<typeof codeReviewSchema>;
export type CreateCodeReview = z.infer<typeof createCodeReviewSchema>;
export type DecideCodeReviewFinding = z.infer<
  typeof decideCodeReviewFindingSchema
>;
export type SessionAnalytics = z.infer<typeof sessionAnalyticsSchema>;

// Workspace-scoped MCP Personal Access Tokens (Issue 26)
export const mcpInitializeResponseSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number(), z.null()]),
  error: z.never().optional(),
  result: z.object({
    protocolVersion: z.string().trim().min(1),
    capabilities: z.looseObject({}),
    serverInfo: z.object({
      name: z.string().trim().min(1),
      title: z.string().trim().min(1).optional(),
      version: z.string().trim().min(1),
    }),
  }),
});

export const mcpTokenSchema = z
  .object({
    id: idSchema,
    workspaceId: idSchema,
    userId: idSchema,
    name: z.string().trim().min(1).max(120),
    tokenPrefix: z.string().min(8).max(24),
    lastUsedAt: z.string().datetime().nullable(),
    revokedAt: z.string().datetime().nullable(),
    createdAt: z.string().datetime(),
  })
  .strict();
export const createMcpTokenSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
  })
  .strict();
export const createdMcpTokenSchema = z
  .object({
    token: mcpTokenSchema,
    secret: z.string().min(20),
  })
  .strict();

// Session Transcript Search
export const sessionAnalyticsSearchHitSchema = z
  .object({
    sessionId: idSchema,
    status: analysisSessionLifecycleSchema,
    source: z.enum(["instruction", "event", "finding"]),
    sequence: z.number().int().positive().nullable(),
    snippet: z.string(),
    agent: z.string(),
    model: z.string(),
    createdAt: z.string().datetime(),
  })
  .strict();

export type McpToken = z.infer<typeof mcpTokenSchema>;
export type CreateMcpToken = z.infer<typeof createMcpTokenSchema>;
export type CreatedMcpToken = z.infer<typeof createdMcpTokenSchema>;
export type SessionAnalyticsSearchHit = z.infer<
  typeof sessionAnalyticsSearchHitSchema
>;

// Story Draft AI Review with Repo Context
export const draftAiReviewRequestSchema = z
  .object({
    reviewKind: z.enum(["validation", "impact"]).optional(),
    agentProfileId: idSchema.optional(),
    model: z.string().trim().min(1).max(160).optional(),
    preflightDigest: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
  })
  .strict();
const reviewSourcePreview = z
  .object({
    revision: z.string().nullable(),
    excerpts: z.number().int().nonnegative(),
    note: z.string().nullable(),
  })
  .strict();
export const featureReviewPreflightSchema = z
  .object({
    digest: z.string().regex(/^[0-9a-f]{64}$/),
    baseRevision: z.string(),
    contentHash: z.string(),
    provider: z.string(),
    model: z.string(),
    context: reviewSourcePreview,
    code: reviewSourcePreview,
    designs: z.array(
      z
        .object({
          name: z.string(),
          revision: z.string(),
          snapshotId: idSchema,
        })
        .strict(),
    ),
    designNotes: z.array(z.string()),
  })
  .strict();
export type FeatureReviewPreflight = z.infer<
  typeof featureReviewPreflightSchema
>;
export const requirementImpactSelectionSchema = z
  .object({
    before: runnerCheckoutSchema.shape.revision,
    after: runnerCheckoutSchema.shape.revision,
  })
  .strict()
  .refine(
    (selection) => selection.before !== selection.after,
    "Select two different revisions",
  );
const impactExcerptSchema = z
  .object({
    path: z.string(),
    revision: runnerCheckoutSchema.shape.revision,
    text: z.string(),
  })
  .strict();
const impactEdgeSchema = z
  .object({
    source: z.string(),
    relationship: artifactRelationshipTypeSchema,
    target: z.string(),
  })
  .strict();
export const requirementImpactSchema = z
  .object({
    contextConnectionId: idSchema,
    codeSource: z
      .object({
        connectionId: idSchema,
        sourceGeneration: z.number().int().positive(),
      })
      .nullable(),
    change: z
      .object({
        explanation: z.string(),
        beforeExcerpt: z.string(),
        afterExcerpt: z.string(),
      })
      .strict(),
    before: impactExcerptSchema,
    after: impactExcerptSchema,
    codeRevision: runnerCheckoutSchema.shape.revision.nullable(),
    features: z.array(
      impactExcerptSchema.extend({
        relationship: artifactRelationshipTypeSchema,
        edge: impactEdgeSchema,
        references: z.array(
          impactExcerptSchema.extend({
            symbol: z.string().nullable(),
            line: z.number().int().positive(),
            testFile: z.boolean(),
          }),
        ),
      }),
    ),
    relatedArtifacts: z.array(
      impactExcerptSchema.extend({
        type: z.enum(["decision", "plan", "acceptance-evidence"]),
        edge: impactEdgeSchema,
      }),
    ),
    deletedArtifacts: z.array(
      z
        .object({
          stableId: z.string(),
          path: z.string(),
          before: runnerCheckoutSchema.shape.revision,
          after: runnerCheckoutSchema.shape.revision,
          edge: impactEdgeSchema,
        })
        .strict(),
    ),
    notes: z.array(z.string()),
  })
  .strict();
export type RequirementImpact = z.infer<typeof requirementImpactSchema>;
export const penpotReviewObjectSchema = z
  .object({
    snapshotId: idSchema,
    objectId: z.string().min(1).max(512),
    name: z.string(),
    kind: z.enum(["file", "board", "flow", "component"]),
    revision: z.string(),
    sourceId: idSchema,
  })
  .strict();
export type PenpotReviewObject = z.infer<typeof penpotReviewObjectSchema>;
export function penpotReviewTarget(
  sessionId: string,
  object: Pick<PenpotReviewObject, "snapshotId" | "objectId">,
) {
  return `penpot:${sessionId}/${object.snapshotId}/${encodeURIComponent(object.objectId)}`;
}
export function parsePenpotReviewTarget(target: string) {
  const match = /^penpot:([^/]+)\/([^/]+)\/([^/]+)$/.exec(target);
  if (
    !match ||
    !idSchema.safeParse(match[1]).success ||
    !idSchema.safeParse(match[2]).success
  )
    return null;
  try {
    const objectId = decodeURIComponent(match[3]!);
    if (
      objectId.length > 512 ||
      penpotReviewTarget(match[1]!, { snapshotId: match[2]!, objectId }) !==
        target
    )
      return null;
    return { sessionId: match[1]!, snapshotId: match[2]!, objectId };
  } catch {
    return null;
  }
}
const featureFindingSchema = z
  .object({
    detail: z.string().trim().min(1).max(2000),
    sources: z.array(z.string().min(1)).min(1).max(25),
  })
  .strict();
const featureAssessmentSchema = z
  .object({
    affectedSymbols: z
      .array(
        z
          .object({
            path: applicationRepositoryPathSchema,
            name: z.string().min(1),
            line: z.number().int().positive(),
          })
          .strict(),
      )
      .max(100),
    gaps: z.array(featureFindingSchema).max(25),
    risks: z.array(featureFindingSchema).max(25),
    uncertainty: featureFindingSchema,
  })
  .strict();
const storyFindingSchema = z
  .object({
    kind: z.enum(["acceptance_gap", "requirement_conflict"]),
    detail: z.string().trim().min(1).max(2000),
    draftQuote: z.string().trim().min(1).max(1200),
    requirement: z
      .object({
        path: z.string().min(1),
        quote: z.string().trim().min(1).max(1200),
      })
      .nullable(),
  })
  .strict();
export const draftAiReviewResponseSchema = z
  .object({
    storyRisks: z
      .array(storyFindingSchema.pick({ detail: true, draftQuote: true }))
      .max(25)
      .optional(),
    storyUnknowns: z
      .array(
        z.object({
          question: z.string().trim().min(1).max(2000),
          coverageNote: z.string(),
        }),
      )
      .max(25)
      .optional(),
    storyCodeImpact: z
      .object({
        connectionId: idSchema,
        sourceGeneration: z.number().int().positive(),
        symbols: z
          .array(
            featureAssessmentSchema.shape.affectedSymbols.element.extend({
              reason: z.string().trim().min(1).max(2000),
            }),
          )
          .max(100),
      })
      .optional(),
    storyDesignConflicts: z
      .array(
        storyFindingSchema.pick({ detail: true, draftQuote: true }).extend({
          object: penpotReviewObjectSchema.extend({
            artifactRevision: z.string().nullable(),
          }),
        }),
      )
      .max(25)
      .optional(),
    storyFindings: z.array(storyFindingSchema).max(50).optional(),
    reviewKind: z.enum(["validation", "impact"]).optional(),
    suggestedPenpotObjects: z
      .array(
        penpotReviewObjectSchema.extend({
          reason: z.string().trim().min(1).max(2000),
        }),
      )
      .max(25)
      .optional(),
    assessment: featureAssessmentSchema.optional(),
    suggestedDesignLinks: z
      .array(
        z
          .object({
            target: applicationRepositoryPathSchema,
            reason: z.string().trim().min(1).max(2000),
          })
          .strict(),
      )
      .max(25)
      .optional(),
    draftId: idSchema,
    sessionId: idSchema,
    completedAt: z.string().datetime(),
    draftContentHash: z.string().regex(/^[0-9a-f]{64}$/),
    baseRevision: z.string(),
    draftUpdatedAt: z.string().datetime(),
    provider: z.string(),
    model: z.string(),
    contextRevision: z.string().nullable(),
    codeRevision: z.string().nullable(),
    evidence: z
      .object({
        adapter: z.string(),
        codeFilesSupplied: z.number().int().nonnegative(),
        contextArtifactsSupplied: z.number().int().nonnegative(),
        parentFeature: z
          .object({
            target: z.string(),
            path: z.string().nullable(),
            excerpt: z.string().max(1200).nullable(),
          })
          .optional(),
        contextExcerpts: z
          .array(z.object({ path: z.string(), content: z.string().max(2400) }))
          .optional(),
        citedExcerpts: z.array(
          z
            .object({
              path: applicationRepositoryPathSchema,
              content: z.string().max(3500),
            })
            .strict(),
        ),
        designSnapshotIds: z.array(idSchema),
        coverageNotes: z.array(z.string()).optional(),
      })
      .strict()
      .optional(),
    feasibility: z.enum(["ready", "needs_clarification", "high_risk"]),
    summary: z.string(),
    affectedFiles: z.array(
      z
        .object({
          path: z.string(),
          reason: z.string(),
        })
        .strict(),
    ),
    recommendations: z.array(
      z
        .object({
          area: z.string(),
          title: z.string(),
          detail: z.string(),
        })
        .strict(),
    ),
    questions: z.array(z.string()),
  })
  .strict();
export type DraftAiReviewRequest = z.infer<typeof draftAiReviewRequestSchema>;
export type DraftAiReviewResponse = z.infer<typeof draftAiReviewResponseSchema>;
export const queuedDraftReviewSchema = z
  .object({ draftId: idSchema, sessionId: idSchema })
  .strict();
export const retainedDraftReviewSchema = z
  .object({
    report: draftAiReviewResponseSchema.nullable(),
    sourcesChanged: z.boolean(),
    session: z
      .object({
        id: idSchema,
        status: analysisSessionLifecycleSchema,
        error: z.string().nullable(),
        retryable: z.boolean().nullable(),
      })
      .nullable(),
  })
  .strict();
export type RetainedDraftReview = z.infer<typeof retainedDraftReviewSchema>;
export type QueuedDraftReview = z.infer<typeof queuedDraftReviewSchema>;

export const draftAiReviewFindingsSchema = draftAiReviewResponseSchema
  .pick({
    assessment: true,
    suggestedDesignLinks: true,
    feasibility: true,
    summary: true,
    affectedFiles: true,
    recommendations: true,
    questions: true,
  })
  .extend({
    storyAssessment: z
      .object({
        risks: draftAiReviewResponseSchema.shape.storyRisks,
        unknowns: z
          .array(
            z
              .object({
                question: z.string().trim().min(1).max(2000),
                coverageIndex: z.number().int().nonnegative(),
              })
              .strict(),
          )
          .max(25)
          .optional(),
        affectedSymbols: z
          .array(
            z
              .object({
                symbolIndex: z.number().int().nonnegative(),
                reason: z.string().trim().min(1).max(2000),
              })
              .strict(),
          )
          .max(100)
          .optional(),
        designConflicts: z
          .array(
            storyFindingSchema.pick({ detail: true, draftQuote: true }).extend({
              designIndex: z.number().int().nonnegative(),
            }),
          )
          .max(25)
          .optional(),
        acceptanceGaps: z
          .array(storyFindingSchema.pick({ detail: true, draftQuote: true }))
          .max(25),
        requirementConflicts: z
          .array(
            storyFindingSchema.pick({ detail: true, draftQuote: true }).extend({
              requirementQuote: z.string().trim().min(1).max(1200),
            }),
          )
          .max(25),
      })
      .strict()
      .optional(),
    suggestedPenpotObjects: z
      .array(
        penpotReviewObjectSchema
          .pick({ snapshotId: true, objectId: true })
          .extend({ reason: z.string().trim().min(1).max(2000) }),
      )
      .max(25)
      .optional(),
  });

export const implementStoryRequestSchema = z
  .object({
    storyRevision: runnerCheckoutSchema.shape.revision.optional(),
    artifactId: z.string().trim().min(1).max(255).optional(),
    path: z.string().trim().min(1).max(1000).optional(),
    instruction: z.string().trim().max(10_000).optional(),
    agentProfileId: idSchema.optional(),
    model: z.string().trim().min(1).max(160).optional(),
  })
  .strict();
export type ImplementStoryRequest = z.infer<typeof implementStoryRequestSchema>;

// Workspace Agent Skills (multi-use-case: PO, Implementation, Review, Analysis, Design)
export const agentSkillUseCaseSchema = z.enum([
  "po",
  "implementation",
  "review",
  "analysis",
  "design",
]);
export const agentSkillSchema = z
  .object({
    id: idSchema,
    workspaceId: idSchema,
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500),
    instructions: z.string().trim().min(1).max(40_000),
    useCases: z.array(agentSkillUseCaseSchema).min(1),
    enabled: z.boolean(),
    source: z.string().trim().max(500).nullable(),
    sourceType: z.enum(["manual", "github", "url"]).nullable(),
    skillPath: z.string().trim().max(500).nullable(),
    contentHash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    computedHash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .nullable(),
    syncedAt: z.string().datetime().nullable(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .strict();
export const importAgentSkillSchema = z
  .object({
    reference: z.string().trim().min(1).max(500),
    skillPath: z.string().trim().max(500).optional(),
    useCases: z.array(agentSkillUseCaseSchema).min(1),
    enabled: z.boolean().optional().default(true),
  })
  .strict();
export const skillsLockEntrySchema = z.object({
  source: z.string().trim().min(1).max(500),
  sourceType: z.string().trim().min(1).max(40).default("github"),
  skillPath: z.string().trim().min(1).max(500),
  computedHash: z.string().trim().optional(),
  commit: z
    .string()
    .regex(/^[0-9a-f]{40,64}$/)
    .optional(),
});
export const skillsLockSchema = z
  .object({
    version: z.union([z.literal(1), z.literal(2)]),
    skills: z.record(z.string(), skillsLockEntrySchema.loose()),
  })
  .loose();
export const syncSkillsLockSchema = z
  .object({
    lockfile: skillsLockSchema.optional(),
    useCases: z
      .array(agentSkillUseCaseSchema)
      .min(1)
      .optional()
      .default(["implementation", "review"]),
  })
  .strict();
export const createAgentSkillSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500).optional().default(""),
    instructions: z.string().trim().min(1).max(40_000),
    useCases: z.array(agentSkillUseCaseSchema).min(1),
    enabled: z.boolean().optional().default(true),
  })
  .strict();
export const updateAgentSkillSchema = z
  .object({
    expectedContentHash: agentSkillSchema.shape.contentHash,
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(500).optional(),
    instructions: z.string().trim().min(1).max(40_000).optional(),
    useCases: z.array(agentSkillUseCaseSchema).min(1).optional(),
    enabled: z.boolean().optional(),
  })
  .strict();
export const deleteAgentSkillQuerySchema = updateAgentSkillSchema.pick({
  expectedContentHash: true,
});
export type AgentSkillUseCase = z.infer<typeof agentSkillUseCaseSchema>;
export type AgentSkill = z.infer<typeof agentSkillSchema>;
export type CreateAgentSkill = z.infer<typeof createAgentSkillSchema>;
export type UpdateAgentSkill = z.infer<typeof updateAgentSkillSchema>;
export const workbenchSkillSummarySchema = z
  .object({
    id: z.string().trim().min(1).max(120),
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500),
    source: z.enum(["workspace", "repo"]),
    path: z.string().trim().max(500).nullable(),
  })
  .strict();
export type WorkbenchSkillSummary = z.infer<typeof workbenchSkillSummarySchema>;
export const interactiveTranscriptItemKindSchema = z.enum([
  "user",
  "assistant",
  "question",
  "thinking",
  "tool_call",
  "tool_result",
  "system",
]);
export type InteractiveTranscriptItemKind = z.infer<
  typeof interactiveTranscriptItemKindSchema
>;
export const workbenchQuestionAnswersSchema = z
  .array(
    z.object({
      prompt: z.string(),
      answer: z.string(),
    }),
  )
  .min(1);
export const questionDelegationSchema = z.object({
  parentProfileId: idSchema,
  parentProfileName: z.string(),
  parentThreadId: idSchema,
  parentNumber: z.number().int(),
  initiator: actorSchema,
  source: z.string(),
});
export type QuestionDelegation = z.infer<typeof questionDelegationSchema>;
const workbenchQuestionSignalV1ActorSchema = actorSchema.extend({
  email: z.string(),
});
export const workbenchQuestionSignalSchema = z.discriminatedUnion("kind", [
  questionResponseSchema.options[0],
  questionResponseSchema.options[1].extend({
    delegation: questionDelegationSchema
      .extend({ initiator: workbenchQuestionSignalV1ActorSchema })
      .optional(),
    author: workbenchQuestionSignalV1ActorSchema.optional(),
    respondedAt: z.iso.datetime().optional(),
  }),
]);
export const interactiveTranscriptItemSchema = z.object({
  id: z.string(),
  kind: interactiveTranscriptItemKindSchema,
  text: z.string(),
  submittedText: z.string().optional(),
  author: actorSchema.optional(),
  findingId: idSchema.optional(),
  questionAnswers: workbenchQuestionAnswersSchema.optional(),
  factual: z.boolean().optional(),
  delegation: questionDelegationSchema.optional(),
  images: z.array(workbenchTranscriptImageSchema).optional(),
  attachments: z.array(workbenchTranscriptAttachmentSchema).optional(),
  toolName: z.string().optional(),
  toolCallId: z.string().optional(),
  isError: z.boolean().optional(),
  timestamp: z.string().optional(),
});
export type InteractiveTranscriptItem = z.infer<
  typeof interactiveTranscriptItemSchema
>;
const builtInToolSources = ["Workbench", "Werkli"] as const;
export type BuiltInToolSource = (typeof builtInToolSources)[number];
export const threadToolsSchema = z.object({
  version: z.int().nonnegative(),
  changedBy: z.object({ id: idSchema, name: z.string() }).nullable(),
  canEdit: z.boolean(),
  profile: z.object({
    id: idSchema,
    name: z.string(),
    version: z.int().nonnegative(),
    changedBy: z.object({ id: idSchema, name: z.string() }).nullable(),
    canEdit: z.boolean(),
  }),
  tools: z.array(
    z.object({
      name: z.string().min(1).max(128),
      disabled: z.boolean(),
      profileDisabled: z.boolean(),
      origin: z.string().optional(),
      source: z.enum([
        "Remote",
        ...builtInToolSources,
        "Repository skill",
        "Workspace skill",
      ]),
      reason: z.string().nullable(),
    }),
  ),
});

export const workbenchThreadEntriesQuerySchema = z.object({
  before: z
    .string()
    .regex(/^\d+$/, "Expected a non-negative integer")
    .optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});
export type WorkbenchThreadEntriesQuery = z.infer<
  typeof workbenchThreadEntriesQuerySchema
>;
export const workbenchThreadEntriesPageSchema = z.object({
  items: z.array(interactiveTranscriptItemSchema),
  beforeEntryId: z.string().nullable(),
  hasEarlier: z.boolean(),
  linkId: z.string().optional(),
});
export const workbenchMessageLinkSchema = z
  .string()
  .regex(/^\d+\.[a-f0-9]{64}$/)
  .refine((value) => Number.isSafeInteger(Number(value.split(".")[0])));
export const findingWorkbenchSchema = z.object({
  review: codeReviewSchema,
  threads: z.array(
    workbenchThreadSummarySchema.pick({ number: true, title: true }),
  ),
  messages: z.array(
    z.object({
      threadNumber: z.number().int().positive(),
      message: workbenchMessageLinkSchema,
    }),
  ),
});
export const findingWorkbenchQuerySchema = z.object({
  head: commitShaSchema.optional(),
});
export const workbenchSearchQuerySchema = z.object({
  q: z.string().trim().min(1).max(240),
  offset: z.coerce.number().int().min(0).max(2_147_483_647).default(0),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export const workbenchSearchPageSchema = z.object({
  items: z.array(
    z.object({
      entryId: z.string(),
      linkId: workbenchMessageLinkSchema,
      kind: z.enum(["user", "assistant", "question"]),
      passage: z.string(),
      prompt: z.string().optional(),
      speaker: sharedDisplayNameSchema,
      timestamp: z.iso.datetime(),
      thread: workbenchThreadSchema
        .pick({ id: true, number: true, title: true, status: true })
        .extend({
          scheduled: z.boolean(),
        }),
    }),
  ),
  total: z.number().int().nonnegative(),
  complete: z.boolean(),
});
export type WorkbenchSearchQuery = z.infer<typeof workbenchSearchQuerySchema>;
export type WorkbenchSearchPage = z.infer<typeof workbenchSearchPageSchema>;
export const workbenchSnapshotCursorSchema = z.object({
  lastEntryId: z.number().int().nonnegative().optional(),
});
export type WorkbenchSnapshotCursor = z.infer<
  typeof workbenchSnapshotCursorSchema
>;
export const workbenchSubmissionReceiptSchema = z.discriminatedUnion("status", [
  z.object({
    submissionId: z.string(),
    status: z.enum(["queued", "placed"]),
  }),
  z.object({
    submissionId: z.string(),
    status: z.literal("done"),
    answerEntryId: z.string().regex(/^\d+$/),
  }),
  z.object({
    submissionId: z.string(),
    status: z.literal("unanswered"),
    reason: z.string(),
  }),
]);
export type WorkbenchThreadEntriesPage = z.infer<
  typeof workbenchThreadEntriesPageSchema
>;
export const interactiveContextUsageSchema = z
  .object({
    tokens: z.number().int().nonnegative(),
    contextWindow: z.number().int().positive(),
    percent: z.number().min(0).max(100),
  })
  .strict();
export type InteractiveContextUsage = z.infer<
  typeof interactiveContextUsageSchema
>;

export const runFailureKindSchema = z.enum([
  "context_limit",
  "no_model",
  "transient",
  "model_error",
  "aborted",
  "turn_limit",
  "other",
]);
export type RunFailureKind = z.infer<typeof runFailureKindSchema>;

export const interactiveRunFailureSchema = z.object({
  reason: z.string().min(1),
  detail: z.string().optional(),
  kind: runFailureKindSchema.optional(),
  retryable: z.boolean().optional(),
  canCompactAndRetry: z.boolean().optional(),
});
export type InteractiveRunFailure = z.infer<typeof interactiveRunFailureSchema>;

export const interactiveCompactionFailureSchema = z.object({
  trigger: z.string().min(1),
  error: z.string().min(1),
});
export type InteractiveCompactionFailure = z.infer<
  typeof interactiveCompactionFailureSchema
>;

export const interactiveActiveToolSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: z.string(),
  output: z.string().optional(),
});
export type InteractiveActiveTool = z.infer<typeof interactiveActiveToolSchema>;

export const interactiveNestedToolSummarySchema = z.object({
  isError: z.boolean(),
  durationMs: z.number().nonnegative().optional(),
  error: z.string().optional(),
});
export type InteractiveNestedToolSummary = z.infer<
  typeof interactiveNestedToolSummarySchema
>;

export const interactiveNestedToolSchema = z.object({
  id: z.string(),
  parentCallId: z.string(),
  name: z.string(),
  status: z.string(),
  output: z.string().optional(),
  summary: interactiveNestedToolSummarySchema.optional(),
});
export type InteractiveNestedTool = z.infer<typeof interactiveNestedToolSchema>;

export const interactiveGenerationRetrySchema = z.object({
  at: z.number(),
  error: z.string(),
});
export type InteractiveGenerationRetry = z.infer<
  typeof interactiveGenerationRetrySchema
>;

export const retryWorkbenchThreadSchema = z.object({
  compact: z.boolean().optional(),
  instructions: z.string().trim().max(2_000).optional(),
  agentProfileId: idSchema.optional(),
  model: z.string().trim().min(1).max(160).optional(),
});
export type RetryWorkbenchThreadInput = z.infer<
  typeof retryWorkbenchThreadSchema
>;
export const TERMINAL_WORKBENCH_COMMAND_STATUSES = [
  "policy_denied",
  "review_denied",
  "review_expired",
  "stale",
  "completed",
  "failed",
  "timed_out",
  "cancelled",
] as const;

export const workbenchCommandResultSchema = z.object({
  commandId: z.string(),
  status: z.enum([...TERMINAL_WORKBENCH_COMMAND_STATUSES, "wait_cancelled"]),
  exitCode: z.number().int().nullable().optional(),
  signal: z.string().nullable().optional(),
  reason: z.string().optional(),
  stdout: z.string().optional(),
  stderr: z.string().optional(),
  stdoutOmittedBytes: z.number().int().nonnegative().optional(),
  stderrOmittedBytes: z.number().int().nonnegative().optional(),
  outputWithheld: z.boolean().optional(),
  note: z.string().nullable().optional(),
});

export type WorkbenchCommandResult = z.infer<
  typeof workbenchCommandResultSchema
>;

export function isTerminalWorkbenchCommandStatus(
  status: string,
): status is (typeof TERMINAL_WORKBENCH_COMMAND_STATUSES)[number] {
  return (TERMINAL_WORKBENCH_COMMAND_STATUSES as readonly string[]).includes(
    status,
  );
}

export const resetWorkbenchThreadSchema = z.object({
  handoff: z.string().trim().max(4_000).optional(),
});
export type ResetWorkbenchThreadInput = z.infer<
  typeof resetWorkbenchThreadSchema
>;
export * from "./prompts.js";
export * from "./workbench-files.js";
export * from "./workbench-images.js";
export * from "./workbench-prompt.js";
export * from "./workbench-question.js";
export * from "./workspace-imports.js";
