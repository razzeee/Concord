import type { FileDiffMetadata } from "@pierre/diffs/react";

export type ReviewFindingSeverity = "critical" | "high" | "medium" | "low";
export type ReviewFindingDecision = "open" | "fixed" | "dismissed";

export interface DiffReviewFinding {
  id: string;
  filePath: string;
  startLine: number;
  endLine: number;
  severity: ReviewFindingSeverity;
  verifiersConfirmed?: number;
  title: string;
  body: string;
  decision: ReviewFindingDecision;
  decisionNote?: string | null;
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
  const target = normalizeDiffPath(finding.filePath);
  if (normalizeDiffPath(fileDiff.name) === target) return true;
  if (fileDiff.prevName && normalizeDiffPath(fileDiff.prevName) === target)
    return true;
  return false;
}

/**
 * Anchors a review finding to a visible line inside a FileDiffMetadata hunk,
 * falling back to lineNumber 0 (file-level header annotation) when the finding
 * points outside the diff's rendered hunks so no finding is silently dropped.
 */
export function anchorFindingToFileDiff(
  finding: DiffReviewFinding,
  fileDiff: Pick<FileDiffMetadata, "hunks"> & {
    type?: FileDiffMetadata["type"];
  },
): AnchoredDiffFinding {
  const start = Math.max(1, finding.startLine);
  const end = Math.max(start, finding.endLine);

  // Prefer anchoring at the end of the finding's range on the additions side
  // (matching standard inline code review conventions).
  for (const hunk of fileDiff.hunks) {
    if (hunk.additionCount <= 0) continue;
    const hunkStart = hunk.additionStart;
    const hunkEnd = hunk.additionStart + hunk.additionCount - 1;
    if (end >= hunkStart && end <= hunkEnd) {
      return {
        finding,
        side: "additions",
        lineNumber: end,
        outsideHunk: false,
      };
    }
    if (start >= hunkStart && start <= hunkEnd) {
      return {
        finding,
        side: "additions",
        lineNumber: Math.min(end, hunkEnd),
        outsideHunk: false,
      };
    }
    if (start <= hunkStart && end >= hunkEnd) {
      return {
        finding,
        side: "additions",
        lineNumber: hunkEnd,
        outsideHunk: false,
      };
    }
  }

  // Fall back to deletions side (e.g., deleted files or removed code).
  for (const hunk of fileDiff.hunks) {
    if (hunk.deletionCount <= 0) continue;
    const hunkStart = hunk.deletionStart;
    const hunkEnd = hunk.deletionStart + hunk.deletionCount - 1;
    if (end >= hunkStart && end <= hunkEnd) {
      return {
        finding,
        side: "deletions",
        lineNumber: end,
        outsideHunk: false,
      };
    }
    if (start >= hunkStart && start <= hunkEnd) {
      return {
        finding,
        side: "deletions",
        lineNumber: Math.min(end, hunkEnd),
        outsideHunk: false,
      };
    }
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
