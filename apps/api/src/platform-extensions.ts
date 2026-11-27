import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, asc, desc, eq, ilike, or } from "drizzle-orm";
import { recordAudit } from "@concord/audit";
import { getSessionUser, loadWorkspaceAccess, sessionCookieName } from "@concord/auth";
import {
  agentProfileSchema,
  agentsViewAnalyticsSchema,
  createAgentProfileSchema,
  createRevEngineReviewSchema,
  decideRevEngineFindingSchema,
  idSchema,
  revEngineFindingSchema,
  revEngineReviewSchema,
  updateAgentProfileSchema,
  type Capability,
} from "@concord/contracts";
import {
  analysisSessionAttempts,
  analysisSessionEvents,
  analysisSessionFindings,
  analysisSessionSources,
  analysisSessions,
  applicationIndexRuns,
  commandRequests,
  commandReviews,
  contextIndexRuns,
  createDatabase,
  indexedApplicationFiles,
  indexedContextArtifacts,
  indexedContextRelationships,
  jobOutbox,
  penpotConnections,
  penpotSources,
  repositoryConnections,
  revEngineFindings,
  revEngineReviews,
  workspaceAgentProfiles,
} from "@concord/database";
import { encryptRepositoryCredential } from "@concord/git";
import { decideWorkspaceAction } from "@concord/policy";

type Database = ReturnType<typeof createDatabase>["db"];

export type PlatformExtensionOptions = {
  encryptionKey: string;
};

class ExtensionHttpError extends Error {
  constructor(public statusCode: number, public errorCode: string, message: string) {
    super(message);
  }
}

function publicAgentProfile(row: typeof workspaceAgentProfiles.$inferSelect) {
  return agentProfileSchema.parse({
    id: row.id,
    workspaceId: row.workspaceId,
    scope: row.scope,
    ownerUserId: row.ownerUserId,
    name: row.name,
    provider: row.provider,
    model: row.model,
    baseUrl: row.baseUrl,
    enabled: row.enabled,
    allowedCapabilities: row.allowedCapabilities,
    hasCredential: Boolean(row.encryptedCredential),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });
}

function publicRevEngineFinding(row: typeof revEngineFindings.$inferSelect) {
  return revEngineFindingSchema.parse({
    id: row.id,
    reviewId: row.reviewId,
    filePath: row.filePath,
    startLine: row.startLine,
    endLine: row.endLine,
    severity: row.severity,
    verifiersConfirmed: row.verifiersConfirmed,
    title: row.title,
    body: row.body,
    decision: row.decision,
    decisionNote: row.decisionNote,
    decidedByUserId: row.decidedByUserId,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  });
}

export function registerPlatformExtensionRoutes(app: FastifyInstance, db: Database, options: PlatformExtensionOptions) {
  async function requireWorkspaceMember(request: FastifyRequest, reply: FastifyReply) {
    const user = await getSessionUser(db, request.cookies[sessionCookieName]);
    if (!user) {
      await reply.code(401).send({ error: { code: "unauthorized", message: "Sign in to continue", requestId: request.id } });
      return null;
    }
    const workspaceId = idSchema.parse((request.params as { workspaceId: string }).workspaceId);
    const access = await loadWorkspaceAccess(db, user.id, workspaceId);
    if (!access) throw new ExtensionHttpError(404, "not_found", "Workspace was not found");
    return { user, workspaceId, access };
  }

  // ==================== 1. WORKSPACE BOT & USER-SPECIFIC AGENTS (ISSUE 27) ====================

  app.get("/api/workspaces/:workspaceId/agents", async (request, reply) => {
    const ctx = await requireWorkspaceMember(request, reply);
    if (!ctx) return;
    const rows = await db.select().from(workspaceAgentProfiles)
      .where(and(
        eq(workspaceAgentProfiles.workspaceId, ctx.workspaceId),
        or(
          eq(workspaceAgentProfiles.scope, "workspace_bot"),
          and(eq(workspaceAgentProfiles.scope, "user_agent"), eq(workspaceAgentProfiles.ownerUserId, ctx.user.id)),
        ),
      ))
      .orderBy(asc(workspaceAgentProfiles.scope), asc(workspaceAgentProfiles.name));
    return rows.map(publicAgentProfile);
  });

  app.post("/api/workspaces/:workspaceId/agents", async (request, reply) => {
    const ctx = await requireWorkspaceMember(request, reply);
    if (!ctx) return;
    const input = createAgentProfileSchema.parse(request.body);
    if (input.scope === "workspace_bot" && ctx.access.role !== "owner") {
      throw new ExtensionHttpError(403, "role_forbidden", "Only workspace owners can manage workspace bot agents");
    }
    if (input.scope === "user_agent") {
      const canUse = decideWorkspaceAction(ctx.access.role, ctx.access.capabilities, "engineering.use").outcome === "allow"
        || decideWorkspaceAction(ctx.access.role, ctx.access.capabilities, "product.use").outcome === "allow";
      if (!canUse) throw new ExtensionHttpError(403, "role_forbidden", "Your workspace role cannot configure personal agents");
    }
    const workspaceCaps = ctx.access.capabilities as Capability[];
    if (input.allowedCapabilities.some(cap => !workspaceCaps.includes(cap))) {
      throw new ExtensionHttpError(400, "capability_disabled", "Requested agent capability is disabled for this workspace");
    }
    const encryptedCredential = input.credential
      ? encryptRepositoryCredential({ token: input.credential }, options.encryptionKey)
      : null;

    const created = await db.transaction(async (tx) => {
      const [row] = await tx.insert(workspaceAgentProfiles).values({
        workspaceId: ctx.workspaceId,
        scope: input.scope,
        ownerUserId: input.scope === "user_agent" ? ctx.user.id : null,
        name: input.name,
        provider: input.provider,
        model: input.model,
        baseUrl: input.baseUrl ?? null,
        encryptedCredential,
        enabled: input.enabled,
        allowedCapabilities: input.allowedCapabilities,
        createdByUserId: ctx.user.id,
      }).returning();
      await recordAudit(tx, {
        workspaceId: ctx.workspaceId,
        actorId: ctx.user.id,
        action: "agent_profile.created",
        targetType: "agent_profile",
        targetId: row!.id,
        requestId: request.id,
        outcome: "succeeded",
        metadata: { scope: row!.scope, provider: row!.provider, model: row!.model },
      });
      return row!;
    });
    return reply.code(201).send(publicAgentProfile(created));
  });

  app.patch("/api/workspaces/:workspaceId/agents/:agentId", async (request, reply) => {
    const ctx = await requireWorkspaceMember(request, reply);
    if (!ctx) return;
    const agentId = idSchema.parse((request.params as { agentId: string }).agentId);
    const input = updateAgentProfileSchema.parse(request.body);
    const [existing] = await db.select().from(workspaceAgentProfiles)
      .where(and(eq(workspaceAgentProfiles.id, agentId), eq(workspaceAgentProfiles.workspaceId, ctx.workspaceId)))
      .limit(1);
    if (!existing) throw new ExtensionHttpError(404, "not_found", "Agent profile was not found");
    if (existing.scope === "workspace_bot" && ctx.access.role !== "owner") {
      throw new ExtensionHttpError(403, "role_forbidden", "Only workspace owners can update workspace bot agents");
    }
    if (existing.scope === "user_agent" && existing.ownerUserId !== ctx.user.id) {
      throw new ExtensionHttpError(404, "not_found", "Agent profile was not found");
    }
    if (input.allowedCapabilities) {
      const workspaceCaps = ctx.access.capabilities as Capability[];
      if (input.allowedCapabilities.some(cap => !workspaceCaps.includes(cap))) {
        throw new ExtensionHttpError(400, "capability_disabled", "Requested agent capability is disabled for this workspace");
      }
    }
    const nextEncrypted = input.credential === undefined
      ? existing.encryptedCredential
      : input.credential === null
        ? null
        : encryptRepositoryCredential({ token: input.credential }, options.encryptionKey);

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx.update(workspaceAgentProfiles).set({
        name: input.name ?? existing.name,
        provider: input.provider ?? existing.provider,
        model: input.model ?? existing.model,
        baseUrl: input.baseUrl !== undefined ? input.baseUrl : existing.baseUrl,
        encryptedCredential: nextEncrypted,
        enabled: input.enabled !== undefined ? input.enabled : existing.enabled,
        allowedCapabilities: input.allowedCapabilities ?? existing.allowedCapabilities,
        updatedAt: new Date(),
      }).where(eq(workspaceAgentProfiles.id, existing.id)).returning();
      await recordAudit(tx, {
        workspaceId: ctx.workspaceId,
        actorId: ctx.user.id,
        action: "agent_profile.updated",
        targetType: "agent_profile",
        targetId: row!.id,
        requestId: request.id,
        outcome: "succeeded",
        metadata: { scope: row!.scope, enabled: row!.enabled, credentialRotated: input.credential !== undefined },
      });
      return row!;
    });
    return publicAgentProfile(updated);
  });

  app.delete("/api/workspaces/:workspaceId/agents/:agentId", async (request, reply) => {
    const ctx = await requireWorkspaceMember(request, reply);
    if (!ctx) return;
    const agentId = idSchema.parse((request.params as { agentId: string }).agentId);
    const [existing] = await db.select().from(workspaceAgentProfiles)
      .where(and(eq(workspaceAgentProfiles.id, agentId), eq(workspaceAgentProfiles.workspaceId, ctx.workspaceId)))
      .limit(1);
    if (!existing) throw new ExtensionHttpError(404, "not_found", "Agent profile was not found");
    if (existing.scope === "workspace_bot" && ctx.access.role !== "owner") {
      throw new ExtensionHttpError(403, "role_forbidden", "Only workspace owners can delete workspace bot agents");
    }
    if (existing.scope === "user_agent" && existing.ownerUserId !== ctx.user.id) {
      throw new ExtensionHttpError(404, "not_found", "Agent profile was not found");
    }
    await db.transaction(async (tx) => {
      await tx.delete(workspaceAgentProfiles).where(eq(workspaceAgentProfiles.id, existing.id));
      await recordAudit(tx, {
        workspaceId: ctx.workspaceId,
        actorId: ctx.user.id,
        action: "agent_profile.deleted",
        targetType: "agent_profile",
        targetId: existing.id,
        requestId: request.id,
        outcome: "succeeded",
        metadata: { scope: existing.scope },
      });
    });
    return reply.code(204).send();
  });

  // ==================== 2. REVENGINE CODE REVIEWS & INLINE COMMENTS (ISSUE 29) ====================

  app.get("/api/workspaces/:workspaceId/rev-engine/reviews", async (request, reply) => {
    const ctx = await requireWorkspaceMember(request, reply);
    if (!ctx) return;
    const query = request.query as { sessionId?: string };
    const sessionId = query.sessionId ? idSchema.parse(query.sessionId) : undefined;
    const reviews = await db.select().from(revEngineReviews)
      .where(sessionId
        ? and(eq(revEngineReviews.workspaceId, ctx.workspaceId), eq(revEngineReviews.analysisSessionId, sessionId))
        : eq(revEngineReviews.workspaceId, ctx.workspaceId))
      .orderBy(desc(revEngineReviews.createdAt))
      .limit(50);
    const findings = await db.select().from(revEngineFindings)
      .where(eq(revEngineFindings.workspaceId, ctx.workspaceId))
      .orderBy(asc(revEngineFindings.filePath), asc(revEngineFindings.startLine));
    const findingsByReview = new Map<string, (typeof revEngineFindings.$inferSelect)[]>();
    for (const finding of findings) {
      const list = findingsByReview.get(finding.reviewId) ?? [];
      list.push(finding);
      findingsByReview.set(finding.reviewId, list);
    }
    return reviews.map(review => revEngineReviewSchema.parse({
      id: review.id,
      workspaceId: review.workspaceId,
      analysisSessionId: review.analysisSessionId,
      mode: review.mode,
      baseRevision: review.baseRevision,
      headRevision: review.headRevision,
      pullRequestNumber: review.pullRequestNumber,
      mergeAdvice: review.mergeAdvice,
      summary: review.summary,
      model: review.model,
      verifierModel: review.verifierModel,
      status: review.status,
      findings: (findingsByReview.get(review.id) ?? []).map(publicRevEngineFinding),
      createdAt: review.createdAt.toISOString(),
    }));
  });

  app.post("/api/workspaces/:workspaceId/rev-engine/reviews", async (request, reply) => {
    const ctx = await requireWorkspaceMember(request, reply);
    if (!ctx) return;
    const canRecord = decideWorkspaceAction(ctx.access.role, ctx.access.capabilities, "engineering.use").outcome === "allow"
      || decideWorkspaceAction(ctx.access.role, ctx.access.capabilities, "reviews.manage").outcome === "allow";
    if (!canRecord) throw new ExtensionHttpError(403, "role_forbidden", "Your workspace role cannot record RevEngine reviews");
    const input = createRevEngineReviewSchema.parse(request.body);
    if (input.analysisSessionId) {
      const [session] = await db.select({ id: analysisSessions.id }).from(analysisSessions)
        .where(and(eq(analysisSessions.id, input.analysisSessionId), eq(analysisSessions.workspaceId, ctx.workspaceId)))
        .limit(1);
      if (!session) throw new ExtensionHttpError(404, "not_found", "Analysis session was not found");
    }
    const created = await db.transaction(async (tx) => {
      const [review] = await tx.insert(revEngineReviews).values({
        workspaceId: ctx.workspaceId,
        analysisSessionId: input.analysisSessionId ?? null,
        mode: input.mode,
        baseRevision: input.baseRevision,
        headRevision: input.headRevision,
        pullRequestNumber: input.pullRequestNumber ?? null,
        mergeAdvice: input.mergeAdvice,
        summary: input.summary,
        model: input.model,
        verifierModel: input.verifierModel ?? null,
        status: "completed",
        createdByUserId: ctx.user.id,
      }).returning();
      const insertedFindings = input.findings.length
        ? await tx.insert(revEngineFindings).values(input.findings.map(item => ({
          workspaceId: ctx.workspaceId,
          reviewId: review!.id,
          filePath: item.filePath,
          startLine: item.startLine,
          endLine: Math.max(item.endLine, item.startLine),
          severity: item.severity,
          verifiersConfirmed: item.verifiersConfirmed,
          title: item.title,
          body: item.body,
        }))).returning()
        : [];
      await recordAudit(tx, {
        workspaceId: ctx.workspaceId,
        actorId: ctx.user.id,
        action: "rev_engine.review_recorded",
        targetType: "rev_engine_review",
        targetId: review!.id,
        requestId: request.id,
        outcome: "succeeded",
        metadata: { mode: review!.mode, findingsCount: insertedFindings.length, headRevision: review!.headRevision },
      });
      return { review: review!, findings: insertedFindings };
    });
    return reply.code(201).send(revEngineReviewSchema.parse({
      id: created.review.id,
      workspaceId: created.review.workspaceId,
      analysisSessionId: created.review.analysisSessionId,
      mode: created.review.mode,
      baseRevision: created.review.baseRevision,
      headRevision: created.review.headRevision,
      pullRequestNumber: created.review.pullRequestNumber,
      mergeAdvice: created.review.mergeAdvice,
      summary: created.review.summary,
      model: created.review.model,
      verifierModel: created.review.verifierModel,
      status: created.review.status,
      findings: created.findings.map(publicRevEngineFinding),
      createdAt: created.review.createdAt.toISOString(),
    }));
  });

  app.post("/api/workspaces/:workspaceId/rev-engine/findings/:findingId/decision", async (request, reply) => {
    const ctx = await requireWorkspaceMember(request, reply);
    if (!ctx) return;
    const canDecide = decideWorkspaceAction(ctx.access.role, ctx.access.capabilities, "reviews.manage").outcome === "allow"
      || decideWorkspaceAction(ctx.access.role, ctx.access.capabilities, "engineering.use").outcome === "allow";
    if (!canDecide) throw new ExtensionHttpError(403, "role_forbidden", "Your workspace role cannot decide RevEngine findings");
    const findingId = idSchema.parse((request.params as { findingId: string }).findingId);
    const input = decideRevEngineFindingSchema.parse(request.body);
    const [existing] = await db.select().from(revEngineFindings)
      .where(and(eq(revEngineFindings.id, findingId), eq(revEngineFindings.workspaceId, ctx.workspaceId)))
      .limit(1);
    if (!existing) throw new ExtensionHttpError(404, "not_found", "RevEngine finding was not found");
    const updated = await db.transaction(async (tx) => {
      const [row] = await tx.update(revEngineFindings).set({
        decision: input.decision,
        decisionNote: input.note ?? null,
        decidedByUserId: input.decision === "open" ? null : ctx.user.id,
        decidedAt: input.decision === "open" ? null : new Date(),
      }).where(eq(revEngineFindings.id, existing.id)).returning();
      await recordAudit(tx, {
        workspaceId: ctx.workspaceId,
        actorId: ctx.user.id,
        action: "rev_engine.finding_decided",
        targetType: "rev_engine_finding",
        targetId: row!.id,
        requestId: request.id,
        outcome: "succeeded",
        metadata: { decision: row!.decision },
      });
      return row!;
    });
    return publicRevEngineFinding(updated);
  });

  // ==================== 3. AGENTSVIEW SESSION INTELLIGENCE (ISSUE 30) ====================

  app.get("/api/workspaces/:workspaceId/agentsview/analytics", async (request, reply) => {
    const ctx = await requireWorkspaceMember(request, reply);
    if (!ctx) return;
    const [sessions, findings, reviews, revReviews, revFindings] = await Promise.all([
      db.select().from(analysisSessions).where(eq(analysisSessions.workspaceId, ctx.workspaceId)),
      db.select({ id: analysisSessionFindings.id }).from(analysisSessionFindings).where(eq(analysisSessionFindings.workspaceId, ctx.workspaceId)),
      db.select({ outcome: commandReviews.outcome, sessionId: commandRequests.analysisSessionId })
        .from(commandReviews)
        .innerJoin(commandRequests, eq(commandReviews.commandId, commandRequests.id))
        .where(eq(commandRequests.workspaceId, ctx.workspaceId)),
      db.select({ id: revEngineReviews.id, sessionId: revEngineReviews.analysisSessionId }).from(revEngineReviews).where(eq(revEngineReviews.workspaceId, ctx.workspaceId)),
      db.select().from(revEngineFindings).where(eq(revEngineFindings.workspaceId, ctx.workspaceId)),
    ]);

    const byModelMap = new Map<string, { agent: string; provider: string; model: string; sessions: number; completed: number; failed: number }>();
    const failedSessionIds: string[] = [];
    for (const session of sessions) {
      const prov = session.executionProvenance;
      const key = `${prov.agent}:${prov.provider}:${prov.model}`;
      const bucket = byModelMap.get(key) ?? { agent: prov.agent, provider: prov.provider, model: prov.model, sessions: 0, completed: 0, failed: 0 };
      bucket.sessions += 1;
      if (session.status === "completed") bucket.completed += 1;
      if (session.status === "failed") {
        bucket.failed += 1;
        failedSessionIds.push(session.id);
      }
      byModelMap.set(key, bucket);
    }

    const deniedSessionIds = [...new Set(reviews.filter(r => r.outcome === "denied").map(r => r.sessionId))];
    const reviewSessionMap = new Map(revReviews.map(r => [r.id, r.sessionId]));
    const highRevSessionIds = [...new Set(
      revFindings
        .filter(f => (f.severity === "high" || f.severity === "critical") && f.decision === "open")
        .map(f => reviewSessionMap.get(f.reviewId))
        .filter((id): id is string => Boolean(id)),
    )];

    const hotspots: Array<{ kind: "session_failure" | "command_denied" | "rev_engine_high"; label: string; count: number; sessionIds: string[] }> = [];
    if (failedSessionIds.length > 0) {
      hotspots.push({ kind: "session_failure", label: "Failed analysis sessions", count: failedSessionIds.length, sessionIds: failedSessionIds.slice(0, 20) });
    }
    if (deniedSessionIds.length > 0) {
      hotspots.push({ kind: "command_denied", label: "Sessions with denied command approvals", count: deniedSessionIds.length, sessionIds: deniedSessionIds.slice(0, 20) });
    }
    if (highRevSessionIds.length > 0) {
      hotspots.push({ kind: "rev_engine_high", label: "Open high/critical RevEngine findings", count: highRevSessionIds.length, sessionIds: highRevSessionIds.slice(0, 20) });
    }

    return agentsViewAnalyticsSchema.parse({
      workspaceId: ctx.workspaceId,
      generatedAt: new Date().toISOString(),
      totals: {
        sessions: sessions.length,
        completed: sessions.filter(s => s.status === "completed").length,
        failed: sessions.filter(s => s.status === "failed").length,
        cancelled: sessions.filter(s => s.status === "cancelled").length,
        active: sessions.filter(s => ["queued", "running", "waiting_for_approval"].includes(s.status)).length,
        findings: findings.length,
        commandsApproved: reviews.filter(r => r.outcome === "approved").length,
        commandsDenied: reviews.filter(r => r.outcome === "denied").length,
        revEngineReviews: revReviews.length,
        revEngineOpenFindings: revFindings.filter(f => f.decision === "open").length,
        revEngineFixedFindings: revFindings.filter(f => f.decision === "fixed").length,
        revEngineDismissedFindings: revFindings.filter(f => f.decision === "dismissed").length,
      },
      byModel: [...byModelMap.values()],
      hotspots,
    });
  });

  app.get("/api/workspaces/:workspaceId/agentsview/export", async (request, reply) => {
    const ctx = await requireWorkspaceMember(request, reply);
    if (!ctx) return;
    const [sessions, events, findings, revReviews] = await Promise.all([
      db.select().from(analysisSessions).where(eq(analysisSessions.workspaceId, ctx.workspaceId)).orderBy(desc(analysisSessions.createdAt)).limit(100),
      db.select().from(analysisSessionEvents).where(eq(analysisSessionEvents.workspaceId, ctx.workspaceId)).orderBy(asc(analysisSessionEvents.sequence)),
      db.select().from(analysisSessionFindings).where(eq(analysisSessionFindings.workspaceId, ctx.workspaceId)).orderBy(asc(analysisSessionFindings.ordinal)),
      db.select().from(revEngineReviews).where(eq(revEngineReviews.workspaceId, ctx.workspaceId)).orderBy(desc(revEngineReviews.createdAt)),
    ]);
    return {
      format: "concord-agentsview-v1",
      workspaceId: ctx.workspaceId,
      exportedAt: new Date().toISOString(),
      sessions: sessions.map(session => ({
        id: session.id,
        status: session.status,
        origin: session.origin,
        instruction: session.instruction,
        capabilities: session.capabilities,
        executionProvenance: session.executionProvenance,
        createdAt: session.createdAt.toISOString(),
        completedAt: session.completedAt?.toISOString() ?? null,
        events: events.filter(e => e.analysisSessionId === session.id).map(e => ({
          sequence: e.sequence,
          type: e.type,
          payload: e.payload,
          createdAt: e.createdAt.toISOString(),
        })),
        findings: findings.filter(f => f.analysisSessionId === session.id).map(f => ({
          id: f.id,
          title: f.title,
          summary: f.summary,
          uncertainty: f.uncertainty,
          evidenceCoverage: f.evidenceCoverage,
        })),
        revEngineReviews: revReviews.filter(r => r.analysisSessionId === session.id).map(r => ({
          id: r.id,
          mode: r.mode,
          mergeAdvice: r.mergeAdvice,
          baseRevision: r.baseRevision,
          headRevision: r.headRevision,
          model: r.model,
        })),
      })),
    };
  });

  // ==================== 4. CONCORD MCP SERVER (ISSUE 26) ====================

  const mcpTools = [
    {
      name: "workspace_overview",
      description: "Return workspace capabilities, pinned Git source revisions, and optional Penpot design sources.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
    {
      name: "search_artifacts",
      description: "Search authoritative canonical product context artifacts (features, stories, requirements).",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "Optional search text matched against title or path" },
          type: { type: "string", enum: ["feature", "story", "requirement", "decision", "plan"] },
        },
        additionalProperties: false,
      },
    },
    {
      name: "get_artifact",
      description: "Read a canonical artifact by stable ID or path, including outgoing relationships and source revision.",
      inputSchema: {
        type: "object",
        properties: {
          idOrPath: { type: "string" },
        },
        required: ["idOrPath"],
        additionalProperties: false,
      },
    },
    {
      name: "search_code",
      description: "Search indexed application repository file paths with exact pinned code revision.",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string" },
        },
        additionalProperties: false,
      },
    },
    {
      name: "list_sessions",
      description: "List recent analysis sessions, statuses, and execution provenance for this workspace.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
    {
      name: "list_rev_engine_reviews",
      description: "List RevEngine automated code reviews, merge advice, and findings for this workspace.",
      inputSchema: {
        type: "object",
        properties: {
          sessionId: { type: "string" },
        },
        additionalProperties: false,
      },
    },
    {
      name: "start_analysis_session",
      description: "Queue a new analysis session against pinned workspace context and code revisions using an optional workspace bot or personal agent profile.",
      inputSchema: {
        type: "object",
        properties: {
          originKind: { type: "string", enum: ["task", "artifact"] },
          reference: { type: "string" },
          instruction: { type: "string" },
          agentProfileId: { type: "string" },
        },
        required: ["originKind", "reference", "instruction"],
        additionalProperties: false,
      },
    },
    {
      name: "record_rev_engine_review",
      description: "Record a structured RevEngine code review with merge advice, summary, and line-anchored findings.",
      inputSchema: {
        type: "object",
        properties: {
          analysisSessionId: { type: "string" },
          mode: { type: "string", enum: ["human", "agent"] },
          baseRevision: { type: "string" },
          headRevision: { type: "string" },
          mergeAdvice: { type: "string" },
          summary: { type: "string" },
          model: { type: "string" },
          findings: { type: "array", items: { type: "object" } },
        },
        required: ["baseRevision", "headRevision", "mergeAdvice", "summary", "model"],
        additionalProperties: false,
      },
    },
    {
      name: "decide_rev_engine_finding",
      description: "Mark a RevEngine finding as open, fixed, or dismissed with an optional note.",
      inputSchema: {
        type: "object",
        properties: {
          findingId: { type: "string" },
          decision: { type: "string", enum: ["open", "fixed", "dismissed"] },
          note: { type: "string" },
        },
        required: ["findingId", "decision"],
        additionalProperties: false,
      },
    },
  ];

  async function latestContextRun(workspaceId: string) {
    const [run] = await db.select().from(contextIndexRuns)
      .where(eq(contextIndexRuns.workspaceId, workspaceId))
      .orderBy(desc(contextIndexRuns.updatedAt))
      .limit(1);
    return run;
  }

  async function latestApplicationRun(workspaceId: string) {
    const [run] = await db.select().from(applicationIndexRuns)
      .where(eq(applicationIndexRuns.workspaceId, workspaceId))
      .orderBy(desc(applicationIndexRuns.updatedAt))
      .limit(1);
    return run;
  }

  app.post("/api/workspaces/:workspaceId/mcp", async (request, reply) => {
    const ctx = await requireWorkspaceMember(request, reply);
    if (!ctx) return;
    const rpc = request.body as { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
    if (!rpc || rpc.jsonrpc !== "2.0" || typeof rpc.method !== "string") {
      return reply.code(400).send({ jsonrpc: "2.0", id: rpc?.id ?? null, error: { code: -32600, message: "Invalid JSON-RPC 2.0 request" } });
    }
    const id = rpc.id ?? null;
    if (rpc.method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2025-03-26",
          capabilities: { tools: {} },
          serverInfo: { name: "concord-mcp", version: "0.1.0" },
        },
      };
    }
    if (rpc.method === "notifications/initialized") {
      return reply.code(202).send();
    }
    if (rpc.method === "tools/list") {
      return { jsonrpc: "2.0", id, result: { tools: mcpTools } };
    }
    if (rpc.method !== "tools/call") {
      return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${rpc.method}` } };
    }
    const toolName = typeof rpc.params?.name === "string" ? rpc.params.name : "";
    const args = (rpc.params?.arguments && typeof rpc.params.arguments === "object" ? rpc.params.arguments : {}) as Record<string, unknown>;

    await db.transaction(async (tx) => {
      await recordAudit(tx, {
        workspaceId: ctx.workspaceId,
        actorId: ctx.user.id,
        action: "mcp.tool_called",
        targetType: "workspace",
        targetId: ctx.workspaceId,
        requestId: request.id,
        outcome: "succeeded",
        metadata: { tool: toolName },
      });
    });

    const respond = (data: unknown) => ({
      jsonrpc: "2.0",
      id,
      result: { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] },
    });

    if (toolName === "workspace_overview") {
      const [repos, designSources] = await Promise.all([
        db.select().from(repositoryConnections).where(eq(repositoryConnections.workspaceId, ctx.workspaceId)),
        ctx.access.capabilities.includes("design")
          ? db.select({ fileId: penpotSources.fileId, name: penpotSources.name, status: penpotSources.status, currentSnapshotId: penpotSources.currentSnapshotId })
            .from(penpotSources)
            .innerJoin(penpotConnections, eq(penpotSources.connectionId, penpotConnections.id))
            .where(eq(penpotConnections.workspaceId, ctx.workspaceId))
          : Promise.resolve([]),
      ]);
      return respond({
        workspaceId: ctx.workspaceId,
        capabilities: ctx.access.capabilities,
        repositories: repos.map(r => ({ kind: r.kind, ref: r.ref, status: r.status, revision: r.currentRevision, synchronizedAt: r.synchronizedAt?.toISOString() ?? null })),
        designSources,
      });
    }

    if (toolName === "search_artifacts") {
      const run = await latestContextRun(ctx.workspaceId);
      if (!run) return respond({ revision: null, artifacts: [] });
      const q = typeof args.query === "string" ? args.query.trim() : "";
      const typeFilter = typeof args.type === "string" ? args.type : undefined;
      const conditions = [eq(indexedContextArtifacts.runId, run.id), eq(indexedContextArtifacts.authoritative, true)];
      if (q) conditions.push(or(ilike(indexedContextArtifacts.title, `%${q}%`), ilike(indexedContextArtifacts.path, `%${q}%`))!);
      const rows = await db.select().from(indexedContextArtifacts).where(and(...conditions)).limit(50);
      const filtered = typeFilter ? rows.filter(r => r.type === typeFilter) : rows;
      return respond({
        revision: run.revision,
        artifacts: filtered.map(a => ({ id: a.stableId, type: a.type, title: a.title, status: a.status, path: a.path, revision: run.revision })),
      });
    }

    if (toolName === "get_artifact") {
      const idOrPath = typeof args.idOrPath === "string" ? args.idOrPath.trim() : "";
      if (!idOrPath) return { jsonrpc: "2.0", id, error: { code: -32602, message: "idOrPath is required" } };
      const run = await latestContextRun(ctx.workspaceId);
      if (!run) return respond({ found: false, revision: null, idOrPath });
      const [artifact] = await db.select().from(indexedContextArtifacts)
        .where(and(
          eq(indexedContextArtifacts.runId, run.id),
          eq(indexedContextArtifacts.authoritative, true),
          or(eq(indexedContextArtifacts.stableId, idOrPath), eq(indexedContextArtifacts.path, idOrPath)),
        ))
        .limit(1);
      if (!artifact) return respond({ found: false, revision: run.revision, idOrPath });
      const rels = await db.select().from(indexedContextRelationships)
        .where(and(eq(indexedContextRelationships.runId, run.id), eq(indexedContextRelationships.sourceArtifactId, artifact.id)));
      return respond({
        found: true,
        revision: run.revision,
        artifact: { id: artifact.stableId, type: artifact.type, title: artifact.title, status: artifact.status, path: artifact.path, owners: artifact.owners, searchDocument: artifact.searchDocument },
        relationships: rels.map(r => ({ type: r.type, target: r.target, targetPath: r.targetPath })),
      });
    }

    if (toolName === "search_code") {
      const run = await latestApplicationRun(ctx.workspaceId);
      if (!run) return respond({ revision: null, files: [] });
      const q = typeof args.query === "string" ? args.query.trim() : "";
      const conditions = [eq(indexedApplicationFiles.runId, run.id)];
      if (q) conditions.push(ilike(indexedApplicationFiles.path, `%${q}%`));
      const files = await db.select().from(indexedApplicationFiles).where(and(...conditions)).limit(50);
      return respond({
        revision: run.revision,
        files: files.map(f => ({ path: f.path, language: f.language, byteCount: f.byteCount, revision: run.revision })),
      });
    }

    if (toolName === "list_sessions") {
      const sessions = await db.select().from(analysisSessions)
        .where(eq(analysisSessions.workspaceId, ctx.workspaceId))
        .orderBy(desc(analysisSessions.createdAt))
        .limit(30);
      return respond({
        sessions: sessions.map(s => ({ id: s.id, status: s.status, origin: s.origin, instruction: s.instruction, executionProvenance: s.executionProvenance, createdAt: s.createdAt.toISOString() })),
      });
    }

    if (toolName === "list_rev_engine_reviews") {
      const sessionId = typeof args.sessionId === "string" ? idSchema.parse(args.sessionId) : undefined;
      const reviews = await db.select().from(revEngineReviews)
        .where(sessionId
          ? and(eq(revEngineReviews.workspaceId, ctx.workspaceId), eq(revEngineReviews.analysisSessionId, sessionId))
          : eq(revEngineReviews.workspaceId, ctx.workspaceId))
        .orderBy(desc(revEngineReviews.createdAt))
        .limit(20);
      const findings = await db.select().from(revEngineFindings).where(eq(revEngineFindings.workspaceId, ctx.workspaceId));
      return respond({
        reviews: reviews.map(r => ({
          id: r.id,
          analysisSessionId: r.analysisSessionId,
          mode: r.mode,
          mergeAdvice: r.mergeAdvice,
          summary: r.summary,
          baseRevision: r.baseRevision,
          headRevision: r.headRevision,
          findings: findings.filter(f => f.reviewId === r.id).map(publicRevEngineFinding),
        })),
      });
    }

    if (toolName === "start_analysis_session") {
      if (decideWorkspaceAction(ctx.access.role, ctx.access.capabilities, "engineering.use").outcome !== "allow") {
        return { jsonrpc: "2.0", id, error: { code: -32001, message: "engineering.use permission required" } };
      }
      const originKind = args.originKind === "artifact" ? "artifact" : "task";
      const reference = typeof args.reference === "string" ? args.reference.trim() : "";
      const instruction = typeof args.instruction === "string" ? args.instruction.trim() : "";
      if (!reference || !instruction) return { jsonrpc: "2.0", id, error: { code: -32602, message: "reference and instruction are required" } };
      const profileId = typeof args.agentProfileId === "string" ? idSchema.parse(args.agentProfileId) : undefined;
      const created = await db.transaction(async (tx) => {
        let executionProvenance = { agent: "concord-analysis-agent", adapter: "deterministic-fake-v1", provider: "concord", model: "deterministic-fake" };
        let resolvedProfileId: string | undefined;
        if (profileId) {
          const [profile] = await tx.select().from(workspaceAgentProfiles)
            .where(and(eq(workspaceAgentProfiles.id, profileId), eq(workspaceAgentProfiles.workspaceId, ctx.workspaceId)))
            .limit(1);
          if (!profile || !profile.enabled || (profile.scope === "user_agent" && profile.ownerUserId !== ctx.user.id)) {
            throw new ExtensionHttpError(404, "agent_profile_not_found", "Selected agent profile is unavailable");
          }
          resolvedProfileId = profile.id;
          executionProvenance = { agent: "pi-durable", adapter: "pi-durable-1.6.1", provider: profile.provider, model: profile.model };
        }
        const operationId = crypto.randomUUID();
        const origin = originKind === "task" ? { kind: "task" as const, taskId: reference } : { kind: "artifact" as const, artifactId: reference };
        const [session] = await tx.insert(analysisSessions).values({
          workspaceId: ctx.workspaceId,
          requestedByUserId: ctx.user.id,
          operationId,
          origin,
          instruction,
          capabilities: ctx.access.capabilities,
          attemptCount: 1,
          executionProvenance,
        }).returning();
        const repos = await tx.select().from(repositoryConnections).where(eq(repositoryConnections.workspaceId, ctx.workspaceId));
        for (const kind of ["context", "code"] as const) {
          const repo = repos.find(r => r.kind === kind && r.currentRevision);
          await tx.insert(analysisSessionSources).values(repo
            ? { workspaceId: ctx.workspaceId, analysisSessionId: session!.id, kind, availability: "available", connectionId: repo.id, sourceGeneration: repo.sourceGeneration, revision: repo.currentRevision }
            : { workspaceId: ctx.workspaceId, analysisSessionId: session!.id, kind, availability: "unavailable", unavailableReason: `No synchronized ${kind} repository` });
        }
        const [attempt] = await tx.insert(analysisSessionAttempts).values({ workspaceId: ctx.workspaceId, analysisSessionId: session!.id, attemptNumber: 1, operationId }).returning();
        await tx.insert(analysisSessionEvents).values({ workspaceId: ctx.workspaceId, analysisSessionId: session!.id, attemptId: attempt!.id, sequence: 1, type: "lifecycle", idempotencyKey: `${operationId}:queued`, payload: { type: "lifecycle", status: "queued", message: "Analysis queued via MCP" } });
        await tx.insert(jobOutbox).values({ id: operationId, queue: "analysis-session", payload: { workspaceId: ctx.workspaceId, analysisSessionId: session!.id, attemptId: attempt!.id, attemptNumber: 1, operationId, requestedByUserId: ctx.user.id, action: "engineering.use", ...(resolvedProfileId ? { agentProfileId: resolvedProfileId } : {}) } });
        return session!;
      });
      return respond({ sessionId: created.id, status: created.status, executionProvenance: created.executionProvenance });
    }

    if (toolName === "record_rev_engine_review") {
      const canRecord = decideWorkspaceAction(ctx.access.role, ctx.access.capabilities, "engineering.use").outcome === "allow"
        || decideWorkspaceAction(ctx.access.role, ctx.access.capabilities, "reviews.manage").outcome === "allow";
      if (!canRecord) return { jsonrpc: "2.0", id, error: { code: -32001, message: "Insufficient role to record RevEngine reviews" } };
      const input = createRevEngineReviewSchema.parse(args);
      const created = await db.transaction(async (tx) => {
        const [review] = await tx.insert(revEngineReviews).values({
          workspaceId: ctx.workspaceId,
          analysisSessionId: input.analysisSessionId ?? null,
          mode: input.mode,
          baseRevision: input.baseRevision,
          headRevision: input.headRevision,
          pullRequestNumber: input.pullRequestNumber ?? null,
          mergeAdvice: input.mergeAdvice,
          summary: input.summary,
          model: input.model,
          verifierModel: input.verifierModel ?? null,
          status: "completed",
          createdByUserId: ctx.user.id,
        }).returning();
        const findings = input.findings.length
          ? await tx.insert(revEngineFindings).values(input.findings.map(item => ({
            workspaceId: ctx.workspaceId,
            reviewId: review!.id,
            filePath: item.filePath,
            startLine: item.startLine,
            endLine: Math.max(item.endLine, item.startLine),
            severity: item.severity,
            verifiersConfirmed: item.verifiersConfirmed,
            title: item.title,
            body: item.body,
          }))).returning()
          : [];
        return { review: review!, findings };
      });
      return respond({ reviewId: created.review.id, findingsCount: created.findings.length });
    }

    if (toolName === "decide_rev_engine_finding") {
      const canDecide = decideWorkspaceAction(ctx.access.role, ctx.access.capabilities, "reviews.manage").outcome === "allow"
        || decideWorkspaceAction(ctx.access.role, ctx.access.capabilities, "engineering.use").outcome === "allow";
      if (!canDecide) return { jsonrpc: "2.0", id, error: { code: -32001, message: "Insufficient role to decide RevEngine findings" } };
      const findingId = idSchema.parse(args.findingId);
      const input = decideRevEngineFindingSchema.parse({ decision: args.decision, note: args.note });
      const [existing] = await db.select().from(revEngineFindings)
        .where(and(eq(revEngineFindings.id, findingId), eq(revEngineFindings.workspaceId, ctx.workspaceId)))
        .limit(1);
      if (!existing) return { jsonrpc: "2.0", id, error: { code: -32004, message: "RevEngine finding not found" } };
      const [updated] = await db.update(revEngineFindings).set({
        decision: input.decision,
        decisionNote: input.note ?? null,
        decidedByUserId: input.decision === "open" ? null : ctx.user.id,
        decidedAt: input.decision === "open" ? null : new Date(),
      }).where(eq(revEngineFindings.id, existing.id)).returning();
      return respond(publicRevEngineFinding(updated!));
    }

    return { jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown tool: ${toolName}` } };
  });
}
