import { loadWorkspaceAccess } from "@concord/auth";
import { storyCoverage } from "@concord/context";
import { gapScanJobSchema, missingStoryAssessment } from "@concord/contracts";
import {
  contextIndexRuns,
  type createDatabase,
  gapEvidence,
  gapScans,
  gapSources,
  hasGapSources,
  gaps,
  indexedContextArtifacts,
  indexedContextLinks,
  indexedContextRelationships,
  repositoryConnections,
} from "@concord/database";
import { decideWorkspaceAction } from "@concord/policy";
import { and, asc, eq, isNull } from "drizzle-orm";
import { currentDocument, documentGaps } from "./document-gaps.js";
import { suggestProductIdeas } from "./product-ideas.js";

type Database = ReturnType<typeof createDatabase>["db"];

export async function processGapScan(
  db: Database,
  input: unknown,
  encryptionKey?: string,
) {
  const { scanId } = gapScanJobSchema.parse(input);
  const queued = and(eq(gapScans.id, scanId), eq(gapScans.status, "queued"));
  function run(ideaResult?: typeof gapScans.$inferSelect.ideaResult) {
    return db.transaction(async (tx) => {
      const [scan] = await tx
        .select()
        .from(gapScans)
        .where(queued)
        .for("update");
      if (!scan) return;
      const fail = async (errorCode: string) => {
        await tx
          .update(gapScans)
          .set({ status: "failed", completedAt: new Date(), errorCode })
          .where(queued);
      };
      const { workspaceId, runId } = scan;
      const access = await loadWorkspaceAccess(
        tx,
        scan.requestedByUserId,
        workspaceId,
        { forShare: true },
      );
      if (
        !access?.aiValidationEnabled ||
        decideWorkspaceAction(
          access.roles,
          access.capabilities,
          "product.use",
          access.archived,
        ).outcome !== "allow" ||
        !scan.capabilities.every((cap) => access.capabilities.includes(cap))
      )
        return fail("access_denied");
      const [source] = await tx
        .select({ revision: contextIndexRuns.revision })
        .from(contextIndexRuns)
        .innerJoin(
          repositoryConnections,
          eq(repositoryConnections.id, contextIndexRuns.connectionId),
        )
        .where(
          and(
            eq(contextIndexRuns.workspaceId, workspaceId),
            eq(contextIndexRuns.id, runId),
            eq(contextIndexRuns.status, "completed"),
            eq(contextIndexRuns.current, true),
            eq(repositoryConnections.sourceGeneration, scan.sourceGeneration),
            eq(repositoryConnections.status, "current"),
            eq(
              repositoryConnections.currentRevision,
              contextIndexRuns.revision,
            ),
            isNull(repositoryConnections.pendingUrl),
          ),
        )
        .for("share");
      if (!source) return fail("source_changed");
      if (
        scan.selection &&
        !hasGapSources(
          await gapSources(
            tx,
            workspaceId,
            access.capabilities.includes("design"),
          ),
          scan.selection,
        )
      )
        return fail("source_changed");

      const artifacts = await tx
        .select()
        .from(indexedContextArtifacts)
        .where(eq(indexedContextArtifacts.runId, runId))
        .orderBy(asc(indexedContextArtifacts.stableId));
      const readable = artifacts.filter(
        (a) =>
          a.authoritative &&
          a.capabilities.every((cap) => scan.capabilities.includes(cap)),
      );
      const stories = readable.filter((a) => a.type === "story");
      if (stories.length !== artifacts.filter((a) => a.type === "story").length)
        return fail("incomplete_coverage");
      const selected = scan.selection && new Set(scan.selection.documentIds);
      if (scan.selection?.includeIdeas && !scan.ideaResult && selected) {
        await tx
          .update(gapScans)
          .set({ ideaResult: { ideas: null } })
          .where(queued);
        const subjects = readable.filter((a) => selected.has(a.id));
        return () => suggestProductIdeas(db, scan, subjects, encryptionKey);
      }
      const storyIds = new Set(stories.map((s) => s.id));
      const linked = new Set<string>();
      const connections = new Map<string, Set<string>>();
      for (const table of [indexedContextLinks, indexedContextRelationships]) {
        const edges = await tx
          .select({
            from: table.sourceArtifactId,
            to: table.resolvedTargetArtifactId,
          })
          .from(table)
          .where(eq(table.runId, runId));
        for (const { from, to } of edges) {
          if (!to) continue;
          for (const [left, right] of [
            [from, to],
            [to, from],
          ] as const) {
            const targets = connections.get(left) ?? new Set<string>();
            targets.add(right);
            connections.set(left, targets);
          }
          if (storyIds.has(from)) linked.add(to);
          if (storyIds.has(to)) linked.add(from);
        }
      }
      const covered = storyCoverage(stories);
      const findings = documentGaps(
        readable,
        artifacts,
        connections,
        scan.capabilities,
        source.revision,
        selected,
      );
      for (const requirement of readable) {
        if (
          requirement.type !== "requirement" ||
          (selected && !selected.has(requirement.id)) ||
          !currentDocument(requirement) ||
          linked.has(requirement.id)
        )
          continue;
        const body = requirement.markdown.trim();
        if (
          !body ||
          covered({ ...requirement, stableId: requirement.stableId })
        )
          continue;
        findings.push({
          subject: requirement.stableId,
          discrepancy: "missing-story",
          artifactId: requirement.id,
          quote: body.slice(0, 1000),
          assessment: missingStoryAssessment,
          reason:
            "No published story links to this requirement or matches its title, ID or text.",
        });
      }
      for (const { subject, discrepancy, ...evidence } of findings) {
        const identity = { workspaceId, subject, discrepancy };
        await tx.insert(gaps).values(identity).onConflictDoNothing();
        const [gap] = await tx
          .select({ id: gaps.id })
          .from(gaps)
          .where(
            and(
              eq(gaps.workspaceId, workspaceId),
              eq(gaps.subject, identity.subject),
              eq(gaps.discrepancy, identity.discrepancy),
            ),
          );
        await tx.insert(gapEvidence).values({
          gapId: gap!.id,
          scanId,
          ...evidence,
        });
      }
      await tx
        .update(gapScans)
        .set({
          status: "completed",
          ideaResult,
          storyCount: stories.length,
          completedAt: new Date(),
        })
        .where(queued);
    });
  }
  try {
    const generate = await run();
    if (generate) await run({ ideas: await generate() });
  } catch (error) {
    await db
      .update(gapScans)
      .set({
        status: "failed",
        completedAt: new Date(),
        errorCode: "scan_failed",
      })
      .where(queued);
    throw error;
  }
}
