import { createHash } from "node:crypto";
import {
  type createDatabase,
  gapEvidence,
  gaps,
  gapScans,
  type indexedContextArtifacts,
} from "@concord/database";
import { and, desc, eq, sql } from "drizzle-orm";
import { currentDocument, type Finding } from "./document-gaps.js";

type Artifact = typeof indexedContextArtifacts.$inferSelect;

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export async function compareDocuments(
  tx: Pick<ReturnType<typeof createDatabase>["db"], "select">,
  scan: typeof gapScans.$inferSelect,
  source: { connectionId: string; revision: string },
  access: { roles: string[]; capabilities: string[] },
  artifacts: Artifact[],
  readable: Artifact[],
  selected: Set<string> | null,
  connections: Map<string, Set<string>>,
) {
  const { selection } = scan;
  if (!selection || !selected) return;
  const documents = readable.filter((a) => selected.has(a.id));
  const ids = documents.map((a) => a.stableId);
  const visible = new Set(readable);
  if (
    ids.length !== selection.documentCount ||
    ids.some((id) => !id) ||
    new Set(ids).size !== ids.length ||
    new Set(readable.map((a) => a.stableId)).size !== readable.length
  )
    return;
  const scopeKey = digest([
    "published-documents-v1",
    source.connectionId,
    scan.sourceGeneration,
    access.roles.toSorted(),
    access.capabilities.toSorted(),
    scan.capabilities.toSorted(),
    artifacts.map((a) => [
      a.stableId,
      a.type,
      a.capabilities.toSorted(),
      visible.has(a),
    ]),
    ids.sort(),
    selection.focus,
    selection.includeIdeas,
    selection.includeDelivery,
    selection.repositories,
    selection.designs,
  ]);
  const fingerprints = new Map(
    readable.map((a) => [
      a.id,
      digest([a.stableId, a.type, a.title, a.path, a.status, a.markdown]),
    ]),
  );
  const catalog = digest([...fingerprints.values()].sort());
  const stories = readable.filter((a) => a.type === "story");
  const corpus = digest(stories.map((a) => fingerprints.get(a.id)).sort());
  const selectedStories = new Set(
    stories.filter((a) => selected.has(a.id)).map((a) => a.id),
  );
  const subjects = new Map<string, string>();
  const inputs: Record<string, string> = {};
  for (const doc of readable.filter(currentDocument)) {
    const linked = [...(connections.get(doc.id) ?? [])];
    if (
      !selected.has(doc.id) &&
      !(
        doc.type === "requirement" &&
        linked.some((id) => selectedStories.has(id))
      )
    )
      continue;
    subjects.set(doc.stableId, doc.id);
    inputs[doc.stableId] = digest([
      fingerprints.get(doc.id),
      linked.map((id) => fingerprints.get(id)).sort(),
      doc.type === "requirement" && corpus,
      /See |Requires |Refer to /.test(doc.markdown) && catalog,
    ]);
  }
  const full = {
    scopeKey,
    inputs,
    reused: [] as Finding[],
    changed: null,
    comparison: { baselineId: null, checked: subjects.size },
  };
  if (selection.fullScan) return full;
  const [baseline] = await tx
    .select({ id: gapScans.id, selection: gapScans.selection })
    .from(gapScans)
    .where(
      and(
        eq(gapScans.workspaceId, scan.workspaceId),
        eq(gapScans.requestedByUserId, scan.requestedByUserId),
        eq(gapScans.scope, scan.scope),
        eq(gapScans.status, "completed"),
        sql`${gapScans.selection}->'analysis'->>'scopeKey' = ${scopeKey}`,
      ),
    )
    .orderBy(desc(gapScans.completedAt), desc(gapScans.id))
    .limit(1);
  const previous = baseline?.selection?.analysis;
  if (!baseline || !previous) return full;
  const prior = await tx
    .select({
      subject: gaps.subject,
      discrepancy: gaps.discrepancy,
      quote: gapEvidence.quote,
      reason: gapEvidence.reason,
      assessment: gapEvidence.assessment,
    })
    .from(gapEvidence)
    .innerJoin(gaps, eq(gaps.id, gapEvidence.gapId))
    .where(eq(gapEvidence.scanId, baseline.id));
  if (prior.length !== previous.findingCount) return full;
  const changed = new Set<string>();
  for (const [subject, id] of subjects)
    if (inputs[subject] !== previous.inputs[subject]) changed.add(id);
  const reused: Finding[] = [];
  for (const { assessment, ...finding } of prior) {
    if (
      assessment?.designEvidence ||
      assessment?.deliveryEvidence ||
      assessment?.relatedEvidence?.code
    )
      continue;
    const artifactId = subjects.get(finding.subject);
    if (!artifactId || changed.has(artifactId)) continue;
    if (!assessment) return full;
    if (assessment.relatedEvidence)
      assessment.relatedEvidence.revision = source.revision;
    reused.push({ ...finding, assessment, artifactId });
  }
  return {
    scopeKey,
    inputs,
    reused,
    changed,
    comparison: { baselineId: baseline.id, checked: changed.size },
  };
}
