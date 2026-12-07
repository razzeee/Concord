import { describe, expect, it } from "vitest";
import { parsePatchFiles } from "@pierre/diffs";
import {
  anchorFindingToFileDiff,
  findingMatchesFile,
  findingForDiff,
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
    ).toBe(false);
  });

  const file = parsePatchFiles(
    "diff --git a/rule.md b/rule.md\n--- a/rule.md\n+++ b/rule.md\n@@ -42 +42 @@\n-Ask for confirmation\n+Approve refunds\n",
  )[0]!.files[0]!;
  const review = { baseRevision: "a".repeat(40), headRevision: "b".repeat(40) };
  const diff = { baseSha: review.baseRevision, headSha: review.headRevision };
  it.each([
    ["base", "deletions", "Ask for confirmation", review.baseRevision],
    ["head", "additions", "Approve refunds", review.headRevision],
  ] as const)(
    "anchors the exact %s passage only on the matching diff",
    (side, expectedSide, passage, revision) => {
      const finding = makeFinding({
        endLine: 42,
        citationVerified: true,
        citation: { side, revision, passage },
      });
      expect(
        anchorFindingToFileDiff(findingForDiff(finding, review, diff), file),
      ).toMatchObject({
        side: expectedSide,
        lineNumber: 42,
        outsideHunk: false,
      });
      for (const mismatch of [
        { ...diff, baseSha: null },
        { ...diff, headSha: "c".repeat(40) },
        { ...diff, hasUncommittedChanges: true },
      ]) {
        expect(
          anchorFindingToFileDiff(
            findingForDiff(finding, review, mismatch),
            file,
          ).lineNumber,
        ).toBe(0);
      }
      for (const unknown of [
        makeFinding(),
        { ...finding, endLine: 43 },
        { ...finding, citation: null },
        { ...finding, citation: { side, revision, passage: "Different text" } },
      ]) {
        expect(anchorFindingToFileDiff(unknown, file).lineNumber).toBe(0);
      }
    },
  );

  it("keeps an earlier finding visible on the remaining side of a deleted file", () => {
    expect(
      anchorFindingToFileDiff(makeFinding(), { ...file, type: "deleted" }),
    ).toMatchObject({
      side: "deletions",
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
