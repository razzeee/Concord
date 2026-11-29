import { expect, test } from "@playwright/test";

// Disposable workspace with two indexed versions of the refund-limit requirement
// and a feature explicitly linking its implementation and test in the application.
// Include tests/fixtures/requirement-impact in the after commit and enable Delivery.
test.use({ trace: "off", video: "off" });
test("compare recorded refund limits and follow their pinned feature, symbol and test evidence", async ({ page }) => {
  const workspace = process.env.REQUIREMENT_IMPACT_WORKSPACE;
  test.skip(!workspace, "Requires the indexed requirement-impact fixture");
  const before = process.env.IMPACT_BEFORE!;
  const after = process.env.IMPACT_AFTER!;
  const code = process.env.IMPACT_CODE!;
  await page.goto("/login");
  await page.getByLabel("Email").fill(process.env.FEATURE_REVIEW_EMAIL!);
  await page.getByLabel("Password").fill(process.env.FEATURE_REVIEW_PASSWORD!);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Account menu" })).toBeVisible();
  await page.goto(`/workspaces/${workspace}/artifact?path=context/product/requirements/refunds.md`);
  await page.getByLabel("Before revision").selectOption(before);
  await page.getByLabel("After revision").selectOption(after);
  const result = page.waitForResponse(response => response.url().endsWith("/impact"));
  await page.getByRole("button", { name: "Compare requirement revisions" }).click();
  const response = await result;
  expect(response.status()).toBe(200);
  const report = await response.json();
  expect(report.before).toMatchObject({ revision: before, text: expect.stringContaining("per refund") });
  expect(report.after).toMatchObject({ revision: after, text: expect.stringContaining("across all refunds") });
  expect(report.codeRevision).toBe(code);
  expect(report.features).toHaveLength(1);
  expect(report.features[0]).toMatchObject({ revision: after, relationship: "implements", path: "context/product/features/partial-refunds.md" });
  expect(report.features[0].references).toEqual([
    expect.objectContaining({ revision: code, path: "src/refund.ts", symbol: "remainingBalance", line: 2, testFile: false }),
    expect.objectContaining({ revision: code, path: "tests/refund.test.ts", line: 1, testFile: true }),
  ]);
  const panel = page.getByRole("region", { name: "Requirement impact report" });
  const decision = "context/product/decisions/cumulative-limit.md";
  const plan = "context/delivery/plans/refund-rollout.md";
  const evidence = "context/delivery/acceptance-evidence/refund-receipt.md";
  expect(report.relatedArtifacts.map((item: { path: string }) => item.path)).toEqual([decision, plan, evidence]);
  for (const [index, path] of [decision, plan, evidence].entries()) {
    const artifact = report.relatedArtifacts[index];
    expect(artifact.revision).toBe(after);
    expect([artifact.edge.source, artifact.edge.target].sort()).toEqual([path, [report.features[0].path, decision, plan][index]].sort());
    await expect(panel.getByText(`${path} @ ${after}`, { exact: true })).toHaveCount(1);
  }
  await expect(panel.getByText(`${report.features[0].path} @ ${after}`, { exact: true })).toHaveCount(1);
  await expect(panel).toContainText(before);
  await expect(panel).toContainText(after);
  await expect(panel).toContainText("across all refunds");
  await panel.getByText(`Code: src/refund.ts:2 · remainingBalance @ ${code}`, { exact: true }).click();
  await expect(panel).toContainText("export function remainingBalance");
  await panel.getByText(`Test: tests/refund.test.ts:1 @ ${code}`, { exact: true }).click();
  await expect(panel).toContainText("rejects cumulative over-refunds");
  await expect(panel).toContainText("Unresolved application reference: src/refund.ts#imaginarySymbol");
  await page.getByLabel("After revision").selectOption(before);
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Compare requirement revisions" })).toBeDisabled();
});
