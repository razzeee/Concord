import { sql } from "drizzle-orm";
import {
  DEFAULT_THEME_CONFIG,
  defaultDiffPreferences,
  type DiffPreferences,
  type RepositorySnapshotFile,
} from "@werkli/contracts";
import type {
  GapScanSelection,
  GapComparison,
  ProductIdea,
  AbuseReport,
  SuggestionPolicy,
  DocumentSuggestion,
  GapActivity,
  CommentDecision,
  CommentStatus,
  ReviewSuggestion,
  PublicationPreview,
  GapAssessment,
  ProjectProgress,
  RemoteStory,
  OrganizationRole,
  RunnerSettings,
  RunnerJob,
  RunnerFailure,
  InteractiveTranscriptItem,
  RunnerQuestion,
  CodeReviewFinding,
  PrGuide,
  RemoteConnection,
  BrowserCheckProposal,
  BrowserCheck,
  ConnectedRepositoryKind,
  CommandPolicyDecision,
  CommandResult,
  CommandSourceDescriptor,
  CommandPreparationFailureReason,
  CommandSourcePreparationResult,
  DraftAiReviewResponse,
  ContextDraft,
  NormalizedCommandRequest,
  PrivateCommandRequest,
  ScheduleRunStatus,
  ScheduleRunTriggerSource,
  ScheduleStatus,
  ScheduleTriggerKind,
  ScheduleWebhookPreview,
  ScheduleWebhookReceipt,
  WorkbenchCapture,
  WorkbenchThreadStatus,
  WorkbenchWatchTarget,
  ForgeReceipt,
  WorkbenchSearchPage,
  WorkspaceAccessTokenScope,
  PenpotObject,
  ThemeConfig,
} from "@werkli/contracts";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import type {
  AnalysisExecutionProvenance,
  AnalysisSessionEventPayload,
  AnalysisSessionEvidenceCoverage,
  AnalysisSessionEvidenceReference,
  AnalysisSessionFindingRelationship,
  AnalysisSessionOrigin,
  ApplicationIndexCoverage,
  ApplicationSymbolKind,
  ArtifactLink,
  ArtifactRelationshipType,
  ArtifactStatus,
  ArtifactType,
  ArtifactValidationError,
  Capability,
  ContextDraftConflict,
  DraftArtifactInput,
  WorkspaceImportProgress,
  WorkspaceImportSourceConfig,
  WorkspaceImportStage,
  WorkspaceImportSummary,
  WorkspaceImportWarning,
} from "@werkli/contracts";

export const workspaceRole = pgEnum("workspace_role", [
  "admin",
  "product_owner",
  "designer",
  "engineer",
  "viewer",
]);
export const repositoryKind = pgEnum("repository_kind", [
  "context",
  "primary_application",
  "application",
]);
export const repositoryStatus = pgEnum("repository_status", [
  "current",
  "stale",
  "unavailable",
  "never_synchronized",
]);
export const draftStatus = pgEnum("draft_status", [
  "draft",
  "publishing",
  "reviewing",
  "published",
  "stale",
  "conflicted",
  "abandoned",
]);
export const contextPublicationMode = pgEnum("context_publication_mode", [
  "direct",
  "forge_review",
]);
export const workbenchPermissionMode = pgEnum("workbench_permission_mode", [
  "supervised",
  "full_access",
]);
export const contextReviewState = pgEnum("context_review_state", [
  "open",
  "approved",
  "merged",
  "closed",
  "stale",
  "unavailable",
]);
export const gitForgeConnectionStatus = pgEnum("git_forge_connection_status", [
  "current",
  "unavailable",
]);
export const gitForgeErrorCode = pgEnum("git_forge_error_code", [
  "git_forge_credential_revoked",
  "git_forge_rate_limited",
  "git_forge_unavailable",
  "git_forge_invalid_webhook_signature",
  "git_forge_invalid_webhook_payload",
  "git_forge_permission_denied",
  "git_forge_webhook_blocked",
]);
export const gitForgeWebhookDeliveryStatus = pgEnum(
  "git_forge_webhook_delivery_status",
  ["pending", "processed", "ignored", "failed"],
);
export const workspaceProvisioningStatus = pgEnum(
  "workspace_provisioning_status",
  ["provisioning", "failed", "ready"],
);
export const themePreference = pgEnum("theme_preference", [
  "system",
  "light",
  "dark",
]);
export const contextIndexRunStatus = pgEnum("context_index_run_status", [
  "pending",
  "completed",
  "failed",
]);
export const applicationIndexRunStatus = pgEnum(
  "application_index_run_status",
  ["pending", "completed", "failed"],
);
export const analysisSessionLifecycle = pgEnum("analysis_session_lifecycle", [
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
  "waiting_for_approval",
]);
export const analysisSessionSourceKind = pgEnum(
  "analysis_session_source_kind",
  ["context", "code"],
);
export const analysisSessionSourceAvailability = pgEnum(
  "analysis_session_source_availability",
  ["available", "unavailable"],
);
export const analysisSessionUncertainty = pgEnum(
  "analysis_session_uncertainty",
  ["low", "medium", "high"],
);

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    name: text("name").notNull(),
    passwordHash: text("password_hash"),
    isAdministrator: boolean("is_administrator").notNull().default(false),
    themePreference: themePreference("theme_preference")
      .notNull()
      .default("system"),
    themeConfig: jsonb("theme_config")
      .$type<ThemeConfig>()
      .notNull()
      .default(DEFAULT_THEME_CONFIG),
    diffPreferences: jsonb("diff_preferences")
      .$type<DiffPreferences>()
      .notNull()
      .default(defaultDiffPreferences),
    avatarDataUrl: text("avatar_data_url"),
    deactivatedAt: timestamp("deactivated_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    suspended: boolean("suspended").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("users_email_unique").on(sql`lower(${table.email})`),
    check(
      "deleted_user_inactive",
      sql`${table.deletedAt} is null or (${table.deactivatedAt} is not null and ${table.name} = 'Ghost' and ${table.avatarDataUrl} is null and ${table.passwordHash} is null and not ${table.isAdministrator})`,
    ),
    check(
      "suspended_user_inactive",
      sql`not ${table.suspended} or ${table.deactivatedAt} is not null`,
    ),
  ],
);

export const diffFilesSeen = pgTable(
  "diff_files_seen",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    comparisonKey: text("comparison_key").notNull(),
    pathHash: text("path_hash").notNull(),
    path: text("path").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.userId, table.comparisonKey, table.pathHash],
    }),
  ],
);

export const personalRunners = pgTable(
  "personal_runners",
  {
    organizationId: uuid("organization_id").references(() => organizations.id, {
      onDelete: "cascade",
    }),
    id: uuid("id").primaryKey().defaultRandom(),
    ownerId: uuid("owner_id").references(() => users.id, {
      onDelete: "cascade",
    }),
    name: text("name").notNull(),
    publicKey: text("public_key").notNull().unique(),
    settings: jsonb("settings").$type<RunnerSettings>(),
    reservations: jsonb("reservations")
      .$type<Record<string, RunnerJob>>()
      .notNull()
      .default({}),
    failures: jsonb("failures").$type<RunnerFailure[]>().notNull().default([]),
    pairingHash: text("pairing_hash").unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    connectionId: uuid("connection_id"),
    journals: jsonb("journals").$type<string[]>(),
    worktree: boolean("worktree").notNull().default(false),
    model: text("model"),
    transport: text("transport").$type<"websocket" | "https">(),
    lastSignedAt: bigint("last_signed_at", { mode: "number" })
      .notNull()
      .default(0),
  },
  (table) => [
    index("personal_runners_owner").on(table.ownerId, table.expiresAt),
    index("runners_organization").on(table.organizationId),
    check(
      "runner_owner",
      sql`num_nonnulls(${table.ownerId}, ${table.organizationId}) <= 1`,
    ),
  ],
);

export const invitationPolicy = pgTable(
  "invitation_policy",
  {
    singleton: integer("singleton").primaryKey().default(1),
    paused: boolean("paused").notNull().default(false),
    revision: integer("revision").notNull().default(0),
  },
  (table) => [
    check("invitation_policy_singleton_check", sql`${table.singleton} = 1`),
    check("invitation_policy_revision_check", sql`${table.revision} >= 0`),
  ],
);

export const signupPolicy = pgTable(
  "signup_policy",
  {
    deploymentMode: text("deployment_mode"),
    singleton: integer("singleton").primaryKey().default(1),
    paused: boolean("paused").notNull().default(false),
    revision: integer("revision").notNull().default(0),
  },
  (table) => [
    check("signup_policy_singleton_check", sql`${table.singleton} = 1`),
    check("signup_policy_revision_check", sql`${table.revision} >= 0`),
  ],
);

export const signupVerifications = pgTable("signup_verifications", {
  tokenHash: text("token_hash").primaryKey(),
  email: text("email").notNull(),
  version: text("version").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

export const registrationPolicy = pgTable(
  "registration_policy",
  {
    singleton: integer("singleton").primaryKey().default(1),
    mode: text("mode").notNull(),
    revision: integer("revision").notNull(),
  },
  (table) => [
    check("registration_policy_singleton_check", sql`${table.singleton} = 1`),
    check(
      "registration_policy_mode_check",
      sql`${table.mode} in ('closed', 'public')`,
    ),
    check("registration_policy_revision_check", sql`${table.revision} > 0`),
  ],
);

export const oidcProviders = pgTable(
  "oidc_providers",
  {
    singleton: integer("singleton").primaryKey().default(1),
    enabled: boolean("enabled").notNull().default(true),
    issuer: text("issuer").notNull(),
    clientId: text("client_id").notNull(),
    clientSecretEncrypted: text("client_secret_encrypted").notNull(),
    autoProvisionUsers: boolean("auto_provision_users").notNull().default(true),
    allowedEmailDomains: text("allowed_email_domains")
      .array()
      .notNull()
      .default(sql`ARRAY[]::text[]`),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [check("oidc_provider_singleton", sql`${table.singleton} = 1`)],
);

export const oidcIdentities = pgTable(
  "oidc_identities",
  {
    issuer: text("issuer").notNull(),
    subject: text("subject").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  },
  (table) => [primaryKey({ columns: [table.issuer, table.subject] })],
);

export const oidcLoginAttempts = pgTable(
  "oidc_login_attempts",
  {
    cookieHash: text("cookie_hash").primaryKey(),
    signupVersion: text("signup_version"),
    registration: jsonb("registration").$type<{
      provider: string;
      subject: string;
      email: string;
      name: string;
    }>(),
    state: text("state").notNull(),
    nonce: text("nonce").notNull(),
    verifier: text("verifier").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [index("oidc_login_attempts_expiry").on(table.expiresAt)],
);

export const githubSignInIdentities = pgTable("github_sign_in_identities", {
  subject: text("subject").primaryKey(),
  userId: uuid("user_id")
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: "cascade" }),
});

export const githubSignInAttempts = pgTable(
  "github_sign_in_attempts",
  {
    cookieHash: text("cookie_hash").primaryKey(),
    stateHash: text("state_hash").notNull(),
    sessionId: uuid("session_id").references(() => sessions.id, {
      onDelete: "cascade",
    }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [index("github_sign_in_expiry").on(table.expiresAt)],
);

export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    impersonatorId: uuid("impersonator_id").references(() => users.id, {
      onDelete: "cascade",
    }),
    originalSessionId: uuid("original_session_id").references(
      (): AnyPgColumn => sessions.id,
      { onDelete: "cascade" },
    ),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("sessions_user_idx").on(table.userId),
    index("sessions_original_session_idx").on(table.originalSessionId),
  ],
);

export const workspaces = pgTable(
  "workspaces",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    slug: text("slug").notNull().unique(),
    capabilities: text("capabilities")
      .array()
      .notNull()
      .default(sql`ARRAY['core']::text[]`),
    contextPublicationMode: contextPublicationMode("context_publication_mode")
      .notNull()
      .default("direct"),
    workbenchPermissionMode: workbenchPermissionMode(
      "workbench_permission_mode",
    )
      .notNull()
      .default("supervised"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    suspended: boolean("suspended").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "workspace_capabilities_valid",
      sql`
    ${table.capabilities} @> ARRAY['core']::text[]
    and cardinality(${table.capabilities}) =
      (case when 'core' = any(${table.capabilities}) then 1 else 0 end) +
      (case when 'product' = any(${table.capabilities}) then 1 else 0 end) +
      (case when 'design' = any(${table.capabilities}) then 1 else 0 end) +
      (case when 'delivery' = any(${table.capabilities}) then 1 else 0 end)
  `,
    ),
  ],
);

export const remoteWorkspaceFollows = pgTable(
  "remote_workspace_follows",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    actor: text("actor").notNull(),
    inbox: text("inbox").notNull(),
    handle: text("handle").notNull(),
    name: text("name").notNull(),
    current: boolean("current").default(true).notNull(),
    status: text("status")
      .$type<"pending" | "accepted" | "rejected" | "unfollowed">()
      .default("pending")
      .notNull(),
    delivery: text("delivery")
      .$type<"queued" | "sent" | "failed">()
      .default("queued")
      .notNull(),
    attempt: uuid("attempt"),
    availableAt: timestamp("available_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    acknowledgement: text("acknowledgement"),
    changedAt: timestamp("changed_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex("current_remote_workspace_follow")
      .on(t.userId, t.actor)
      .where(sql`${t.current}`),
    index("queued_remote_workspace_follows")
      .on(t.availableAt)
      .where(sql`${t.delivery} = 'queued'`),
    uniqueIndex("remote_workspace_acknowledgement")
      .on(t.actor, t.acknowledgement)
      .where(sql`${t.acknowledgement} is not null`),
  ],
);

export const remoteStories = pgTable(
  "remote_stories",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    followId: uuid("follow_id")
      .notNull()
      .references(() => remoteWorkspaceFollows.id, { onDelete: "cascade" }),
    objectUri: text("object_uri").notNull(),
    version: timestamp("version", { withTimezone: true }).notNull(),
    story: jsonb("story").$type<RemoteStory>(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.objectUri] }),
    index("remote_stories_follow").on(t.followId, t.version),
  ],
);

export const remoteReplies = pgTable(
  "remote_story_replies",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    followId: uuid("follow_id")
      .notNull()
      .references(() => remoteWorkspaceFollows.id, { onDelete: "cascade" }),
    storyUri: text("story_uri").notNull(),
    objectUri: text("object_uri").notNull(),
    activity: text("activity").notNull(),
    parent: text("parent").notNull(),
    author: text("author").notNull(),
    content: text("content").notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    mentioned: boolean("mentioned").default(false).notNull(),
    delivery: text("delivery").$type<"queued" | "failed" | "sent">(),
    attempt: uuid("attempt"),
    availableAt: timestamp("available_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .default(sql`clock_timestamp()`)
      .notNull(),
  },
  (t) => [
    uniqueIndex("remote_reply_object").on(t.followId, t.objectUri),
    uniqueIndex("remote_reply_activity").on(t.followId, t.activity),
    index("remote_reply_thread").on(t.followId, t.storyUri, t.createdAt),
    index("queued_remote_replies")
      .on(t.availableAt)
      .where(sql`${t.delivery} = 'queued'`),
  ],
);

export const remoteStoryActivities = pgTable(
  "remote_story_activities",
  {
    followId: uuid("follow_id")
      .notNull()
      .references(() => remoteWorkspaceFollows.id, { onDelete: "cascade" }),
    activity: text("activity").notNull(),
    objectUri: text("object_uri").notNull(),
    kind: text("kind").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [primaryKey({ columns: [t.followId, t.activity] })],
);

export const workspaceFollows = pgTable(
  "workspace_follows",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    actor: text("actor").notNull(),
    activity: text("activity").notNull(),
    inbox: text("inbox").notNull(),
    active: boolean("active").notNull(),
    accepted: boolean("accepted").notNull().default(false),
    acceptanceCancelled: boolean("acceptance_cancelled")
      .notNull()
      .default(false),
    attempts: integer("attempts").notNull().default(0),
    nextAttempt: timestamp("next_attempt", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique().on(t.workspaceId, t.actor, t.activity),
    uniqueIndex("workspace_follows_active")
      .on(t.workspaceId, t.actor)
      .where(sql`${t.active}`),
    index("workspace_follows_pending")
      .on(t.nextAttempt)
      .where(sql`${t.active} and not ${t.accepted}`),
  ],
);

export const federationPauses = pgTable(
  "federation_pauses",
  {
    workspaceId: uuid("workspace_id").references(() => workspaces.id, {
      onDelete: "cascade",
    }),
    version: uuid("version").defaultRandom().primaryKey(),
    paused: boolean("paused").notNull(),
    changedBy: uuid("changed_by").references(() => users.id, {
      onDelete: "set null",
    }),
  },
  (t) => [unique().on(t.workspaceId).nullsNotDistinct()],
);

export const federationBlocks = pgTable(
  "federation_blocks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").references(() => workspaces.id, {
      onDelete: "cascade",
    }),
    kind: text("kind").$type<"actor" | "domain">().notNull(),
    target: text("target").notNull(),
  },
  (t) => [unique().on(t.workspaceId, t.kind, t.target).nullsNotDistinct()],
);

export const federationHandles = pgTable("federation_handles", {
  handle: text("handle").primaryKey(),
  origin: text("origin").notNull(),
  userId: uuid("user_id")
    .unique()
    .references(() => users.id, { onDelete: "set null" }),
  personalActorId: uuid("personal_actor_id").unique(),
  workspaceId: uuid("workspace_id")
    .unique()
    .references(() => workspaces.id, { onDelete: "set null" }),
  enabled: boolean("enabled").notNull(),
  version: uuid("version").notNull().defaultRandom(),
  signingKeyEncrypted: text("signing_key_encrypted").notNull(),
});

export const federationConsents = pgTable(
  "federation_consents",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    grantId: uuid("grant_id").notNull().unique().defaultRandom(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.workspaceId] })],
);

export const publicProjectRevisions = pgTable(
  "public_project_revisions",
  {
    sequence: bigint("sequence", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    id: uuid("id").defaultRandom().notNull().unique(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull().defaultRandom(),
    connectionId: uuid("connection_id").notNull(),
    sourceGeneration: integer("source_generation").notNull(),
    publicContext: boolean("public_context").notNull(),
    documents: jsonb("documents")
      .$type<PublicationPreview["documents"]>()
      .notNull(),
    delivery: text("delivery").$type<ProjectProgress["delivery"]>(),
    publishedAt: timestamp("published_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
  },
  (t) => [
    index("public_project_workspace_idx").on(t.workspaceId, t.sequence),
    uniqueIndex("public_project_active_idx")
      .on(t.projectId)
      .where(sql`${t.withdrawnAt} is null`),
  ],
);

export const publicStoryRevisions = pgTable(
  "public_story_revisions",
  {
    sequence: bigint("sequence", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    id: uuid("id").defaultRandom().notNull().unique(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    stableId: text("stable_id").notNull(),
    storyId: uuid("story_id").notNull().defaultRandom(),
    document: jsonb("document")
      .$type<
        PublicationPreview["documents"][number] & { contributorIds: string[] }
      >()
      .notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
  },
  (t) => [
    index("public_story_workspace_idx").on(
      t.workspaceId,
      t.stableId,
      t.sequence,
    ),
    index("public_story_history_idx").on(t.storyId, t.sequence),
  ],
);

export const federatedStories = pgTable(
  "federated_stories",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    storyId: uuid("story_id").notNull(),
    revision: uuid("revision")
      .notNull()
      .references(() => publicStoryRevisions.id, { onDelete: "cascade" }),
    approvedBy: uuid("approved_by")
      .notNull()
      .references(() => users.id),
    approvedAt: timestamp("approved_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }),
    identityVersion: uuid("identity_version").notNull(),
    objectUri: text("object_uri").notNull().unique(),
    actor: text("actor").notNull(),
    audience: text("audience").notNull(),
    title: text("title").notNull(),
    summary: text("summary").notNull(),
    permalink: text("permalink").notNull(),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("federated_stories_active")
      .on(t.storyId)
      .where(sql`${t.retiredAt} is null`),
  ],
);

export const storyDeliveries = pgTable(
  "story_deliveries",
  {
    postId: uuid("post_id")
      .notNull()
      .references(() => federatedStories.id, { onDelete: "cascade" }),
    followId: uuid("follow_id")
      .notNull()
      .references(() => workspaceFollows.id, { onDelete: "cascade" }),
    removal: text("removal").$type<"pending" | "failed" | "accepted">(),
    isUpdate: boolean("is_update").notNull().default(false),
    status: text("status")
      .$type<"pending" | "retrying" | "sent" | "cancelled" | "skipped">()
      .notNull()
      .default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttempt: timestamp("next_attempt", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.postId, t.followId] }),
    index("story_removals_pending")
      .on(t.postId)
      .where(sql`${t.removal} = 'pending'`),
    index("story_deliveries_pending")
      .on(t.nextAttempt)
      .where(sql`${t.status} in ('pending','retrying')`),
  ],
);

export const suggestionPolicies = pgTable("suggestion_policies", {
  workspaceId: uuid("workspace_id")
    .primaryKey()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  mode: text("mode").$type<SuggestionPolicy["mode"]>().notNull(),
});

export const documentSuggestions = pgTable(
  "document_suggestions",
  {
    id: uuid("id").defaultRandom().notNull().unique(),
    reviewerId: uuid("reviewer_id").references(() => users.id),
    publisherId: uuid("publisher_id").references(() => users.id),
    acceptedChange: jsonb("accepted_change").$type<
      NonNullable<ReviewSuggestion["change"]> & {
        source?: ReviewSuggestion["pin"]["source"];
      }
    >(),
    reviewedHead: uuid("reviewed_head"),
    feedback: text("feedback"),
    revision: uuid("revision")
      .notNull()
      .references(() => publicStoryRevisions.id, { onDelete: "cascade" }),
    contributorId: uuid("contributor_id")
      .notNull()
      .references(() => users.id),
    version: integer("version").notNull(),
    status: text("status")
      .$type<NonNullable<DocumentSuggestion["proposal"]>["status"]>()
      .notNull(),
    text: text("text").notNull(),
    posted: boolean("posted").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [primaryKey({ columns: [t.revision, t.contributorId, t.version] })],
);

export const replyTombstones = pgTable("reply_tombstones", {
  identityHash: text("identity_hash").primaryKey(),
});

export const skippedStoryReplies = pgTable(
  "skipped_story_replies",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    activityUri: text("activity_uri").notNull(),
    objectUri: text("object_uri").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.activityUri] }),
    unique().on(t.workspaceId, t.objectUri),
  ],
);

export const storyComments = pgTable(
  "story_comments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    replyTo: uuid("reply_to").references((): AnyPgColumn => storyComments.id, {
      onDelete: "set null",
    }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storyId: uuid("story_id").notNull(),
    revision: uuid("revision")
      .notNull()
      .references(() => publicStoryRevisions.id, { onDelete: "cascade" }),
    authorId: uuid("author_id").references(() => users.id),
    remoteActor: text("remote_actor"),
    remoteInbox: text("remote_inbox"),
    personalActor: text("personal_actor"),
    grantId: uuid("grant_id"),
    remoteUpdatedAt: timestamp("remote_updated_at", { withTimezone: true }),
    remoteDeletedAt: timestamp("remote_deleted_at", { withTimezone: true }),
    objectUri: text("object_uri").unique(),
    activityUri: text("activity_uri").unique(),
    postId: uuid("post_id").references(() => federatedStories.id, {
      onDelete: "cascade",
    }),
    text: text("text").notNull(),
    status: text("status").$type<CommentStatus>().notNull(),
    reviewed: boolean("reviewed").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [index("story_comments_thread").on(t.storyId, t.createdAt)],
);
export const replyRemovals = pgTable(
  "reply_removals",
  {
    objectUri: text("object_uri").notNull(),
    recipient: text("recipient").notNull(),
    inbox: text("inbox").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id").references(() => workspaces.id, {
      onDelete: "cascade",
    }),
    status: text("status")
      .$type<"pending" | "failed" | "sent">()
      .notNull()
      .default("pending"),
  },
  (t) => [
    primaryKey({ columns: [t.objectUri, t.recipient] }),
    index("pending_reply_removals")
      .on(t.userId)
      .where(sql`${t.status} = 'pending'`),
  ],
);

export const storyReplyDeliveries = pgTable(
  "story_reply_deliveries",
  {
    commentId: uuid("comment_id")
      .notNull()
      .references(() => storyComments.id, { onDelete: "cascade" }),
    actor: text("actor").notNull(),
    inbox: text("inbox"),
    status: text("status")
      .$type<"pending" | "retrying" | "sent" | "cancelled">()
      .notNull()
      .default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttempt: timestamp("next_attempt", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.commentId, t.actor] })],
);

export const commentDecisions = pgTable(
  "comment_decisions",
  {
    sequence: bigint("sequence", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    id: uuid("id").notNull().defaultRandom().unique(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storyId: uuid("story_id").notNull(),
    actorId: uuid("actor_id")
      .notNull()
      .references(() => users.id),
    reason: text("reason").notNull(),
    change: jsonb("change").$type<CommentDecision>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [index("comment_decisions_workspace").on(t.workspaceId, t.sequence)],
);

export const replyChanges = pgTable(
  "reply_changes",
  {
    commentId: uuid("comment_id")
      .notNull()
      .references(() => storyComments.id, { onDelete: "cascade" }),
    sequence: bigint("sequence", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    activityUri: text("activity_uri").notNull().unique(),
    decisionId: uuid("decision_id").references(() => commentDecisions.id, {
      onDelete: "cascade",
    }),
    version: uuid("version").defaultRandom().notNull(),
  },
  (t) => [index("reply_changes_decision").on(t.decisionId, t.sequence)],
);

export const abuseReports = pgTable("abuse_reports", {
  id: uuid("id").defaultRandom().primaryKey(),
  reporterId: uuid("reporter_id")
    .notNull()
    .references(() => users.id),
  target: text("target").$type<AbuseReport["target"]>().notNull(),
  targetId: uuid("target_id").notNull(),
  revision: uuid("revision").notNull(),
  reason: text("reason").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  decision: jsonb("decision").$type<AbuseReport["decision"]>(),
});

export const publicStoryFollows = pgTable(
  "public_story_follows",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    storyId: uuid("story_id").notNull(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  },
  (t) => [unique().on(t.storyId, t.userId)],
);

export const publicStoryNotifications = pgTable(
  "public_story_notifications",
  {
    followId: uuid("follow_id")
      .notNull()
      .references(() => publicStoryFollows.id, { onDelete: "cascade" }),
    revision: uuid("revision")
      .notNull()
      .references(() => publicStoryRevisions.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.followId, t.revision] })],
);

export const organizations = pgTable("organizations", {
  id: uuid("id").primaryKey().defaultRandom(),
  suspended: boolean("suspended").notNull().default(false),
  name: text("name").notNull(),
});

export const organizationMemberships = pgTable(
  "organization_memberships",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    role: text("role").$type<OrganizationRole>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.userId] }),
    index("organization_memberships_user").on(t.userId),
    check(
      "organization_memberships_role_check",
      sql`${t.role} in ('member','admin','owner')`,
    ),
  ],
);

export const workspaceOwners = pgTable(
  "workspace_owners",
  {
    workspaceId: uuid("workspace_id")
      .primaryKey()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id),
    organizationId: uuid("organization_id").references(() => organizations.id),
  },
  (t) => [
    index("workspace_owners_organization").on(t.organizationId),
    check(
      "one_workspace_owner",
      sql`num_nonnulls(${t.userId}, ${t.organizationId}) = 1`,
    ),
  ],
);

export const webSearchSettings = pgTable("web_search_settings", {
  workspaceId: uuid("workspace_id")
    .primaryKey()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  provider: text("provider"),
});

export const remoteConnections = pgTable("remote_connections", {
  repositories: jsonb("repositories")
    .$type<{ id: string; generation: number }[]>()
    .notNull()
    .default([]),
  profileIds: uuid("profile_ids").array().notNull().default([]),
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  endpoint: text("endpoint").notNull(),
  version: integer("version").notNull().default(1),
  status: text("status")
    .$type<RemoteConnection["status"]>()
    .notNull()
    .default("disabled"),
  checkedAt: timestamp("checked_at", { withTimezone: true }),
  encryptedCredential: text("encrypted_credential"),
  credentialRef: uuid("credential_ref"),
  rotatedAt: timestamp("rotated_at", { withTimezone: true }),
  operations: jsonb("operations")
    .$type<RemoteConnection["operations"]>()
    .notNull()
    .default([]),
});

export const commandAccessPolicies = pgTable("command_access_policies", {
  workspaceId: uuid("workspace_id")
    .primaryKey()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  destinations: text("destinations").array().notNull(),
  secretNames: text("secret_names").array().notNull(),
});

export const workspaceInvitations = pgTable(
  "workspace_invitations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    roles: workspaceRole("roles").array().notNull(),
    invitedBy: uuid("invited_by")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("workspace_invitations_recipient").on(
      table.userId,
      table.workspaceId,
    ),
  ],
);

export const workbenchQuestionHistory = pgTable("workbench_question_history", {
  threadId: uuid("thread_id")
    .primaryKey()
    .references(() => interactiveThreads.id, { onDelete: "cascade" }),
  entryId: integer("entry_id").notNull(),
  journalIdentity: text("journal_identity").notNull(),
  items: jsonb("items").$type<InteractiveTranscriptItem[]>().notNull(),
});

export const runnerEvents = pgTable(
  "runner_events",
  {
    id: uuid("id").primaryKey(),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => interactiveThreads.id, { onDelete: "cascade" }),
    entryId: integer("entry_id").notNull(),
    runnerId: uuid("runner_id").notNull(),
    model: text("model").notNull(),
    journalIdentity: text("journal_identity").notNull(),
    prompt: jsonb("prompt").$type<InteractiveTranscriptItem>().notNull(),
    parked: jsonb("parked").$type<
      RunnerQuestion & { grantId: string; actorId: string }
    >(),
    accepted: boolean("accepted").notNull().default(false),
    result: text("result"),
  },
  (t) => [unique().on(t.threadId, t.entryId)],
);

export const personalRunnerGrants = pgTable(
  "personal_runner_grants",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    runnerId: uuid("runner_id")
      .notNull()
      .references(() => personalRunners.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
  },
  (t) => [unique().on(t.workspaceId, t.runnerId, t.userId).nullsNotDistinct()],
);

export const personalRunnerPreferences = pgTable(
  "personal_runner_preferences",
  {
    threadId: uuid("thread_id").unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    runnerId: uuid("runner_id").notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId] })],
);

export const workspaceMemberships = pgTable(
  "workspace_memberships",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    roles: workspaceRole("roles").array().notNull(),
    aiValidationEnabled: boolean("ai_validation_enabled")
      .notNull()
      .default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "workspace_membership_roles_required",
      sql`cardinality(${table.roles}) > 0 and array_position(${table.roles}, NULL) is null`,
    ),
    uniqueIndex("workspace_membership_unique").on(
      table.workspaceId,
      table.userId,
    ),
  ],
);

export const auditEvents = pgTable(
  "audit_events",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    workspaceId: uuid("workspace_id").references(() => workspaces.id, {
      onDelete: "set null",
    }),
    actorId: uuid("actor_id").references(() => users.id, {
      onDelete: "set null",
    }),
    impersonatorId: uuid("impersonator_id").references(() => users.id, {
      onDelete: "set null",
    }),
    action: text("action").notNull(),
    targetType: text("target_type").notNull(),
    targetId: text("target_id").notNull(),
    requestId: text("request_id").notNull(),
    outcome: text("outcome").notNull(),
    metadata: jsonb("metadata")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("audit_workspace_created_idx").on(table.workspaceId, table.createdAt),
    index("audit_federation_blocks_idx")
      .on(table.targetType, table.workspaceId, table.id)
      .where(
        sql`${table.targetType} in ('workspace_federation_block', 'installation_federation_block')`,
      ),
  ],
);

export const sessionEvents = pgTable(
  "session_events",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    operationKey: text("operation_key"),
    payload: jsonb("payload")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("events_workspace_id_idx").on(table.workspaceId, table.id),
    uniqueIndex("events_operation_key_unique").on(table.operationKey),
  ],
);

export const jobOutbox = pgTable(
  "job_outbox",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    queue: text("queue").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
    availableAt: timestamp("available_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("job_outbox_pending_idx").on(table.dispatchedAt, table.createdAt),
  ],
);

export const personalGitAccounts = pgTable(
  "personal_git_accounts",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    baseUrl: text("base_url").notNull(),
    accountId: bigint("account_id", { mode: "number" }).notNull(),
    credentialEncrypted: text("credential_encrypted").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.userId, t.provider, t.baseUrl] }),
    unique().on(t.workspaceId, t.provider, t.baseUrl, t.accountId),
  ],
);

const sourceIdentity = () => ({
  workspaceId: uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  url: text("url").notNull(),
  provider: text("provider").notNull(),
  baseUrl: text("base_url").notNull(),
  externalRepositoryId: bigint("external_repository_id", {
    mode: "number",
  }).notNull(),
});

export const legacyRepositorySources = pgTable(
  "legacy_repository_sources",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...sourceIdentity(),
  },
  (t) => [
    unique().on(
      t.workspaceId,
      t.url,
      t.provider,
      t.baseUrl,
      t.externalRepositoryId,
    ),
  ],
);

export const repositoryAccessSources = pgTable(
  "repository_access_sources",
  sourceIdentity(),
  (t) => [
    primaryKey({
      columns: [
        t.workspaceId,
        t.url,
        t.provider,
        t.baseUrl,
        t.externalRepositoryId,
      ],
    }),
  ],
);

export const gitForgeConnections = pgTable(
  "git_forge_connections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    provider: text("provider").notNull().default("forgejo"),
    baseUrl: text("base_url").notNull(),
    apiTokenEncrypted: text("api_token_encrypted").notNull(),
    webhookSecretEncrypted: text("webhook_secret_encrypted").notNull(),
    webhookId: uuid("webhook_id").notNull().defaultRandom().unique(),
    accountId: bigint("account_id", { mode: "number" }).notNull(),
    accountUsername: text("account_username").notNull(),
    managed: boolean("managed").notNull().default(false),
    status: gitForgeConnectionStatus("status").notNull().default("current"),
    errorCode: gitForgeErrorCode("error_code"),
    generation: integer("generation").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("git_forge_connection_workspace_managed_unique").on(
      table.workspaceId,
      table.managed,
    ),
    check(
      "git_forge_connection_provider_valid",
      sql`${table.provider} in ('forgejo', 'gitlab', 'github')`,
    ),
    check(
      "git_forge_connection_account_id_positive",
      sql`${table.accountId} > 0`,
    ),
    check(
      "git_forge_connection_generation_positive",
      sql`${table.generation} > 0`,
    ),
  ],
);

export const penpotConnections = pgTable(
  "penpot_connections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .unique()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    baseUrl: text("base_url").notNull(),
    apiTokenEncrypted: text("api_token_encrypted").notNull(),
    accountId: uuid("account_id").notNull(),
    accountName: text("account_name").notNull(),
    sourceGeneration: integer("source_generation").notNull().default(1),
    status: text("status")
      .$type<"current" | "unavailable">()
      .notNull()
      .default("current"),
    errorCode: text("error_code"),
    generation: integer("generation").notNull().default(1),
    webhookId: uuid("webhook_id").notNull().unique().defaultRandom(),
    webhookSecretHash: text("webhook_secret_hash"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "penpot_connection_generation_positive",
      sql`${table.generation} > 0`,
    ),
    check(
      "penpot_connection_source_generation_positive",
      sql`${table.sourceGeneration} > 0`,
    ),
    check(
      "penpot_connection_status_valid",
      sql`${table.status} in ('current', 'unavailable')`,
    ),
    check(
      "penpot_connection_webhook_hash_valid",
      sql`${table.webhookSecretHash} is null or ${table.webhookSecretHash} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);

export const penpotSources = pgTable(
  "penpot_sources",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => penpotConnections.id, { onDelete: "cascade" }),
    fileId: uuid("file_id").notNull(),
    name: text("name").notNull(),
    status: text("status")
      .$type<"current" | "stale" | "unavailable" | "failed">()
      .notNull()
      .default("stale"),
    errorCode: text("error_code"),
    sourceUrl: text("source_url"),
    currentSnapshotId: uuid("current_snapshot_id"),
    generation: integer("generation").notNull().default(1),
    synchronizedGeneration: integer("synchronized_generation"),
    leaseId: uuid("lease_id"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    attempts: integer("attempts").notNull().default(0),
    synchronizedAt: timestamp("synchronized_at", { withTimezone: true }),
    nextPollAt: timestamp("next_poll_at", { withTimezone: true })
      .notNull()
      .default(sql`now() + interval '5 minutes'`),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("penpot_source_file_unique").on(table.connectionId, table.fileId),
    index("penpot_source_poll_idx").on(table.nextPollAt),
    check("penpot_source_generation_positive", sql`${table.generation} > 0`),
    check("penpot_source_attempts_nonnegative", sql`${table.attempts} >= 0`),
    check(
      "penpot_source_status_valid",
      sql`${table.status} in ('current', 'stale', 'unavailable', 'failed')`,
    ),
    foreignKey({
      name: "penpot_source_current_snapshot_fk",
      columns: [table.id, table.currentSnapshotId],
      foreignColumns: [penpotSnapshots.sourceId, penpotSnapshots.id],
    }),
  ],
);

export const penpotSnapshots = pgTable(
  "penpot_snapshots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sourceId: uuid("source_id")
      .notNull()
      .references((): AnyPgColumn => penpotSources.id, { onDelete: "cascade" }),
    sourceGeneration: integer("source_generation").notNull(),
    sourceRevision: text("source_revision").notNull(),
    externalSnapshotId: uuid("external_snapshot_id"),
    checksum: text("checksum").notNull(),
    sourceUrl: text("source_url").notNull(),
    sourceModifiedAt: timestamp("source_modified_at", {
      withTimezone: true,
    }).notNull(),
    objects: jsonb("objects").$type<PenpotObject[]>().notNull(),
    documentKey: text("document_key").notNull(),
    documentChecksum: text("document_checksum").notNull(),
    documentBytes: integer("document_bytes").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("penpot_snapshot_revision_unique").on(
      table.sourceId,
      table.sourceGeneration,
      table.sourceRevision,
    ),
    unique("penpot_snapshot_external_id_unique").on(
      table.sourceId,
      table.sourceGeneration,
      table.externalSnapshotId,
    ),
    unique("penpot_snapshot_source_id_unique").on(table.sourceId, table.id),
    check(
      "penpot_snapshot_checksum_valid",
      sql`${table.checksum} ~ '^[0-9a-f]{64}$' and ${table.documentChecksum} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "penpot_snapshot_document_bytes_positive",
      sql`${table.documentBytes} > 0`,
    ),
    check(
      "penpot_snapshot_generation_positive",
      sql`${table.sourceGeneration} > 0`,
    ),
  ],
);

export const penpotWebhookDeliveries = pgTable(
  "penpot_webhook_deliveries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => penpotConnections.id, { onDelete: "cascade" }),
    connectionGeneration: integer("connection_generation").notNull(),
    checksum: text("checksum").notNull(),
    rawBody: text("raw_body").notNull(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("penpot_webhook_checksum_unique").on(
      table.connectionId,
      table.connectionGeneration,
      table.checksum,
    ),
    check(
      "penpot_webhook_checksum_valid",
      sql`${table.checksum} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);

export const repositoryConnections = pgTable(
  "repository_connections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    gitForgeConnectionId: uuid("git_forge_connection_id").references(
      () => gitForgeConnections.id,
      { onDelete: "set null" },
    ),
    externalRepositoryId: bigint("external_repository_id", { mode: "number" }),
    fullName: text("full_name"),
    defaultBranch: text("default_branch"),
    kind: repositoryKind("kind").notNull(),
    managed: boolean("managed").notNull().default(false),
    url: text("url"),
    descriptionUrl: text("description_url"),
    description: text("description"),
    ref: text("ref"),
    credentialEncrypted: text("credential_encrypted"),
    pendingUrl: text("pending_url"),
    pendingRef: text("pending_ref"),
    pendingCredentialEncrypted: text("pending_credential_encrypted"),
    pendingGitForgeConnectionId: uuid(
      "pending_git_forge_connection_id",
    ).references(() => gitForgeConnections.id, { onDelete: "set null" }),
    pendingExternalRepositoryId: bigint("pending_external_repository_id", {
      mode: "number",
    }),
    pendingFullName: text("pending_full_name"),
    pendingDefaultBranch: text("pending_default_branch"),
    pendingSourceGeneration: integer("pending_source_generation"),
    generation: integer("generation").notNull().default(1),
    refreshGeneration: integer("refresh_generation"),
    sourceGeneration: integer("source_generation").notNull().default(1),
    status: repositoryStatus("status").notNull().default("never_synchronized"),
    currentRevision: text("current_revision"),
    nextBranchCheckAt: timestamp("next_branch_check_at", { withTimezone: true })
      .notNull()
      .default(sql`now() + random() * interval '15 minutes'`),
    sourceTimestamp: timestamp("source_timestamp", { withTimezone: true }),
    synchronizedAt: timestamp("synchronized_at", { withTimezone: true }),
    errorCode: text("error_code"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("repository_connection_singleton_unique")
      .on(table.workspaceId, table.kind)
      .where(
        sql`${table.kind} = 'context' or (${table.kind} = 'primary_application' and ${table.deletedAt} is null)`,
      ),
    unique("repository_connection_workspace_id_unique").on(
      table.workspaceId,
      table.id,
    ),
    check(
      "repository_connection_git_forge_metadata_complete",
      sql`
    ${table.gitForgeConnectionId} is null
    or (${table.externalRepositoryId} is not null and ${table.externalRepositoryId} > 0 and ${table.fullName} is not null and ${table.defaultBranch} is not null)
  `,
    ),
    check(
      "repository_connection_source_generation_positive",
      sql`${table.sourceGeneration} > 0`,
    ),
    check(
      "repository_connection_pending_source_generation_positive",
      sql`${table.pendingSourceGeneration} is null or ${table.pendingSourceGeneration} > 0`,
    ),
  ],
);

// Retain existing issue links after removing Delivery's issue-linking feature.
export const deliveryIssueLinks = pgTable(
  "delivery_issue_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull(),
    connectionId: uuid("connection_id").notNull(),
    sourceGeneration: integer("source_generation").notNull(),
    repository: text("repository").notNull(),
    revision: text("revision").notNull(),
    tag: text("tag"),
    issueUrl: text("issue_url").notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.connectionId],
      foreignColumns: [
        repositoryConnections.workspaceId,
        repositoryConnections.id,
      ],
    }).onDelete("cascade"),
    uniqueIndex("delivery_issue_revision_unique").on(
      table.workspaceId,
      table.connectionId,
      table.sourceGeneration,
      table.revision,
      table.issueUrl,
    ),
  ],
);

export const workspaceProvisioning = pgTable(
  "workspace_provisioning",
  {
    workspaceId: uuid("workspace_id")
      .primaryKey()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    operationId: uuid("operation_id").notNull().unique(),
    requestedByUserId: uuid("requested_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    status: workspaceProvisioningStatus("status")
      .notNull()
      .default("provisioning"),
    step: text("step").notNull().default("starting"),
    attempts: integer("attempts").notNull().default(0),
    errorCode: text("error_code"),
    retryAt: timestamp("retry_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "workspace_provisioning_attempts_nonnegative",
      sql`${table.attempts} >= 0`,
    ),
  ],
);

export const gitForgeWebhookDeliveries = pgTable(
  "git_forge_webhook_deliveries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => gitForgeConnections.id, { onDelete: "cascade" }),
    deliveryId: text("delivery_id").notNull(),
    event: text("event").notNull(),
    eventKind: text("event_kind"),
    linkedReviewPending: boolean("linked_review_pending")
      .notNull()
      .default(false),
    linkedReviewAttempts: integer("linked_review_attempts")
      .notNull()
      .default(0),
    linkedReviewSource: jsonb("linked_review_source").$type<{
      connectionId: string;
      sourceGeneration: number;
      forgeGeneration: number;
      linkId: string | null;
      operationId: string | null;
    }>(),
    linkedReviewRetryAt: timestamp("linked_review_retry_at", {
      withTimezone: true,
    }).defaultNow(),
    rawBody: text("raw_body").notNull(),
    checksum: text("checksum").notNull(),
    repositoryId: text("repository_id"),
    ref: text("ref"),
    beforeRevision: text("before_revision"),
    afterRevision: text("after_revision"),
    status: gitForgeWebhookDeliveryStatus("status")
      .notNull()
      .default("pending"),
    errorCode: gitForgeErrorCode("error_code"),
    attempts: integer("attempts").notNull().default(0),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("linked_review_due")
      .on(table.linkedReviewRetryAt)
      .where(sql`${table.linkedReviewPending}`),
    uniqueIndex("git_forge_webhook_delivery_connection_delivery_unique").on(
      table.connectionId,
      table.deliveryId,
    ),
    index("git_forge_webhook_delivery_pending_idx").on(
      table.status,
      table.createdAt,
    ),
    index("git_forge_webhook_delivery_push_lookup_idx").on(
      table.connectionId,
      table.eventKind,
      table.status,
      table.repositoryId,
      table.ref,
      table.afterRevision,
    ),
    check(
      "git_forge_webhook_delivery_attempts_nonnegative",
      sql`${table.attempts} >= 0`,
    ),
    check(
      "git_forge_webhook_delivery_checksum_valid",
      sql`${table.checksum} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);

export const repositoryRevisions = pgTable(
  "repository_revisions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => repositoryConnections.id, { onDelete: "cascade" }),
    operationId: uuid("operation_id").notNull(),
    revision: text("revision").notNull(),
    url: text("url").notNull(),
    ref: text("ref").notNull(),
    sourceGeneration: integer("source_generation").notNull().default(1),
    sourceTimestamp: timestamp("source_timestamp", {
      withTimezone: true,
    }).notNull(),
    synchronizedAt: timestamp("synchronized_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("repository_revision_operation_unique").on(table.operationId),
    index("repository_revision_connection_idx").on(
      table.connectionId,
      table.synchronizedAt,
    ),
    check(
      "repository_revision_source_generation_positive",
      sql`${table.sourceGeneration} > 0`,
    ),
  ],
);

export const contextIndexRuns = pgTable(
  "context_index_runs",
  {
    firstParents: text("first_parents").array(),
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => repositoryConnections.id, { onDelete: "cascade" }),
    revision: text("revision").notNull(),
    jobId: text("job_id").notNull(),
    status: contextIndexRunStatus("status").notNull().default("pending"),
    current: boolean("current").notNull().default(false),
    attempts: integer("attempts").notNull().default(0),
    artifactCount: integer("artifact_count").notNull().default(0),
    errorCode: text("error_code"),
    retryAt: timestamp("retry_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("context_index_run_connection_revision_completed_unique")
      .on(table.connectionId, table.revision)
      .where(sql`${table.status} = 'completed'`),
    uniqueIndex("context_index_run_workspace_current_unique")
      .on(table.workspaceId)
      .where(sql`${table.current} = true`),
    unique("context_index_run_workspace_id_unique").on(
      table.workspaceId,
      table.id,
    ),
    index("context_index_run_workspace_created_idx").on(
      table.workspaceId,
      table.createdAt,
    ),
    check(
      "context_index_run_revision_valid",
      sql`${table.revision} ~ '^[0-9a-f]{40,64}$'`,
    ),
    check(
      "context_index_run_attempts_nonnegative",
      sql`${table.attempts} >= 0`,
    ),
  ],
);

export const indexedContextArtifacts = pgTable(
  "indexed_context_artifacts",
  {
    storyDecisionRevision: text("story_decision_revision"),
    storyAssignmentHistory: jsonb("story_assignment_history").$type<
      NonNullable<RepositorySnapshotFile["storyAssignmentHistory"]>
    >(),
    storyStatusRevision: text("story_status_revision"),
    storyReviewStatusRevision: text("story_review_status_revision"),
    storyRevision: text("story_revision"),
    storyCreatedAt: timestamp("story_created_at", { withTimezone: true }),
    storyUpdatedAt: timestamp("story_updated_at", { withTimezone: true }),
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => contextIndexRuns.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    stableId: text("stable_id"),
    type: text("type").$type<ArtifactType>(),
    title: text("title"),
    status: text("status").$type<ArtifactStatus>(),
    owners: text("owners")
      .array()
      .notNull()
      .default(sql`ARRAY[]::text[]`),
    capabilities: text("capabilities")
      .array()
      .$type<Capability[]>()
      .notNull()
      .default(sql`ARRAY[]::text[]`),
    properties: jsonb("properties")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    markdown: text("markdown").notNull(),
    authoritative: boolean("authoritative").notNull(),
    validationErrors: jsonb("validation_errors")
      .$type<ArtifactValidationError[]>()
      .notNull()
      .default([]),
    searchDocument: text("search_document").notNull(),
  },
  (table) => [
    uniqueIndex("indexed_context_artifact_run_path_unique").on(
      table.runId,
      table.path,
    ),
    uniqueIndex("indexed_context_artifact_run_id_unique").on(
      table.runId,
      table.id,
    ),
    index("indexed_context_artifact_run_stable_id_idx").on(
      table.runId,
      table.stableId,
    ),
    index("indexed_context_artifact_search_idx").using(
      "gin",
      sql`to_tsvector('simple', ${table.searchDocument})`,
    ),
  ],
);

export const storyBrowserChecks = pgTable(
  "story_browser_checks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storyId: text("story_id").notNull(),
    capabilities: text("capabilities").array().$type<Capability[]>().notNull(),
    proposal: jsonb("proposal").$type<BrowserCheckProposal>().notNull(),
    confirmationId: uuid("confirmation_id"),
    confirmedBy: uuid("confirmed_by").notNull(),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    outcome: text("outcome").$type<BrowserCheck["outcome"]>().notNull(),
    observation: text("observation").notNull(),
    requireScreenshot: boolean("require_screenshot").notNull().default(false),
    screenshot: jsonb("screenshot").$type<{
      checksum: string;
      bytes: number;
    }>(),
  },
  (table) => [
    index("story_browser_checks_history_idx").on(
      table.workspaceId,
      table.storyId,
      table.confirmedAt,
    ),
    uniqueIndex("story_browser_checks_confirmation_idx").on(
      table.workspaceId,
      table.storyId,
      table.confirmedBy,
      table.confirmationId,
    ),
  ],
);

export const indexedContextLinks = pgTable(
  "indexed_context_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => contextIndexRuns.id, { onDelete: "cascade" }),
    sourceArtifactId: uuid("source_artifact_id").notNull(),
    resolvedTargetArtifactId: uuid("resolved_target_artifact_id"),
    key: text("key").notNull(),
    kind: text("kind").$type<ArtifactLink["kind"]>().notNull(),
    label: text("label").notNull(),
    target: text("target").notNull(),
    targetPath: text("target_path"),
    start: integer("start_offset").notNull(),
    end: integer("end_offset").notNull(),
  },
  (table) => [
    uniqueIndex("indexed_context_link_run_key_unique").on(
      table.runId,
      table.key,
    ),
    index("indexed_context_link_target_idx").on(
      table.runId,
      table.resolvedTargetArtifactId,
    ),
    foreignKey({
      columns: [table.runId, table.sourceArtifactId],
      foreignColumns: [
        indexedContextArtifacts.runId,
        indexedContextArtifacts.id,
      ],
      name: "indexed_context_link_source_run_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.runId, table.resolvedTargetArtifactId],
      foreignColumns: [
        indexedContextArtifacts.runId,
        indexedContextArtifacts.id,
      ],
      name: "indexed_context_link_target_run_fk",
    }).onDelete("cascade"),
  ],
);

export const gapScans = pgTable("gap_scans", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  requestedByUserId: uuid("requested_by_user_id")
    .notNull()
    .references(() => users.id),
  runId: uuid("run_id")
    .notNull()
    .references(() => contextIndexRuns.id, { onDelete: "cascade" }),
  sourceGeneration: integer("source_generation").notNull(),
  capabilities: text("capabilities").array().$type<Capability[]>().notNull(),
  scope: text("scope").notNull().default("published"),
  selection: jsonb("selection").$type<
    GapScanSelection & {
      analysis?: {
        scopeKey: string;
        inputs: Record<string, string>;
        findingCount: number;
        comparison: GapComparison;
      };
    }
  >(),
  retryId: uuid("retry_id"),
  ideaResult: jsonb("idea_result").$type<{ ideas: ProductIdea[] | null }>(),
  status: text("status").notNull().default("queued"),
  storyCount: integer("story_count"),
  errorCode: text("error_code"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
});

export const gaps = pgTable(
  "gaps",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    subject: text("subject").notNull(),
    discrepancy: text("discrepancy").notNull(),
    activity: jsonb("activity")
      .$type<
        {
          connectionId: string;
          sourceGeneration: number;
          capabilities: Capability[];
          deliverySources?: { repositoryId: string; generation: number }[];
          entry: GapActivity;
        }[]
      >()
      .notNull()
      .default([]),
    status: text("status").notNull().default("open"),
  },
  (table) => [
    unique("gap_identity").on(
      table.workspaceId,
      table.subject,
      table.discrepancy,
    ),
  ],
);

export const gapReports = pgTable("gap_reports", {
  gapId: uuid("gap_id")
    .primaryKey()
    .references(() => gaps.id, { onDelete: "cascade" }),
  artifactId: uuid("artifact_id")
    .notNull()
    .references(() => indexedContextArtifacts.id, { onDelete: "cascade" }),
  sourceGeneration: integer("source_generation").notNull(),
  quote: text("quote").notNull(),
  reason: text("reason").notNull(),
  assessment: jsonb("assessment").$type<GapAssessment>().notNull(),
});

export const gapEvidence = pgTable(
  "gap_evidence",
  {
    gapId: uuid("gap_id")
      .notNull()
      .references(() => gaps.id, { onDelete: "cascade" }),
    scanId: uuid("scan_id")
      .notNull()
      .references(() => gapScans.id, { onDelete: "cascade" }),
    artifactId: uuid("artifact_id")
      .notNull()
      .references(() => indexedContextArtifacts.id, { onDelete: "cascade" }),
    quote: text("quote").notNull(),
    reason: text("reason").notNull(),
    assessment: jsonb("assessment").$type<GapAssessment>(),
  },
  (table) => [primaryKey({ columns: [table.gapId, table.scanId] })],
);

export const indexedContextRelationships = pgTable(
  "indexed_context_relationships",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => contextIndexRuns.id, { onDelete: "cascade" }),
    sourceArtifactId: uuid("source_artifact_id").notNull(),
    resolvedTargetArtifactId: uuid("resolved_target_artifact_id"),
    key: text("key").notNull(),
    type: text("type").$type<ArtifactRelationshipType>().notNull(),
    target: text("target").notNull(),
    targetPath: text("target_path"),
  },
  (table) => [
    uniqueIndex("indexed_context_relationship_run_key_unique").on(
      table.runId,
      table.key,
    ),
    index("indexed_context_relationship_source_idx").on(
      table.runId,
      table.sourceArtifactId,
    ),
    index("indexed_context_relationship_target_idx").on(
      table.runId,
      table.resolvedTargetArtifactId,
    ),
    foreignKey({
      columns: [table.runId, table.sourceArtifactId],
      foreignColumns: [
        indexedContextArtifacts.runId,
        indexedContextArtifacts.id,
      ],
      name: "indexed_context_relationship_source_run_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.runId, table.resolvedTargetArtifactId],
      foreignColumns: [
        indexedContextArtifacts.runId,
        indexedContextArtifacts.id,
      ],
      name: "indexed_context_relationship_target_run_fk",
    }).onDelete("cascade"),
  ],
);

export const applicationIndexRuns = pgTable(
  "application_index_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => repositoryConnections.id, { onDelete: "cascade" }),
    revision: text("revision").notNull(),
    sourceUrl: text("source_url").notNull(),
    sourceRef: text("source_ref").notNull(),
    sourceFullName: text("source_full_name"),
    sourceGeneration: integer("source_generation").notNull().default(1),
    jobId: text("job_id").notNull(),
    status: applicationIndexRunStatus("status").notNull().default("pending"),
    current: boolean("current").notNull().default(false),
    attempts: integer("attempts").notNull().default(0),
    fileCount: integer("file_count").notNull().default(0),
    symbolCount: integer("symbol_count").notNull().default(0),
    coverage: jsonb("coverage").$type<ApplicationIndexCoverage>(),
    errorCode: text("error_code"),
    retryAt: timestamp("retry_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("application_index_run_source_revision_completed_unique")
      .on(table.connectionId, table.revision, table.sourceGeneration)
      .where(sql`${table.status} = 'completed'`),
    uniqueIndex("application_index_run_connection_current_unique")
      .on(table.connectionId)
      .where(sql`${table.current} = true`),
    unique("application_index_run_workspace_id_unique").on(
      table.workspaceId,
      table.id,
    ),
    index("application_index_run_workspace_created_idx").on(
      table.workspaceId,
      table.createdAt,
    ),
    check(
      "application_index_run_revision_valid",
      sql`${table.revision} ~ '^[0-9a-f]{40,64}$'`,
    ),
    check(
      "application_index_run_attempts_nonnegative",
      sql`${table.attempts} >= 0`,
    ),
    check(
      "application_index_run_source_generation_positive",
      sql`${table.sourceGeneration} > 0`,
    ),
    check(
      "application_index_run_counts_nonnegative",
      sql`${table.fileCount} >= 0 and ${table.symbolCount} >= 0`,
    ),
    check(
      "application_index_run_completed_coverage_present",
      sql`${table.status} <> 'completed' or ${table.coverage} is not null`,
    ),
  ],
);

export const indexedApplicationFiles = pgTable(
  "indexed_application_files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => applicationIndexRuns.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    language: text("language"),
    content: text("content").notNull(),
    byteCount: integer("byte_count").notNull(),
    checksum: text("checksum").notNull(),
    searchDocument: text("search_document").notNull(),
  },
  (table) => [
    uniqueIndex("indexed_application_file_run_path_unique").on(
      table.runId,
      table.path,
    ),
    unique("indexed_application_file_run_id_unique").on(table.runId, table.id),
    index("indexed_application_file_search_idx").using(
      "gin",
      sql`to_tsvector('simple', ${table.searchDocument})`,
    ),
    check(
      "indexed_application_file_byte_count_nonnegative",
      sql`${table.byteCount} >= 0`,
    ),
    check(
      "indexed_application_file_checksum_valid",
      sql`${table.checksum} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);

export const indexedApplicationSymbols = pgTable(
  "indexed_application_symbols",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => applicationIndexRuns.id, { onDelete: "cascade" }),
    fileId: uuid("file_id").notNull(),
    name: text("name").notNull(),
    kind: text("kind").$type<ApplicationSymbolKind>().notNull(),
    startLine: integer("start_line").notNull(),
    startColumn: integer("start_column").notNull(),
    endLine: integer("end_line").notNull(),
    endColumn: integer("end_column").notNull(),
    searchDocument: text("search_document").notNull(),
  },
  (table) => [
    index("indexed_application_symbol_run_name_idx").on(
      table.runId,
      table.name,
    ),
    index("indexed_application_symbol_search_idx").using(
      "gin",
      sql`to_tsvector('simple', ${table.searchDocument})`,
    ),
    foreignKey({
      columns: [table.runId, table.fileId],
      foreignColumns: [
        indexedApplicationFiles.runId,
        indexedApplicationFiles.id,
      ],
      name: "indexed_application_symbol_file_run_fk",
    }).onDelete("cascade"),
    check(
      "indexed_application_symbol_kind_valid",
      sql`${table.kind} in ('function', 'class', 'interface', 'type_alias', 'enum', 'variable', 'method')`,
    ),
    check(
      "indexed_application_symbol_location_valid",
      sql`${table.startLine} > 0 and ${table.startColumn} > 0 and ${table.endLine} > 0 and ${table.endColumn} > 0 and (${table.endLine} > ${table.startLine} or (${table.endLine} = ${table.startLine} and ${table.endColumn} >= ${table.startColumn}))`,
    ),
  ],
);

export const contextDrafts = pgTable(
  "context_drafts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    number: integer("number").notNull().default(0),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => repositoryConnections.id, { onDelete: "cascade" }),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    path: text("path").notNull(),
    baseRevision: text("base_revision").notNull(),
    baseGeneration: integer("base_generation").notNull().default(1),
    baseSourceGeneration: integer("base_source_generation"),
    baseContent: text("base_content"),
    independentlyAuthored: boolean("independently_authored")
      .notNull()
      .default(false),
    mergeReceiptId: bigint("merge_receipt_id", { mode: "number" }).references(
      () => auditEvents.id,
    ),
    artifact: jsonb("artifact").$type<DraftArtifactInput>().notNull(),
    findingSources: jsonb("finding_sources")
      .$type<NonNullable<ContextDraft["findingSources"]>>()
      .notNull()
      .default([]),
    renderedMarkdown: text("rendered_markdown").notNull(),
    conflictRevision: text("conflict_revision"),
    conflictContent: text("conflict_content"),
    conflicts: jsonb("conflicts")
      .$type<ContextDraftConflict[]>()
      .notNull()
      .default([]),
    status: draftStatus("status").notNull().default("draft"),
    submissionHash: text("submission_hash"),
    reviewUpdate:
      jsonb("review_update").$type<NonNullable<ContextDraft["reviewUpdate"]>>(),
    reviewInputOnly: boolean("review_input_only").notNull().default(false),
    lastSavedByUserId: uuid("last_saved_by_user_id").references(
      () => users.id,
      { onDelete: "set null" },
    ),
    publicationOperationId: uuid("publication_operation_id").unique(),
    publicationError: text("publication_error"),
    publicationFailureCode: text("publication_failure_code"),
    branchCheckRequestId: uuid("branch_check_request_id"),
    branchCheckExpiresAt: timestamp("branch_check_expires_at", {
      withTimezone: true,
    }),
    publishRequestedAt: timestamp("publish_requested_at", {
      withTimezone: true,
    }),
    branch: text("branch"),
    publishedRevision: text("published_revision"),
    publishedMarkdown: text("published_markdown"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("context_drafts_workspace_updated_idx").on(
      table.workspaceId,
      table.updatedAt,
    ),
    uniqueIndex("context_drafts_workspace_number_unique").on(
      table.workspaceId,
      table.number,
    ),
    check("context_drafts_number_positive", sql`${table.number} > 0`),
  ],
);

export const draftAiReviews = pgTable(
  "draft_ai_reviews",
  {
    id: uuid("id").primaryKey(),
    draftId: uuid("draft_id")
      .notNull()
      .references(() => contextDrafts.id, { onDelete: "cascade" }),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull(),
    report: jsonb("report").$type<DraftAiReviewResponse>().notNull(),
  },
  (table) => [
    index("draft_ai_reviews_latest_idx").on(
      table.draftId,
      table.requestedAt,
      table.id,
    ),
  ],
);

export const contextChangeSubmissions = pgTable("context_change_submissions", {
  requestId: uuid("request_id").primaryKey(),
  draftId: uuid("draft_id")
    .notNull()
    .references(() => contextDrafts.id, { onDelete: "cascade" }),
  draftSnapshot: jsonb("draft_snapshot").notNull(),
});

export const contextReviews = pgTable(
  "context_reviews",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    draftId: uuid("draft_id")
      .notNull()
      .references(() => contextDrafts.id, { onDelete: "cascade" }),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => repositoryConnections.id, { onDelete: "cascade" }),
    gitForgeConnectionId: uuid("git_forge_connection_id")
      .notNull()
      .references(() => gitForgeConnections.id, { onDelete: "cascade" }),
    operationId: uuid("operation_id").notNull().unique(),
    generation: integer("generation").notNull().default(1),
    targetBranch: text("target_branch").notNull(),
    targetRevision: text("target_revision").notNull(),
    headBranch: text("head_branch").notNull(),
    headRevision: text("head_revision"),
    externalPullRequestId: bigint("external_pull_request_id", {
      mode: "number",
    }),
    pullRequestNumber: integer("pull_request_number"),
    pullRequestUrl: text("pull_request_url"),
    state: contextReviewState("state").notNull().default("open"),
    approvedBy: text("approved_by"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    mergedRevision: text("merged_revision"),
    mergedAt: timestamp("merged_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    sourceUpdatedAt: timestamp("source_updated_at", { withTimezone: true }),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    errorDetails: jsonb("error_details").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("context_review_draft_generation_unique").on(
      table.draftId,
      table.generation,
    ),
    uniqueIndex("context_review_pull_request_unique").on(
      table.gitForgeConnectionId,
      table.externalPullRequestId,
    ),
    index("context_review_workspace_updated_idx").on(
      table.workspaceId,
      table.updatedAt,
    ),
    check("context_review_generation_positive", sql`${table.generation} > 0`),
    check(
      "context_review_target_revision_valid",
      sql`${table.targetRevision} ~ '^[0-9a-f]{40,64}$'`,
    ),
    check(
      "context_review_head_revision_valid",
      sql`${table.headRevision} is null or ${table.headRevision} ~ '^[0-9a-f]{40,64}$'`,
    ),
    check(
      "context_review_merged_revision_valid",
      sql`${table.mergedRevision} is null or ${table.mergedRevision} ~ '^[0-9a-f]{40,64}$'`,
    ),
    check(
      "context_review_pull_request_complete",
      sql`
    (${table.externalPullRequestId} is null and ${table.pullRequestNumber} is null and ${table.pullRequestUrl} is null)
    or (${table.externalPullRequestId} > 0 and ${table.pullRequestNumber} > 0 and ${table.pullRequestUrl} is not null)
  `,
    ),
    check(
      "context_review_approval_complete",
      sql`
    (${table.approvedBy} is null and ${table.approvedAt} is null)
    or (${table.approvedBy} is not null and ${table.approvedAt} is not null)
  `,
    ),
    check(
      "context_review_merge_complete",
      sql`
    (${table.mergedRevision} is null and ${table.mergedAt} is null)
    or (${table.mergedRevision} is not null and ${table.mergedAt} is not null)
  `,
    ),
    check(
      "context_review_error_complete",
      sql`
    (${table.errorCode} is null and ${table.errorMessage} is null)
    or (${table.errorCode} is not null and ${table.errorMessage} is not null)
  `,
    ),
  ],
);

export const loginAttempts = pgTable(
  "login_attempts",
  {
    key: text("key").primaryKey(),
    failures: integer("failures").notNull().default(0),
    blockedUntil: timestamp("blocked_until", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("login_attempts_updated_idx").on(table.updatedAt)],
);

export const analysisSessions = pgTable(
  "analysis_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    number: integer("number").notNull().default(0),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    requestedByUserId: uuid("requested_by_user_id")
      .notNull()
      .references(() => users.id),
    operationId: uuid("operation_id").notNull().unique(),
    origin: jsonb("origin").$type<AnalysisSessionOrigin>().notNull(),
    instruction: text("instruction").notNull(),
    capabilities: text("capabilities").array().$type<Capability[]>().notNull(),
    status: analysisSessionLifecycle("status").notNull().default("queued"),
    attemptCount: integer("attempt_count").notNull().default(0),
    workbenchCommand: boolean("workbench_command").notNull().default(false),
    staleAt: timestamp("stale_at", { withTimezone: true }),
    cancellationRequestedAt: timestamp("cancellation_requested_at", {
      withTimezone: true,
    }),
    cancellationRequestedByUserId: uuid(
      "cancellation_requested_by_user_id",
    ).references(() => users.id),
    cancellationReason: text("cancellation_reason"),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    errorRetryable: boolean("error_retryable"),
    executionProvenance: jsonb("execution_provenance")
      .$type<AnalysisExecutionProvenance>()
      .notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("analysis_session_workspace_id_unique").on(
      table.workspaceId,
      table.id,
    ),
    index("analysis_session_workspace_created_idx").on(
      table.workspaceId,
      table.createdAt,
    ),
    index("analysis_session_workspace_status_idx").on(
      table.workspaceId,
      table.status,
    ),
    check(
      "analysis_session_attempt_count_nonnegative",
      sql`${table.attemptCount} >= 0`,
    ),
    uniqueIndex("analysis_sessions_workspace_number_unique").on(
      table.workspaceId,
      table.number,
    ),
    check("analysis_sessions_number_positive", sql`${table.number} > 0`),
    check(
      "analysis_session_instruction_present",
      sql`length(${table.instruction}) > 0`,
    ),
    check(
      "analysis_session_capabilities_valid",
      sql`
    ${table.capabilities} @> ARRAY['core']::text[]
    and cardinality(${table.capabilities}) =
      (case when 'core' = any(${table.capabilities}) then 1 else 0 end) +
      (case when 'product' = any(${table.capabilities}) then 1 else 0 end) +
      (case when 'design' = any(${table.capabilities}) then 1 else 0 end) +
      (case when 'delivery' = any(${table.capabilities}) then 1 else 0 end)
  `,
    ),
    check(
      "analysis_session_cancellation_complete",
      sql`
    (${table.cancellationRequestedAt} is null and ${table.cancellationRequestedByUserId} is null and ${table.cancellationReason} is null)
    or (${table.cancellationRequestedAt} is not null and ${table.cancellationRequestedByUserId} is not null)
  `,
    ),
    check(
      "analysis_session_error_complete",
      sql`
    (${table.errorCode} is null and ${table.errorMessage} is null and ${table.errorRetryable} is null)
    or (${table.errorCode} is not null and ${table.errorMessage} is not null and ${table.errorRetryable} is not null)
  `,
    ),
    check(
      "analysis_session_terminal_completed_at",
      sql`
    (${table.status} in ('completed', 'failed', 'cancelled') and ${table.completedAt} is not null)
    or (${table.status}::text in ('queued', 'running', 'waiting_for_approval') and ${table.completedAt} is null)
  `,
    ),
    check(
      "analysis_session_cancelled_has_request",
      sql`${table.status} <> 'cancelled' or ${table.cancellationRequestedAt} is not null`,
    ),
  ],
);

export const proposalReviewInputs = pgTable(
  "proposal_review_inputs",
  {
    sessionId: uuid("session_id")
      .primaryKey()
      .references(() => analysisSessions.id, { onDelete: "cascade" }),
    draftId: uuid("draft_id")
      .notNull()
      .references(() => contextDrafts.id, { onDelete: "cascade" }),
    instruction: text("instruction").notNull(),
    evidence: jsonb("evidence").notNull().$type<{
      draftContentHash: string;
      draftUpdatedAt: string;
      baseRevision: string;
      capabilities: Capability[];
      contextRevision: string | null;
      codeRevision: string | null;
      files: { path: string; content: string }[];
      contextArtifactsSupplied: number;
      designSnapshotIds: string[];
      parentFeature?: {
        target: string;
        path: string | null;
        excerpt: string | null;
      };
      contextExcerpts?: { path: string; content: string }[];
      designTargets?: string[];
      penpotObjects?: import("@werkli/contracts").PenpotReviewObject[];
      reviewKind?: "validation" | "impact";
      coverageNotes?: string[];
      storyMarkdown?: string;
      storyCode?: {
        connectionId: string;
        sourceGeneration: number;
        symbols: { path: string; name: string; line: number }[];
      };
      confirmedDesigns?: (import("@werkli/contracts").PenpotReviewObject & {
        artifactRevision: string | null;
      })[];
      featureAssessment?: {
        draftPath: string;
        symbols: { path: string; name: string; line: number }[];
        coverageNotes?: string[];
      };
    }>(),
  },
  (t) => [index("proposal_review_draft_idx").on(t.draftId)],
);

export const piDurableOperations = pgTable(
  "pi_durable_operations",
  {
    workspaceId: uuid("workspace_id").notNull(),
    analysisSessionId: uuid("analysis_session_id").notNull(),
    operationId: uuid("operation_id").primaryKey(),
    requestHash: text("request_hash").notNull(),
    version: integer("version").notNull(),
    checkpoint: jsonb("checkpoint").$type<unknown>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.analysisSessionId],
      foreignColumns: [analysisSessions.workspaceId, analysisSessions.id],
      name: "pi_durable_operation_session_workspace_fk",
    }).onDelete("cascade"),
    index("pi_durable_operation_session_idx").on(
      table.workspaceId,
      table.analysisSessionId,
    ),
    check(
      "pi_durable_operation_version_nonnegative",
      sql`${table.version} >= 0`,
    ),
    check(
      "pi_durable_operation_request_hash_valid",
      sql`${table.requestHash} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const analysisSessionSources = pgTable(
  "analysis_session_sources",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull(),
    analysisSessionId: uuid("analysis_session_id").notNull(),
    kind: analysisSessionSourceKind("kind").notNull(),
    availability: analysisSessionSourceAvailability("availability").notNull(),
    connectionId: uuid("connection_id"),
    sourceGeneration: integer("source_generation"),
    revision: text("revision"),
    contextIndexRunId: uuid("context_index_run_id"),
    applicationIndexRunId: uuid("application_index_run_id"),
    unavailableReason: text("unavailable_reason"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("analysis_session_source_session_kind_unique").on(
      table.analysisSessionId,
      table.kind,
    ),
    foreignKey({
      columns: [table.workspaceId, table.analysisSessionId],
      foreignColumns: [analysisSessions.workspaceId, analysisSessions.id],
      name: "analysis_session_source_session_workspace_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.workspaceId, table.connectionId],
      foreignColumns: [
        repositoryConnections.workspaceId,
        repositoryConnections.id,
      ],
      name: "analysis_session_source_connection_workspace_fk",
    }),
    foreignKey({
      columns: [table.workspaceId, table.contextIndexRunId],
      foreignColumns: [contextIndexRuns.workspaceId, contextIndexRuns.id],
      name: "analysis_session_source_context_run_workspace_fk",
    }),
    foreignKey({
      columns: [table.workspaceId, table.applicationIndexRunId],
      foreignColumns: [
        applicationIndexRuns.workspaceId,
        applicationIndexRuns.id,
      ],
      name: "analysis_session_source_application_run_workspace_fk",
    }),
    check(
      "analysis_session_source_generation_positive",
      sql`${table.sourceGeneration} is null or ${table.sourceGeneration} > 0`,
    ),
    check(
      "analysis_session_source_revision_valid",
      sql`${table.revision} is null or ${table.revision} ~ '^[0-9a-f]{40,64}$'`,
    ),
    check(
      "analysis_session_source_state_valid",
      sql`
    (${table.availability} = 'available'
      and ${table.connectionId} is not null and ${table.sourceGeneration} is not null and ${table.revision} is not null
      and ((${table.kind} = 'context' and ${table.contextIndexRunId} is not null and ${table.applicationIndexRunId} is null)
        or (${table.kind} = 'code' and ${table.contextIndexRunId} is null and ${table.applicationIndexRunId} is not null))
      and ${table.unavailableReason} is null)
    or (${table.availability} = 'unavailable'
      and ${table.contextIndexRunId} is null and ${table.applicationIndexRunId} is null
      and ${table.unavailableReason} is not null
      and ((${table.connectionId} is null and ${table.sourceGeneration} is null and ${table.revision} is null)
        or (${table.connectionId} is not null and ${table.sourceGeneration} is not null and ${table.revision} is not null)))
  `,
    ),
  ],
);

export const analysisSessionAttempts = pgTable(
  "analysis_session_attempts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull(),
    analysisSessionId: uuid("analysis_session_id").notNull(),
    attemptNumber: integer("attempt_number").notNull(),
    operationId: uuid("operation_id").notNull().unique(),
    jobId: text("job_id"),
    status: analysisSessionLifecycle("status").notNull().default("queued"),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    errorRetryable: boolean("error_retryable"),
    retryAt: timestamp("retry_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("analysis_session_attempt_session_number_unique").on(
      table.analysisSessionId,
      table.attemptNumber,
    ),
    unique("analysis_session_attempt_session_id_unique").on(
      table.analysisSessionId,
      table.id,
    ),
    index("analysis_session_attempt_retry_idx").on(table.status, table.retryAt),
    foreignKey({
      columns: [table.workspaceId, table.analysisSessionId],
      foreignColumns: [analysisSessions.workspaceId, analysisSessions.id],
      name: "analysis_session_attempt_session_workspace_fk",
    }).onDelete("cascade"),
    check(
      "analysis_session_attempt_number_positive",
      sql`${table.attemptNumber} > 0`,
    ),
    check(
      "analysis_session_attempt_error_complete",
      sql`
    (${table.errorCode} is null and ${table.errorMessage} is null and ${table.errorRetryable} is null)
    or (${table.errorCode} is not null and ${table.errorMessage} is not null and ${table.errorRetryable} is not null)
  `,
    ),
    check(
      "analysis_session_attempt_terminal_completed_at",
      sql`
    (${table.status} in ('completed', 'failed', 'cancelled') and ${table.completedAt} is not null)
    or (${table.status}::text in ('queued', 'running', 'waiting_for_approval') and ${table.completedAt} is null)
  `,
    ),
    check(
      "analysis_session_attempt_failed_has_error",
      sql`${table.status} <> 'failed' or ${table.errorCode} is not null`,
    ),
  ],
);

export const analysisSessionEvents = pgTable(
  "analysis_session_events",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    workspaceId: uuid("workspace_id").notNull(),
    analysisSessionId: uuid("analysis_session_id").notNull(),
    attemptId: uuid("attempt_id"),
    sequence: integer("sequence").notNull(),
    type: text("type").notNull(),
    idempotencyKey: text("idempotency_key"),
    payload: jsonb("payload").$type<AnalysisSessionEventPayload>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("analysis_session_event_session_sequence_unique").on(
      table.analysisSessionId,
      table.sequence,
    ),
    uniqueIndex("analysis_session_event_session_idempotency_unique").on(
      table.analysisSessionId,
      table.idempotencyKey,
    ),
    index("analysis_session_event_workspace_session_sequence_idx").on(
      table.workspaceId,
      table.analysisSessionId,
      table.sequence,
    ),
    foreignKey({
      columns: [table.workspaceId, table.analysisSessionId],
      foreignColumns: [analysisSessions.workspaceId, analysisSessions.id],
      name: "analysis_session_event_session_workspace_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.analysisSessionId, table.attemptId],
      foreignColumns: [
        analysisSessionAttempts.analysisSessionId,
        analysisSessionAttempts.id,
      ],
      name: "analysis_session_event_attempt_session_fk",
    }),
    check(
      "analysis_session_event_sequence_positive",
      sql`${table.sequence} > 0`,
    ),
    check(
      "analysis_session_event_type_valid",
      sql`${table.type} in ('lifecycle', 'progress', 'conversation', 'finding', 'failure')`,
    ),
    check(
      "analysis_session_event_payload_type_matches",
      sql`${table.payload} ->> 'type' = ${table.type}`,
    ),
  ],
);

export const commandRequests = pgTable(
  "command_requests",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    analysisSessionId: uuid("analysis_session_id").notNull(),
    attemptId: uuid("attempt_id").notNull(),
    requestedByUserId: uuid("requested_by_user_id")
      .notNull()
      .references(() => users.id),
    generation: integer("generation").notNull(),
    agentEventIdentity: text("agent_event_identity").notNull(),
    requestedDestination: text("requested_destination"),
    requestedSecretName: text("requested_secret_name"),
    privateRequest: jsonb("private_request").$type<PrivateCommandRequest>(),
    workbenchCapture: jsonb("workbench_capture").$type<WorkbenchCapture>(),
    request: jsonb("request").$type<NormalizedCommandRequest>().notNull(),
    digest: text("digest").notNull(),
    pinnedInputDigest: text("pinned_input_digest").notNull(),
    status: text("status")
      .$type<
        | "policy_denied"
        | "waiting_for_approval"
        | "review_denied"
        | "review_expired"
        | "stale"
        | "execution_queued"
        | "running"
        | "completed"
        | "failed"
        | "timed_out"
        | "cancelled"
      >()
      .notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("command_request_identity_unique").on(
      table.workspaceId,
      table.analysisSessionId,
      table.attemptId,
      table.id,
    ),
    unique("command_request_digest_unique").on(table.id, table.digest),
    unique("command_request_attempt_generation_unique").on(
      table.attemptId,
      table.generation,
    ),
    unique("command_request_agent_event_unique").on(
      table.attemptId,
      table.agentEventIdentity,
    ),
    uniqueIndex("command_request_one_active_per_attempt")
      .on(table.attemptId)
      .where(
        sql`${table.status} in ('waiting_for_approval', 'execution_queued', 'running')`,
      ),
    foreignKey({
      columns: [table.workspaceId, table.analysisSessionId],
      foreignColumns: [analysisSessions.workspaceId, analysisSessions.id],
      name: "command_request_session_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.analysisSessionId, table.attemptId],
      foreignColumns: [
        analysisSessionAttempts.analysisSessionId,
        analysisSessionAttempts.id,
      ],
      name: "command_request_attempt_fk",
    }),
    check("command_request_generation_positive", sql`${table.generation} > 0`),
    check(
      "command_request_digest_valid",
      sql`${table.digest} ~ '^[0-9a-f]{64}$' and ${table.pinnedInputDigest} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "command_request_terminal_state",
      sql`(${table.status} in ('waiting_for_approval', 'execution_queued', 'running') and ${table.completedAt} is null) or (${table.status} in ('policy_denied', 'review_denied', 'review_expired', 'stale', 'completed', 'failed', 'timed_out', 'cancelled') and ${table.completedAt} is not null)`,
    ),
  ],
);

export const commandPolicyDecisions = pgTable(
  "command_policy_decisions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    commandId: uuid("command_id").notNull().unique(),
    commandDigest: text("command_digest").notNull(),
    policyVersion: text("policy_version").notNull(),
    ruleId: text("rule_id").notNull(),
    outcome: text("outcome")
      .$type<CommandPolicyDecision["outcome"]>()
      .notNull(),
    reason: text("reason").notNull(),
    limits: jsonb("limits").$type<CommandPolicyDecision["limits"]>().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("command_decision_identity_unique").on(
      table.commandId,
      table.commandDigest,
      table.id,
    ),
    unique("command_decision_execution_authority_unique").on(
      table.id,
      table.outcome,
    ),
    foreignKey({
      columns: [table.commandId, table.commandDigest],
      foreignColumns: [commandRequests.id, commandRequests.digest],
      name: "command_decision_request_fk",
    }).onDelete("cascade"),
    check(
      "command_decision_expiry_valid",
      sql`(${table.outcome} = 'approval_required' and ${table.expiresAt} is not null and ${table.expiresAt} = ${table.createdAt} + interval '15 minutes') or (${table.outcome} in ('allow', 'deny') and ${table.expiresAt} is null)`,
    ),
  ],
);

export const privateCommandResponses = pgTable("private_command_responses", {
  commandId: uuid("command_id")
    .primaryKey()
    .references(() => commandRequests.id, { onDelete: "cascade" }),
  ciphertext: text("ciphertext").notNull(),
});

export const commandReviews = pgTable(
  "command_reviews",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    commandId: uuid("command_id").notNull().unique(),
    policyDecisionId: uuid("policy_decision_id").notNull(),
    commandDigest: text("command_digest").notNull(),
    reviewerUserId: uuid("reviewer_user_id")
      .notNull()
      .references(() => users.id),
    outcome: text("outcome").$type<"approved" | "denied">().notNull(),
    note: text("note"),
    decidedAt: timestamp("decided_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    consumingOperationId: uuid("consuming_operation_id").unique(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
  },
  (table) => [
    unique("command_review_identity_unique").on(
      table.commandId,
      table.commandDigest,
      table.policyDecisionId,
      table.id,
      table.consumingOperationId,
    ),
    foreignKey({
      columns: [table.commandId, table.commandDigest, table.policyDecisionId],
      foreignColumns: [
        commandPolicyDecisions.commandId,
        commandPolicyDecisions.commandDigest,
        commandPolicyDecisions.id,
      ],
      name: "command_review_decision_fk",
    }),
    check(
      "command_review_outcome_valid",
      sql`${table.outcome} in ('approved', 'denied')`,
    ),
    check(
      "command_review_note_bounded",
      sql`${table.note} is null or length(${table.note}) <= 1000`,
    ),
    check(
      "command_review_consumption_complete",
      sql`(${table.consumingOperationId} is null and ${table.consumedAt} is null) or (${table.outcome} = 'approved' and ${table.consumingOperationId} is not null and ${table.consumedAt} is not null)`,
    ),
  ],
);

export const commandExecutions = pgTable(
  "command_executions",
  {
    workbenchDispatchedAt: timestamp("workbench_dispatched_at", {
      withTimezone: true,
    }),
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull(),
    analysisSessionId: uuid("analysis_session_id").notNull(),
    attemptId: uuid("attempt_id").notNull(),
    commandId: uuid("command_id").notNull().unique(),
    policyDecisionId: uuid("policy_decision_id").notNull(),
    policyOutcome: text("policy_outcome")
      .$type<"allow" | "approval_required">()
      .notNull(),
    reviewId: uuid("review_id"),
    operationId: uuid("operation_id").notNull().unique(),
    commandDigest: text("command_digest").notNull(),
    signedBodyDigest: text("signed_body_digest"),
    cancellationOperationId: uuid("cancellation_operation_id").unique(),
    stale: boolean("stale").notNull().default(false),
    result: jsonb("result").$type<CommandResult>(),
    state: text("state")
      .$type<
        | "queued"
        | "running"
        | "completed"
        | "failed"
        | "timed_out"
        | "cancelled"
      >()
      .notNull()
      .default("queued"),
    appliedLimits: jsonb("applied_limits")
      .$type<CommandPolicyDecision["limits"]>()
      .notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("command_execution_workspace_operation_unique").on(
      table.workspaceId,
      table.operationId,
    ),
    foreignKey({
      columns: [
        table.workspaceId,
        table.analysisSessionId,
        table.attemptId,
        table.commandId,
      ],
      foreignColumns: [
        commandRequests.workspaceId,
        commandRequests.analysisSessionId,
        commandRequests.attemptId,
        commandRequests.id,
      ],
      name: "command_execution_request_fk",
    }),
    foreignKey({
      columns: [table.commandId, table.commandDigest, table.policyDecisionId],
      foreignColumns: [
        commandPolicyDecisions.commandId,
        commandPolicyDecisions.commandDigest,
        commandPolicyDecisions.id,
      ],
      name: "command_execution_decision_fk",
    }),
    foreignKey({
      columns: [table.policyDecisionId, table.policyOutcome],
      foreignColumns: [
        commandPolicyDecisions.id,
        commandPolicyDecisions.outcome,
      ],
      name: "command_execution_authority_fk",
    }),
    foreignKey({
      columns: [
        table.commandId,
        table.commandDigest,
        table.policyDecisionId,
        table.reviewId,
        table.operationId,
      ],
      foreignColumns: [
        commandReviews.commandId,
        commandReviews.commandDigest,
        commandReviews.policyDecisionId,
        commandReviews.id,
        commandReviews.consumingOperationId,
      ],
      name: "command_execution_consumed_review_fk",
    }),
    check(
      "command_execution_terminal_state",
      sql`(${table.state} in ('queued', 'running') and ${table.completedAt} is null) or (${table.state} in ('completed', 'failed', 'timed_out', 'cancelled') and ${table.completedAt} is not null)`,
    ),
    check(
      "command_execution_review_required",
      sql`(${table.policyOutcome} = 'allow' and ${table.reviewId} is null) or (${table.policyOutcome} = 'approval_required' and ${table.reviewId} is not null)`,
    ),
  ],
);

export const commandSourceTargets = pgTable(
  "command_source_targets",
  {
    executionOperationId: uuid("execution_operation_id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    descriptor: jsonb("descriptor").$type<CommandSourceDescriptor>().notNull(),
    descriptorDigest: text("descriptor_digest").notNull(),
    state: text("state")
      .$type<"pending" | "preparing" | "prepared" | "failed">()
      .notNull()
      .default("pending"),
    reason: text("reason").$type<CommandPreparationFailureReason>(),
    attempts: integer("attempts").notNull().default(0),
    attemptLimit: integer("attempt_limit").notNull().default(3),
    deadlineAt: timestamp("deadline_at", { withTimezone: true }).notNull(),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    activeDeliveryId: uuid("active_delivery_id"),
    failureOperationId: uuid("failure_operation_id").unique(),
    receipt: jsonb("receipt").$type<CommandSourcePreparationResult>(),
    reconciliation: text("reconciliation")
      .$type<"pending" | "completed">()
      .notNull()
      .default("pending"),
    runtimeState: text("runtime_state")
      .$type<"unknown" | "existing" | "not_started">()
      .notNull()
      .default("unknown"),
    sourceCleanup: text("source_cleanup")
      .$type<"pending" | "completed" | "failed">()
      .notNull()
      .default("pending"),
    reconcileAt: timestamp("reconcile_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    reconcileLeaseUntil: timestamp("reconcile_lease_until", {
      withTimezone: true,
    }),
    reconcileGeneration: integer("reconcile_generation").notNull().default(0),
    reconciliationAttempts: integer("reconciliation_attempts")
      .notNull()
      .default(0),
    cleanupAttempts: integer("cleanup_attempts").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("command_source_target_ownership_unique").on(
      table.workspaceId,
      table.executionOperationId,
      table.descriptorDigest,
    ),
    foreignKey({
      columns: [table.workspaceId, table.executionOperationId],
      foreignColumns: [
        commandExecutions.workspaceId,
        commandExecutions.operationId,
      ],
      name: "command_source_target_execution_fk",
    }).onDelete("cascade"),
    check(
      "command_source_target_digest_valid",
      sql`${table.descriptorDigest} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "command_source_target_budget_valid",
      sql`${table.attempts} >= 0 and ${table.attempts} <= ${table.attemptLimit} and ${table.attemptLimit} = 3 and ${table.deadlineAt} = ${table.createdAt} + interval '15 minutes'`,
    ),
    check(
      "command_source_target_state_valid",
      sql`${table.state} in ('pending', 'preparing', 'prepared', 'failed') and ((${table.state} = 'failed') = (${table.reason} is not null and ${table.failureOperationId} is not null)) and ((${table.state} = 'prepared') = (${table.receipt} is not null))`,
    ),
    check(
      "command_source_target_cleanup_valid",
      sql`${table.sourceCleanup} in ('pending', 'completed', 'failed') and ${table.reconciliation} in ('pending', 'completed') and ${table.runtimeState} in ('unknown', 'existing', 'not_started') and ${table.cleanupAttempts} >= 0 and ${table.reconciliationAttempts} >= 0 and ${table.reconcileGeneration} >= 0`,
    ),
    index("command_source_target_reconcile_due").on(table.reconcileAt),
  ],
);

export const commandSourceDeliveries = pgTable(
  "command_source_deliveries",
  {
    requestOperationId: uuid("request_operation_id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    executionOperationId: uuid("execution_operation_id").notNull(),
    descriptorDigest: text("descriptor_digest").notNull(),
    bodyDigest: text("body_digest").notNull(),
    action: text("action").$type<"prepare" | "fail">().notNull(),
    state: text("state")
      .$type<"in_flight" | "prepared" | "retryable_failure" | "rejected">()
      .notNull()
      .default("in_flight"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [
        table.workspaceId,
        table.executionOperationId,
        table.descriptorDigest,
      ],
      foreignColumns: [
        commandSourceTargets.workspaceId,
        commandSourceTargets.executionOperationId,
        commandSourceTargets.descriptorDigest,
      ],
      name: "command_source_delivery_target_fk",
    }).onDelete("cascade"),
    check(
      "command_source_delivery_digest_valid",
      sql`${table.bodyDigest} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "command_source_delivery_action_valid",
      sql`${table.action} in ('prepare', 'fail') and ${table.state} in ('in_flight', 'prepared', 'retryable_failure', 'rejected') and ${table.requestOperationId} <> ${table.executionOperationId}`,
    ),
  ],
);

export const analysisSessionFindings = pgTable(
  "analysis_session_findings",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    analysisSessionId: uuid("analysis_session_id").notNull(),
    ordinal: integer("ordinal").notNull(),
    title: text("title").notNull(),
    summary: text("summary").notNull(),
    evidenceReferences: jsonb("evidence_references")
      .$type<AnalysisSessionEvidenceReference[]>()
      .notNull()
      .default([]),
    evidenceCoverage: jsonb("evidence_coverage")
      .$type<AnalysisSessionEvidenceCoverage>()
      .notNull(),
    uncertainty: analysisSessionUncertainty("uncertainty").notNull(),
    relationships: jsonb("relationships")
      .$type<AnalysisSessionFindingRelationship[]>()
      .notNull()
      .default([]),
    executionProvenance: jsonb("execution_provenance")
      .$type<AnalysisExecutionProvenance>()
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("analysis_session_finding_session_ordinal_unique").on(
      table.analysisSessionId,
      table.ordinal,
    ),
    index("analysis_session_finding_workspace_session_idx").on(
      table.workspaceId,
      table.analysisSessionId,
    ),
    foreignKey({
      columns: [table.workspaceId, table.analysisSessionId],
      foreignColumns: [analysisSessions.workspaceId, analysisSessions.id],
      name: "analysis_session_finding_session_workspace_fk",
    }).onDelete("cascade"),
    check(
      "analysis_session_finding_ordinal_positive",
      sql`${table.ordinal} > 0`,
    ),
    check(
      "analysis_session_finding_content_present",
      sql`length(${table.title}) > 0 and length(${table.summary}) > 0`,
    ),
  ],
);

export const workspaceAgentProfiles = pgTable(
  "workspace_agent_profiles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    scope: text("scope").$type<"workspace_bot" | "user_agent">().notNull(),
    ownerUserId: uuid("owner_user_id").references(() => users.id, {
      onDelete: "cascade",
    }),
    name: text("name").notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    baseUrl: text("base_url"),
    encryptedCredential: text("encrypted_credential"),
    enabled: boolean("enabled").notNull().default(true),
    disabledTools: text("disabled_tools").array().notNull().default([]),
    toolVersion: integer("tool_version").notNull().default(0),
    toolsChangedBy: uuid("tools_changed_by").references(() => users.id, {
      onDelete: "set null",
    }),
    allowedCapabilities: jsonb("allowed_capabilities")
      .$type<Capability[]>()
      .notNull()
      .default(["core"]),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("workspace_agent_profile_workspace_scope_idx").on(
      table.workspaceId,
      table.scope,
      table.ownerUserId,
    ),
    check(
      "workspace_agent_profile_scope_owner_valid",
      sql`(${table.scope} = 'workspace_bot' and ${table.ownerUserId} is null) or (${table.scope} = 'user_agent' and ${table.ownerUserId} is not null)`,
    ),
  ],
);

export const aiUsageCalls = pgTable(
  "ai_usage_calls",
  {
    callId: uuid("call_id").primaryKey(),
    revision: integer("revision").notNull().default(0),
    cacheReadTokens: bigint("cache_read_tokens", { mode: "number" }),
    cacheWriteTokens: bigint("cache_write_tokens", { mode: "number" }),
    actorId: uuid("actor_id"),
    runnerId: uuid("runner_id"),
    runnerGrantId: uuid("runner_grant_id"),
    reportedAt: timestamp("reported_at", { withTimezone: true }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    runId: uuid("run_id").notNull(),
    kind: text("kind")
      .$type<import("@werkli/contracts").AiUsageKind>()
      .notNull(),
    profileId: uuid("profile_id").notNull(),
    ownerUserId: uuid("owner_user_id"),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    inputTokens: bigint("input_tokens", { mode: "number" }),
    outputTokens: bigint("output_tokens", { mode: "number" }),
    costUsd: numeric("cost_usd", { mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("ai_usage_workspace_owner_run_idx").on(
      t.workspaceId,
      t.ownerUserId,
      t.runId,
    ),
  ],
);

export const codeReviews = pgTable(
  "code_reviews",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    analysisSessionId: uuid("analysis_session_id"),
    mode: text("mode").$type<"human" | "agent">().notNull().default("human"),
    baseRevision: text("base_revision").notNull(),
    headRevision: text("head_revision").notNull(),
    pullRequestNumber: integer("pull_request_number"),
    pullRequestUrl: text("pull_request_url"),
    mergeAdvice: text("merge_advice").notNull(),
    repositoryPin: jsonb("repository_pin").$type<{
      kind: ConnectedRepositoryKind;
      connectionId: string;
      forgeId: string;
      externalRepositoryId: number | null;
      sourceGeneration: number;
    }>(),
    summary: text("summary").notNull(),
    model: text("model").notNull(),
    verifierModel: text("verifier_model"),
    status: text("status")
      .$type<"completed" | "failed">()
      .notNull()
      .default("completed"),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("code_review_workspace_session_idx").on(
      table.workspaceId,
      table.analysisSessionId,
      table.createdAt,
    ),
    foreignKey({
      columns: [table.workspaceId, table.analysisSessionId],
      foreignColumns: [analysisSessions.workspaceId, analysisSessions.id],
      name: "code_review_session_workspace_fk",
    }).onDelete("cascade"),
    check(
      "code_review_mode_valid",
      sql`${table.mode} in ('human', 'agent') and ${table.status} in ('completed', 'failed')`,
    ),
  ],
);

export const codeReviewFindings = pgTable(
  "code_review_findings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    reviewId: uuid("review_id")
      .notNull()
      .references(() => codeReviews.id, { onDelete: "cascade" }),
    filePath: text("file_path").notNull(),
    startLine: integer("start_line").notNull(),
    endLine: integer("end_line").notNull(),
    severity: text("severity")
      .$type<"low" | "medium" | "high" | "critical">()
      .notNull(),
    verifiersConfirmed: integer("verifiers_confirmed").notNull().default(1),
    citationVerified: boolean("citation_verified"),
    verificationReason: text("verification_reason"),
    citation:
      jsonb("citation").$type<NonNullable<CodeReviewFinding["citation"]>>(),
    rechecks: jsonb("rechecks")
      .$type<NonNullable<CodeReviewFinding["rechecks"]>>()
      .notNull()
      .default([]),
    title: text("title").notNull(),
    body: text("body").notNull(),
    decision: text("decision")
      .$type<"open" | "fixed" | "dismissed">()
      .notNull()
      .default("open"),
    decisionNote: text("decision_note"),
    decidedByUserId: uuid("decided_by_user_id").references(() => users.id),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decisionHistory: jsonb("decision_history")
      .$type<NonNullable<CodeReviewFinding["decisionHistory"]>>()
      .notNull()
      .default([]),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("code_review_finding_review_idx").on(
      table.workspaceId,
      table.reviewId,
    ),
    check(
      "code_review_finding_lines_valid",
      sql`${table.startLine} > 0 and ${table.endLine} >= ${table.startLine} and ${table.verifiersConfirmed} >= 0`,
    ),
    check(
      "code_review_finding_severity_decision_valid",
      sql`${table.severity} in ('low', 'medium', 'high', 'critical') and ${table.decision} in ('open', 'fixed', 'dismissed')`,
    ),
  ],
);

export const mcpTokens = pgTable(
  "mcp_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    tokenPrefix: text("token_prefix").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("mcp_token_workspace_user_idx").on(table.workspaceId, table.userId),
    check("mcp_token_hash_valid", sql`${table.tokenHash} ~ '^[0-9a-f]{64}$'`),
  ],
);

export const workspaceAccessTokens = pgTable(
  "workspace_access_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    tokenPrefix: text("token_prefix").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    scopes: text("scopes")
      .array()
      .$type<WorkspaceAccessTokenScope[]>()
      .notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedByUserId: uuid("revoked_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("workspace_access_token_workspace_user_idx").on(
      table.workspaceId,
      table.userId,
    ),
    check(
      "workspace_access_token_hash_valid",
      sql`${table.tokenHash} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "workspace_access_token_scopes_non_empty",
      sql`cardinality(${table.scopes}) > 0`,
    ),
  ],
);

export const workspaceAgentSkills = pgTable(
  "workspace_agent_skills",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    instructions: text("instructions").notNull(),
    useCases: jsonb("use_cases")
      .$type<
        Array<"po" | "implementation" | "review" | "analysis" | "design">
      >()
      .notNull(),
    enabled: boolean("enabled").notNull().default(true),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
    source: text("source"),
    sourceType: text("source_type").$type<"manual" | "github" | "url">(),
    skillPath: text("skill_path"),
    computedHash: text("computed_hash"),
    syncedAt: timestamp("synced_at", { withTimezone: true }),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("workspace_agent_skill_workspace_idx").on(
      table.workspaceId,
      table.enabled,
    ),
  ],
);

export const workspacePrompts = pgTable(
  "workspace_prompts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    promptKey: text("prompt_key").notNull(),
    content: text("content").notNull(),
    updatedByUserId: uuid("updated_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("workspace_prompts_workspace_key_unique").on(
      table.workspaceId,
      table.promptKey,
    ),
    index("workspace_prompts_workspace_idx").on(table.workspaceId),
  ],
);

export const storyDesignLinks = pgTable(
  "story_design_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storyArtifactId: text("story_artifact_id").notNull(),
    artifactRevision: text("artifact_revision"),
    mockupReplacesBoardId: text("mockup_replaces_board_id"),
    mockupWriteUnconfirmed: boolean("mockup_write_unconfirmed")
      .notNull()
      .default(false),
    mockupSourceGeneration: integer("mockup_source_generation"),
    penpotSourceId: uuid("penpot_source_id")
      .notNull()
      .references(() => penpotSources.id, { onDelete: "cascade" }),
    penpotObjectId: text("penpot_object_id").notNull(),
    objectKind: text("object_kind")
      .$type<"file" | "board" | "flow" | "component">()
      .notNull(),
    objectName: text("object_name").notNull(),
    sourceUrl: text("source_url").notNull(),
    pinnedSnapshotId: uuid("pinned_snapshot_id").references(
      () => penpotSnapshots.id,
      { onDelete: "set null" },
    ),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("story_design_link_unique").on(
      table.workspaceId,
      table.storyArtifactId,
      table.penpotSourceId,
      table.penpotObjectId,
    ),
    index("story_design_link_story_idx").on(
      table.workspaceId,
      table.storyArtifactId,
    ),
  ],
);

export type ToolAuthority = {
  runner?: { id: string; grantId: string; model: string };
  clarificationSource?: string;
  userId: string;
  profileId: string;
  threadId?: string;
  patId?: string;
  operation?: string;
};

const toolAuthorities = () =>
  jsonb("tool_authorities").$type<ToolAuthority[]>().notNull().default([]);

export const workspaceSchedules = pgTable(
  "workspace_schedules",
  {
    webhookVersion: integer("webhook_version").notNull().default(0),
    webhookApproval: text("webhook_approval"),
    webhookRejectedAt: timestamp("webhook_rejected_at", { withTimezone: true }),
    webhookSalt: text("webhook_salt"),
    webhookFields: jsonb("webhook_fields")
      .$type<string[]>()
      .notNull()
      .default([]),
    webhookPreview: jsonb("webhook_preview").$type<ScheduleWebhookPreview>(),
    disclosureVersion: integer("disclosure_version").notNull().default(0),
    disclosures: jsonb("disclosures")
      .$type<{ name: string; digest: string }[]>()
      .notNull()
      .default([]),
    toolAuthorities: toolAuthorities(),
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    prompt: text("prompt").notNull(),
    triggerKind: text("trigger_kind").$type<ScheduleTriggerKind>().notNull(),
    cronExpression: text("cron_expression"),
    runAt: timestamp("run_at", { withTimezone: true }),
    timezone: text("timezone").notNull(),
    agentProfileId: uuid("agent_profile_id").references(
      () => workspaceAgentProfiles.id,
      { onDelete: "set null" },
    ),
    modelOverride: text("model_override"),
    baseBranch: text("base_branch"),
    status: text("status").$type<ScheduleStatus>().notNull().default("active"),
    pauseReason: text("pause_reason"),
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }),
    lastRunAt: timestamp("last_run_at", { withTimezone: true }),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    updatedByUserId: uuid("updated_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("workspace_schedules_workspace_status_idx").on(
      table.workspaceId,
      table.status,
    ),
    index("workspace_schedules_due_idx").on(table.status, table.nextRunAt),
  ],
);

export const workbenchPrStacks = pgTable("workbench_pr_stacks", {
  threadId: uuid("thread_id")
    .primaryKey()
    .references((): AnyPgColumn => interactiveThreads.id, {
      onDelete: "cascade",
    }),
  version: integer("version").notNull(),
  connectionId: uuid("connection_id").notNull(),
  sourceGeneration: integer("source_generation").notNull(),
  forgeId: uuid("forge_id").notNull(),
  items: jsonb("items")
    .$type<{ number: number; guide?: PrGuide }[]>()
    .notNull(),
});

export const interactiveThreads = pgTable(
  "interactive_threads",
  {
    personalRunnerId: uuid("personal_runner_id"),
    resultSchema: jsonb("result_schema").$type<Record<string, unknown>>(),
    toolAuthorities: toolAuthorities(),
    id: uuid("id").primaryKey().defaultRandom(),
    number: integer("number").notNull().default(0),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id),
    agentProfileId: uuid("agent_profile_id")
      .notNull()
      .references(() => workspaceAgentProfiles.id, { onDelete: "cascade" }),
    modelOverride: text("model_override"),
    scheduleId: uuid("schedule_id").references(() => workspaceSchedules.id, {
      onDelete: "set null",
    }),
    scheduleRunId: uuid("schedule_run_id"),
    startedBySchedule: boolean("started_by_schedule").notNull().default(false),
    disabledTools: text("disabled_tools").array().notNull().default([]),
    toolVersion: integer("tool_version").notNull().default(0),
    toolsChangedBy: uuid("tools_changed_by").references(() => users.id, {
      onDelete: "set null",
    }),
    parentThreadId: uuid("parent_thread_id").references(
      (): AnyPgColumn => interactiveThreads.id,
      { onDelete: "set null" },
    ),
    clientRequestId: text("client_request_id"),
    title: text("title").notNull(),
    storyArtifactId: text("story_artifact_id"),
    storyPath: text("story_path"),
    storyRevision: text("story_revision"),
    deliveredStoryFingerprint: text("delivered_story_fingerprint"),
    applicationRepositoryUrl: text("application_repository_url"),
    applicationConnectionId: uuid("application_connection_id"),
    applicationSourceGeneration: integer("application_source_generation"),
    branch: text("branch").notNull(),
    baseBranch: text("base_branch").notNull().default("main"),
    baseRevision: text("base_revision"),
    worktreePath: text("worktree_path").notNull(),
    storagePath: text("storage_path").notNull(),
    pullRequestNumber: integer("pull_request_number"),
    pullRequestUrl: text("pull_request_url"),
    mergeRevision: text("merge_revision"),
    pullRequestClosed: boolean("pull_request_closed").notNull().default(false),
    reviewHandoff: boolean("review_handoff").notNull().default(false),
    status: text("status")
      .$type<WorkbenchThreadStatus>()
      .notNull()
      .default("active"),
    permissionMode: workbenchPermissionMode("permission_mode")
      .notNull()
      .default("supervised"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("interactive_thread_workspace_idx").on(
      table.workspaceId,
      table.createdAt,
    ),
    index("interactive_thread_schedule_idx").on(table.scheduleId),
    uniqueIndex("interactive_threads_workspace_number_unique").on(
      table.workspaceId,
      table.number,
    ),
    check("interactive_threads_number_positive", sql`${table.number} > 0`),
    check(
      "interactive_threads_status_valid",
      sql`${table.status} IN ('active', 'merged', 'settled')`,
    ),
    index("interactive_thread_parent_idx").on(table.parentThreadId),
    uniqueIndex("interactive_thread_workspace_client_request_uidx")
      .on(table.workspaceId, table.clientRequestId)
      .where(sql`${table.clientRequestId} is not null`),
  ],
);

export const workbenchForgeRequests = pgTable("workbench_forge_requests", {
  id: uuid("id").primaryKey(),
  threadId: uuid("thread_id")
    .notNull()
    .references(() => interactiveThreads.id, { onDelete: "cascade" }),
  actorId: uuid("actor_id")
    .notNull()
    .references(() => users.id),
  digest: text("digest").notNull(),
  receipt: jsonb("receipt").$type<ForgeReceipt>(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const workbenchIssueLinks = pgTable(
  "workbench_issue_links",
  {
    threadId: uuid("thread_id")
      .notNull()
      .references(() => interactiveThreads.id, { onDelete: "cascade" }),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => repositoryConnections.id, { onDelete: "cascade" }),
    sourceGeneration: integer("source_generation").notNull(),
    number: integer("number").notNull(),
    linkedBy: uuid("linked_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.threadId,
        table.connectionId,
        table.sourceGeneration,
        table.number,
      ],
    }),
  ],
);

export type PullRequestCursor = {
  head: string;
  reviews: Record<string, string>;
  comments: number[];
  conflicts: boolean;
  checks: "passed" | "failed" | null;
};

export const workbenchWatches = pgTable(
  "workbench_watches",
  {
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    id: uuid("id").defaultRandom().primaryKey(),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => interactiveThreads.id, { onDelete: "cascade" }),
    actorId: uuid("actor_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    target: jsonb("target").$type<WorkbenchWatchTarget>().notNull(),
    lifecycle: jsonb("lifecycle").$type<{
      sequence: number;
      current: PullRequestCursor;
      pending?: PullRequestCursor;
    }>(),
    parkedTaskId: text("parked_task_id"),
    retrying: boolean("retrying").notNull().default(false),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    nextCheckAt: timestamp("next_check_at", {
      withTimezone: true,
    }).defaultNow(),
    outcome: text("outcome"),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
  },
  (table) => [
    index("workbench_watches_due")
      .on(table.nextCheckAt)
      .where(sql`${table.deliveredAt} is null`),
  ],
);

export const analysisContinuations = pgTable("analysis_continuations", {
  attemptKey: text("attempt_key").primaryKey(),
  threadId: uuid("thread_id")
    .notNull()
    .references(() => interactiveThreads.id, { onDelete: "cascade" }),
  pendingPrompt: text("pending_prompt"),
});

export const workbenchSearchState = pgTable("workbench_search_state", {
  threadId: uuid("thread_id")
    .primaryKey()
    .references(() => interactiveThreads.id, { onDelete: "cascade" }),
  lastEntryId: bigint("last_entry_id", { mode: "number" }).notNull().default(0),
  beforeEntryId: bigint("before_entry_id", { mode: "number" }),
  complete: boolean("complete").notNull().default(false),
  journalIdentity: text("journal_identity").notNull(),
});

export const workbenchSearchEntries = pgTable(
  "workbench_search_entries",
  {
    threadId: uuid("thread_id")
      .notNull()
      .references(() => workbenchSearchState.threadId, { onDelete: "cascade" }),
    entryId: bigint("entry_id", { mode: "number" }).notNull(),
    kind: text("kind")
      .$type<WorkbenchSearchPage["items"][number]["kind"]>()
      .notNull(),
    text: text("text").notNull(),
    prompt: text("prompt"),
    foldedText: text("folded_text").notNull(),
    foldedPrompt: text("folded_prompt"),
    linkId: text("link_id").notNull(),
    terms: text("terms").array().notNull(),
    speaker: text("speaker").notNull(),
    authorId: uuid("author_id"),
    timestamp: timestamp("timestamp", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.threadId, table.entryId] }),
    index("workbench_search_entries_terms_idx").using("gin", table.terms),
  ],
);

export const workbenchMessageRequests = pgTable(
  "workbench_message_requests",
  {
    threadId: uuid("thread_id")
      .notNull()
      .references(() => interactiveThreads.id, { onDelete: "cascade" }),
    actorId: uuid("actor_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    requestId: uuid("request_id").notNull(),
    inputHash: text("input_hash").notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    autoTitle: text("auto_title"),
    modelUpdate: jsonb("model_update").$type<{
      previousProfileId: string;
      previousOverride: string | null;
      agentProfileId: string;
      modelOverride: string | null;
    }>(),
    submissionId: text("submission_id"),
    findingId: uuid("finding_id").references(() => codeReviewFindings.id, {
      onDelete: "set null",
    }),
  },
  (table) => [
    primaryKey({ columns: [table.threadId, table.actorId, table.requestId] }),
    index("workbench_message_finding_idx").on(table.findingId),
    index("workbench_message_pending_model_idx")
      .on(table.threadId)
      .where(
        sql`${table.submissionId} is null and ${table.modelUpdate} is not null`,
      ),
  ],
);

export const workbenchCommandGrants = pgTable(
  "workbench_command_grants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => interactiveThreads.id, { onDelete: "cascade" }),
    executable: text("executable").notNull(),
    commandPrefix: jsonb("command_prefix").$type<string[]>().notNull(),
    matchKey: text("match_key").notNull(),
    commandPattern: text("command_pattern").notNull(),
    grantedByUserId: uuid("granted_by_user_id")
      .notNull()
      .references(() => users.id),
    sourceCommandId: uuid("source_command_id").references(
      () => commandRequests.id,
      { onDelete: "set null" },
    ),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedByUserId: uuid("revoked_by_user_id").references(() => users.id),
  },
  (table) => [
    index("workbench_command_grants_thread_idx").on(
      table.workspaceId,
      table.threadId,
      table.createdAt,
    ),
    uniqueIndex("workbench_command_grants_active_match_uidx")
      .on(table.threadId, table.matchKey)
      .where(sql`${table.revokedAt} is null`),
  ],
);

export const webhookReceipts = pgTable(
  "webhook_receipts",
  {
    scheduleId: uuid("schedule_id")
      .notNull()
      .references(() => workspaceSchedules.id, { onDelete: "cascade" }),
    deliveryId: text("delivery_id").notNull(),
    runId: uuid("run_id").references(() => workspaceScheduleRuns.id),
    digest: text("digest").notNull(),
    outcome: text("outcome")
      .$type<ScheduleWebhookReceipt["outcome"]>()
      .notNull(),
    reason: text("reason"),
    receivedAt: timestamp("received_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.scheduleId, table.deliveryId] }),
    index("webhook_receipts_recent").on(table.scheduleId, table.receivedAt),
  ],
);

export const workspaceScheduleRuns = pgTable(
  "workspace_schedule_runs",
  {
    resultSchema: jsonb("result_schema").$type<Record<string, unknown>>(),
    toolAuthorities: toolAuthorities(),
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    scheduleId: uuid("schedule_id")
      .notNull()
      .references(() => workspaceSchedules.id, { onDelete: "cascade" }),
    threadId: uuid("thread_id").references(() => interactiveThreads.id, {
      onDelete: "set null",
    }),
    triggerSource: text("trigger_source")
      .$type<ScheduleRunTriggerSource>()
      .notNull(),
    webhookInput: text("webhook_input"),
    webhookVersion: integer("webhook_version"),
    triggeredByUserId: uuid("triggered_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    scheduledFor: timestamp("scheduled_for", { withTimezone: true }).notNull(),
    status: text("status").$type<ScheduleRunStatus>().notNull(),
    statusReason: text("status_reason"),
    worktreeCleaned: boolean("worktree_cleaned").notNull().default(false),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("workspace_schedule_runs_schedule_created_idx").on(
      table.scheduleId,
      table.createdAt,
    ),
    index("workspace_schedule_runs_workspace_status_idx").on(
      table.workspaceId,
      table.status,
    ),
    index("workspace_schedule_runs_thread_idx").on(table.threadId),
  ],
);

export const userPenpotAccounts = pgTable("user_penpot_accounts", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  baseUrl: text("base_url").notNull(),
  penpotProfileId: text("penpot_profile_id"),
  penpotEmail: text("penpot_email").notNull(),
  penpotFullname: text("penpot_fullname").notNull(),
  credentialEncrypted: text("credential_encrypted"),
  status: text("status")
    .$type<"active" | "error">()
    .notNull()
    .default("active"),
  errorMessage: text("error_message"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const workspaceImportKind = pgEnum("workspace_import_kind", [
  "code",
  "stories",
]);

export const workspaceImportProvider = pgEnum("workspace_import_provider", [
  "git",
  "github",
  "jira",
  "gitlab",
]);

export const workspaceImportStatus = pgEnum("workspace_import_status", [
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
]);

export const workspaceImports = pgTable(
  "workspace_imports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    kind: workspaceImportKind("kind").notNull(),
    provider: workspaceImportProvider("provider").notNull(),
    status: workspaceImportStatus("status").notNull().default("queued"),
    stage: text("stage")
      .$type<WorkspaceImportStage>()
      .notNull()
      .default("queued"),
    sourceConfig: jsonb("source_config")
      .$type<WorkspaceImportSourceConfig>()
      .notNull()
      .default({}),
    progress: jsonb("progress")
      .$type<WorkspaceImportProgress & { attemptId?: string }>()
      .notNull()
      .default({}),
    summary: jsonb("summary").$type<
      | (WorkspaceImportSummary & {
          contextArtifacts?: {
            stableId: string;
            externalId: string;
            externalUrl: string;
            kind: "feature" | "story";
            workflow?: {
              status: string;
              milestone: string | null;
              unresolvedAssignees: {
                name: string;
                id?: number | string | undefined;
              }[];
            };
          }[];
          reviewRecoveryJobId?: string;
          reviewCreateStarted?: boolean;
          projectReferences?: string[];
          reviewSource?: {
            connectionId: string;
            forgeUrl: string;
            provider: string;
            fullName: string;
            ref: string;
          };
        })
      | null
    >(),
    warnings: jsonb("warnings")
      .$type<WorkspaceImportWarning[]>()
      .notNull()
      .default([]),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    cancelRequestedAt: timestamp("cancel_requested_at", { withTimezone: true }),
    credentialEncrypted: text("credential_encrypted"),
    credentialExpiresAt: timestamp("credential_expires_at", {
      withTimezone: true,
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("workspace_imports_active_kind_unique")
      .on(table.workspaceId, table.kind)
      .where(sql`${table.status} in ('queued', 'running')`),
    index("workspace_imports_workspace_created_idx").on(
      table.workspaceId,
      table.createdAt,
    ),
    index("workspace_imports_credential_expiry_idx")
      .on(table.credentialExpiresAt)
      .where(sql`${table.credentialEncrypted} is not null`),
  ],
);
