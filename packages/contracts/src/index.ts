import { z } from "zod";

export const idSchema = z.string().uuid();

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

export const themePreferenceSchema = z.enum(["system", "light", "dark"]);
export const userSchema = z.object({
  id: idSchema,
  email: z.string().email(),
  name: z.string().min(1),
  isAdministrator: z.boolean(),
  themePreference: themePreferenceSchema,
});

export const sessionSchema = z.object({ user: userSchema });
export const updateThemePreferenceSchema = z.object({ themePreference: themePreferenceSchema }).strict();
export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(12).max(256),
});

export const capabilitySchema = z.enum(["core", "product", "design", "delivery"]);
export const contextPublicationModeSchema = z.enum(["direct", "forgejo_review"]);
export const workspaceRoleSchema = z.enum(["owner", "product_contributor", "designer", "engineer", "reviewer", "viewer"]);
export const workspaceActionSchema = z.enum(["workspace.view", "workspace.setup", "members.manage", "repositories.manage", "product.use", "design.use", "delivery.use", "engineering.use", "reviews.manage"]);
export const workspaceModuleSchema = z.enum(["product", "design", "delivery"]);
export const systemActionSchema = z.literal("system.operate");
export const policyDecisionSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("allow") }),
  z.object({ outcome: z.literal("deny"), reason: z.enum(["membership_required", "role_forbidden", "capability_disabled"]) }),
  z.object({ outcome: z.literal("approval_required") }),
]);
const capabilitiesSchema = z.array(capabilitySchema).refine((value) => value.includes("core"), {
  message: "Core capability is required",
}).refine((value) => new Set(value).size === value.length, {
  message: "Capabilities must be unique",
});
export const workspaceSchema = z.object({
  id: idSchema,
  name: z.string().min(2).max(100),
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  capabilities: capabilitiesSchema,
  role: workspaceRoleSchema,
  actions: z.array(workspaceActionSchema),
  contextPublicationMode: contextPublicationModeSchema.default("direct"),
  createdAt: z.string().datetime(),
});
export const createWorkspaceSchema = workspaceSchema.pick({
  name: true,
  slug: true,
  capabilities: true,
});
export const updateWorkspaceSchema = z.object({ contextPublicationMode: contextPublicationModeSchema }).strict();

export const workspaceMemberSchema = userSchema.pick({ id: true, email: true, name: true }).extend({ role: workspaceRoleSchema });
export const addWorkspaceMemberSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  role: workspaceRoleSchema,
});
export const changeWorkspaceMemberRoleSchema = z.object({ role: workspaceRoleSchema });
export const workspaceModuleResponseSchema = z.object({ module: workspaceModuleSchema, status: z.literal("available") });
export const workspaceJobSchema = z.object({
  workspaceId: idSchema,
  operationId: idSchema,
  requestedByUserId: idSchema,
  action: z.literal("workspace.setup"),
  systemOperation: z.literal(true).optional(),
});

export const repositoryKindSchema = z.enum(["context", "primary_application"]);
export const repositoryStatusSchema = z.enum(["current", "stale", "unavailable", "never_synchronized"]);
export const forgejoConnectionStatusSchema = z.enum(["current", "unavailable"]);
export const forgejoErrorCodeSchema = z.enum([
  "forgejo_credential_revoked",
  "forgejo_rate_limited",
  "forgejo_unavailable",
  "forgejo_invalid_webhook_signature",
  "forgejo_invalid_webhook_payload",
]);
const forgejoBaseUrlSchema = z.string().trim().max(2048).transform((value, context) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    context.addIssue({ code: "custom", message: "Forgejo base URL must be a valid URL" });
    return z.NEVER;
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    context.addIssue({ code: "custom", message: "Forgejo base URL must be an HTTP(S) URL without credentials, query, or fragment" });
    return z.NEVER;
  }
  url.pathname = url.pathname.replace(/\/+$/, "");
  return url.toString().replace(/\/$/, "");
});
export const saveForgejoConnectionSchema = z.object({
  baseUrl: forgejoBaseUrlSchema,
  token: z.string().min(1).max(4096),
}).strict();
export const testForgejoConnectionSchema = saveForgejoConnectionSchema;
export const forgejoAccountSchema = z.object({
  id: z.number().int().positive().safe(),
  username: z.string().trim().min(1).max(255),
}).strict();
export const forgejoConnectionSchema = z.object({
  id: idSchema,
  workspaceId: idSchema,
  baseUrl: forgejoBaseUrlSchema,
  account: forgejoAccountSchema,
  status: forgejoConnectionStatusSchema,
  errorCode: forgejoErrorCodeSchema.nullable(),
  credentialConfigured: z.boolean(),
  generation: z.number().int().positive(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
}).strict();
export const forgejoWebhookDeliveryStatusSchema = z.enum(["pending", "processed", "ignored", "failed"]);
export const forgejoWebhookDeliveryKeySchema = z.object({
  connectionId: idSchema,
  deliveryId: z.string().trim().min(1).max(255),
}).strict();
export const forgejoWebhookJobSchema = forgejoWebhookDeliveryKeySchema;
export function forgejoWebhookDeliveryDedupeKey(value: z.input<typeof forgejoWebhookDeliveryKeySchema>): string {
  const delivery = forgejoWebhookDeliveryKeySchema.parse(value);
  return `${delivery.connectionId}:${delivery.deliveryId}`;
}
export const repositoryCredentialSchema = z.object({
  username: z.string().trim().min(1).max(200).optional(),
  token: z.string().min(1).max(4096),
}).strict();
export const saveRepositoryConnectionSchema = z.object({
  url: z.string().trim().min(1).max(2048).refine((value) => !/^[a-z][a-z\d+.-]*:\/\/[^/]*@/i.test(value), "Repository URL must not contain credentials"),
  ref: z.string().trim().min(1).max(255).default("HEAD"),
  credential: repositoryCredentialSchema.optional(),
  clearCredential: z.boolean().optional(),
}).strict();
const forgejoRepositoryIdSchema = z.number().int().positive().safe();
export const forgejoRepositorySummarySchema = z.object({
  externalRepositoryId: forgejoRepositoryIdSchema,
  fullName: z.string().trim().min(3).max(512).regex(/^[^/\s]+\/[^/\s]+$/),
  defaultBranch: z.string().trim().min(1).max(255),
}).strict();
export const forgejoRepositorySelectionSchema = z.object({
  kind: repositoryKindSchema,
  externalRepositoryId: forgejoRepositoryIdSchema,
}).strict();
export const repositoryProviderSchema = forgejoRepositorySummarySchema.extend({
  type: z.literal("forgejo"),
  connectionId: idSchema,
}).strict();
export const repositoryConnectionSchema = z.object({
  id: idSchema,
  workspaceId: idSchema,
  kind: repositoryKindSchema,
  url: z.string(),
  ref: z.string(),
  status: repositoryStatusSchema,
  revision: z.string().nullable(),
  sourceTimestamp: z.string().datetime().nullable(),
  synchronizedAt: z.string().datetime().nullable(),
  errorCode: z.string().nullable(),
  provider: repositoryProviderSchema.nullable(),
}).strict();
export const repositorySynchronizationJobSchema = z.object({
  workspaceId: idSchema,
  connectionId: idSchema,
  generation: z.number().int().positive(),
  operationId: idSchema,
  requestedByUserId: idSchema,
  action: z.literal("repositories.manage"),
}).strict();
export const repositoryRevisionSchema = z.object({
  id: idSchema,
  connectionId: idSchema,
  revision: z.string().regex(/^[0-9a-f]{40,64}$/),
  url: z.string(),
  ref: z.string(),
  sourceTimestamp: z.string().datetime(),
  synchronizedAt: z.string().datetime(),
}).strict();
export const runnerRepositorySchema = saveRepositoryConnectionSchema.pick({ url: true, ref: true, credential: true }).strict();
export const runnerResolveResponseSchema = z.object({
  revision: z.string().regex(/^[0-9a-f]{40,64}$/),
  sourceTimestamp: z.string().datetime(),
}).strict();
export const runnerCheckoutSchema = z.object({
  url: saveRepositoryConnectionSchema.shape.url,
  revision: z.string().regex(/^[0-9a-f]{40,64}$/),
  credential: repositoryCredentialSchema.optional(),
}).strict();
export const runnerCheckoutResponseSchema = z.object({ checkoutId: idSchema, revision: z.string().regex(/^[0-9a-f]{40,64}$/) }).strict();
export const runnerSnapshotSchema = runnerCheckoutSchema;
export const repositorySnapshotFileSchema = z.object({
  path: z.string().regex(/^context\/(?:product|design|delivery)\/.+\.md$/),
  content: z.string().max(512 * 1024),
}).strict();
export const runnerSnapshotResponseSchema = z.object({
  revision: z.string().regex(/^[0-9a-f]{40,64}$/),
  files: z.array(repositorySnapshotFileSchema).max(500),
}).strict();

export const artifactTypeSchema = z.enum(["initiative", "feature", "requirement", "decision", "flow", "screen", "component", "research", "plan", "impact-review", "acceptance-evidence"]);
export const artifactStatusSchema = z.enum(["proposed", "active", "approved", "deprecated", "superseded", "archived"]);
export const artifactRelationshipTypeSchema = z.enum(["implements", "verified-by", "represented-by", "depends-on", "supersedes"]);
export const artifactValidationErrorSchema = z.object({ code: z.string(), field: z.string().optional(), message: z.string() }).strict();
export const artifactLinkSchema = z.object({
  kind: z.enum(["markdown", "markdown-image", "wikilink", "embed"]),
  label: z.string(),
  target: z.string(),
  targetPath: z.string().nullable(),
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
}).strict();
export const artifactRelationshipSchema = z.object({ type: artifactRelationshipTypeSchema, target: z.string(), targetPath: z.string().nullable() }).strict();
export const contextArtifactSchema = z.object({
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
}).strict();
export const artifactIndexStatusSchema = z.enum(["current", "stale", "failed"]);
export const indexedArtifactLinkSchema = artifactLinkSchema.extend({ resolvedTargetArtifactId: idSchema.nullable() }).strict();
export const indexedArtifactReferenceSchema = artifactRelationshipSchema.extend({ resolvedTargetArtifactId: idSchema.nullable() }).strict();
export const indexedContextArtifactSchema = contextArtifactSchema.extend({
  artifactId: idSchema,
  links: z.array(indexedArtifactLinkSchema),
  relationships: z.array(indexedArtifactReferenceSchema),
}).strict();
export const artifactSearchFiltersSchema = z.object({
  q: z.string().max(200),
  types: z.array(artifactTypeSchema).max(20),
  statuses: z.array(artifactStatusSchema).max(20),
  owners: z.array(z.string()).max(20),
  capabilities: z.array(capabilitySchema).max(20),
}).strict();
const artifactIndexMetadataSchema = z.object({
  revision: runnerCheckoutSchema.shape.revision,
  indexedRevision: runnerCheckoutSchema.shape.revision,
  sourceRevision: runnerCheckoutSchema.shape.revision.nullable(),
  sourceStatus: repositoryStatusSchema,
  sourceErrorCode: z.string().nullable(),
  indexStatus: artifactIndexStatusSchema,
}).strict();
export const artifactCollectionSchema = z.object({
  ...artifactIndexMetadataSchema.shape,
  filters: artifactSearchFiltersSchema,
  artifacts: z.array(indexedContextArtifactSchema),
}).strict();
export const artifactBacklinkSchema = artifactLinkSchema.extend({
  sourceArtifactId: idSchema,
  sourcePath: z.string(),
}).strict();
export const indexedArtifactRelationshipSchema = artifactRelationshipSchema.extend({
  sourceArtifactId: idSchema,
  sourcePath: z.string(),
  resolvedTargetArtifactId: idSchema.nullable(),
}).strict();
export const artifactDetailSchema = artifactIndexMetadataSchema.extend({
  artifact: indexedContextArtifactSchema,
  backlinks: z.array(artifactBacklinkSchema),
  incomingRelationships: z.array(indexedArtifactRelationshipSchema),
  outgoingRelationships: z.array(indexedArtifactRelationshipSchema),
}).strict();
export const artifactNeighborhoodNodeSchema = z.object({ artifact: indexedContextArtifactSchema, distance: z.number().int().min(0).max(3) }).strict();
export const artifactNeighborhoodEdgeSchema = indexedArtifactRelationshipSchema.extend({ key: z.string() }).strict();
export const artifactNeighborhoodSchema = artifactIndexMetadataSchema.extend({
  rootArtifactId: idSchema,
  depth: z.number().int().min(1).max(3),
  relationshipTypes: z.array(artifactRelationshipTypeSchema).max(20),
  nodes: z.array(artifactNeighborhoodNodeSchema).max(500),
  edges: z.array(artifactNeighborhoodEdgeSchema).max(1_000),
}).strict();

export const draftStatusSchema = z.enum(["draft", "publishing", "reviewing", "published", "stale", "conflicted", "abandoned"]);
export const contextDraftPathSchema = z.string().regex(/^context\/(?:product\/(?:initiatives|features|requirements|decisions)|design\/(?:flows|screens|components|research)|delivery\/(?:plans|impact-reviews|acceptance-evidence))\/[a-z0-9]+(?:-[a-z0-9]+)*\.md$/);
export const draftArtifactInputSchema = z.object({
  id: z.string(),
  type: artifactTypeSchema,
  title: z.string(),
  status: artifactStatusSchema,
  owners: z.array(z.string()),
  capabilities: z.array(capabilitySchema),
  relationships: z.array(artifactRelationshipSchema.pick({ type: true, target: true })),
  markdown: z.string().max(512 * 1024),
}).strict();
export const createContextDraftSchema = z.object({
  path: contextDraftPathSchema,
  artifact: draftArtifactInputSchema.optional(),
}).strict();
export const updateContextDraftSchema = draftArtifactInputSchema;
export const contextDraftConflictSchema = z.object({
  field: z.enum(["artifact", "id", "type", "title", "status", "owners", "capabilities", "relationships", "markdown"]),
  base: z.unknown(),
  draft: z.unknown(),
  current: z.unknown(),
}).strict();
export const contextReviewStateSchema = z.enum(["open", "approved", "merged", "closed", "stale", "unavailable"]);
const contextReviewRevisionSchema = z.string().regex(/^[0-9a-f]{40,64}$/);
export const contextReviewSchema = z.object({
  id: idSchema,
  state: contextReviewStateSchema,
  generation: z.number().int().positive(),
  target: z.object({ branch: z.string().min(1).max(255), revision: contextReviewRevisionSchema }).strict(),
  head: z.object({ branch: z.string().min(1).max(255), revision: contextReviewRevisionSchema.nullable() }).strict(),
  pullRequest: z.object({
    id: z.number().int().positive().safe(),
    number: z.number().int().positive().safe(),
    url: z.string().url(),
  }).strict().nullable(),
  approval: z.object({ approvedAt: z.string().datetime(), approvedBy: z.string().min(1).max(255) }).strict().nullable(),
  merge: z.object({ revision: contextReviewRevisionSchema, mergedAt: z.string().datetime() }).strict().nullable(),
  closedAt: z.string().datetime().nullable(),
  error: z.object({ code: z.string().min(1), message: z.string().min(1), details: z.record(z.string(), z.unknown()).nullable() }).strict().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
}).strict();
export const contextDraftSchema = z.object({
  id: idSchema,
  workspaceId: idSchema,
  path: contextDraftPathSchema,
  baseRevision: runnerCheckoutSchema.shape.revision,
  status: draftStatusSchema,
  artifact: draftArtifactInputSchema,
  markdown: z.string(),
  conflictRevision: runnerCheckoutSchema.shape.revision.nullable(),
  conflicts: z.array(contextDraftConflictSchema),
  publicationOperationId: idSchema.nullable(),
  branch: z.string().nullable(),
  publishedRevision: runnerCheckoutSchema.shape.revision.nullable(),
  publishedMarkdown: z.string().nullable(),
  review: contextReviewSchema.nullable().default(null),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
}).strict();
export const contextDraftPreviewSchema = z.object({
  contentHash: z.string().regex(/^[0-9a-f]{64}$/),
  markdown: z.string(),
  diff: z.string(),
  errors: z.array(artifactValidationErrorSchema),
}).strict();
export const publishContextDraftSchema = z.object({ contentHash: z.string().regex(/^[0-9a-f]{64}$/) }).strict();
export const resolveContextDraftSchema = z.object({ targetRevision: runnerCheckoutSchema.shape.revision, artifact: draftArtifactInputSchema }).strict();
export const contextDraftPublicationJobSchema = z.object({
  workspaceId: idSchema,
  draftId: idSchema,
  operationId: idSchema,
  requestedByUserId: idSchema,
  action: z.enum(["product.use", "design.use", "delivery.use"]),
}).strict();
export const contextReviewOpeningJobSchema = z.object({
  workspaceId: idSchema,
  draftId: idSchema,
  reviewId: idSchema,
  generation: z.number().int().positive(),
  operationId: idSchema,
  requestedByUserId: idSchema,
  action: z.enum(["product.use", "design.use", "delivery.use"]),
}).strict();
export const contextReindexJobSchema = z.object({
  workspaceId: idSchema,
  connectionId: idSchema,
  generation: z.number().int().positive(),
  revision: contextReviewRevisionSchema,
  operationId: idSchema,
}).strict();
export const runnerDraftPreviewSchema = z.object({ path: contextDraftPathSchema, baseContent: z.string().max(512 * 1024).nullable(), content: z.string().max(512 * 1024) }).strict();
export const runnerDraftPreviewResponseSchema = z.object({ diff: z.string() }).strict();
export const runnerDraftPublicationSchema = runnerCheckoutSchema.extend({
  ref: z.string().min(1),
  draftId: idSchema,
  operationId: idSchema,
  path: contextDraftPathSchema,
  content: z.string().max(512 * 1024),
  authoredAt: z.string().datetime(),
  authorName: z.string().min(1),
  authorEmail: z.string().email(),
}).strict();
export const runnerDraftPublicationResponseSchema = z.object({
  branch: z.string(),
  revision: runnerCheckoutSchema.shape.revision,
  path: contextDraftPathSchema,
  content: z.string(),
}).strict();

export const eventSchema = z.object({
  id: z.coerce.number().int().positive(),
  workspaceId: idSchema,
  type: z.string(),
  payload: z.record(z.string(), z.unknown()),
  createdAt: z.string().datetime(),
});

export type Login = z.infer<typeof loginSchema>;
export type Session = z.infer<typeof sessionSchema>;
export type ThemePreference = z.infer<typeof themePreferenceSchema>;
export type UpdateThemePreference = z.infer<typeof updateThemePreferenceSchema>;
export type Capability = z.infer<typeof capabilitySchema>;
export type ContextPublicationMode = z.infer<typeof contextPublicationModeSchema>;
export type WorkspaceRole = z.infer<typeof workspaceRoleSchema>;
export type WorkspaceAction = z.infer<typeof workspaceActionSchema>;
export type SystemAction = z.infer<typeof systemActionSchema>;
export type WorkspaceMember = z.infer<typeof workspaceMemberSchema>;
export type AddWorkspaceMember = z.infer<typeof addWorkspaceMemberSchema>;
export type Workspace = z.infer<typeof workspaceSchema>;
export type CreateWorkspace = z.infer<typeof createWorkspaceSchema>;
export type UpdateWorkspace = z.infer<typeof updateWorkspaceSchema>;
export type WorkspaceJob = z.infer<typeof workspaceJobSchema>;
export type RepositoryKind = z.infer<typeof repositoryKindSchema>;
export type RepositoryStatus = z.infer<typeof repositoryStatusSchema>;
export type ForgejoConnectionStatus = z.infer<typeof forgejoConnectionStatusSchema>;
export type ForgejoErrorCode = z.infer<typeof forgejoErrorCodeSchema>;
export type SaveForgejoConnection = z.infer<typeof saveForgejoConnectionSchema>;
export type TestForgejoConnection = z.infer<typeof testForgejoConnectionSchema>;
export type ForgejoAccount = z.infer<typeof forgejoAccountSchema>;
export type ForgejoConnection = z.infer<typeof forgejoConnectionSchema>;
export type ForgejoWebhookDeliveryStatus = z.infer<typeof forgejoWebhookDeliveryStatusSchema>;
export type ForgejoWebhookDeliveryKey = z.infer<typeof forgejoWebhookDeliveryKeySchema>;
export type ForgejoWebhookJob = z.infer<typeof forgejoWebhookJobSchema>;
export type RepositoryCredential = z.infer<typeof repositoryCredentialSchema>;
export type ForgejoRepositorySummary = z.infer<typeof forgejoRepositorySummarySchema>;
export type ForgejoRepositorySelection = z.infer<typeof forgejoRepositorySelectionSchema>;
export type RepositoryProvider = z.infer<typeof repositoryProviderSchema>;
export type SaveRepositoryConnection = z.infer<typeof saveRepositoryConnectionSchema>;
export type RepositoryConnection = z.infer<typeof repositoryConnectionSchema>;
export type RepositorySynchronizationJob = z.infer<typeof repositorySynchronizationJobSchema>;
export type RepositoryRevision = z.infer<typeof repositoryRevisionSchema>;
export type RepositorySnapshotFile = z.infer<typeof repositorySnapshotFileSchema>;
export type ArtifactType = z.infer<typeof artifactTypeSchema>;
export type ArtifactStatus = z.infer<typeof artifactStatusSchema>;
export type ArtifactRelationshipType = z.infer<typeof artifactRelationshipTypeSchema>;
export type ArtifactValidationError = z.infer<typeof artifactValidationErrorSchema>;
export type ArtifactLink = z.infer<typeof artifactLinkSchema>;
export type ArtifactRelationship = z.infer<typeof artifactRelationshipSchema>;
export type ContextArtifact = z.infer<typeof contextArtifactSchema>;
export type ArtifactIndexStatus = z.infer<typeof artifactIndexStatusSchema>;
export type IndexedArtifactLink = z.infer<typeof indexedArtifactLinkSchema>;
export type IndexedArtifactReference = z.infer<typeof indexedArtifactReferenceSchema>;
export type IndexedContextArtifact = z.infer<typeof indexedContextArtifactSchema>;
export type ArtifactSearchFilters = z.infer<typeof artifactSearchFiltersSchema>;
export type ArtifactCollection = z.infer<typeof artifactCollectionSchema>;
export type ArtifactBacklink = z.infer<typeof artifactBacklinkSchema>;
export type IndexedArtifactRelationship = z.infer<typeof indexedArtifactRelationshipSchema>;
export type ArtifactDetail = z.infer<typeof artifactDetailSchema>;
export type ArtifactNeighborhood = z.infer<typeof artifactNeighborhoodSchema>;
export type DraftArtifactInput = z.infer<typeof draftArtifactInputSchema>;
export type ContextDraftConflict = z.infer<typeof contextDraftConflictSchema>;
export type ContextReviewState = z.infer<typeof contextReviewStateSchema>;
export type ContextReview = z.infer<typeof contextReviewSchema>;
export type ContextDraft = z.infer<typeof contextDraftSchema>;
export type ContextDraftPreview = z.infer<typeof contextDraftPreviewSchema>;
export type ContextDraftPublicationJob = z.infer<typeof contextDraftPublicationJobSchema>;
export type ContextReviewOpeningJob = z.infer<typeof contextReviewOpeningJobSchema>;
export type ContextReindexJob = z.infer<typeof contextReindexJobSchema>;
export type RunnerDraftPublication = z.infer<typeof runnerDraftPublicationSchema>;
export type Event = z.infer<typeof eventSchema>;
