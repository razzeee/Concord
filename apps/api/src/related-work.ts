import { createHash } from "node:crypto";
import { publicationText } from "@concord/context";
import type { DraftArtifactInput, RelatedWork } from "@concord/contracts";

type Outcome = Pick<DraftArtifactInput, "title" | "markdown">;

export function unfinishedPassage(markdown: string) {
  return publicationText(markdown)
    .text.split(/\r?\n/)
    .map((line) => line.trim())
    .find(
      (line) =>
        /^(?:TODO|TBD):\s+\S/i.test(line) &&
        line.length <= 2000 &&
        markdown.includes(line),
    );
}
type Candidate = RelatedWork["matches"][number] & {
  markdown: string;
  revision: string;
};

function terms({ title, markdown }: Outcome) {
  const text = `${title} ${markdown.replace(/^#+ .*$/gm, "")}`.toLowerCase();
  return new Set(
    text
      .match(/[\p{L}\d]{3,}/gu)
      ?.filter(
        (word) =>
          !/^(the|and|for|that|with|from|when|can|user|users|should|show|this|are|has|have|not|will)$/.test(
            word,
          ),
      ),
  );
}

export function relatedWork(
  outcome: Outcome,
  candidates: Candidate[],
): RelatedWork {
  const words = terms(outcome);
  const title = outcome.title.trim().toLowerCase();
  const matches = candidates
    .filter((candidate) => {
      if (title && title === candidate.title.trim().toLowerCase()) return true;
      const other = terms(candidate);
      const shared = [...other].filter((word) => words.has(word)).length;
      return shared >= 2 && shared >= Math.min(words.size, other.size) / 2;
    })
    .sort(
      (a, b) =>
        a.path.localeCompare(b.path) || (a.number ?? 0) - (b.number ?? 0),
    );
  return {
    version: createHash("sha256")
      .update(
        JSON.stringify(
          matches.map(({ kind, path, number, revision }) => [
            kind,
            path,
            number,
            revision,
          ]),
        ),
      )
      .digest("hex"),
    matches: matches.map(({ kind, title, path, number }) => ({
      kind,
      title,
      path,
      number,
    })),
  };
}
