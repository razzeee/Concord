import { expect, test } from "@playwright/test";

for (const theme of ["light", "dark"] as const) test(`open a thread from global search, read streaming Markdown and switch its diff layout in ${theme} mode`, async ({ page }) => {
  await page.emulateMedia({ colorScheme: theme });
  const workspaceId = "7a2be443-babb-4f19-ad45-8d2d18713034";
  const thread = { id: "04fbd4a1-9fd9-46e1-a763-9199692081d7", title: "Review tax rounding", status: "active",
    branch: "rounding", baseBranch: "main", updatedAt: new Date().toISOString() };
  const patch = "diff --git a/round.cpp b/round.cpp\n--- a/round.cpp\n+++ b/round.cpp\n@@ -1 +1 @@\n-const int amount = 1;\n+const int amount = 2;\n"
    + "diff --git a/tax.el b/tax.el\n--- a/tax.el\n+++ b/tax.el\n@@ -1 +1 @@\n-(defvar tax 1)\n+(defvar tax 2)\n";
  await page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    const responses: Record<string, unknown> = {
      "/api/account/theme": { themePreference: "system" },
      "/api/session": { user: { name: "Designer", email: "designer@example.com", themePreference: "system" } },
      "/api/workspaces": [{ id: workspaceId, name: "Billing", role: "designer", actions: ["product.use"], capabilities: ["core", "product"] }],
      [`/api/workspaces/${workspaceId}/artifacts`]: { artifacts: [] },
      [`/api/workspaces/${workspaceId}/workbench/threads`]: [thread],
      [`/api/workspaces/${workspaceId}/workbench/threads/${thread.id}`]: {
        thread, view: { busy: true, items: [], activeTools: [], queuedInputs: 0, streamingText: "| Item | Count |\n| --- | --- |\n| Cart | 2 |\n\n```ts\nconst tax = 42;" },
        diff: { changedFiles: [{ status: "M", path: "round.cpp" }, { status: "M", path: "tax.el" }], diff: patch },
      },
    };
    if (path.endsWith("/stream")) return route.fulfill({ status: 204 });
    await route.fulfill({ json: responses[path] ?? { sessions: [] } });
  });
  await page.goto(`/workspaces/${workspaceId}/workbench`);
  await page.getByRole("button", { name: "Search or jump to commands" }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox").fill("Review tax rounding");
  await expect(page.getByRole("option", { name: thread.title })).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`thread=${thread.id}`));
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("cell", { name: "Cart" })).toBeVisible();
  await expect(page.locator('[data-slot="code-block-content"]')).toContainText("const tax");
  await expect(page.locator('[data-slot="code-block-copy-button"]')).toBeVisible();
  await page.getByRole("button", { name: "Diff (2)" }).click();
  await expect(page.locator("diffs-container")).toHaveCount(2);
  for (const [index, keyword] of ["const", "defvar"].entries()) {
    const tokens = page.locator("diffs-container").nth(index).locator("span[style]");
    await expect(tokens.filter({ hasText: new RegExp(`^${keyword}$`) }).first()).toBeVisible();
  }
  await page.getByRole("button", { name: /round\.cpp/ }).first().click();
  await expect(page.locator("diffs-container")).toHaveCount(1);
  const layout = page.getByRole("button", { name: "Side-by-side diff" });
  await layout.click();
  await expect(layout).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("diffs-container")).toContainText("const int amount");
  await layout.click();
  await expect(layout).toHaveAttribute("aria-pressed", "false");
});
