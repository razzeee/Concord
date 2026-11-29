import { expect, test } from "@playwright/test";

// Run against a disposable Product workspace with a review profile, an indexed
// src/refund.ts (refund on line 1), and context/product/requirements/refund.md.
test("a contributor reviews refund feasibility against the displayed source revisions", async ({ page }) => {
  const workspace = process.env.FEATURE_REVIEW_WORKSPACE;
  test.skip(!workspace, "Requires a configured feature-review workspace");
  test.setTimeout(300_000);
  await page.goto("/login");
  await page.getByLabel("Email").fill(process.env.FEATURE_REVIEW_EMAIL!);
  await page.getByLabel("Password").fill(process.env.FEATURE_REVIEW_PASSWORD!);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Account menu" })).toBeVisible();
  const id = "refund";
  const path = `context/product/features/${id}.md`;
  const requirement = "context/product/requirements/refund.md";
  const file = "src/refund.ts";
  await page.goto(`/workspaces/${workspace}/drafts/new`);
  for (const [label, value] of Object.entries({
    "Repository path": path, "Stable ID": id, Title: "Partial refunds", Owners: "Payments",
    Relationships: "implements: requirement-refund",
    "Markdown body": "Allow partial refunds using refund. How should an over-limit refund be handled if the original payment already has multiple refunds?",
  })) await page.getByLabel(label, { exact: true }).fill(value);
  const preview = page.waitForResponse(response => response.url().endsWith("/ai-review/preflight") && response.ok());
  await page.getByRole("button", { name: "Create draft" }).click();
  const pins = await (await preview).json();
  const sources = page.getByRole("region", { name: "Feature review sources" });
  await expect(sources).toContainText(pins.code.revision);
  await expect(sources).toContainText(pins.context.revision);
  const terminal = page.waitForResponse(async response => {
    if (!response.url().endsWith("/ai-review") || response.request().method() !== "GET" || !response.ok()) return false;
    return ["completed", "failed"].includes((await response.json()).session?.status);
  }, { timeout: 240_000 });
  await page.getByRole("button", { name: "Review with AI" }).click();
  const result = await (await terminal).json();
  expect(result.session.status, JSON.stringify(result.session)).toBe("completed");
  const report = result.report;
  expect(report).toMatchObject({
    sessionId: result.session.id, draftContentHash: pins.contentHash, baseRevision: pins.baseRevision,
    codeRevision: pins.code.revision, contextRevision: pins.context.revision,
    evidence: {
      codeFilesSupplied: pins.code.excerpts, contextArtifactsSupplied: pins.context.excerpts,
      designSnapshotIds: pins.designs.map((design: { snapshotId: string }) => design.snapshotId),
      coverageNotes: expect.arrayContaining(pins.designNotes),
      citedExcerpts: expect.arrayContaining([expect.objectContaining({ path: file, content: expect.stringContaining("function refund") })]),
      contextExcerpts: expect.arrayContaining([expect.objectContaining({ path: requirement, content: expect.stringContaining("amount collected") })]),
    },
  });
  expect(["ready", "needs_clarification", "high_risk"]).toContain(report.feasibility);
  expect(report.assessment.affectedSymbols).toContainEqual({ path: file, name: "refund", line: 1 });
  expect(report.assessment.gaps.length).toBeGreaterThan(0);
  expect(report.assessment.risks.length).toBeGreaterThan(0);
  const allowed = [path, requirement, file, ...pins.designs.map((design: { snapshotId: string }) => design.snapshotId)];
  for (const finding of [...report.assessment.gaps, ...report.assessment.risks, report.assessment.uncertainty]) {
    expect(finding.detail.trim()).not.toBe("");
    expect(finding.sources.length).toBeGreaterThan(0);
    for (const citation of finding.sources) expect(allowed).toContain(citation);
  }
  await page.reload();
  const assessment = page.getByRole("region", { name: "Feature assessment" });
  await expect(assessment).toContainText(report.assessment.uncertainty.detail);
  await expect(assessment).toContainText(report.assessment.risks[0].detail);
  await expect(assessment).toContainText(report.assessment.gaps[0].detail);
  await expect(assessment).toContainText("src/refund.ts:1");
  await expect(assessment.getByRole("heading", { name: "Evidence coverage" })).toBeVisible();
});
