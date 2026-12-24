import * as c from "@werkli/contracts";
import { z } from "zod";

const string = z.string();
const number = z.number();
const boolean = z.boolean();
const object = z.object;
const jsonObject = z.record(string, z.unknown());
const optionalString = string.optional();
const nullableString = string.nullable();
const actor = c.actorSchema;
const penpotLogin = object({
  email: string,
  password: nullableString,
  baseUrl: string,
});
const sourceResponse = object({ source: c.penpotSourceSchema });
const deleted = object({ deleted: z.literal(true) });
const repeatedText = z.union([string, z.array(string)]).optional();
const designObject = object({
  penpotSourceId: string,
  penpotObjectId: string,
  objectKind: string,
  objectName: string,
  sourceUrl: string,
});
const designLink = designObject.extend({
  id: string,
  storyArtifactId: string,
  artifactRevision: nullableString,
  pinnedSnapshotId: nullableString,
});
const view = z.looseObject({
  ...c.workbenchSnapshotCursorSchema.shape,
  busy: boolean,
  compacting: boolean.optional(),
  streamingText: string,
  queuedInputs: number,
  pendingQuestions: z.array(c.pendingQuestionSchema),
  activeTools: z.array(c.interactiveActiveToolSchema),
  nestedTools: z.array(c.interactiveNestedToolSchema).optional(),
  retry: c.interactiveGenerationRetrySchema.nullish(),
  runFailure: c.interactiveRunFailureSchema.nullish(),
  compactionFailure: c.interactiveCompactionFailureSchema.nullish(),
  contextUsage: c.interactiveContextUsageSchema.nullish(),
  beforeEntryId: nullableString,
  hasEarlier: boolean,
  items: z.array(c.interactiveTranscriptItemSchema),
});
const diff = z.looseObject({
  changedFiles: z.array(object({ status: string, path: string })),
  hasUncommittedChanges: z.boolean().optional(),
  baseSha: nullableString.optional(),
  diff: string,
  headSha: nullableString,
});
const eventCursor = z.looseObject({ "last-event-id": optionalString });
const sse = {
  content: { "text/event-stream": { schema: string } },
  description: "Server-sent event stream",
};
const binary = {
  content: { "application/octet-stream": { schema: string } },
  description: "Verified command artifact bytes",
};

const reviewSource = c.codeReviewSourceQuerySchema.shape;
export type ReviewSource = Pick<
  z.infer<typeof reviewRunRequestSchema>,
  keyof typeof reviewSource
>;
export const reviewDiffQuerySchema = object({
  threadId: c.idSchema.optional(),
  expectedPullRequestUrl: optionalString,
  ...reviewSource,
  expectedHeadRevision: c.commitShaSchema.optional(),
});
export const reviewRunRequestSchema = object({
  retryRequestId: z.string().uuid().optional(),
  recheckReviewId: z.string().uuid().optional(),
  recheckFindingId: z.string().uuid().optional(),
  expectedHeadRevision: c.commitShaSchema.optional(),
  ...reviewSource,
  analysisSessionId: optionalString,
  mode: z.enum(["human", "agent"]).optional(),
  agentProfileId: optionalString,
  model: optionalString,
  pullRequestNumber: number.int().positive().optional(),
  expectedPullRequestUrl: optionalString,
});

export const mergePullRequestRequestSchema = object({
  recordHostMerge: boolean.optional(),
  connectionId: c.idSchema,
  sourceGeneration: z.number().int().positive(),
  expectedHeadRevision: c.commitShaSchema,
  strategy: optionalString,
  deleteBranch: boolean.optional(),
  expectedPullRequestUrl: string,
});

export const implementationRequestSchema = z.strictObject({
  ...c.changeStoryDeliverySchema.pick({ path: true, baseRevision: true }).shape,
  connectionId: c.idSchema,
  sourceGeneration: z.number().int().positive(),
  number: z.number().int().positive().max(2147483647),
  unlink: c.idSchema.optional(),
});

export const pullRequestsQuerySchema = object({
  ...reviewSource,
  delivery: z.literal("true").optional(),
  include: z.coerce.number().int().positive().optional(),
  storyPath: z
    .preprocess(
      (value) => (typeof value === "string" ? [value] : value),
      z.array(z.string().min(1)),
    )
    .optional(),
  storyRevision: c.commitShaSchema.optional(),
  historical: z.literal("true").optional(),
});

export const createWorkbenchRequestSchema = object({
  codingRequestId: c.idSchema.optional(),
  finding: c.findingRequestSchema.optional(),
  repositoryId: c.idSchema.optional(),
  expectedRevision: c.commitShaSchema.optional(),
  sourceGeneration: z.number().int().positive().optional(),
  title: optionalString,
  prompt: optionalString,
  ...c.workbenchStorySelectionSchema.shape,
  agentProfileId: optionalString,
  model: optionalString,
  branch: optionalString,
  permissionMode: c.workbenchPermissionModeSchema.optional(),
});

export const continueAnalysisRequestSchema = createWorkbenchRequestSchema
  .pick({
    repositoryId: true,
    prompt: true,
    agentProfileId: true,
    permissionMode: true,
  })
  .extend({ requestId: c.idSchema.optional() });

export const workbenchThreadListQuerySchema = object({
  active: z.literal("true").optional(),
  cursor: z
    .string()
    .min(1)
    .max(128)
    .optional()
    .describe(
      `Continuation from the previous page's ${c.workbenchThreadNextCursorHeader} response header. The final page omits this header.`,
    ),
  scheduled: z.enum(["true", "false"]).optional(),
  storyArtifactId: z.string().min(1).optional(),
  storyPath: z.string().min(1).optional(),
});

type HttpContract = {
  consumes?: string[];
  deprecated?: boolean;
  body?: z.ZodType;
  querystring?: z.ZodType;
  headers?: z.ZodType;
  response: Record<
    number,
    | z.ZodType
    | { content: Record<string, { schema: z.ZodType }>; description: string }
  >;
};
function response(
  code: number,
  schema: z.ZodType | typeof sse | typeof binary,
  body?: z.ZodType,
): HttpContract {
  return { response: { [code]: schema }, ...(body && { body }) };
}
function read(schema: z.ZodType, querystring?: z.ZodType): HttpContract {
  return { ...response(200, schema), ...(querystring && { querystring }) };
}
const noContent = response(204, z.null());
const skillReview = object({ reviewUrl: z.url() });
const skillChangeCounts = {
  created: number,
  updated: number,
  unchanged: number,
};
const bulkImportResult = object({
  ...skillChangeCounts,
  source: string,
  ref: string,
  total: number,
  failed: z.array(object({ skillPath: string, reason: string })),
});
const syncLockResult = object({
  ...skillChangeCounts,
  failed: z.array(object({ name: string, reason: string })),
});
function skillPublication(
  contract: HttpContract,
  review: z.ZodType = skillReview,
): HttpContract {
  return {
    ...contract,
    response: { ...contract.response, 202: review },
  };
}
const session = c.analysisSessionResponseSchema;
export const artifactValidationQuery = object({
  artifactId: z.string().min(1).max(255).optional(),
});
export const analysisHistoryResponse = object({
  sessions: c.analysisSessionSchema.array(),
});
export const historyQuery = object({
  beforeNumber: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});
export const analysisHistoryQuery = historyQuery.extend(
  artifactValidationQuery.shape,
);
const stream = { ...response(200, sse), headers: eventCursor };
const accountQuery = object({ workspaceId: optionalString });
const commandReview = response(
  200,
  object({
    review: c.commandReceiptSchema.shape.review.unwrap().extend({
      commandId: string,
      policyDecisionId: string,
      commandDigest: string,
    }),
  }),
  c.commandReviewRequestSchema.optional(),
);
const rpcId = z.union([string, number, z.null()]);
const rpcResponse = object({
  jsonrpc: z.literal("2.0"),
  id: rpcId,
  result: z.unknown().optional(),
  error: object({ code: number, message: string }).optional(),
});
const internalVerification = {
  200: c.commandVerificationResponseSchema,
  403: object({ verified: z.literal(false) }),
};

const scheduleWebhookHeaders = z.looseObject({
  "x-werkli-timestamp": string,
  "x-werkli-delivery": string,
  "x-werkli-signature": string,
});
export const publicContracts: Record<string, HttpContract> = {
  "GET /api/public/projects/:projectId": {
    response: {
      200: {
        content: { "text/html": { schema: string } },
        description: "Published project progress",
      },
      404: z.null().describe("Project not found"),
    },
  },
  "GET /api/public/stories/:storyId": {
    querystring: c.publicStoryQuerySchema,
    response: {
      200: {
        content: { "text/html": { schema: string } },
        description: "Published Story",
      },
      404: z.null().describe("Story or revision not found"),
    },
  },
  "GET /api/public/stories/:storyId/:revision/attachments/:index": {
    response: {
      200: {
        content: {
          "text/plain": { schema: string },
          "image/png": { schema: string },
        },
        description: "Reviewed Story attachment",
      },
      404: z.null().describe("Attachment not found"),
    },
  },
  "GET /health/live": read(c.healthSchema),
  "POST /api/webhooks/schedules/:workspaceId/:scheduleId/deliver": {
    ...response(200, c.webhookDeliverySchema, z.unknown()),
    headers: scheduleWebhookHeaders,
  },
  "POST /api/webhooks/schedules/:workspaceId/:scheduleId/preview": {
    ...response(200, object({ accepted: z.literal(true) }), z.unknown()),
    headers: scheduleWebhookHeaders,
  },
  "GET /health/ready": {
    response: { 200: c.healthSchema, 503: c.healthSchema },
  },
  "POST /api/webhooks/git-forge/:webhookId": {
    ...response(202, object({ accepted: z.literal(true) }), z.unknown()),
    headers: z.looseObject({
      "x-forgejo-delivery": optionalString,
      "x-forgejo-event": optionalString,
      "x-forgejo-signature": optionalString,
      "x-github-delivery": optionalString,
      "x-github-event": optionalString,
      "x-hub-signature-256": optionalString,
      "x-gitlab-event": optionalString,
      "x-gitlab-event-uuid": optionalString,
      "x-gitlab-webhook-uuid": optionalString,
      "x-gitlab-token": optionalString,
    }),
  },
  "POST /api/webhooks/penpot/:webhookId/:secret": {
    ...noContent,
    body: jsonObject,
  },
  "HEAD /api/webhooks/penpot/:webhookId/:secret": noContent,
  "GET /api/auth/signup": read(c.signupOptionsSchema),
  "GET /api/auth/handle": read(c.handleSuggestionSchema),
  "POST /api/auth/signup/oidc": response(
    200,
    c.oidcSignupResultSchema,
    c.completeOidcSignupSchema,
  ),
  "POST /api/auth/signup/request": response(
    204,
    z.null(),
    c.requestSignupSchema,
  ),
  "POST /api/auth/signup/verify": response(204, z.null(), c.verifySignupSchema),
  "POST /api/auth/login": response(200, c.sessionSchema, c.loginSchema),
  "GET /api/auth/options": read(c.loginOptionsSchema),
  "GET /api/auth/oidc/start": {
    ...response(302, z.null()),
    querystring: c.oidcStartSchema,
  },
  "GET /api/auth/oidc/callback": response(302, z.null()),
  "GET /api/auth/github/start": response(302, z.null()),
  "GET /api/auth/github/callback": response(302, z.null()),
  "POST /api/account/github/link": response(
    200,
    object({ url: string }),
    c.confirmGithubSchema,
  ),
  "POST /api/account/github/unlink": {
    ...noContent,
    body: c.unlinkGithubSchema,
  },
  "POST /api/auth/logout": noContent,
  "GET /api/session": read(c.sessionSchema),
  "GET /api/agentsview/access": read(object({ workspaceId: c.idSchema })),
  "POST /api/session/impersonation/stop": response(200, c.sessionSchema),
  "GET /api/account/theme": read(c.accountThemeSchema),
  "GET /api/account/federation": read(c.personalIdentitySchema),
  "POST /api/account/federation/following": response(
    200,
    c.remoteWorkspaceSchema,
    c.workspaceLookupSchema,
  ),
  "GET /api/account/federation/following": read(c.followingSchema),
  "POST /api/account/federation/withdraw": response(
    204,
    z.null(),
    c.withdrawReplySchema,
  ),
  "POST /api/account/federation/replies": response(
    200,
    object({ id: c.idSchema }),
    c.sendRemoteReplySchema,
  ),
  "PUT /api/account/federation/following": response(
    200,
    c.followingSchema,
    c.changeFollowingSchema,
  ),
  "PUT /api/account/federation": response(
    200,
    c.personalIdentitySchema,
    c.changePersonalIdentitySchema,
  ),
  "GET /api/account/diff-preferences": read(c.diffPreferencesSchema),
  "PATCH /api/account/diff-preferences": response(
    200,
    c.diffPreferencesSchema,
    c.updateDiffPreferencesSchema,
  ),
  "GET /api/account/diff-seen/:comparisonKey": read(c.diffSeenSchema),
  "PUT /api/account/diff-seen/:comparisonKey": response(
    200,
    c.updateDiffSeenSchema,
    c.updateDiffSeenSchema,
  ),
  "GET /api/account/story-notifications": read(z.array(c.publicStorySchema)),
  "PUT /api/account/story-notifications/:storyId": {
    response: {
      ...noContent.response,
      404: z.null().describe("Story not found"),
    },
  },
  "GET /api/account/suggestions/:revision": read(c.documentSuggestionSchema),
  "POST /api/account/suggestions/:revision": response(
    200,
    c.documentSuggestionSchema,
    c.editSuggestionSchema,
  ),
  "DELETE /api/account/story-notifications/:storyId": noContent,
  "PATCH /api/account/theme": response(
    200,
    c.accountThemeSchema,
    c.updateThemePreferenceSchema,
  ),
  "PATCH /api/account/avatar": response(
    200,
    object({ avatarUrl: nullableString }),
    c.updateAvatarSchema,
  ),
  "PATCH /api/account/profile": response(
    200,
    object({ name: string }),
    c.updateAccountProfileSchema,
  ),
  "POST /api/account/delete": { ...noContent, body: c.deleteAccountSchema },
  "POST /api/account/password": {
    ...noContent,
    body: c.changeAccountPasswordSchema,
  },
  "GET /api/account/identities": read(c.accountIdentitiesResponseSchema),
  "POST /api/runner-devices/pair": response(
    200,
    c.runnerPairingSchema,
    c.pairRunnerSchema,
  ),
  "POST /api/account/runners": { ...noContent, body: c.confirmRunnerSchema },
  "POST /api/runner-devices/worktrees": {
    ...noContent,
    body: c.claimRunnerWorktreeSchema,
  },
  "POST /api/runner-devices/worktrees/finish": {
    ...noContent,
    body: c.finishRunnerWorktreeSchema,
  },
  "GET /api/account/runners": read(c.personalRunnersSchema),
  "POST /api/account/runners/:runnerId/limits": {
    ...noContent,
    body: c.changeRunnerLimitsSchema,
  },
  "POST /api/account/runners/:runnerId/workspaces": {
    ...noContent,
    body: c.organizationRunnerAccessSchema,
  },
  "DELETE /api/account/runners/:runnerId": noContent,
  "POST /api/runner-devices/connect": response(
    200,
    c.runnerLeaseSchema,
    c.runnerPulseSchema,
  ),
  "GET /api/account/penpot": read(
    c.userPenpotAccountResponseSchema,
    accountQuery,
  ),
  "POST /api/account/penpot/provision": {
    ...response(
      200,
      object({
        account: c.userPenpotAccountSchema,
        teamAccess: boolean,
        credentials: penpotLogin.nullable(),
      }),
      c.provisionUserPenpotSchema.optional(),
    ),
    querystring: accountQuery,
  },
  "PUT /api/account/penpot": response(
    200,
    object({ account: c.userPenpotAccountSchema }),
    c.savePenpotConnectionSchema,
  ),
  "POST /api/account/penpot/credentials": read(penpotLogin),
  "GET /api/organizations": read(c.organizationListSchema),
  "DELETE /api/organizations/:organizationId": response(200, deleted),
  "PUT /api/organizations/:organizationId/members": response(
    200,
    object({ updated: z.literal(true) }),
    c.changeOrganizationRoleSchema,
  ),
  "POST /api/organizations": response(
    201,
    c.organizationSchema,
    c.createOrganizationSchema,
  ),
  "GET /api/workspace-invitations": read(z.array(c.workspaceInvitationSchema)),
  "GET /api/workspaces": read(z.array(c.workspaceSchema)),
  "GET /api/owned-workspaces": read(z.array(c.ownedWorkspaceSchema)),
  "POST /api/workspaces": response(
    201,
    c.workspaceSchema,
    c.createWorkspaceSchema,
  ),
  "GET /api/admin/invitations": read(c.invitationPolicySchema),
  "PUT /api/admin/invitations/policy": response(
    204,
    z.null(),
    c.invitationPolicySchema,
  ),
  "GET /api/admin/auth/registration": read(c.registrationPolicySchema),
  "GET /api/admin/auth/signup": read(c.invitationPolicySchema),
  "PUT /api/admin/auth/signup": response(
    204,
    z.null(),
    c.invitationPolicySchema,
  ),
  "PUT /api/admin/auth/registration": response(
    200,
    c.registrationPolicySchema,
    c.saveRegistrationPolicySchema,
  ),
  "GET /api/admin/auth/oidc": read(c.adminOidcProviderSchema),
  "PUT /api/admin/auth/oidc": response(
    200,
    c.adminOidcProviderSchema,
    c.saveAdminOidcProviderSchema,
  ),
  "DELETE /api/admin/auth/oidc": noContent,
  "GET /api/discussions/:storyId": read(c.discussionSchema),
  "POST /api/discussions/:storyId": response(
    201,
    z.object({ approved: z.boolean() }),
    c.postCommentSchema,
  ),
  "POST /api/discussions/:storyId/moderation": response(
    204,
    z.null(),
    c.moderateDiscussionSchema,
  ),
  "POST /api/reports": response(204, z.null(), c.submitReportSchema),
  "GET /api/admin/federation/pause": read(c.federationPauseSchema),
  "PUT /api/admin/federation/pause": response(
    200,
    c.federationPauseSchema,
    c.changeFederationPauseSchema,
  ),
  "GET /api/admin/federation/blocks": read(c.federationBlocksSchema),
  "PUT /api/admin/federation/blocks": response(
    200,
    c.federationBlocksSchema,
    c.changeFederationBlockSchema,
  ),
  "GET /api/admin/reports": read(z.array(c.abuseReportSchema)),
  "GET /api/admin/suspensions": read(z.array(c.moderationScopeSchema)),
  "POST /api/admin/suspensions": response(
    204,
    z.null(),
    c.changeSuspensionSchema,
  ),
  "POST /api/admin/reports/:reportId/decision": response(
    204,
    z.null(),
    c.reportDecisionSchema,
  ),
  "GET /api/admin/users": read(c.adminUsersResponseSchema),
  "POST /api/admin/users": response(
    201,
    c.adminUserSchema,
    c.createAdminUserSchema,
  ),
  "PATCH /api/admin/users/:userId": response(
    200,
    c.adminUserSchema,
    c.updateAdminUserSchema,
  ),
  "POST /api/admin/users/:userId/oidc-identities": response(
    201,
    c.adminUserOidcIdentitySchema,
    c.linkOidcIdentitySchema,
  ),
  "POST /api/admin/users/:userId/oidc-identities/unlink": {
    ...noContent,
    body: c.unlinkOidcIdentitySchema,
  },
  "POST /api/admin/users/:userId/impersonate": response(
    200,
    c.sessionSchema,
    c.startImpersonationSchema.optional(),
  ),
  "POST /api/system/workspaces/:workspaceId/provisioning/retry": response(
    202,
    object({ workspaceId: string, operationId: string, status: string }),
  ),
  "POST /api/system/workspaces/:workspaceId/worktrees/cleanup": response(
    200,
    object({ removed: z.array(c.idSchema) }),
    object({}).strict(),
  ),
  "POST /api/internal/command-policy-decisions/:decisionId/verify": {
    body: c.commandVerificationRequestSchema,
    response: internalVerification,
  },
  "POST /api/internal/command-policy-decisions/:decisionId/consume-private": {
    body: c.commandVerificationRequestSchema,
    response: {
      200: object({ bytes: z.base64() }),
      403: internalVerification[403],
    },
  },
  "POST /api/internal/command-policy-decisions/:decisionId/claim-workbench": {
    body: c.commandVerificationRequestSchema,
    response: internalVerification,
  },
  "POST /api/internal/command-policy-decisions/:decisionId/verify-preparation":
    {
      body: c.commandPreparationVerificationSchema,
      response: internalVerification,
    },
  "POST /api/internal/schedules/runs/:runId/execute": {
    response: {
      200: object({
        executed: z.literal(true),
        threadId: c.idSchema.nullable(),
        run: c.scheduleRunSummarySchema,
      }),
      403: object({ executed: z.literal(false) }),
      500: object({ executed: z.literal(false), error: string }),
    },
  },
  "POST /api/internal/workbench/watches/check": {
    response: {
      200: object({ checked: z.literal(true) }),
      403: object({ checked: z.literal(false) }),
    },
  },
  "POST /api/internal/workbench/commands/:commandId/notify": {
    response: {
      200: object({
        notified: z.literal(true),
        delivered: z.boolean(),
        status: string,
      }),
      403: object({
        notified: z.literal(false),
        delivered: z.literal(false),
      }),
      500: object({
        notified: z.literal(false),
        delivered: z.literal(false),
        error: string,
      }),
    },
  },
};

export const workspaceContracts: Record<string, HttpContract> = {
  "GET /personal-runners": read(c.personalRunnerChoicesSchema),
  "POST /personal-runners/worktrees": response(
    200,
    c.runnerWorktreeSchema,
    c.requestRunnerWorktreeSchema,
  ),
  "POST /personal-runners/grants": {
    ...noContent,
    body: c.personalRunnerGrantSchema,
  },
  "DELETE /personal-runners/grants/:grantId": noContent,
  "POST /personal-runners/preference": {
    ...noContent,
    body: c.personalRunnerPreferenceSchema,
  },
  "PATCH /": response(200, c.workspaceSchema, c.updateWorkspaceSchema),
  "DELETE /": response(200, c.ownedWorkspaceSchema),
  "POST /recover": response(200, c.ownedWorkspaceSchema),
  "GET /members": read(z.array(c.workspaceMemberSchema)),
  "GET /member-identities": read(
    z.array(c.actorSchema.extend({ handle: z.string().nullable() })),
  ),
  "POST /member-options": response(
    200,
    z.array(c.memberOptionSchema),
    c.memberSearchSchema,
  ),
  "POST /invitations": { ...noContent, body: c.addWorkspaceMemberSchema },
  "POST /invitations/revoke": {
    ...noContent,
    body: c.revokeWorkspaceInvitationSchema,
  },
  "POST /invitations/:invitationId/accept": noContent,
  "POST /members": response(
    201,
    c.workspaceMemberSchema,
    c.addWorkspaceMemberSchema,
  ),
  "PATCH /members/:memberId": response(
    200,
    c.workspaceMemberSchema,
    c.updateWorkspaceMemberSchema,
  ),
  "DELETE /members/:memberId": noContent,
  "GET /modules/:module": read(c.workspaceModuleResponseSchema),
  "GET /events": stream,
  "POST /git-forge/test": response(
    200,
    c.gitForgeAccountSchema,
    c.testGitForgeConnectionSchema,
  ),
  "PUT /git-forge": response(
    200,
    c.gitForgeConnectionSchema,
    c.saveGitForgeConnectionSchema,
  ),
  "GET /git-forge": read(c.gitForgeConnectionSchema),
  "GET /git-forge/exhausted-reviews": read(
    z.array(
      c.gitForgeWebhookDeliveryKeySchema
        .pick({ deliveryId: true })
        .extend({ provider: c.gitForgeProviderSchema }),
    ),
  ),
  "DELETE /git-forge": noContent,
  "PUT /git-forge/personal": response(
    200,
    c.gitForgeAccountSchema,
    c.saveGitForgeConnectionSchema,
  ),
  "DELETE /git-forge/personal": noContent,
  "GET /command-access-policy": read(c.commandAccessPolicySchema),
  "GET /storage": read(c.workspaceStorageSchema),
  "GET /web-search": read(c.webSearchSettingsSchema),
  "PUT /web-search": response(
    200,
    c.webSearchSettingsSchema,
    c.changeWebSearchSchema,
  ),
  "GET /remote-connections": read(z.array(c.remoteConnectionSchema)),
  "POST /remote-connections": response(
    201,
    c.remoteConnectionSchema,
    c.createRemoteConnectionSchema,
  ),
  "PATCH /remote-connections/:connectionId": response(
    200,
    z.union([c.remoteConnectionSchema, deleted]),
    c.changeRemoteConnectionSchema,
  ),
  "PUT /command-access-policy": response(
    200,
    c.commandAccessPolicySchema,
    c.commandAccessPolicySchema,
  ),
  "GET /git-forge/project": read(c.projectScopeSchema),
  "GET /git-forge/repositories": read(
    z.array(c.gitForgeRepositorySummarySchema),
  ),
  "POST /git-forge/repositories": response(
    202,
    c.repositoryConnectionSchema,
    c.gitForgeRepositorySelectionSchema,
  ),
  "GET /repositories": read(z.array(c.repositoryConnectionSchema)),
  "GET /requirements/:stableId/revisions": read(
    z.array(c.runnerCheckoutSchema.shape.revision),
  ),
  "GET /context-evidence": read(
    object({
      path: string,
      revision: string,
      artifact: object({ properties: jsonObject, markdown: string }).nullable(),
    }),
    object({
      connectionId: c.idSchema,
      revision: c.runnerCheckoutSchema.shape.revision,
      path: string.min(1),
    }),
  ),
  "POST /requirements/:stableId/impact": response(
    200,
    c.requirementImpactSchema,
    c.requirementImpactSelectionSchema,
  ),
  "PUT /repositories/:kind": response(
    202,
    c.repositoryConnectionSchema,
    c.saveRepositoryConnectionSchema,
  ),
  "DELETE /repositories/:kind": {
    ...noContent,
    querystring: c.removeRepositoryQuerySchema,
  },
  "PUT /repositories/:kind/description": {
    ...noContent,
    body: c.updateRepositoryDescriptionSchema,
  },
  "POST /repositories/:kind/synchronize": response(
    202,
    c.repositoryConnectionSchema,
  ),
  "GET /repositories/:kind/revisions": read(
    z.array(c.repositoryRevisionSchema),
  ),
  "GET /code": read(
    c.codeSearchCollectionSchema,
    object({
      q: optionalString,
      directory: optionalString,
      connectionId: optionalString,
      sourceGeneration: optionalString,
      revision: optionalString,
    }),
  ),
  "GET /code/mentions": read(
    c.codeMentionCollectionSchema,
    object({
      q: optionalString,
      limit: optionalString,
      threadId: c.idSchema.optional(),
    }),
  ),
  "GET /code/file": read(
    c.applicationFileDetailSchema,
    object({
      connectionId: string,
      sourceGeneration: string,
      revision: string,
      path: string,
    }),
  ),
  "GET /public-project": read(c.publicProjectSchema.nullable()),
  "POST /public-project": response(
    200,
    c.publicProjectSchema,
    c.publishProjectSchema,
  ),
  "DELETE /public-project/:revision": noContent,
  "GET /public-stories": read(z.array(c.publicStorySchema)),
  "GET /federation/pause": read(c.federationPauseSchema),
  "PUT /federation/pause": response(
    200,
    c.federationPauseSchema,
    c.changeFederationPauseSchema,
  ),
  "GET /federation/blocks": read(c.federationBlocksSchema),
  "PUT /federation/blocks": response(
    200,
    c.federationBlocksSchema,
    c.changeFederationBlockSchema,
  ),
  "GET /federation": read(c.federationStatusSchema),
  "GET /federation/stories/posts/removals": read(c.storyRemovalsSchema),
  "POST /federation/stories/posts/removals": response(
    200,
    c.storyRemovalsSchema,
    c.changeStoryRemovalSchema,
  ),
  "GET /federation/stories/:storyId": read(c.storyShareSchema),
  "POST /federation/stories/:storyId": response(
    200,
    c.storyShareSchema,
    c.approveStoryShareSchema,
  ),
  "PUT /federation": response(
    200,
    c.federationStatusSchema,
    c.changeFederationSchema,
  ),
  "GET /suggestion-policy": read(c.suggestionPolicySchema),
  "GET /suggestions": read(c.reviewSuggestionSchema.array()),
  "POST /suggestions": response(204, z.null(), c.decideSuggestionSchema),
  "PUT /suggestion-policy": response(
    200,
    c.suggestionPolicySchema,
    c.changeSuggestionPolicySchema,
  ),
  "DELETE /public-stories/:storyId/:revision": noContent,
  "POST /public-stories": response(
    200,
    c.publicStorySchema,
    c.publishStorySchema,
  ),
  "POST /publication-preview": response(
    200,
    c.publicationPreviewSchema,
    c.publicationPreviewInputSchema,
  ),
  "POST /gap-scans": response(202, c.gapScanSchema, c.startGapScanSchema),
  "GET /gap-scans": read(c.gapScanHistorySchema),
  "POST /gap-scans/:scanId/cancel": response(200, c.gapScanSchema),
  "POST /gap-scans/:scanId/retry": response(202, c.gapScanSchema),
  "POST /gap-scans/preview": response(
    200,
    c.gapScanSelectionSchema,
    c.gapScanRequestSchema,
  ),
  "GET /gap-scans/:scanId": read(c.gapScanSchema),
  "GET /gaps": read(
    c.gapCollectionSchema,
    object({ scanId: c.idSchema.optional() }),
  ),
  "POST /gaps": response(201, c.gapReceiptSchema, c.reportGapSchema),
  "GET /gap-assignees": read(c.gapMembersSchema),
  "POST /gaps/:gapId/actions": response(
    200,
    c.gapReceiptSchema,
    c.gapActionSchema,
  ),
  "GET /artifacts": read(
    c.artifactCollectionSchema,
    object({
      storyWork: z.literal("true").optional(),
      feature: optionalString,
      q: optionalString,
      type: repeatedText,
      status: repeatedText,
      owner: repeatedText,
      capability: repeatedText,
    }),
  ),
  "GET /artifact": read(
    c.artifactDetailSchema,
    object({ path: string, revision: optionalString }),
  ),
  "GET /artifacts/:artifactId/neighborhood": read(
    c.artifactNeighborhoodSchema,
    object({ depth: optionalString, type: repeatedText }),
  ),
  "GET /stories/view": read(c.storyViewSchema),
  "POST /stories/priority": response(
    200,
    c.storyPrioritySchema,
    c.reorderStorySchema,
  ),
  "PUT /stories/view": response(200, c.storyViewSchema, c.storyViewSchema),
  "POST /stories/retry-review": response(
    204,
    z.null(),
    c.changeStoryDeliverySchema.pick({ path: true }),
  ),
  "POST /stories/delivery": response(
    200,
    c.bulkStoryResultSchema.extend({
      placementVersion: c.storyPrioritySchema.shape.version.optional(),
    }),
    c.changeStoryDeliverySchema,
  ),
  "POST /stories/bulk-edit": response(
    200,
    c.bulkStoryResultSchema,
    c.bulkStoryEditSchema,
  ),
  "GET /stories/drafts": read(c.storyDraftCollectionSchema),
  "POST /stories/drafts": response(
    201,
    c.contextDraftSchema,
    c.createStoryDraftSchema,
  ),
  "GET /drafts": read(
    c.contextDraftCollectionSchema,
    historyQuery.extend({ type: repeatedText, status: repeatedText }),
  ),
  "POST /drafts": {
    ...response(201, c.contextDraftSchema, c.createContextDraftSchema),
    headers: z.looseObject({
      "x-werkli-story-autosave": z
        .literal("1")
        .optional()
        .describe("Reject a second shared edit of the same published story."),
    }),
  },
  "POST /impact-reports/drafts": response(
    201,
    c.contextDraftSchema,
    c.impactReportDraftSchema,
  ),
  "POST /implementation-plans": response(
    201,
    c.contextDraftSchema,
    c.startImplementationPlanSchema,
  ),
  "GET /drafts/:draftId": read(c.contextDraftSchema),
  "PATCH /drafts/:draftId": response(
    200,
    c.contextDraftSchema,
    c.updateContextDraftSchema,
  ),
  "POST /drafts/:draftId/preview": read(c.contextDraftPreviewSchema),
  "POST /changes/preview": response(
    200,
    c.contextDraftPreviewSchema,
    c.contextChangeSchema,
  ),
  "POST /changes/rebase": response(
    200,
    object({
      baseRevision: string,
      existing: z.boolean(),
      reviewUpdate: c.contextChangeSchema.shape.reviewUpdate,
      artifact: c.draftArtifactInputSchema,
      conflicts: z.array(c.contextDraftConflictSchema),
    }),
    c.contextChangeSchema,
  ),
  "POST /changes/authoring-context": response(
    200,
    c.authoringContextSchema,
    c.authoringContextInputSchema,
  ),
  "POST /changes/suggest": response(
    200,
    c.proposedChangesSchema,
    c.suggestChangesSchema,
  ),
  "POST /changes/draft-story": response(
    200,
    c.draftStoryResponseSchema,
    c.storyNotesSchema,
  ),
  "POST /changes/draft-document": response(
    200,
    c.draftDocumentResponseSchema,
    c.documentNotesSchema,
  ),
  "POST /changes/ai-review-input": response(
    201,
    object({ id: string, updatedAt: string }),
    c.contextChangeSchema,
  ),
  "POST /changes/submit": response(
    202,
    c.contextDraftSchema,
    c.submitContextChangeSchema,
  ),
  "GET /changes/submissions/:requestId": read(
    object({
      number: z.number().int().positive(),
    }),
  ),
  "POST /drafts/:draftId/check-source": response(202, c.contextDraftSchema),
  "POST /drafts/:draftId/publish": response(
    202,
    c.contextDraftSchema,
    c.publishContextDraftSchema,
  ),
  "POST /drafts/:draftId/rebase": response(
    200,
    c.contextDraftSchema,
    object({ resolution: c.resolveContextDraftSchema.optional() }).optional(),
  ),
  "POST /drafts/:draftId/resolve": response(
    200,
    c.contextDraftSchema,
    c.resolveContextDraftSchema,
  ),
  "POST /drafts/:draftId/abandon": {
    ...read(c.contextDraftSchema),
    headers: z.looseObject({
      "if-match": z
        .string()
        .optional()
        .describe(
          "Required for stories. Send the quoted updatedAt value of the changes to discard.",
        ),
    }),
  },
  "POST /drafts/:draftId/ai-review": response(
    202,
    c.queuedDraftReviewSchema,
    c.draftAiReviewRequestSchema.optional(),
  ),
  "POST /drafts/:draftId/ai-review/preflight": response(
    200,
    c.featureReviewPreflightSchema,
    c.draftAiReviewRequestSchema.omit({ preflightDigest: true }).optional(),
  ),
  "GET /drafts/:draftId/ai-review": response(200, c.retainedDraftReviewSchema),
  "GET /analysis-sessions": read(analysisHistoryResponse, analysisHistoryQuery),
  "POST /analysis-sessions": response(
    202,
    session,
    c.createAnalysisSessionRequestSchema,
  ),
  "GET /analysis-sessions/:sessionId": read(
    session.extend({
      findings: z.array(c.analysisSessionFindingSchema),
      events: z.array(c.analysisSessionEventSchema),
      commands: z.array(c.commandReceiptSchema),
      canRetryValidation: boolean.optional(),
    }),
    artifactValidationQuery,
  ),
  "POST /analysis-sessions/:sessionId/cancel": response(
    200,
    session,
    c.cancelAnalysisSessionRequestSchema.optional(),
  ),
  "POST /analysis-sessions/:sessionId/retry": response(
    202,
    session,
    c.retryAnalysisSessionRequestSchema.optional(),
  ),
  "POST /analysis-sessions/:sessionId/commands/:commandId/approve":
    commandReview,
  "POST /analysis-sessions/:sessionId/commands/:commandId/destination":
    response(
      200,
      object({ destination: c.commandDestinationSchema }),
      c.requestCommandDestinationSchema,
    ),
  "POST /analysis-sessions/:sessionId/commands/:commandId/secret": response(
    200,
    object({ secretName: c.commandSecretNameSchema }),
    c.requestCommandSecretSchema,
  ),
  "POST /analysis-sessions/:sessionId/commands/:commandId/deny": commandReview,
  "POST /analysis-sessions/:sessionId/commands/:commandId/private-request":
    response(
      200,
      object({ purpose: c.requestPrivateValueSchema.shape.purpose }),
      c.requestPrivateValueSchema,
    ),
  "GET /analysis-sessions/:sessionId/commands/:commandId/artifacts/:name":
    response(200, binary),
  "GET /penpot": read(c.penpotConnectionResponseSchema),
  "PUT /penpot": response(
    200,
    c.penpotConnectionResponseSchema,
    c.savePenpotConnectionSchema,
  ),
  "DELETE /penpot": noContent,
  "POST /penpot/built-in": response(200, c.penpotConnectionResponseSchema),
  "POST /penpot/test": response(
    200,
    object({ account: c.penpotAccountSchema }),
    c.testPenpotConnectionSchema,
  ),
  "GET /penpot/sources": read(c.penpotSourcesResponseSchema),
  "POST /penpot/sources": response(
    202,
    sourceResponse,
    c.addPenpotSourceSchema,
  ),
  "DELETE /penpot/sources/:sourceId": noContent,
  "POST /penpot/sources/:sourceId/synchronize": response(202, sourceResponse),
  "GET /penpot/sources/:sourceId/snapshots": read(
    c.penpotSnapshotsResponseSchema,
  ),
  "POST /penpot/webhook": read(c.penpotWebhookResponseSchema),
  "GET /skills": read(
    z.array(c.agentSkillSchema),
    object({ useCase: optionalString }),
  ),
  "POST /skills": skillPublication(
    response(201, c.agentSkillSchema, c.createAgentSkillSchema),
  ),
  "PATCH /skills/:skillId": skillPublication(
    response(200, c.agentSkillSchema, c.updateAgentSkillSchema),
  ),
  "DELETE /skills/:skillId": skillPublication({
    ...noContent,
    querystring: c.deleteAgentSkillQuerySchema,
  }),
  "POST /skills/import": skillPublication(
    response(201, c.agentSkillSchema, c.importAgentSkillSchema),
  ),
  "POST /skills/discover": response(
    200,
    object({
      source: string,
      ref: string,
      subpath: string,
      skills: z.array(
        object({
          skillPath: string,
          slug: string,
          directory: string,
          alreadyImported: boolean,
        }),
      ),
    }),
    object({ reference: string, subpath: optionalString }),
  ),
  "POST /skills/import-bulk": skillPublication(
    response(
      201,
      bulkImportResult,
      object({
        reference: string,
        subpath: optionalString,
        skillPaths: z.array(string).optional(),
        useCases: z.array(c.agentSkillUseCaseSchema).min(1),
        enabled: boolean.optional(),
      }),
    ),
    bulkImportResult.extend(skillReview.shape),
  ),
  "POST /skills/:skillId/refresh": skillPublication(
    read(object({ updated: boolean, skill: c.agentSkillSchema })),
  ),
  "POST /skills/sync-lock": skillPublication(
    response(200, syncLockResult, c.syncSkillsLockSchema.optional()),
    syncLockResult.extend(skillReview.shape),
  ),
  "GET /skills/reviews": read(
    object({
      reviews: z.array(
        object({
          number: z.number(),
          url: z.url(),
          state: z.enum([
            "open",
            "closed",
            "merged",
            "synchronized",
            "unavailable",
          ]),
        }),
      ),
      next: z.number().nullable(),
    }),
    object({ before: z.coerce.number().int().positive().optional() }),
  ),
  "GET /skills/lockfile": read(c.skillsLockSchema),
  "GET /prompts": read(z.array(c.workspacePromptSchema)),
  "PUT /prompts/:promptKey": response(
    200,
    c.workspacePromptSchema,
    c.updateWorkspacePromptSchema,
  ),
  "DELETE /prompts/:promptKey": read(c.workspacePromptSchema),
  "POST /agents/discover": response(
    200,
    c.discoveredAgentModelsSchema,
    c.discoverAgentModelsSchema.optional(),
  ),
  "GET /ai-usage": read(c.aiUsageResponseSchema, c.aiUsageQuerySchema),
  "GET /agents": read(z.array(c.agentProfileSchema)),
  "GET /agents/models": read(
    z.array(
      object({
        agentId: string,
        name: string,
        provider: string,
        defaultModel: string,
        allowedCapabilities: z.array(c.capabilitySchema).optional(),
        models: z.array(object({ id: string, name: string })),
      }),
    ),
  ),
  "POST /agents": response(
    201,
    c.agentProfileSchema,
    c.createAgentProfileSchema,
  ),
  "PATCH /agents/:agentId": response(
    200,
    c.agentProfileSchema,
    c.updateAgentProfileSchema,
  ),
  "DELETE /agents/:agentId": noContent,
  "GET /code-reviews": read(
    z.array(c.codeReviewSchema),
    c.reviewHistoryQuerySchema,
  ),
  "GET /code-reviews/summary": read(
    z.array(c.reviewQueueSummarySchema),
    c.reviewQueueQuerySchema,
  ),
  "POST /code-reviews": response(
    201,
    c.codeReviewSchema,
    c.createCodeReviewSchema,
  ),
  "POST /code-reviews/run": response(
    201,
    c.codeReviewSchema,
    reviewRunRequestSchema.optional(),
  ),
  "GET /code-reviews/findings/:findingId": read(
    c.findingWorkbenchSchema,
    c.findingWorkbenchQuerySchema,
  ),
  "POST /code-reviews/findings/:findingId/decision": response(
    200,
    c.codeReviewFindingSchema,
    c.decideCodeReviewFindingSchema,
  ),
  "POST /stories/implement": {
    deprecated: true,
    body: c.implementStoryRequestSchema,
    response: { 410: c.errorSchema },
  },
  "POST /stories/delete": response(
    200,
    deleted.extend({ path: string }),
    object({ path: string }),
  ),
  "GET /stories/:storyArtifactId/design-links": read(
    object({
      sources: z.array(
        object({ sourceId: string, sourceName: string, fileId: string }),
      ),
      reviewedMappings: z.array(
        c.penpotReviewObjectSchema.extend({
          target: string,
          sessionId: string,
          artifactRevision: nullableString,
          currentSnapshotId: nullableString,
          unavailable: boolean,
          stale: boolean,
        }),
      ),
      links: z.array(
        designLink.extend({
          currentSnapshotId: nullableString,
          unavailable: boolean,
          stale: boolean,
          mockupSnapshotPending: boolean,
          mockupWriteUnconfirmed: boolean,
          createdByUserId: string,
          createdAt: string,
          updatedAt: string,
        }),
      ),
      availableObjects: z.array(
        designObject.extend({ sourceName: string, currentSnapshotId: string }),
      ),
    }),
  ),
  "GET /forge-issues": read(
    c.forgeIssueListSchema,
    c.forgeIssueSelectionSchema,
  ),
  "GET /stories/:storyArtifactId/browser-checks": read(c.storyChecksSchema),
  "GET /stories/:storyArtifactId/browser-checks/:attemptId": read(
    c.browserCheckSchema,
  ),
  "POST /stories/:storyArtifactId/browser-checks": response(
    201,
    c.browserCheckSchema,
    c.browserCheckConfirmationSchema,
  ),
  "GET /stories/:storyArtifactId/browser-checks/:attemptId/screenshot": {
    response: {
      200: {
        content: { "image/png": { schema: string } },
        description: "Private browser check screenshot",
      },
    },
  },
  "POST /stories/:storyArtifactId/design-links": response(
    201,
    designLink.extend({
      workspaceId: string,
      createdByUserId: string.nullable(),
      createdAt: z.date(),
      updatedAt: z.date(),
    }),
    object({
      penpotSourceId: z.string().uuid(),
      penpotObjectId: string,
      snapshotId: z.string().uuid(),
      artifactRevision: z.string().regex(/^[0-9a-f]{40,64}$/),
    }),
  ),
  "POST /stories/:storyArtifactId/penpot-mockup/:resultId/complete": read(
    object({ snapshotId: string }),
  ),
  "POST /stories/:storyArtifactId/penpot-mockup": response(
    201,
    object({
      resultId: string,
      boardWriteConfirmed: boolean,
      boardId: string,
      boardName: string,
      fileId: string,
      pageId: string,
      sourceId: string,
      snapshotId: nullableString,
      linkId: nullableString,
      sourceUrl: string,
      shapeCount: number,
      board: jsonObject,
      generator: object({
        mode: z.enum(["explicit", "ai", "wireframe"]),
        provider: optionalString,
        model: optionalString,
      }),
    }),
    c.storyMockupRequestSchema,
  ),
  "DELETE /stories/:storyArtifactId/design-links/:linkId": read(deleted),
  "GET /stories/:storyArtifactId/implementation-requests": read(
    z.array(
      object({
        connectionId: c.idSchema,
        sourceGeneration: z.number().int(),
        fullName: string,
        links: z.array(
          object({ linkId: c.idSchema, number: z.number().int() }),
        ),
      }),
    ),
  ),
  "POST /stories/:storyArtifactId/implementation-requests": response(
    200,
    object({ linkId: c.idSchema, deliveryPending: boolean }),
    implementationRequestSchema,
  ),
  "GET /pull-requests": read(
    c.deliveryPullRequestsSchema,
    pullRequestsQuerySchema,
  ),
  "GET /imports": read(c.workspaceImportListResponseSchema),
  "GET /imports/code/preflight": read(c.codeImportPreflightResponseSchema),
  "POST /imports/code": response(
    202,
    c.workspaceImportRunSchema,
    c.createCodeImportRequestSchema,
  ),
  "POST /imports/stories": response(
    202,
    c.workspaceImportRunSchema,
    c.createStoryImportRequestSchema,
  ),
  "POST /imports/:importId/cancel": response(200, c.workspaceImportRunSchema),
  "POST /imports/:importId/recover-review": noContent,
  "GET /pull-requests/:number/diff": read(
    object({
      pullRequestNumber: number,
      partial: boolean.optional(),
      baseSha: nullableString,
      headSha: nullableString,
      comparisonKey: c.diffComparisonKeySchema.nullable(),
      diff: string,
      changedFiles: z.array(
        object({
          status: string,
          path: string,
          additions: number,
          deletions: number,
        }),
      ),
    }),
    reviewDiffQuerySchema,
  ),
  "POST /pull-requests/:number/merge": response(
    200,
    c.mergeReceiptSchema,
    mergePullRequestRequestSchema,
  ),
  "GET /activity": read(
    z.array(
      object({
        id: number,
        action: string,
        targetType: string,
        targetId: nullableString,
        outcome: string,
        metadata: jsonObject,
        createdAt: string,
        actor,
      }),
    ),
  ),
  "GET /avatars/:identity": {
    response: {
      200: {
        content: {
          "image/png": { schema: string },
          "image/jpeg": { schema: string },
          "image/webp": { schema: string },
        },
        description: "Workspace profile photo",
      },
    },
  },
  "GET /workbench/threads": read(
    c.workbenchThreadListSchema.meta({
      headers: {
        [c.workbenchThreadNextCursorHeader]: {
          type: "string",
          description: "Pass this value as cursor to fetch the next page.",
        },
      },
    }),
    workbenchThreadListQuerySchema,
  ),
  "GET /schedules": read(c.scheduleListResponseSchema),
  "GET /schedules/:scheduleId/webhook": read(c.scheduleWebhookSettingsSchema),
  "POST /schedules/:scheduleId/webhook": response(
    200,
    c.scheduleWebhookSettingsSchema.extend({
      signingKey: z.string().optional(),
    }),
    c.scheduleWebhookChangeSchema,
  ),
  "GET /schedules/:scheduleId/disclosures": read(c.disclosureSettingsSchema),
  "POST /schedules/:scheduleId/disclosures": response(
    200,
    c.disclosureSettingsSchema,
    c.scheduleDisclosureSchema,
  ),
  "POST /schedules/preview": response(
    200,
    c.previewScheduleTimingResponseSchema,
    c.previewScheduleTimingInputSchema,
  ),
  "POST /schedules": response(
    201,
    c.scheduleSummarySchema,
    c.createScheduleInputSchema,
  ),
  "GET /schedules/:scheduleId": read(
    c.scheduleDetailResponseSchema,
    c.scheduleDetailQuerySchema,
  ),
  "PATCH /schedules/:scheduleId": response(
    200,
    c.scheduleSummarySchema,
    c.updateScheduleInputSchema,
  ),
  "POST /schedules/:scheduleId/pause": read(c.scheduleSummarySchema),
  "POST /schedules/:scheduleId/resume": read(c.scheduleSummarySchema),
  "DELETE /schedules/:scheduleId": read(deleted),
  "POST /schedules/:scheduleId/run-now": response(
    201,
    c.triggerScheduleRunResponseSchema,
  ),
  "POST /schedules/:scheduleId/runs/:runId/cancel": read(
    object({ run: c.scheduleRunSummarySchema }),
  ),
  "POST /workbench/threads": response(
    201,
    c.workbenchThreadCreatedSchema.extend({
      deliveryError: optionalString,
      deliveryReviewUrl: optionalString,
    }),
    createWorkbenchRequestSchema,
  ),
  "GET /workbench/threads/:threadId/pr-stack": read(c.prStackSchema),
  "POST /workbench/threads/:threadId/pr-stack": response(
    200,
    c.prStackSchema,
    c.editPrStackSchema,
  ),
  "GET /workbench/threads/:threadId": read(
    object({
      thread: c.workbenchThreadSummarySchema,
      view,
      diff,
      commands: z.array(c.commandReceiptSchema),
      viewers: z.array(c.workbenchThreadViewerSchema),
      activeWaits: z.array(c.workbenchWaitSchema).optional(),
      tasks: z.array(c.workbenchTaskSchema).optional(),
      linkedPullRequests: c.linkedPullRequestsSchema,
      commandGrants: z.array(c.workbenchCommandGrantSchema),
      canApproveCommands: boolean,
      worktreeUnavailable: boolean.optional(),
      canSwitchPersonalAgent: boolean.optional(),
    }),
  ),
  "DELETE /workbench/threads/:threadId/command-grants/:grantId": noContent,
  "GET /workbench/threads/:threadId/tools": read(c.threadToolsSchema),
  "POST /workbench/threads/:threadId/preview": {
    response: {
      200: {
        content: {
          "application/x-ndjson": { schema: c.workbenchPreviewSchema },
        },
        description:
          "Isolated preview frames. Disconnect to close the browser.",
      },
    },
  },
  "POST /workbench/threads/:threadId/preview/step": response(
    204,
    z.null(),
    c.previewStepSchema,
  ),
  "POST /workbench/threads/:threadId/preview/evidence": response(
    204,
    z.null(),
    c.previewEvidenceRequestSchema,
  ),
  "GET /workbench/threads/:threadId/preview/evidence": read(
    z.array(c.exploratoryEvidenceSchema),
  ),
  "GET /workbench/threads/:threadId/preview/evidence/:evidenceId": read(
    c.evidenceFramesSchema,
  ),
  "POST /workbench/threads/:threadId/private-requests/:commandId": response(
    204,
    z.null(),
    c.privateCommandDecisionSchema,
  ),
  "PATCH /workbench/threads/:threadId": response(
    200,
    c.workbenchThreadSchema,
    c.patchWorkbenchThreadSchema,
  ),
  "DELETE /workbench/threads/:threadId": noContent,
  "GET /workbench/threads/:threadId/skills": read(
    z.array(c.workbenchSkillSummarySchema),
  ),
  "GET /workbench/threads/:threadId/stream": stream,
  "GET /workbench/milestones/:resource/:resourceId": {
    ...stream,
    response: {
      200: {
        ...sse,
        description:
          "Use a workbench:milestones token and resource thread or run. The first milestone gives the current state. Send Last-Event-ID to resume after a saved event. If the cursor is outside the last 100 events, reconnect without it after HTTP 410 and replace local state.",
      },
      401: c.errorSchema,
      410: c.errorSchema,
    },
  },
  "POST /workbench/threads/:threadId/questions/:taskId/respond": response(
    200,
    object({ responded: boolean }),
    c.questionActionSchema,
  ),
  "GET /workbench/threads/:threadId/entries": read(
    c.workbenchThreadEntriesPageSchema,
    c.workbenchThreadEntriesQuerySchema,
  ),
  "GET /workbench/search": read(
    c.workbenchSearchPageSchema,
    c.workbenchSearchQuerySchema,
  ),
  "GET /workbench/threads/:threadId/entries/:entryId": read(
    c.workbenchThreadEntriesPageSchema,
  ),
  "GET /workbench/threads/:threadId/entries/:entryId/images/:imageIndex": {
    response: {
      200: {
        content: { "application/octet-stream": { schema: string } },
        description: "Workbench message image bytes",
      },
    },
  },
  "POST /workbench/threads/:threadId/attachments": {
    consumes: ["application/octet-stream"],
    body: z.unknown().meta({ type: "string", format: "binary" }),
    querystring: object({
      name: optionalString,
      mimeType: optionalString,
    }),
    response: {
      201: c.workbenchUploadedAttachmentSchema,
    },
  },
  "DELETE /workbench/threads/:threadId/attachments/:attachmentId": noContent,
  "GET /workbench/threads/:threadId/reports/:attachmentId/text": read(
    c.workbenchReportPageSchema,
    object({ textOffset: c.workbenchNonNegativeIntParamSchema.optional() }),
  ),
  "GET /workbench/threads/:threadId/attachments/:attachmentId": {
    querystring: object({ preview: z.literal("1").optional() }),
    response: {
      200: {
        content: {
          "application/octet-stream": { schema: string },
          "text/html": { schema: string },
        },
        description: "Workbench message file attachment bytes",
      },
    },
  },
  "GET /workbench/threads/:threadId/messages/:requestId": read(
    c.workbenchSubmissionReceiptSchema,
  ),
  "POST /workbench/threads/:threadId/messages": response(
    202,
    c.postWorkbenchMessageResponseSchema,
    c.postWorkbenchMessageSchema,
  ),
  "POST /workbench/threads/:threadId/abort": read(object({ aborted: boolean })),
  "POST /workbench/threads/:threadId/commands/:commandId/cancel-wait": read(
    object({ cancelled: boolean }),
  ),
  "POST /workbench/threads/:threadId/waits/:watchId/cancel": read(
    object({ cancelled: boolean }),
  ),
  "POST /workbench/threads/:threadId/compact": response(
    202,
    object({ compacted: boolean, taskId: string }),
    object({ instructions: optionalString }).optional(),
  ),
  "POST /workbench/threads/:threadId/reset": response(
    200,
    object({ reset: boolean }),
    c.resetWorkbenchThreadSchema.optional(),
  ),
  "POST /workbench/threads/:threadId/retry": response(
    202,
    object({
      submissionId: optionalString,
      compacted: boolean,
      taskId: optionalString,
      provider: nullableString,
      model: nullableString,
    }),
    c.retryWorkbenchThreadSchema.optional(),
  ),
  "POST /workbench/threads/:threadId/push-pr/preview": response(
    200,
    object({
      digest: string,
      installation: object({
        installationId: number,
        repositoryId: number,
        fullName: string,
        permissions: z.record(string, string),
        base: string,
        revision: string,
        protected: boolean,
        head: string,
      }),
      patch: string,
    }),
    object({ commitMessage: string, prTitle: string, prBody: string }),
  ),
  "POST /workbench/threads/:threadId/push-pr": response(
    200,
    object({
      committed: boolean,
      headSha: string,
      branch: string,
      pullRequestNumber: number.nullable(),
      pullRequestUrl: nullableString,
    }),
    object({
      commitMessage: optionalString,
      prTitle: optionalString,
      prBody: optionalString,
      applyDigest: optionalString,
    }).optional(),
  ),
  "POST /analysis-sessions/:sessionId/continue": response(
    201,
    c.workbenchThreadSchema,
    continueAnalysisRequestSchema.optional(),
  ),
  "POST /agentsview/sync": read(object({ synced: number })),
  "GET /session-analytics": read(c.sessionAnalyticsSchema),
  "GET /session-analytics/export": read(
    object({
      format: string,
      workspaceId: string,
      exportedAt: string,
      sessions: z.array(
        z.looseObject({
          id: string,
          events: z.array(jsonObject),
          findings: z.array(jsonObject),
          codeReviews: z.array(jsonObject),
        }),
      ),
    }),
  ),
  "GET /session-analytics/search": read(
    z.array(c.sessionAnalyticsSearchHitSchema),
    object({ q: optionalString }),
  ),
  "GET /mcp/tokens": read(z.array(c.mcpTokenSchema)),
  "POST /mcp/tokens": response(
    201,
    c.createdMcpTokenSchema,
    c.createMcpTokenSchema,
  ),
  "DELETE /mcp/tokens/:tokenId": noContent,
  "GET /access-tokens": read(z.array(c.workspaceAccessTokenSchema)),
  "POST /access-tokens": response(
    201,
    c.createdWorkspaceAccessTokenSchema,
    c.createWorkspaceAccessTokenSchema,
  ),
  "DELETE /access-tokens/:tokenId": noContent,
  "POST /mcp": {
    body: object({
      jsonrpc: z.literal("2.0"),
      id: rpcId.optional(),
      method: string,
      params: jsonObject.optional(),
    }),
    response: {
      200: rpcResponse,
      202: z.null(),
      400: z.union([rpcResponse, c.errorSchema]),
    },
  },
};
