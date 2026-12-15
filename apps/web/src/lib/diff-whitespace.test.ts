import { parsePatchFiles } from "@pierre/diffs";
import { expect, test } from "vitest";
import { ignoreDiffWhitespace } from "./diff-whitespace";

test("ignores whitespace-only edits while retaining line numbers for later changes", () => {
  const patch = `diff --git a/example.ts b/example.ts
--- a/example.ts
+++ b/example.ts
@@ -3,2 +3,3 @@
-const amount = 5;
-  return amount;
+const amount=5;
+  const tax = 1;
+  return amount + tax;
@@ -10 +11 @@
-const total = 0;
+const total = 1;
`;
  const original = parsePatchFiles(patch, { disableLineMatching: true })[0]!
    .files[0]!;
  const filtered = ignoreDiffWhitespace(original);
  expect(filtered.hunks[0]).toMatchObject({
    deletionStart: 3,
    additionStart: 3,
    deletionLines: 1,
    additionLines: 2,
    hunkContent: [
      { type: "context", lines: 1, deletionLineIndex: 0, additionLineIndex: 0 },
      {
        type: "change",
        deletions: 1,
        additions: 2,
        deletionLineIndex: 1,
        additionLineIndex: 1,
      },
    ],
  });
  expect(filtered.hunks[1]).toMatchObject({
    deletionStart: 10,
    additionStart: 11,
    unifiedLineStart: original.hunks[1]!.unifiedLineStart - 1,
  });
  expect(original.hunks[0]!.deletionLines).toBe(2);
});
