import { expect, test, type Page } from "@playwright/test";

async function login(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Account menu" })).toBeVisible();
}

test("start an editable plan from an approved requirement and a selected design", async ({ page }) => {
  const workspace = process.env.PLAN_WORKSPACE;
  test.skip(!workspace, "Requires a Delivery editor and indexed planning fixture");
  await login(page, process.env.FEATURE_REVIEW_EMAIL!, process.env.FEATURE_REVIEW_PASSWORD!);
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

test("publish the previewed implementation plan only after protected review and merge", async ({ page, request }) => {
  const workspace = process.env.PLAN_PUBLICATION_WORKSPACE;
  const remote = process.env.IMPACT_PUBLICATION_REPO_API;
  test.skip(!workspace || !remote, "Requires a disposable protected repository with separate author and reviewer accounts");
  test.setTimeout(180_000);
  const author = { authorization: `token ${process.env.IMPACT_AUTHOR_TOKEN}` };
  const reviewer = { authorization: `token ${process.env.IMPACT_REVIEWER_TOKEN}` };
  const head = async () => (await (await request.get(`${remote}/branches/main`, { headers: author })).json()).commit.id;
  const base = await head();
  await login(page, process.env.IMPACT_PUBLISHER_EMAIL!, process.env.IMPACT_PUBLISHER_PASSWORD!);
  await page.goto(`/workspaces/${workspace}/artifact?path=context/product/requirements/refunds.md&revision=${base}`);
  await page.getByLabel("Design context", { exact: true }).selectOption("context/design/screens/refund-confirmation.md");
  const creating = page.waitForResponse(r => r.url().endsWith("/implementation-plans") && r.request().method() === "POST");
  await page.getByRole("button", { name: "Start implementation plan" }).click();
  const draft = await (await creating).json();
  expect(draft).toMatchObject({ status: "draft", baseRevision: base });
  const contents = (ref: string) => request.get(`${remote}/contents/${draft.path}?ref=${ref}`, { headers: author });
  const unchanged = async () => {
    expect(await head()).toBe(base);
    expect((await contents("main")).status()).toBe(404);
  };
  await unchanged();
  const body = page.getByLabel("Markdown body");
  await body.fill(`${await body.inputValue()}\n\nRun the refund suite before rollout.`);
  const checked = page.waitForResponse(r => r.url().endsWith(`/${draft.id}/preview`) && r.request().method() === "POST");
  await page.getByRole("button", { name: "Save and preview" }).click();
  const preview = await (await checked).json();
  expect(preview.errors).toEqual([]);
  expect(preview.diff).toContain("+Run the refund suite before rollout.");
  expect(preview.markdown).toContain(`src/refund.ts:2 · remainingBalance @ ${process.env.IMPACT_CODE}`);
  await expect(page.getByText("Exact Git diff", { exact: true })).toBeVisible();
  await unchanged();
  await page.getByRole("button", { name: "Send for Forgejo review" }).click();
  const link = page.getByRole("link", { name: /Open pull request #/ });
  await expect(link).toBeVisible({ timeout: 60_000 });
  const pr = `${remote}/pulls/${(await link.getAttribute("href"))!.split("/").at(-1)}`;
  const proposed = (await (await request.get(pr, { headers: author })).json()).head.sha;
  const matchesPreview = async (ref: string) => {
    const file = await contents(ref);
    expect(file.ok()).toBe(true);
    expect(Buffer.from((await file.json()).content, "base64").equals(Buffer.from(preview.markdown))).toBe(true);
  };
  await matchesPreview(proposed);
  const merge = { Do: "merge", head_commit_id: proposed };
  expect((await request.post(`${pr}/merge`, { headers: author, data: merge })).status()).toBe(405);
  await unchanged();
  const approved = await request.post(`${pr}/reviews`, { headers: reviewer, data: { event: "APPROVED", commit_id: proposed, body: "Checked plan sources and rollout steps." } });
  expect(approved.ok()).toBe(true);
  await expect(page.getByText("Approved, waiting for merge", { exact: true })).toBeVisible({ timeout: 60_000 });
  await unchanged();
  expect((await request.post(`${pr}/merge`, { headers: author, data: merge })).ok()).toBe(true);
  await expect(page.getByText("Changes published", { exact: true })).toBeVisible({ timeout: 60_000 });
  const merged = await head();
  expect(merged).not.toBe(base);
  await matchesPreview("main");
  console.info("Protected plan publication", { draft: draft.id, base, proposed, merged });
});
