import { createHash } from "node:crypto";
import {
  artifactTypeSchema,
  documentDirectories,
  type Capability,
  type GapAssessment,
} from "@concord/contracts";
import type { indexedContextArtifacts } from "@concord/database";
import {
  projectStoryMarkdown,
  publishedStatements as statements,
  ruleKey,
} from "@concord/context";

type Artifact = typeof indexedContextArtifacts.$inferSelect;
export type Finding = {
  subject: string;
  artifactId: string;
  discrepancy: string;
  quote: string;
  reason: string;
  assessment: GapAssessment;
};

export function currentDocument(
  artifact: Artifact,
): artifact is Artifact & { stableId: string; title: string } {
  return Boolean(
    artifact.stableId &&
    artifact.title &&
    (artifact.status === "approved" || artifact.status === "active"),
  );
}

export function requirementRules(markdown: string) {
  return statements(
    markdown.split(/^## (?:Rationale|Verification)\s*$/im)[0]!,
  ).filter((line) => /^[\p{L} ]+ must [^?]+$/iu.test(line));
}

function facts(quote: string) {
  return (
    quote
      .replace(/^\s*\d+[.)]\s+/gm, "")
      .toLowerCase()
      .replace(/\b(?:must not|cannot|never|prohibited)\b/g, "not")
      .replace(/\s+/g, " ")
      .match(
        /\b\d+(?:\.\d+)?(?: (?:days?|hours?|minutes?|weeks?|months?|years?)\b|%)?|\bnot\b/g,
      )
      ?.sort()
      ?.join(", ") ?? ""
  );
}

export function evidenceChange(
  subject: string,
  before: { quote: string; assessment: GapAssessment | null },
  after: { quote: string; assessment: GapAssessment },
) {
  if (after.assessment.designEvidence || after.assessment.deliveryEvidence)
    return "";
  const changes: string[] = [];
  function compare(id: string, previous: string, current: string) {
    const from = facts(previous);
    const to = facts(current);
    if (from === to) return;
    changes.push(
      from && to
        ? `${id} changed from ${from} to ${to}.`
        : `${id} changed from "${previous}" to "${current}".`,
    );
  }
  compare(subject, before.quote, after.quote);
  const old = before.assessment?.relatedEvidence;
  const next = after.assessment.relatedEvidence;
  if (
    old &&
    next &&
    old.stableId === next.stableId &&
    after.assessment.kind === "inconsistent"
  )
    compare(next.stableId, old.quote, next.quote);
  return changes.join(" ");
}

export function documentGaps(
  readable: Artifact[],
  artifacts: Artifact[],
  connections: Map<string, Set<string>>,
  capabilities: Capability[],
  revision: string,
  selected: Set<string> | null,
  changed?: Set<string> | null,
) {
  const findings: Finding[] = [];
  const documents = readable.filter(currentDocument);
  const byId = new Map(documents.map((a) => [a.stableId, a]));
  const byRow = new Map(documents.map((a) => [a.id, a]));
  const known = new Set(artifacts.map((a) => a.stableId));
  const accessible = new Set(readable);
  const incomplete = new Set(
    artifacts.filter((a) => !accessible.has(a)).map((a) => a.type),
  );
  for (const source of documents) {
    if (changed && !changed.has(source.id)) continue;
    const linked = connections.get(source.id);
    if (source.type === "requirement" && linked) {
      const rules = requirementRules(source.markdown);
      const obligations = new Map(rules.map((rule) => [ruleKey(rule), rule]));
      for (const id of linked) {
        const story = byRow.get(id);
        if (story?.type !== "story") continue;
        if (selected && !selected.has(source.id) && !selected.has(story.id))
          continue;
        const { acceptanceCriteria, errors } = projectStoryMarkdown(
          story.markdown,
        );
        if (errors.length || !acceptanceCriteria) continue;
        const criteria = statements(acceptanceCriteria);
        for (const [key, rule] of obligations) {
          if (criteria.some((c) => c.toLowerCase() === rule.toLowerCase()))
            continue;
          const conflict = criteria.find(
            (c) =>
              key === ruleKey(c) &&
              (/\bmust not\b/i.test(rule) !== /\bmust not\b/i.test(c) ||
                rule.match(/\d+/g)?.join() !== c.match(/\d+/g)?.join()),
          );
          if (!conflict && criteria.some((c) => ruleKey(c) === key)) continue;
          const relatedEvidence = {
            stableId: story.stableId,
            title: story.title,
            path: story.path,
            quote: conflict ?? acceptanceCriteria.slice(0, 1000),
            revision,
          };
          findings.push({
            subject: source.stableId,
            artifactId: source.id,
            discrepancy: `${conflict ? "inconsistent" : "incomplete"}:${story.stableId}:${createHash("sha256").update(key).digest("hex")}`,
            quote: rule,
            reason: conflict
              ? `The published requirement and the acceptance criteria in ${story.stableId} state different rules.`
              : `The published acceptance criteria in ${story.stableId} do not include this requirement verbatim.`,
            assessment: conflict
              ? {
                  kind: "inconsistent",
                  relatedEvidence,
                  impact: "High",
                  impactReason:
                    "Following these rules can give users different outcomes for the same request.",
                  uncertainty:
                    "The evidence does not establish which rule the team intended.",
                  actions: ["Edit the requirement", "Draft a corrective story"],
                }
              : {
                  kind: "incomplete",
                  relatedEvidence,
                  impact: "Medium",
                  impactReason:
                    "Reviewers may accept the story without checking how to verify this rule.",
                  uncertainty:
                    "The criteria may cover the rule in other words or another story may cover it.",
                  actions: ["Review acceptance criteria"],
                },
          });
        }
      }
    }
    if (selected && !selected.has(source.id)) continue;
    const seen = new Set<string>();
    for (const line of statements(source.markdown)) {
      const target =
        /^(?:See|Refer to|Requires) ([a-z0-9]+(?:-[a-z0-9]+)+)(?=[ .,;:]|$)/.exec(
          line,
        )?.[1];
      if (!target || seen.has(target) || source.stableId === target) continue;
      seen.add(target);
      const base = {
        subject: source.stableId,
        artifactId: source.id,
        quote: line.slice(0, 1000),
      };
      const match = byId.get(target);
      if (match) {
        if (linked?.has(match.id)) continue;
        findings.push({
          ...base,
          discrepancy: `unlinked:${target}`,
          reason: `The text names ${target}, but no published link or relationship connects these documents.`,
          assessment: {
            kind: "unlinked",
            relatedEvidence: {
              stableId: target,
              title: match.title,
              path: match.path,
              quote: match.markdown.trim().slice(0, 1000),
              revision,
            },
            impact: "Low",
            impactReason: "Readers must find the referenced document by hand.",
            uncertainty: "The author may have intended a plain text reference.",
            actions: ["Review the proposed link"],
          },
        });
      } else {
        const type = artifactTypeSchema.options.find((t) =>
          target.startsWith(`${t}-`),
        );
        if (
          !type ||
          known.has(target) ||
          incomplete.has(type) ||
          !capabilities.includes(documentDirectories[type].capability)
        )
          continue;
        findings.push({
          ...base,
          discrepancy: `missing:${target}`,
          reason: `The text refers to ${target}. No matching ID appears in published documents under ${documentDirectories[type].folder}.`,
          assessment: {
            kind: "missing",
            impact: "Medium",
            impactReason: "Readers cannot verify the referenced guidance.",
            uncertainty:
              "The reference may use an old ID or point to unpublished work.",
            actions: ["Check the reference", `Draft a ${type}`],
          },
        });
      }
    }
  }
  return findings;
}
