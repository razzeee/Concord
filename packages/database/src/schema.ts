import { sql } from "drizzle-orm";
import { bigint, boolean, check, index, integer, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { ContextDraftConflict, DraftArtifactInput } from "@concord/contracts";

export const workspaceRole = pgEnum("workspace_role", ["owner", "product_contributor", "designer", "engineer", "reviewer", "viewer"]);
export const repositoryKind = pgEnum("repository_kind", ["context", "primary_application"]);
export const repositoryStatus = pgEnum("repository_status", ["current", "stale", "unavailable", "never_synchronized"]);
export const draftStatus = pgEnum("draft_status", ["draft", "publishing", "published", "stale", "conflicted", "abandoned"]);

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull(),
  name: text("name").notNull(),
  passwordHash: text("password_hash").notNull(),
  isAdministrator: boolean("is_administrator").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [uniqueIndex("users_email_unique").on(sql`lower(${table.email})`)]);

export const sessions = pgTable("sessions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index("sessions_user_idx").on(table.userId)]);

export const workspaces = pgTable("workspaces", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  capabilities: text("capabilities").array().notNull().default(sql`ARRAY['core']::text[]`),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  check("workspace_capabilities_valid", sql`
    ${table.capabilities} @> ARRAY['core']::text[]
    and cardinality(${table.capabilities}) =
      (case when 'core' = any(${table.capabilities}) then 1 else 0 end) +
      (case when 'product' = any(${table.capabilities}) then 1 else 0 end) +
      (case when 'design' = any(${table.capabilities}) then 1 else 0 end) +
      (case when 'delivery' = any(${table.capabilities}) then 1 else 0 end)
  `),
]);

export const workspaceMemberships = pgTable("workspace_memberships", {
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  role: workspaceRole("role").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [uniqueIndex("workspace_membership_unique").on(table.workspaceId, table.userId)]);

export const auditEvents = pgTable("audit_events", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "set null" }),
  actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
  action: text("action").notNull(),
  targetType: text("target_type").notNull(),
  targetId: text("target_id").notNull(),
  requestId: text("request_id").notNull(),
  outcome: text("outcome").notNull(),
  metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index("audit_workspace_created_idx").on(table.workspaceId, table.createdAt)]);

export const sessionEvents = pgTable("session_events", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  type: text("type").notNull(),
  operationKey: text("operation_key"),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("events_workspace_id_idx").on(table.workspaceId, table.id),
  uniqueIndex("events_operation_key_unique").on(table.operationKey),
]);

export const jobOutbox = pgTable("job_outbox", {
  id: uuid("id").primaryKey().defaultRandom(),
  queue: text("queue").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index("job_outbox_pending_idx").on(table.dispatchedAt, table.createdAt)]);

export const repositoryConnections = pgTable("repository_connections", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  kind: repositoryKind("kind").notNull(),
  url: text("url"),
  ref: text("ref"),
  credentialEncrypted: text("credential_encrypted"),
  pendingUrl: text("pending_url"),
  pendingRef: text("pending_ref"),
  pendingCredentialEncrypted: text("pending_credential_encrypted"),
  generation: integer("generation").notNull().default(1),
  status: repositoryStatus("status").notNull().default("never_synchronized"),
  currentRevision: text("current_revision"),
  sourceTimestamp: timestamp("source_timestamp", { withTimezone: true }),
  synchronizedAt: timestamp("synchronized_at", { withTimezone: true }),
  errorCode: text("error_code"),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [uniqueIndex("repository_connection_workspace_kind_unique").on(table.workspaceId, table.kind)]);

export const repositoryRevisions = pgTable("repository_revisions", {
  id: uuid("id").primaryKey().defaultRandom(),
  connectionId: uuid("connection_id").notNull().references(() => repositoryConnections.id, { onDelete: "cascade" }),
  operationId: uuid("operation_id").notNull(),
  revision: text("revision").notNull(),
  url: text("url").notNull(),
  ref: text("ref").notNull(),
  sourceTimestamp: timestamp("source_timestamp", { withTimezone: true }).notNull(),
  synchronizedAt: timestamp("synchronized_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("repository_revision_operation_unique").on(table.operationId),
  index("repository_revision_connection_idx").on(table.connectionId, table.synchronizedAt),
]);

export const contextDrafts = pgTable("context_drafts", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  connectionId: uuid("connection_id").notNull().references(() => repositoryConnections.id, { onDelete: "cascade" }),
  createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
  path: text("path").notNull(),
  baseRevision: text("base_revision").notNull(),
  baseGeneration: integer("base_generation").notNull().default(1),
  baseContent: text("base_content"),
  artifact: jsonb("artifact").$type<DraftArtifactInput>().notNull(),
  renderedMarkdown: text("rendered_markdown").notNull(),
  conflictRevision: text("conflict_revision"),
  conflictContent: text("conflict_content"),
  conflicts: jsonb("conflicts").$type<ContextDraftConflict[]>().notNull().default([]),
  status: draftStatus("status").notNull().default("draft"),
  publicationOperationId: uuid("publication_operation_id").unique(),
  publishRequestedAt: timestamp("publish_requested_at", { withTimezone: true }),
  branch: text("branch"),
  publishedRevision: text("published_revision"),
  publishedMarkdown: text("published_markdown"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("context_drafts_workspace_updated_idx").on(table.workspaceId, table.updatedAt),
]);

export const loginAttempts = pgTable("login_attempts", {
  key: text("key").primaryKey(),
  failures: integer("failures").notNull().default(0),
  blockedUntil: timestamp("blocked_until", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index("login_attempts_updated_idx").on(table.updatedAt)]);
