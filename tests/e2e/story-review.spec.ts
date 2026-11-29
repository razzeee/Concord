import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";

// Opt-in real-provider acceptance, with a Product contributor and an indexed
// partial-refunds feature. The workspace must have an enabled Pi review profile.
test.use({ trace: "off", video: "off" });
test("review a saved Product story against its selected parent feature", async ({ page }) => {
  const workspace = process.env.STORY_REVIEW_WORKSPACE;
  test.skip(!workspace, "Requires a disposable Product workspace with a configured real model");
  test.setTimeout(360_000);
  page.setDefaultTimeout(15_000);
  await page.goto("/login");
  await page.getByLabel("Email").fill(process.env.FEATURE_REVIEW_EMAIL!);
  await page.getByLabel("Password").fill(process.env.FEATURE_REVIEW_PASSWORD!);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Account menu" })).toBeVisible();
  await page.goto(`/workspaces/${workspace}`);
  await page.getByRole("link", { name: "New story", exact: true }).click();
  await page.locator("#start-story").click();
  await page.getByLabel("Title", { exact: true }).fill("Refund the remaining balance");
  const description = page.getByLabel("Description", { exact: true });
  const savedDescription = "As a shopper, I can request a partial refund against my original payment.";
  await description.fill(savedDescription);
  await page.getByLabel("Acceptance criteria", { exact: true }).fill("Reject refunds above the remaining balance.");
  await page.getByLabel("Owner", { exact: true }).fill("Payments");
  await page.getByLabel("Feature, optional").selectOption("partial-refunds");
  const save = page.waitForResponse(r => r.request().method() === "PATCH" && r.url().includes("/drafts/"));
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  const draft = await (await save).json();
  expect(draft.artifact.relationships).toContainEqual({ type: "part-of", target: "partial-refunds" });
  const review = page.getByRole("button", { name: "Review with AI" });
  await description.fill("Unsaved alternative: issue a gift card.");
  await expect(review).toBeDisabled();
  await page.reload();
  await expect(description).toHaveValue(savedDescription);
  const url = `/api/workspaces/${workspace}/drafts/${draft.id}/ai-review`;
  const queued = page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith(url));
  await review.click();
  const response = await queued;
  expect(response.status()).toBe(202);
  const { sessionId } = await response.json();
  await expect.poll(async () => (await (await page.request.get(url)).json()).session?.status,
    { timeout: 300_000, intervals: [1000, 2000] }).toMatch(/^(completed|failed)$/);
  await page.reload();
  const { session, report } = await (await page.request.get(url)).json();
  expect(session.status, JSON.stringify(session.error)).toBe("completed");
  const hash = createHash("sha256").update(draft.markdown).digest("hex");
  expect(report).toMatchObject({ sessionId, baseRevision: draft.baseRevision, draftContentHash: hash,
    contextRevision: process.env.STORY_REVIEW_CONTEXT, codeRevision: process.env.STORY_REVIEW_CODE,
    model: process.env.STORY_REVIEW_MODEL, evidence: { adapter: "pi-durable-1.6.1" } });
  await page.getByText("Review inputs", { exact: true }).click();
  const parent = page.getByRole("group", { name: "Reviewed parent feature" });
  await expect(parent).toContainText("partial-refunds");
  await expect(parent).toContainText(`context/product/features/partial-refunds.md @ ${report.contextRevision}`);
  await expect(parent).toContainText("app:src/refund.ts#remainingBalance");
});
