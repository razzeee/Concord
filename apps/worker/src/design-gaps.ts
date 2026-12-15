import type { GapAssessment, GapScanSelection } from "@concord/contracts";
import {
  type createDatabase,
  type indexedContextArtifacts,
  penpotConnections,
  penpotSnapshots,
  penpotSources,
} from "@concord/database";
import { and, eq, inArray } from "drizzle-orm";
import { acceptedDesignLinks } from "@concord/penpot/design-context";
import { currentDocument } from "./document-gaps.js";

export async function designGaps(
  db: Pick<ReturnType<typeof createDatabase>["db"], "select">,
  workspaceId: string,
  runId: string,
  connectionId: string,
  selection: GapScanSelection,
  readable: (typeof indexedContextArtifacts.$inferSelect)[],
) {
  const snapshots = await db
    .select({
      snapshotId: penpotSnapshots.id,
      sourceId: penpotSources.id,
      revision: penpotSnapshots.sourceRevision,
      objects: penpotSnapshots.objects,
    })
    .from(penpotSources)
    .innerJoin(
      penpotConnections,
      eq(penpotConnections.id, penpotSources.connectionId),
    )
    .innerJoin(
      penpotSnapshots,
      eq(penpotSnapshots.id, penpotSources.currentSnapshotId),
    )
    .where(
      and(
        eq(penpotConnections.workspaceId, workspaceId),
        eq(penpotConnections.status, "current"),
        eq(penpotSources.status, "current"),
        eq(
          penpotSnapshots.sourceGeneration,
          penpotConnections.sourceGeneration,
        ),
        inArray(
          penpotSnapshots.id,
          selection.designs.map((d) => d.snapshotId),
        ),
      ),
    )
    .for("share");
  const selected = new Set(selection.documentIds);
  const documents = readable
    .filter(currentDocument)
    .filter(
      (doc) =>
        selected.has(doc.id) && (doc.type === "story" || doc.type === "screen"),
    );
  const accepted = await acceptedDesignLinks(
    db,
    workspaceId,
    runId,
    connectionId,
    documents.map((doc) => doc.stableId),
  );
  const findings = [];
  for (const { objects, ...snapshot } of snapshots) {
    for (const object of objects) {
      if (object.kind === "file") continue;
      for (const doc of documents) {
        if (doc.title.trim().toLowerCase() !== object.name.trim().toLowerCase())
          continue;
        if (accepted(doc.stableId, snapshot.sourceId, object.id)) continue;
        const assessment: GapAssessment = {
          kind: "unlinked",
          designEvidence: { match: "suggested", ...snapshot, object },
          impact: "Low",
          impactReason: "Reviewers have to find the design by hand.",
          uncertainty: "The same name may refer to a different design.",
          actions: ["Review the suggested Penpot link"],
        };
        findings.push({
          subject: doc.stableId,
          artifactId: doc.id,
          discrepancy: `penpot:${snapshot.sourceId}:${object.id}`,
          quote: doc.title,
          reason: `The Penpot ${object.kind} matches the document title, but no confirmed link connects them.`,
          assessment,
        });
      }
    }
  }
  return findings;
}
