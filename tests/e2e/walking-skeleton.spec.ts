import { expect, test } from "@playwright/test";

test("administrator creates a workspace and replays its durable activity", async ({ page }, testInfo) => {
  const email = process.env.BOOTSTRAP_EMAIL ?? "admin@example.com";
  const password = process.env.BOOTSTRAP_PASSWORD ?? "acceptance-password";
  const suffix = `${testInfo.project.name}-${Date.now()}`;
  const name = `Acceptance ${testInfo.project.name}`;

  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: /Choose the context/ })).toBeVisible();

  const newWorkspace = page.getByRole("button", { name: "New workspace" });
  await newWorkspace.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "New workspace" })).toBeVisible();
  await expect(page.getByLabel("Name")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Slug")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(newWorkspace).toBeFocused();

  await page.keyboard.press("Enter");
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Slug").fill(`acceptance-${suffix}`);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page.getByRole("link", { name: new RegExp(name) })).toBeVisible();
  await page.getByRole("link", { name: new RegExp(name) }).click();

  await expect(page.getByRole("heading", { name: "Workspace recorded" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Workspace is ready" })).toBeVisible({ timeout: 15_000 });
  await page.reload();
  await expect(page.getByRole("heading", { name: "Workspace recorded" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Workspace is ready" })).toBeVisible();

  const hasHorizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  expect(hasHorizontalOverflow).toBe(false);

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});
