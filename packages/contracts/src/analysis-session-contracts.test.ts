import { describe, expect, it } from "vitest";
import {
  analysisSessionEvidenceDetailSchema,
  analysisSessionEvidenceQuerySchema,
  analysisSessionEventSchema,
  analysisSessionFindingSchema,
  draftAiReviewFindingsSchema,
  analysisSessionOriginSchema,
  analysisSessionJobSchema,
  analysisSessionLifecycleSchema,
  analysisSessionPinnedSourceSchema,
  analysisSessionResponseSchema,
  cancelAnalysisSessionRequestSchema,
  createAnalysisSessionRequestSchema,
  retryAnalysisSessionRequestSchema,
} from "./index.js";

describe("analysis session contracts", () => {
  it("binds story reviews to an artifact and forbids the model from supplying a confirmed design mapping", () => {
    const origin = { kind: "artifact", artifactId: "refund-approval" };
    expect(analysisSessionOriginSchema.parse(origin)).toEqual(origin);
    const conflict = {
      detail: "The story skips confirmation.",
      draftQuote: "Never ask for confirmation.",
      designIndex: 0,
    };
    const findings = {
      feasibility: "needs_clarification",
      summary: conflict.detail,
      affectedFiles: [],
      recommendations: [],
      questions: [],
      storyAssessment: {
        acceptanceGaps: [],
        requirementConflicts: [],
        designConflicts: [conflict],
      },
    };
    expect(draftAiReviewFindingsSchema.parse(findings)).toEqual(findings);
    for (const invalid of [
      { ...conflict, provenance: "human_confirmed" },
      { ...conflict, designIndex: -1 },
    ]) {
      expect(
        draftAiReviewFindingsSchema.safeParse({
          ...findings,
          storyAssessment: {
            ...findings.storyAssessment,
            designConflicts: [invalid],
          },
        }).success,
      ).toBe(false);
    }
  });
  it("defines strict pinned evidence queries and context/code detail responses", () => {
    const snapshotId = "11111111-1111-4111-8111-111111111111";
    const connectionId = "22222222-2222-4222-8222-222222222222";
    const revision = "a".repeat(40);
    const query = {
      source: "context",
      reference: "context/product/features/checkout.md",
    };
    expect(analysisSessionEvidenceQuerySchema.parse(query)).toEqual(query);
    expect(
      analysisSessionEvidenceQuerySchema.safeParse({
        ...query,
        runId: snapshotId,
      }).success,
    ).toBe(false);

    const contextDetail = {
      source: "context",
      revision,
      reference: query.reference,
      content: "# Checkout\n",
      metadata: {
        snapshotId,
        connectionId,
        sourceGeneration: 2,
        path: query.reference,
        artifactId: "feature-checkout",
        type: "feature",
        title: "Checkout",
        status: "active",
        authoritative: true,
      },
    };
    expect(analysisSessionEvidenceDetailSchema.parse(contextDetail)).toEqual(
      contextDetail,
    );

    const codeDetail = {
      source: "code",
      revision,
      reference: "src/checkout.ts:2:1-4:2",
      content: "export function checkout() {}\n",
      metadata: {
        snapshotId,
        connectionId,
        sourceGeneration: 2,
        path: "src/checkout.ts",
        language: "typescript",
        byteCount: 31,
        checksum: "b".repeat(64),
        location: { startLine: 2, startColumn: 1, endLine: 4, endColumn: 2 },
      },
    };
    expect(analysisSessionEvidenceDetailSchema.parse(codeDetail)).toEqual(
      codeDetail,
    );
    expect(
      analysisSessionEvidenceDetailSchema.safeParse({
        ...codeDetail,
        metadata: { ...codeDetail.metadata, artifactId: "checkout" },
      }).success,
    ).toBe(false);
    expect(
      analysisSessionEvidenceDetailSchema.safeParse({
        ...contextDetail,
        metadata: { ...contextDetail.metadata, checksum: "b".repeat(64) },
      }).success,
    ).toBe(false);
  });

  it("defines strict revision-pinned lifecycle, finding, replay, cancellation, and retry messages", () => {
    const workspaceId = "11111111-1111-4111-8111-111111111111";
    const sessionId = "22222222-2222-4222-8222-222222222222";
    const userId = "33333333-3333-4333-8333-333333333333";
    const attemptId = "44444444-4444-4444-8444-444444444444";
    const connectionId = "55555555-5555-4555-8555-555555555555";
    const snapshotId = "66666666-6666-4666-8666-666666666666";
    const findingId = "77777777-7777-4777-8777-777777777777";
    const operationId = "88888888-8888-4888-8888-888888888888";
    const revision = "a".repeat(40);
    const timestamp = "2026-09-05T10:00:00.000Z";
    const executionProvenance = {
      agent: "analysis-agent",
      adapter: "deterministic-fake",
      model: "deterministic-v1",
      provider: "concord",
    };

    expect(analysisSessionLifecycleSchema.options).toEqual([
      "queued",
      "running",
      "completed",
      "failed",
      "cancelled",
      "waiting_for_approval",
    ]);

    const request = {
      origin: { kind: "artifact", artifactId: "checkout" },
      instruction: "Assess checkout readiness",
      capabilities: ["core", "product"],
    };
    expect(createAnalysisSessionRequestSchema.parse(request)).toEqual(request);
    expect(
      createAnalysisSessionRequestSchema.parse({
        ...request,
        capabilities: ["core"],
      }).capabilities,
    ).toEqual(["core"]);
    expect(
      createAnalysisSessionRequestSchema.safeParse({
        ...request,
        requestedByUserId: userId,
      }).success,
    ).toBe(false);

    const contextSource = {
      kind: "context",
      availability: "available",
      snapshotId,
      connectionId,
      sourceGeneration: 2,
      revision,
    };
    const codeSource = {
      kind: "code",
      availability: "unavailable",
      connectionId: null,
      sourceGeneration: null,
      revision: null,
      reason: "primary application source is not configured",
    };
    expect(analysisSessionPinnedSourceSchema.parse(contextSource)).toEqual(
      contextSource,
    );
    expect(analysisSessionPinnedSourceSchema.parse(codeSource)).toEqual(
      codeSource,
    );
    expect(
      analysisSessionPinnedSourceSchema.safeParse({
        ...contextSource,
        token: "secret",
      }).success,
    ).toBe(false);

    const finding = {
      id: findingId,
      title: "Checkout lacks acceptance evidence",
      summary: "No acceptance artifact was found at the pinned revisions.",
      evidenceReferences: [
        {
          source: "context",
          revision,
          reference: "context/product/features/checkout.md",
        },
      ],
      evidenceCoverage: {
        level: "partial",
        availableSources: ["context"],
        unavailableSources: [{ source: "code", reason: codeSource.reason }],
        evidenceCount: 1,
      },
      uncertainty: "medium",
      relationships: [
        {
          type: "verified-by",
          source: "checkout",
          target: "missing-evidence",
          provenance: "agent_discovered",
        },
      ],
      executionProvenance,
    };
    expect(analysisSessionFindingSchema.parse(finding)).toEqual(finding);
    expect(
      analysisSessionFindingSchema.safeParse({
        ...finding,
        evidenceCoverage: {
          ...finding.evidenceCoverage,
          availableSources: ["context", "code"],
          unavailableSources: [],
        },
      }).success,
    ).toBe(true);
    expect(
      analysisSessionFindingSchema.safeParse({
        ...finding,
        evidenceCoverage: { ...finding.evidenceCoverage, level: "complete" },
      }).success,
    ).toBe(false);
    const {
      executionProvenance: _findingProvenance,
      ...findingWithoutProvenance
    } = finding;
    expect(
      analysisSessionFindingSchema.safeParse(findingWithoutProvenance).success,
    ).toBe(false);
    expect(
      analysisSessionFindingSchema.safeParse({
        ...finding,
        executionProvenance: { ...executionProvenance, deployment: "local" },
      }).success,
    ).toBe(false);
    expect(
      analysisSessionFindingSchema.safeParse({
        ...finding,
        command: "pnpm test",
      }).success,
    ).toBe(false);

    const session = {
      id: sessionId,
      number: 1,
      workspaceId,
      requestedByUserId: userId,
      origin: request.origin,
      instruction: request.instruction,
      capabilities: request.capabilities,
      status: "running",
      sources: [contextSource, codeSource],
      stale: false,
      attemptCount: 1,
      cancellation: null,
      error: null,
      executionProvenance,
      createdAt: timestamp,
      updatedAt: timestamp,
      startedAt: timestamp,
      completedAt: null,
    };
    expect(analysisSessionResponseSchema.parse({ session })).toEqual({
      session,
    });
    const {
      executionProvenance: _sessionProvenance,
      ...sessionWithoutProvenance
    } = session;
    expect(
      analysisSessionResponseSchema.safeParse({
        session: sessionWithoutProvenance,
      }).success,
    ).toBe(false);
    expect(
      analysisSessionResponseSchema.safeParse({ session, approval: null })
        .success,
    ).toBe(false);

    const findingEvent = {
      id: 9,
      workspaceId,
      analysisSessionId: sessionId,
      sequence: 4,
      attemptNumber: 1,
      type: "finding",
      finding,
      createdAt: timestamp,
    };
    expect(analysisSessionEventSchema.parse(findingEvent)).toEqual(
      findingEvent,
    );
    expect(
      analysisSessionEventSchema.safeParse({ ...findingEvent, sequence: 0 })
        .success,
    ).toBe(false);
    const { finding: _, ...eventEnvelope } = findingEvent;
    expect(
      analysisSessionEventSchema.parse({
        ...eventEnvelope,
        type: "lifecycle",
        status: "cancelled",
        message: "Cancelled",
      }),
    ).toMatchObject({ status: "cancelled" });

    const job = {
      workspaceId,
      analysisSessionId: sessionId,
      attemptId,
      attemptNumber: 1,
      operationId,
      requestedByUserId: userId,
      action: "product.use",
    };
    expect(analysisSessionJobSchema.parse(job)).toEqual(job);
    expect(
      analysisSessionJobSchema.safeParse({
        ...job,
        instruction: request.instruction,
      }).success,
    ).toBe(false);
    expect(
      cancelAnalysisSessionRequestSchema.parse({ reason: "No longer needed" }),
    ).toEqual({ reason: "No longer needed" });
    expect(
      cancelAnalysisSessionRequestSchema.safeParse({
        reason: "No longer needed",
        force: true,
      }).success,
    ).toBe(false);
    expect(retryAnalysisSessionRequestSchema.parse({})).toEqual({});
    expect(
      retryAnalysisSessionRequestSchema.safeParse({ command: "retry" }).success,
    ).toBe(false);
  });

  it("derives evidence coverage level from evidence count and source availability", () => {
    const baseCoverage = {
      availableSources: ["context", "code"],
      unavailableSources: [],
      evidenceCount: 0,
    };
    const baseFinding = {
      id: "77777777-7777-4777-8777-777777777777",
      title: "No evidence found",
      summary: "Both sources were searched without finding evidence.",
      evidenceReferences: [],
      evidenceCoverage: { ...baseCoverage, level: "none" },
      uncertainty: "high",
      relationships: [],
      executionProvenance: {
        agent: "analysis-agent",
        adapter: "deterministic-fake",
        model: "deterministic-v1",
        provider: "concord",
      },
    };

    expect(analysisSessionFindingSchema.safeParse(baseFinding).success).toBe(
      true,
    );
    expect(
      analysisSessionFindingSchema.safeParse({
        ...baseFinding,
        evidenceCoverage: { ...baseCoverage, level: "complete" },
      }).success,
    ).toBe(false);
    expect(
      analysisSessionFindingSchema.safeParse({
        ...baseFinding,
        evidenceReferences: [
          {
            source: "context",
            revision: "a".repeat(40),
            reference: "context/product.md",
          },
        ],
        evidenceCoverage: {
          ...baseCoverage,
          level: "complete",
          evidenceCount: 1,
        },
      }).success,
    ).toBe(true);
  });
});
