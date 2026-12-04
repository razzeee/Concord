import { createHash } from "node:crypto";
import { recordAudit } from "@concord/audit";
import type { PiDurableDriver } from "@concord/agents/pi-durable";
import {
  draftAiReviewFindingsSchema,
  draftAiReviewResponseSchema,
  type AnalysisExecutionProvenance,
  type AnalysisSessionJob,
  type DraftAiReviewResponse,
} from "@concord/contracts";
import { draftAiReviews, type proposalReviewInputs } from "@concord/database";
import type { AnalysisSessionAdapter } from "./service.js";

function supportedAssessment(
  assessment: DraftAiReviewResponse["assessment"],
  evidence: (typeof proposalReviewInputs.$inferSelect)["evidence"],
) {
  const pins = evidence.featureAssessment;
  if (!pins || !assessment) return !pins && !assessment;
  const sources = new Set([
    pins.draftPath,
    ...evidence.files.map((file) => file.path),
    ...(evidence.contextExcerpts ?? []).map((item) => item.path),
    ...evidence.designSnapshotIds,
  ]);
  return (
    assessment.affectedSymbols.every((symbol) =>
      pins.symbols.some(
        (pin) =>
          pin.path === symbol.path &&
          pin.name === symbol.name &&
          pin.line === symbol.line,
      ),
    ) &&
    [...assessment.gaps, ...assessment.risks, assessment.uncertainty].every(
      (finding) => finding.sources.every((source) => sources.has(source)),
    )
  );
}

export function proposalReviewAdapter(
  driver: PiDurableDriver,
  job: AnalysisSessionJob,
  input: typeof proposalReviewInputs.$inferSelect,
  executionProvenance: AnalysisExecutionProvenance,
  requestedAt: Date,
): AnalysisSessionAdapter {
  let report: DraftAiReviewResponse;
  return {
    executionProvenance,
    async *analyze(_session, signal) {
      yield {
        sequence: 1,
        type: "progress",
        state: "running",
        message: "Reviewing the retained proposal and its pinned evidence.",
      };
      await driver.prepare({
        workspaceId: job.workspaceId,
        sessionId: input.sessionId,
        operationId: job.operationId,
        runtimeId: job.operationId,
        directory: "/workspace",
        providerID: executionProvenance.provider,
        modelID: executionProvenance.model,
        agent: executionProvenance.agent,
        instruction: input.instruction,
        inputHash: createHash("sha256").update(input.instruction).digest("hex"),
        permissions: [{ permission: "*", pattern: "*", action: "deny" }],
      });
      if (signal.aborted) {
        await driver.cancel();
        return;
      }
      const turn = await driver.advance(signal).finally(async () => {
        if (signal.aborted) await driver.cancel();
      });
      if (turn.phase !== "completed" || !turn.output) {
        yield {
          sequence: 2,
          type: "failure",
          code: turn.errorCode ?? "ai_review_failed",
          message: "Review did not complete.",
          retryable: turn.errorCode === "pi_durable_model_failed",
        };
        return;
      }
      const raw = turn.output.text
        .trim()
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/, "");
      let value: unknown;
      try {
        value = JSON.parse(raw);
      } catch {
        /* Reject malformed and unsupported findings together. */
      }
      const findings = draftAiReviewFindingsSchema.safeParse(value);
      const story = findings.data?.storyAssessment;
      const storyUnknowns = story?.unknowns?.flatMap(
        ({ question, coverageIndex }) => {
          const coverageNote = input.evidence.coverageNotes?.[coverageIndex];
          return coverageNote ? [{ question, coverageNote }] : [];
        },
      );
      const storyCode = input.evidence.storyCode;
      const affectedSymbols = story?.affectedSymbols?.flatMap(
        ({ symbolIndex, reason }) => {
          const symbol = storyCode?.symbols[symbolIndex];
          return symbol ? [{ ...symbol, reason }] : [];
        },
      );
      const storyDesignConflicts = story?.designConflicts?.flatMap(
        ({ detail, draftQuote, designIndex }) => {
          const object = input.evidence.confirmedDesigns?.[designIndex];
          return object && input.evidence.storyMarkdown?.includes(draftQuote)
            ? [{ detail, draftQuote, object }]
            : [];
        },
      );
      const storyFindings = story
        ? [
            ...story.acceptanceGaps.map((gap) => ({
              ...gap,
              kind: "acceptance_gap",
              requirement: null,
            })),
            ...story.requirementConflicts.flatMap(
              ({ detail, draftQuote, requirementQuote }) => {
                const matches = input.evidence.contextExcerpts?.filter((item) =>
                  item.content.includes(requirementQuote),
                );
                if (matches?.length !== 1) return [];
                return [
                  {
                    kind: "requirement_conflict",
                    detail,
                    draftQuote,
                    requirement: {
                      path: matches[0]!.path,
                      quote: requirementQuote,
                    },
                  },
                ];
              },
            ),
          ]
        : undefined;
      const supportedStory =
        input.evidence.storyMarkdown === undefined
          ? !story
          : story &&
            storyFindings &&
            storyFindings.length ===
              story.acceptanceGaps.length + story.requirementConflicts.length &&
            storyFindings.every((finding) =>
              input.evidence.storyMarkdown!.includes(finding.draftQuote),
            );
      const suggestedPenpotObjects =
        findings.data?.suggestedPenpotObjects?.flatMap((link) => {
          const pin = input.evidence.penpotObjects?.find(
            (object) =>
              object.snapshotId === link.snapshotId &&
              object.objectId === link.objectId,
          );
          return pin ? [{ ...pin, reason: link.reason }] : [];
        });
      const {
        files,
        contextArtifactsSupplied,
        designSnapshotIds,
        draftContentHash,
        baseRevision,
        draftUpdatedAt,
        contextRevision,
        codeRevision,
      } = input.evidence;
      if (
        !findings.success ||
        !supportedStory ||
        storyDesignConflicts?.length !== story?.designConflicts?.length ||
        storyUnknowns?.length !== story?.unknowns?.length ||
        story?.risks?.some(
          (risk) => !input.evidence.storyMarkdown?.includes(risk.draftQuote),
        ) ||
        affectedSymbols?.length !== story?.affectedSymbols?.length ||
        (storyCode?.symbols.length && !affectedSymbols) ||
        (input.evidence.confirmedDesigns?.length && !storyDesignConflicts) ||
        suggestedPenpotObjects?.length !==
          findings.data.suggestedPenpotObjects?.length ||
        !supportedAssessment(findings.data.assessment, input.evidence) ||
        findings.data.affectedFiles.some(
          (file) => !files.some((source) => source.path === file.path),
        ) ||
        findings.data.suggestedDesignLinks?.some(
          (link) => !input.evidence.designTargets?.includes(link.target),
        )
      ) {
        yield {
          sequence: 2,
          type: "failure",
          code: "ai_review_invalid_findings",
          message: "The report contains invalid or unsupported findings.",
          retryable: true,
        };
        return;
      }
      const cited = new Set(
        findings.data.affectedFiles.map((file) => file.path),
      );
      for (const symbol of affectedSymbols ?? []) cited.add(symbol.path);
      const assessment = findings.data.assessment;
      if (assessment) {
        for (const symbol of assessment.affectedSymbols) cited.add(symbol.path);
        for (const finding of [
          ...assessment.gaps,
          ...assessment.risks,
          assessment.uncertainty,
        ]) {
          for (const source of finding.sources) cited.add(source);
        }
      }
      const { storyAssessment: _storyAssessment, ...validated } = findings.data;
      report = draftAiReviewResponseSchema.parse({
        ...validated,
        storyFindings,
        storyDesignConflicts,
        reviewKind: input.evidence.reviewKind,
        suggestedPenpotObjects,
        draftId: input.draftId,
        sessionId: input.sessionId,
        storyRisks: story?.risks,
        storyUnknowns,
        storyCodeImpact: storyCode
          ? {
              connectionId: storyCode.connectionId,
              sourceGeneration: storyCode.sourceGeneration,
              symbols: affectedSymbols ?? [],
            }
          : undefined,
        draftContentHash,
        baseRevision,
        draftUpdatedAt,
        contextRevision,
        codeRevision,
        completedAt: new Date().toISOString(),
        provider: turn.output.providerID,
        model: turn.output.modelID,
        evidence: {
          adapter: executionProvenance.adapter,
          codeFilesSupplied: files.length,
          contextArtifactsSupplied,
          parentFeature: input.evidence.parentFeature,
          contextExcerpts: input.evidence.contextExcerpts,
          designSnapshotIds,
          coverageNotes:
            input.evidence.coverageNotes ??
            input.evidence.featureAssessment?.coverageNotes,
          citedExcerpts: files.filter((file) => cited.has(file.path)),
        },
      });
      yield {
        sequence: 2,
        type: "progress",
        state: "completed",
        message: "Validated the report against the retained evidence.",
      };
    },
    async persistReport(tx) {
      await tx.insert(draftAiReviews).values({
        id: input.sessionId,
        draftId: input.draftId,
        requestedAt,
        report,
      });
      await recordAudit(tx, {
        workspaceId: job.workspaceId,
        actorId: job.requestedByUserId,
        action: "context_draft.ai_reviewed",
        targetType: "context_draft",
        targetId: input.draftId,
        requestId: job.operationId,
        outcome: "succeeded",
        metadata: {
          sessionId: input.sessionId,
          profileId: job.agentProfileId,
          provider: report.provider,
          model: report.model,
          feasibility: report.feasibility,
          draftContentHash: report.draftContentHash,
        },
      });
    },
  };
}
