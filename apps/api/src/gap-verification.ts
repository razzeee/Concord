import {
  projectStoryMarkdown,
  publishedStatements,
  ruleKey,
} from "@concord/context";
import {
  type createDatabase,
  indexedContextArtifacts as documents,
  indexedContextLinks,
  indexedContextRelationships,
} from "@concord/database";
import { and, eq, inArray, or, type SQL } from "drizzle-orm";

type Finding = {
  id: string;
  discrepancy: string;
  evidence: { stableId: string; quote: string; revision: string };
  assessment: { relatedEvidence?: { stableId: string } | undefined } | null;
};

export async function verifyPublishedGaps(
  db: Pick<ReturnType<typeof createDatabase>["db"], "select">,
  run: { id: string; revision: string },
  visible: SQL | undefined,
  rows: Finding[],
) {
  const checks = new Map<string, { revision: string; confirmed: boolean }>();
  const changed = rows.filter((row) => row.evidence.revision !== run.revision);
  if (!changed.length) return checks;
  const ids = new Set<string>();
  for (const row of changed) {
    ids.add(row.evidence.stableId);
    if (row.assessment?.relatedEvidence)
      ids.add(row.assessment.relatedEvidence.stableId);
    if (row.discrepancy.startsWith("missing:"))
      ids.add(row.discrepancy.slice(8));
  }
  const current = await db
    .select({
      id: documents.id,
      stableId: documents.stableId,
      type: documents.type,
      markdown: documents.markdown,
    })
    .from(documents)
    .where(
      and(
        visible,
        eq(documents.runId, run.id),
        eq(documents.authoritative, true),
        inArray(documents.status, ["active", "approved"]),
        or(
          inArray(documents.stableId, [...ids]),
          changed.some((row) => row.discrepancy === "missing-story")
            ? eq(documents.type, "story")
            : undefined,
        ),
      ),
    );
  const byId = new Map(current.map((doc) => [doc.stableId, doc]));
  const subjects = current
    .filter((doc) => doc.stableId && ids.has(doc.stableId))
    .map((doc) => doc.id);
  const edges = new Set<string>();
  for (const table of [indexedContextLinks, indexedContextRelationships]) {
    const links = await db
      .select({
        from: table.sourceArtifactId,
        to: table.resolvedTargetArtifactId,
      })
      .from(table)
      .where(
        and(
          eq(table.runId, run.id),
          or(
            inArray(table.sourceArtifactId, subjects),
            inArray(table.resolvedTargetArtifactId, subjects),
          ),
        ),
      );
    for (const { from, to } of links)
      if (to) {
        edges.add(`${from}:${to}`);
        edges.add(`${to}:${from}`);
      }
  }
  function confirmed({ discrepancy, evidence, assessment }: Finding) {
    const source = byId.get(evidence.stableId);
    if (!source) return false;
    const linked = (doc: typeof source) => edges.has(`${source.id}:${doc.id}`);
    if (discrepancy === "missing-story")
      return (
        source.type === "requirement" &&
        current.some((doc) => doc.type === "story" && linked(doc))
      );
    if (discrepancy.startsWith("missing:"))
      return byId.has(discrepancy.slice(8));
    const other = byId.get(assessment?.relatedEvidence?.stableId ?? "");
    if (!other || !linked(other)) return false;
    if (discrepancy === `unlinked:${other.stableId}`) return true;
    if (
      !/^(incomplete|inconsistent):/.test(discrepancy) ||
      source.type !== "requirement" ||
      other.type !== "story"
    )
      return false;
    const story = projectStoryMarkdown(other.markdown);
    if (story.errors.length || !story.acceptanceCriteria) return false;
    const key = ruleKey(evidence.quote);
    const matches = (text: string) =>
      publishedStatements(text).filter((line) => ruleKey(line) === key);
    const rules = matches(
      source.markdown.split(/^## (?:Rationale|Verification)\s*$/im)[0]!,
    );
    const criteria = matches(story.acceptanceCriteria);
    return (
      rules.length === 1 &&
      criteria.length === 1 &&
      rules[0]!.toLowerCase() === criteria[0]!.toLowerCase()
    );
  }
  for (const row of changed)
    checks.set(row.id, { revision: run.revision, confirmed: confirmed(row) });
  return checks;
}
