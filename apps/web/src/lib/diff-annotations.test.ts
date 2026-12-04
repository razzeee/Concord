import { describe, expect, it } from "vitest";
import {
  anchorFindingToFileDiff,
  findingMatchesFile,
  formatFindingFixPrompt,
  normalizeDiffPath,
  summarizeFindingsByFile,
  type DiffReviewFinding,
} from "./diff-annotations";

function makeFinding(
  overrides: Partial<DiffReviewFinding> = {},
): DiffReviewFinding {
  return {
    id: "f-1",
    filePath: "src/refunds/processor.ts",
    startLine: 42,
    endLine: 44,
    severity: "high",
    title: "Missing idempotency key",
    body: "Pass an idempotency key to avoid duplicate refunds.",
    decision: "open",
    ...overrides,
  };
}

describe("diff-annotations", () => {
  it("normalizes git diff prefixes and matches file paths", () => {
    expect(normalizeDiffPath("b/src/refunds/processor.ts")).toBe(
      "src/refunds/processor.ts",
    );
    expect(normalizeDiffPath("./src/refunds/processor.ts")).toBe(
      "src/refunds/processor.ts",
    );
    expect(
      findingMatchesFile(makeFinding(), { name: "src/refunds/processor.ts" }),
    ).toBe(true);
    expect(
      findingMatchesFile(makeFinding({ filePath: "a/old.ts" }), {
        name: "new.ts",
        prevName: "old.ts",
      }),
    ).toBe(true);
  });

  it("anchors findings inside addition hunks to endLine", () => {
    const anchored = anchorFindingToFileDiff(
      makeFinding({ startLine: 42, endLine: 44 }),
      {
        hunks: [
          {
            collapsedBefore: 0,
            additionStart: 40,
            additionCount: 10,
            additionLines: 4,
            additionLineIndex: 0,
            deletionStart: 40,
            deletionCount: 6,
            deletionLines: 0,
            deletionLineIndex: 0,
            hunkContent: [],
            hunkContext: undefined,
            hunkSpecs: undefined,
            splitLineStart: 0,
            splitLineCount: 10,
            unifiedLineStart: 0,
            unifiedLineCount: 10,
            noEOFCRAdditions: false,
            noEOFCRDeletions: false,
          },
        ],
      },
    );
    expect(anchored).toMatchObject({
      side: "additions",
      lineNumber: 44,
      outsideHunk: false,
    });
  });

  it("falls back to lineNumber 0 when finding is outside diff hunks", () => {
    const anchored = anchorFindingToFileDiff(
      makeFinding({ startLine: 200, endLine: 205 }),
      {
        hunks: [
          {
            collapsedBefore: 0,
            additionStart: 10,
            additionCount: 5,
            additionLines: 2,
            additionLineIndex: 0,
            deletionStart: 10,
            deletionCount: 3,
            deletionLines: 0,
            deletionLineIndex: 0,
            hunkContent: [],
            hunkContext: undefined,
            hunkSpecs: undefined,
            splitLineStart: 0,
            splitLineCount: 5,
            unifiedLineStart: 0,
            unifiedLineCount: 5,
            noEOFCRAdditions: false,
            noEOFCRDeletions: false,
          },
        ],
      },
    );
    expect(anchored).toMatchObject({
      side: "additions",
      lineNumber: 0,
      outsideHunk: true,
    });
  });

  it("summarizes open counts and highest severity per file", () => {
    const map = summarizeFindingsByFile([
      makeFinding({ id: "1", severity: "low", decision: "open" }),
      makeFinding({ id: "2", severity: "critical", decision: "open" }),
      makeFinding({ id: "3", severity: "high", decision: "fixed" }),
    ]);
    expect(map.get("src/refunds/processor.ts")).toEqual({
      open: 2,
      total: 3,
      highestSeverity: "critical",
    });
  });

  it("formats a finding fix prompt with file path and line range", () => {
    expect(formatFindingFixPrompt(makeFinding())).toBe(
      'Address the high review finding "Missing idempotency key" in src/refunds/processor.ts (L42–44):\nPass an idempotency key to avoid duplicate refunds.',
    );
    expect(
      formatFindingFixPrompt(makeFinding({ startLine: 10, endLine: 10 })),
    ).toContain("(L10):");
  });
});
