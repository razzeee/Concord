import { expect, test } from "@playwright/test";

test("administrator creates a workspace and replays its durable activity", async ({ page }, testInfo) => {
  const email = process.env.BOOTSTRAP_EMAIL ?? "admin@example.com";
  const memberEmail = process.env.MEMBER_EMAIL ?? "member@example.com";
  const password = process.env.BOOTSTRAP_PASSWORD ?? "acceptance-password";
  const suffix = `${testInfo.project.name}-${Date.now()}`;
  const name = `Acceptance ${suffix}`;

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
  await page.getByRole("checkbox", { name: "Product" }).click();
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page.getByRole("link", { name: new RegExp(name) })).toBeVisible();
  await page.getByRole("link", { name: new RegExp(name) }).click();

  await expect(page.getByRole("heading", { name: "Workspace recorded" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Workspace is ready" })).toBeVisible({ timeout: 15_000 });
  await page.reload();
  await expect(page.getByRole("heading", { name: "Workspace recorded" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Workspace is ready" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Product" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Members" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Design" })).toHaveCount(0);

  await page.getByRole("link", { name: "Sources" }).click();
  const contextSource = page.locator(".repository-card").filter({ hasText: "Context repository" });
  await contextSource.getByLabel("Repository URL").fill("/tmp/concord-context-fixture");
  await contextSource.getByLabel("Reference").fill("main");
  await contextSource.getByRole("button", { name: "Register source" }).click();
  await expect(contextSource.getByText("Current", { exact: true })).toBeVisible({ timeout: 15_000 });

  await page.getByRole("link", { name: "Artifacts" }).click();
  await expect(page.getByRole("heading", { name: "Reliable payments" })).toBeVisible();
  await expect(page.getByText(/validation errors/)).toBeVisible();
  await page.getByRole("heading", { name: "Reliable payments" }).click();
  await expect(page.getByText("feature-payments")).toBeVisible();
  await expect(page.getByRole("link", { name: "requirement-checkout" })).toBeVisible();
  await page.getByRole("link", { name: "the checkout requirement" }).click();
  await expect(page.getByRole("heading", { name: "Checkout requirement", exact: true }).first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false);

  await page.getByRole("link", { name: "Members" }).click();
  await page.getByLabel("Email").fill(memberEmail);
  await page.getByRole("button", { name: "Add member" }).click();
  const memberRow = page.locator(".member-list article").filter({ hasText: memberEmail });
  await expect(memberRow).toBeVisible();
  await page.getByLabel(`Role for ${memberEmail}`).selectOption("product_contributor");
  await expect(page.getByLabel(`Role for ${memberEmail}`)).toHaveValue("product_contributor");

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await page.getByLabel("Email").fill(memberEmail);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("link", { name: new RegExp(name) }).click();
  await expect(page.getByRole("link", { name: "Product" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Members" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Design" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Delivery" })).toHaveCount(0);

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("link", { name: new RegExp(name) }).click();
  await page.getByRole("link", { name: "Members" }).click();
  await page.locator(".member-list article").filter({ hasText: memberEmail }).getByRole("button", { name: "Remove" }).click();
  await expect(page.locator(".member-list article").filter({ hasText: memberEmail })).toHaveCount(0);

  const hasHorizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  expect(hasHorizontalOverflow).toBe(false);

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});

test("owner connects Forgejo and receives a pushed revision", async ({ page, request }, testInfo) => {
  const forgejoUrl = process.env.FORGEJO_TEST_URL;
  const forgejoInternalUrl = process.env.FORGEJO_INTERNAL_URL;
  const token = process.env.FORGEJO_TEST_TOKEN;
  const repository = process.env.FORGEJO_CONTEXT_REPOSITORY_FULL_NAME;
  if (!forgejoUrl || !forgejoInternalUrl || !token || !repository) test.skip(true, "Forgejo acceptance fixture is not configured");

  const email = process.env.BOOTSTRAP_EMAIL ?? "admin@example.com";
  const password = process.env.BOOTSTRAP_PASSWORD ?? "acceptance-password";
  const suffix = `${testInfo.project.name}-${Date.now()}`;
  const name = `Forgejo ${suffix}`;

  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("button", { name: "New workspace" }).click();
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Slug").fill(`forgejo-${suffix}`);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await page.getByRole("link", { name: new RegExp(name) }).click();
  await page.getByRole("link", { name: "Sources" }).click();

  await page.getByLabel("Forgejo base URL").fill(forgejoInternalUrl!);
  await page.getByLabel("Access token", { exact: true }).fill(token!);
  await page.getByRole("button", { name: "Test connection" }).click();
  await expect(page.getByText(/Connection succeeded for/)).toBeVisible();
  await page.getByRole("button", { name: "Save connection" }).click();
  await expect(page.getByText("Configured", { exact: true })).toBeVisible();
  await expect(page.getByLabel("New access token")).toHaveValue("");

  await page.getByRole("button", { name: "Load accessible repositories" }).click();
  await expect(page.getByText(/accessible repositories loaded/)).toBeVisible();
  const contextSource = page.locator(".repository-card").filter({ hasText: "Context repository" });
  await contextSource.getByLabel("Forgejo repository").selectOption({ label: `${repository} · main` });
  await contextSource.getByRole("button", { name: "Connect Forgejo repository" }).click();
  await expect(contextSource.getByText("Current", { exact: true })).toBeVisible({ timeout: 20_000 });
  const revision = contextSource.getByText(/^[0-9a-f]{40,64}$/);
  const firstRevision = await revision.textContent();
  expect(firstRevision).toBeTruthy();

  const artifactPath = `context/product/requirements/webhook-${suffix}.md`;
  const pushed = await request.post(`${forgejoUrl}/api/v1/repos/${repository}/contents/${artifactPath}`, {
    headers: { authorization: `token ${token}` },
    data: {
      branch: "main",
      message: `Exercise Concord webhook ${suffix}`,
      content: Buffer.from(`---\nid: webhook-${suffix}\ntype: requirement\ntitle: Webhook ${suffix}\nstatus: active\nowners:\n  - acceptance@example.com\ncapabilities:\n  - product\nrelationships: []\n---\n\nWebhook acceptance.\n`).toString("base64"),
    },
  });
  expect(pushed.ok(), await pushed.text()).toBe(true);
  await expect.poll(async () => revision.textContent(), { timeout: 20_000 }).not.toBe(firstRevision);
  await expect(contextSource.getByText("Current", { exact: true })).toBeVisible();
  await expect(page.getByText(token!)).toHaveCount(0);
});
