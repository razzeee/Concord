import { and, eq } from "drizzle-orm";
import { loadWorkspaceAccess } from "@concord/auth";
import type { AnalysisSessionJob } from "@concord/contracts";
import type { AnalysisSessionAdapter } from "./service.js";
import { proposalReviewAdapter } from "./proposal-review.js";
import {
  createConfiguredModels,
  createPiDurableDriver,
} from "@concord/agents/pi-durable";
import { createPiDurableAnalysisAdapter } from "@concord/agents/pi-durable-analysis";
import {
  analysisSessions,
  createDatabase,
  proposalReviewInputs,
  recordProfileUsage,
  workspaceAgentProfiles,
} from "@concord/database";
import { decryptRepositoryCredential } from "@concord/git";
import { createPiDurableJournal } from "./pi-durable-journal.js";

type Database = ReturnType<typeof createDatabase>["db"];

/** Resolves an enabled workspace bot or user-specific agent profile into a live
 * Pi Durable analysis adapter backed by PostgreSQL checkpoints. */
export async function resolvePiDurableAdapter(
  db: Database,
  job: AnalysisSessionJob,
  encryptionKey: string,
): Promise<AnalysisSessionAdapter | null> {
  if (!job.agentProfileId) return null;
  const [profile] = await db
    .select()
    .from(workspaceAgentProfiles)
    .where(
      and(
        eq(workspaceAgentProfiles.id, job.agentProfileId),
        eq(workspaceAgentProfiles.workspaceId, job.workspaceId),
      ),
    )
    .limit(1);
  if (!profile || !profile.enabled) return null;
  if (
    profile.scope === "user_agent" &&
    profile.ownerUserId !== job.requestedByUserId
  )
    return null;

  const [sessionRow] = await db
    .select({
      executionProvenance: analysisSessions.executionProvenance,
      capabilities: analysisSessions.capabilities,
      createdAt: analysisSessions.createdAt,
      proposal: proposalReviewInputs,
    })
    .from(analysisSessions)
    .leftJoin(
      proposalReviewInputs,
      eq(proposalReviewInputs.sessionId, analysisSessions.id),
    )
    .where(
      and(
        eq(analysisSessions.id, job.analysisSessionId),
        eq(analysisSessions.workspaceId, job.workspaceId),
      ),
    )
    .limit(1);
  if (!sessionRow) return null;
  if (
    ["story-reviewer", "feature-reviewer"].includes(
      sessionRow.executionProvenance.agent,
    ) &&
    !sessionRow.proposal
  )
    return null;
  const scope =
    sessionRow.proposal?.evidence.capabilities ?? sessionRow.capabilities;
  if (scope.some((cap) => !profile.allowedCapabilities.includes(cap)))
    return null;
  if (
    sessionRow.proposal &&
    sessionRow.executionProvenance.provider !== profile.provider
  )
    return null;
  const requestedModel = sessionRow.executionProvenance.model;
  const effectiveModel =
    requestedModel &&
    requestedModel !== "unconfigured" &&
    requestedModel !== "deterministic-v1"
      ? requestedModel
      : profile.model;

  const apiKey = profile.encryptedCredential
    ? decryptRepositoryCredential(profile.encryptedCredential, encryptionKey)
        .token
    : null;
  const models = await createConfiguredModels({
    recordUsage: recordProfileUsage(
      db,
      profile,
      "analysis",
      job.analysisSessionId,
    ),
    provider: profile.provider,
    model: effectiveModel,
    baseUrl: profile.baseUrl,
    apiKey,
  });

  const journal = createPiDurableJournal(db, {
    workspaceId: job.workspaceId,
    sessionId: job.analysisSessionId,
    operationId: job.operationId,
  });
  const checkpoint = await journal.read();
  let recorded = checkpoint;
  if (!recorded && job.restartedFrom) {
    recorded = await createPiDurableJournal(db, {
      workspaceId: job.workspaceId,
      ...job.restartedFrom,
    }).read();
    if (
      recorded?.phase !== "failed" ||
      recorded.errorCode !== "pi_durable_dispatch_unconfirmed" ||
      recorded.request.providerID !== profile.provider ||
      recorded.request.modelID !== effectiveModel
    )
      return null;
  }

  const driver = createPiDurableDriver({
    models,
    journal,
    authorize: async () => {
      if (
        sessionRow.proposal &&
        !(await loadWorkspaceAccess(db, job.requestedByUserId, job.workspaceId))
          ?.aiValidationEnabled
      )
        throw new Error("ai_validation_disabled");
      const [current] = await db
        .select({
          enabled: workspaceAgentProfiles.enabled,
          scope: workspaceAgentProfiles.scope,
          ownerUserId: workspaceAgentProfiles.ownerUserId,
          allowedCapabilities: workspaceAgentProfiles.allowedCapabilities,
        })
        .from(workspaceAgentProfiles)
        .where(
          and(
            eq(workspaceAgentProfiles.id, profile.id),
            eq(workspaceAgentProfiles.workspaceId, job.workspaceId),
          ),
        )
        .limit(1);
      if (
        !current ||
        !current.enabled ||
        (current.scope === "user_agent" &&
          current.ownerUserId !== job.requestedByUserId) ||
        scope.some((cap) => !current.allowedCapabilities.includes(cap))
      ) {
        throw new Error("agent_profile_revoked");
      }
    },
  });

  if (sessionRow.proposal)
    return proposalReviewAdapter(
      driver,
      job,
      sessionRow.proposal,
      sessionRow.executionProvenance,
      sessionRow.createdAt,
    );
  return createPiDurableAnalysisAdapter({
    providerID: profile.provider,
    modelID: effectiveModel,
    bind: async () => ({
      driver,
      retainedInput: recorded && {
        instruction: recorded.request.instruction,
        inputHash: recorded.request.inputHash,
      },
      retainForReconciliation: async () => {},
      request: {
        workspaceId: job.workspaceId,
        operationId: job.operationId,
        runtimeId: checkpoint?.request.runtimeId ?? job.operationId,
        directory: "/workspace",
        agent:
          profile.scope === "workspace_bot"
            ? `bot:${profile.name}`
            : `user:${profile.name}`,
        permissions: [{ permission: "*", pattern: "*", action: "deny" }],
      },
    }),
  });
}
