import { expect, test } from "vitest";
import {
  flagMismatches,
  implementationMismatches,
  reviewPullRequestBody,
} from "./implementation-mismatches.js";

test("review retains a mismatch beyond the PR excerpt without assuming intent", () => {
  const mismatches = implementationMismatches.parse([
    {
      kind: "story",
      source: "Checkout story, criterion 2",
      expected: "Retry automatically",
      actual: "Ask before retrying",
      evidence: "The provider cannot deduplicate payments",
    },
  ]);
  const body = "Change checkout\n".repeat(200);
  const excerpt = reviewPullRequestBody(
    body + flagMismatches("Tests passed", mismatches),
  );
  expect(excerpt).toContain("Change checkout");
  expect(excerpt).toContain("Story mismatch: Checkout story, criterion 2");
  expect(excerpt).not.toContain("override");
  expect(excerpt).toContain("Retry automatically");
  expect(excerpt).toContain("Ask before retrying");
  expect(excerpt).toContain("The provider cannot deduplicate payments");
  expect(excerpt).not.toContain("Tests passed");
});

test("ordinary reviews and PRs need no mismatch entries", () => {
  const body = "No exceptions.\n".repeat(200);
  expect(flagMismatches(body, implementationMismatches.parse(undefined))).toBe(
    body,
  );
  expect(reviewPullRequestBody(body)).toBe(body.slice(0, 2000));
});
