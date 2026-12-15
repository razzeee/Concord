import { createHash } from "node:crypto";
import { publicationText } from "@concord/context";
import type { GapScanSelection } from "@concord/contracts";
import {
  applicationIndexRuns as runs,
  currentGapIndex,
  type createDatabase,
  indexedApplicationFiles as files,
  type indexedContextArtifacts,
  repositoryConnections as connections,
} from "@concord/database";
import { applicationSignals } from "@concord/index";
import { and, eq, gt, asc, sql } from "drizzle-orm";
import {
  currentDocument,
  type Finding,
  requirementRules,
} from "./document-gaps.js";

type Artifact = typeof indexedContextArtifacts.$inferSelect;
type Reader = Pick<ReturnType<typeof createDatabase>["db"], "select">;

async function* indexedSignals(db: Reader, runId: string) {
  let after = "";
  for (;;) {
    const batch = await db
      .select({ path: files.path, content: files.content })
      .from(files)
      .where(
        and(
          eq(files.runId, runId),
          gt(files.path, after),
          sql`${files.path} ~* '\\.(tsx?|jsx?|[cm]js)$'`,
        ),
      )
      .orderBy(asc(files.path))
      .limit(50);
    for (const { path, content } of batch) {
      after = path;
      if (
        /(^|\/)(__tests__|tests?|fixtures|stories)\/|\.(test|spec|stories)\./i.test(
          path,
        )
      )
        continue;
      yield { path, signals: applicationSignals(path, content) };
    }
    if (batch.length < 50) return;
  }
}

export async function applicationGaps(
  db: Reader,
  workspaceId: string,
  selection: GapScanSelection,
  readable: Artifact[],
  complete: boolean,
) {
  const findings = new Map<string, Finding>();
  const selected = new Set(selection.documentIds);
  const documents = readable.filter(currentDocument);
  const words = (text: string) =>
    ` ${text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim()} `;
  const published = documents.map((doc) => ({
    doc,
    text: words(`${doc.title}\n${publicationText(doc.markdown).text}`),
  }));
  const subjects = published.filter(({ doc }) => selected.has(doc.id));
  const limits = subjects
    .filter(({ doc }) => doc.type === "requirement")
    .flatMap(({ doc }) =>
      requirementRules(doc.markdown).flatMap((rule) => {
        const match =
          /^([\p{L} ]+) (\d+) (days|weeks|months|minutes|hours)[.!]?$/iu.exec(
            rule.split(/\bmust /i)[1] ?? "",
          );
        if (!match) return [];
        return [
          {
            doc,
            rule,
            label: `${match[1]} ${match[3]}`.toLowerCase(),
            amount: Number(match[2]),
            unit: match[3],
          },
        ];
      }),
    );
  let unavailable = false;
  for (const repo of selection.repositories) {
    const [run] = await db
      .select({ id: runs.id, coverage: runs.coverage })
      .from(runs)
      .innerJoin(connections, currentGapIndex(workspaceId))
      .where(
        and(
          eq(runs.connectionId, repo.id),
          eq(runs.sourceGeneration, repo.generation),
          eq(runs.revision, repo.revision),
        ),
      )
      .for("share");
    if (!run?.coverage) {
      unavailable = true;
      continue;
    }
    if (!subjects.length) {
      if (selected.size) unavailable = true;
      continue;
    }
    let checked = false;
    for await (const { path, signals } of indexedSignals(db, run.id)) {
      checked = true;
      for (const { label, quote, line, value } of signals) {
        const relatedEvidence = {
          stableId: repo.id,
          title: repo.name,
          path,
          code: { line, generation: repo.generation },
          quote,
          revision: repo.revision,
        };
        if (value !== undefined) {
          for (const { doc, rule, label: expected, amount, unit } of limits) {
            if (amount === value || expected !== label) continue;
            const discrepancy = `code:limit:${repo.id}:${repo.generation}:${label}`;
            findings.set(`${doc.id}:${discrepancy}`, {
              subject: doc.stableId,
              artifactId: doc.id,
              discrepancy,
              quote: rule,
              reason: `The requirement specifies ${amount} ${unit}. The constant in ${repo.name} specifies ${value} ${unit}.`,
              assessment: {
                kind: "inconsistent",
                relatedEvidence,
                impact: "High",
                impactReason:
                  "Users may face a different deadline than the requirement describes.",
                uncertainty:
                  "The constant may not apply at runtime. Confirm which deadline the team intended.",
                actions: ["Edit the requirement", "Draft a corrective story"],
              },
            });
          }
          continue;
        }
        const action = words(label).trim();
        const object = /^\p{L}+ ([\p{L} ]{4,})$/u.exec(action)?.[1];
        if (
          !object ||
          !complete ||
          published.some(({ text }) => text.includes(` ${action} `))
        )
          continue;
        const matches = subjects.filter(({ text }) =>
          text.includes(` ${object} `),
        );
        const doc = (
          matches.find(({ doc }) => doc.type === "requirement") ?? matches[0]
        )?.doc;
        if (!doc) continue;
        const discrepancy = `code:missing:${repo.id}:${repo.generation}:${createHash("sha256").update(action).digest("hex")}`;
        if (findings.has(discrepancy)) continue;
        findings.set(discrepancy, {
          subject: doc.stableId,
          artifactId: doc.id,
          discrepancy,
          quote: doc.markdown.trim().slice(0, 1000),
          reason: `The indexed code in ${repo.name} labels a control "${label}". The scan found no matching phrase in active or approved published titles and text.`,
          assessment: {
            kind: "missing",
            relatedEvidence,
            impact: "Medium",
            impactReason:
              "Reviewers may overlook this action when checking the user flow.",
            uncertainty:
              "The control may be unavailable at runtime or documented in other words.",
            actions: ["Draft a story", "Review the implementation"],
          },
        });
      }
    }
    if (!checked || !complete || run.coverage.excludedFileCount > 0)
      unavailable = true;
  }
  return { findings: [...findings.values()], unavailable };
}
