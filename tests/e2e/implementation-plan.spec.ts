import { expect, test } from "@playwright/test";

test("start an editable plan from an approved requirement and a selected design", async ({ page }) => {
  const workspace = process.env.PLAN_WORKSPACE;
  test.skip(!workspace, "Requires a Delivery editor and indexed planning fixture");
  await page.goto("/login");
  await page.getByLabel("Email").fill(process.env.FEATURE_REVIEW_EMAIL!);
  await page.getByLabel("Password").fill(process.env.FEATURE_REVIEW_PASSWORD!);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Account menu" })).toBeVisible();
  const root = `/workspaces/${workspace}`;
  const revision = process.env.IMPACT_AFTER!;
  const endpoint = `/api${root}/implementation-plans`;
  const designPath = "context/design/screens/refund-confirmation.md";
  const proposed = "context/product/requirements/proposed-refund.md";
  await page.goto(`${root}/artifact?path=${proposed}`);
  await expect(page.getByRole("heading", { name: "Proposed refund rule" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Start implementation plan" })).toHaveCount(0);
  const denied = await page.request.post(endpoint, { headers: { origin: new URL(page.url()).origin },
    data: { requirementPath: proposed, designPath, baseRevision: revision } });
  expect(denied.status()).toBe(409);
  expect(await denied.json()).toMatchObject({ error: { code: "approved_requirement_required" } });
  const approved = "context/product/requirements/refunds.md";
  const outdated = await page.request.post(endpoint, { headers: { origin: new URL(page.url()).origin },
    data: { requirementPath: approved, designPath, baseRevision: process.env.IMPACT_BEFORE } });
  expect(outdated.status()).toBe(409);
  expect(await outdated.json()).toMatchObject({ error: { code: "stale_base" } });
  await page.goto(`${root}/artifact?path=${approved}`);
  await page.getByLabel("Design context", { exact: true }).selectOption(designPath);
  const creating = page.waitForResponse(r => r.url().endsWith(endpoint) && r.request().method() === "POST");
  await page.getByRole("button", { name: "Start implementation plan" }).click();
  const response = await creating;
  expect(response.status()).toBe(201);
  const draft = await response.json();
  expect(draft).toMatchObject({ status: "draft", baseRevision: revision, artifact: { type: "plan", status: "proposed",
    relationships: expect.arrayContaining([{ type: "implements", target: "refund-limit" }, { type: "depends-on", target: "refund-confirmation" }]) } });
  await expect(page).toHaveURL(new RegExp(`/drafts/${draft.id}$`));
  await page.reload();
  const body = page.locator('textarea[name="markdown"]');
  await expect(body).toBeEditable();
  for (const passage of [`${approved} @ ${revision}`, `${designPath} @ ${revision}`, "The limit is $50 across all refunds on one payment.", "Show the remaining balance before confirmation."])
    expect(await body.inputValue()).toContain(passage);
  const code = process.env.IMPACT_CODE!;
  const plan = page.getByRole("region", { name: "Saved implementation plan" });
  await expect(plan).toContainText(`context/product/decisions/cumulative-limit.md @ ${revision}`);
  await expect(plan).toContainText(`context/delivery/acceptance-evidence/refund-receipt.md @ ${revision}`);
  await expect(plan).toContainText("Unresolved application reference: src/refund.ts#imaginarySymbol");
  await expect(plan).toContainText("Test execution and acceptance outcomes are unverified.");
  for (const [label, file, line, expected] of [
    [`src/refund.ts:2 · remainingBalance @ ${code}`, "src/refund.ts", "2", "export function remainingBalance(paid: number, refunded: number) { return paid - refunded; }"],
    [`tests/refund.test.ts:1 @ ${code}`, "tests/refund.test.ts", "1", 'test("rejects cumulative over-refunds"'],
  ]) {
    await plan.getByRole("link", { name: label, exact: true }).click();
    const citation = new URL(page.url());
    expect(citation.searchParams.get("revision")).toBe(code);
    expect(citation.searchParams.get("path")).toBe(file);
    expect(citation.hash).toBe(`#L${line}`);
    await expect(page.locator(citation.hash)).toContainText(expected!);
    await page.goBack();
  }
  await page.getByRole("button", { name: "Save and preview" }).click();
  await expect(page.getByText("Snapshot valid", { exact: true })).toBeVisible();
});
