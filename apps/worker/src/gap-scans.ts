import { loadWorkspaceAccess } from "@concord/auth";
import { gapScanJobSchema } from "@concord/contracts";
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
import { and, asc, eq, inArray, isNull } from "drizzle-orm";

type Database = ReturnType<typeof createDatabase>["db"];

function normalized(text: string) {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export async function processGapScan(db: Database, input: unknown) {
  const { scanId } = gapScanJobSchema.parse(input);
  const queued = and(eq(gapScans.id, scanId), eq(gapScans.status, "queued"));
  try {
    await db.transaction(async (tx) => {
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
        .select({ id: contextIndexRuns.id })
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
        .where(
          and(
            eq(indexedContextArtifacts.runId, runId),
            inArray(indexedContextArtifacts.type, ["requirement", "story"]),
          ),
        )
        .orderBy(asc(indexedContextArtifacts.stableId));
      const readable = artifacts.filter(
        (a) =>
          a.authoritative &&
          a.capabilities.every((cap) => scan.capabilities.includes(cap)),
      );
      const stories = readable.filter((a) => a.type === "story");
      if (stories.length !== artifacts.filter((a) => a.type === "story").length)
        return fail("incomplete_coverage");
      const storyIds = new Set(stories.map((s) => s.id));
      const linked = new Set<string>();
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
          if (storyIds.has(from)) linked.add(to);
          if (storyIds.has(to)) linked.add(from);
        }
      }
      const corpus = stories
        .map((s) => ` ${normalized(`${s.title} ${s.markdown}`)} `)
        .join("\n");
      const selected = scan.selection && new Set(scan.selection.documentIds);
      for (const requirement of readable) {
        if (
          requirement.type !== "requirement" ||
          (selected && !selected.has(requirement.id)) ||
          !requirement.stableId ||
          !requirement.title ||
          linked.has(requirement.id)
        )
          continue;
        const body = requirement.markdown.trim();
        if (
          !body ||
          [requirement.title, requirement.stableId, body].some((text) =>
            corpus.includes(` ${normalized(text)} `),
          )
        )
          continue;
        const identity = {
          workspaceId,
          subject: requirement.stableId,
          discrepancy: "missing-story",
        };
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
          artifactId: requirement.id,
          quote: body.slice(0, 1000),
          reason:
            "No published story links to this requirement or matches its title, ID or text. A story may describe the outcome in other words. Drafts and pending reviews were not checked.",
        });
      }
      await tx
        .update(gapScans)
        .set({
          status: "completed",
          storyCount: stories.length,
          completedAt: new Date(),
        })
        .where(queued);
    });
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
