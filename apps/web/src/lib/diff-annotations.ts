import type { FileDiffMetadata } from "@pierre/diffs/react";
import type { GetApiWorkspacesWorkspaceIdCodeReviews200ItemFindingsItem as ReviewFinding } from "@/api/generated/models";

export type ReviewFindingSeverity = "critical" | "high" | "medium" | "low";
export type ReviewFindingDecision = "open" | "fixed" | "dismissed";

export interface DiffReviewFinding {
  id: string;
  filePath: string;
  startLine: number;
  endLine: number;
  severity: ReviewFindingSeverity;
  verifiersConfirmed?: number;
  verificationReason?: ReviewFinding["verificationReason"];
  citationVerified?: boolean | null | undefined;
  citation?: ReviewFinding["citation"];
  rechecks?: ReviewFinding["rechecks"];
  title: string;
  body: string;
  decision: ReviewFindingDecision;
  decisionNote?: string | null;
  decisionHistory?: ReviewFinding["decisionHistory"];
}

export interface AnchoredDiffFinding {
  finding: DiffReviewFinding;
  side: "additions" | "deletions";
  /** 0 renders a file-level annotation above the first hunk in @pierre/diffs. */
  lineNumber: number;
  outsideHunk: boolean;
}

export interface FileFindingSummary {
  open: number;
  total: number;
  highestSeverity: ReviewFindingSeverity;
}

const SEVERITY_RANK: Record<ReviewFindingSeverity, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
};

export function compareSeverity(
  a: ReviewFindingSeverity,
  b: ReviewFindingSeverity,
): number {
  return SEVERITY_RANK[b] - SEVERITY_RANK[a];
}

export function normalizeDiffPath(path: string): string {
  return path.replace(/^(?:[ab]\/|\.?\/)+/, "");
}

export function findingMatchesFile(
  finding: DiffReviewFinding,
  fileDiff: Pick<FileDiffMetadata, "name" | "prevName">,
): boolean {
  return (
    finding.filePath ===
    (finding.citation?.side === "base"
      ? (fileDiff.prevName ?? fileDiff.name)
      : fileDiff.name)
  );
}

export function findingForDiff<T extends DiffReviewFinding>(
  finding: T,
  review: { headRevision: string; baseRevision: string },
  diff?: {
    headSha?: string | null;
    baseSha?: string | null;
    hasUncommittedChanges?: boolean;
  },
): T {
  const citation = finding.citation;
  if (!finding.citationVerified) return finding;
  const matches =
    citation &&
    diff?.headSha === review.headRevision &&
    diff.baseSha === review.baseRevision &&
    !diff.hasUncommittedChanges &&
    citation.revision ===
      (citation.side === "base" ? diff.baseSha : diff.headSha);
  return matches ? finding : { ...finding, citationVerified: false };
}

export function anchorFindingToFileDiff(
  finding: DiffReviewFinding,
  fileDiff: Pick<
    FileDiffMetadata,
    "hunks" | "additionLines" | "deletionLines"
  > &
    Partial<Pick<FileDiffMetadata, "type">>,
): AnchoredDiffFinding {
  const base = finding.citation?.side === "base";
  const side = base ? "deletions" : "additions";
  const { startLine, endLine } = finding;
  for (const hunk of fileDiff.hunks) {
    if (!finding.citationVerified || !finding.citation) break;
    const hunkStart = base ? hunk.deletionStart : hunk.additionStart;
    const count = base ? hunk.deletionCount : hunk.additionCount;
    if (startLine < hunkStart || endLine >= hunkStart + count) continue;
    const offset =
      (base ? hunk.deletionLineIndex : hunk.additionLineIndex) +
      startLine -
      hunkStart;
    const lines = base ? fileDiff.deletionLines : fileDiff.additionLines;
    const range = lines.slice(offset, offset + endLine - startLine + 1);
    if (
      range.length === endLine - startLine + 1 &&
      range.map((line) => line.replace(/\r?\n$/, "")).join("\n") ===
        finding.citation.passage
    )
      return { finding, side, lineNumber: endLine, outsideHunk: false };
  }

  return {
    finding,
    side: fileDiff.type === "deleted" ? "deletions" : "additions",
    lineNumber: 0,
    outsideHunk: true,
  };
}

export function summarizeFindingsByFile(
  findings: DiffReviewFinding[],
): Map<string, FileFindingSummary> {
  const map = new Map<string, FileFindingSummary>();
  for (const finding of findings) {
    const key = normalizeDiffPath(finding.filePath);
    const existing = map.get(key);
    const isOpen = finding.decision === "open";
    if (!existing) {
      map.set(key, {
        open: isOpen ? 1 : 0,
        total: 1,
        highestSeverity: finding.severity,
      });
      continue;
    }
    existing.total += 1;
    if (isOpen) {
      existing.open += 1;
      if (
        existing.open === 1 ||
        SEVERITY_RANK[finding.severity] >
          SEVERITY_RANK[existing.highestSeverity]
      ) {
        existing.highestSeverity = finding.severity;
      }
    } else if (
      existing.open === 0 &&
      SEVERITY_RANK[finding.severity] > SEVERITY_RANK[existing.highestSeverity]
    ) {
      existing.highestSeverity = finding.severity;
    }
  }
  return map;
}

export function formatLineRange(startLine: number, endLine: number): string {
  return endLine > startLine ? `L${startLine}–${endLine}` : `L${startLine}`;
}

export function formatFindingFixPrompt(
  finding: Pick<
    DiffReviewFinding,
    "severity" | "title" | "filePath" | "startLine" | "endLine" | "body"
  >,
): string {
  return `Address the ${finding.severity} review finding "${finding.title}" in ${finding.filePath} (${formatLineRange(finding.startLine, finding.endLine)}):\n${finding.body}`;
}
