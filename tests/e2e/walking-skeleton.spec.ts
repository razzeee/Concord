import { expect, test } from "@playwright/test";
import { openAppearance, signOut } from "./account-menu";
import { expectContrast } from "./contrast";
import {
  expectWorkspaceNameFocus,
  workspaceNavigation,
} from "./workspace-navigation";

test("account theme persists, follows the system, and resets on sign-out", async ({
  page,
}) => {
  const email = process.env.BOOTSTRAP_EMAIL ?? "admin@example.com";
  const password = process.env.BOOTSTRAP_PASSWORD ?? "acceptance-password";
  await page.emulateMedia({ colorScheme: "light" });
  await page.addInitScript(() => {
    const observer = new MutationObserver(() => {
      if (document.querySelector("main h1")) {
        document.documentElement.dataset.themeAtContent =
          document.documentElement.classList.contains("dark")
            ? "dark"
            : "light";
        observer.disconnect();
      }
    });
    observer.observe(document, { childList: true, subtree: true });
  });

  await page.goto("/login");
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await expect(page.locator("body")).toHaveCSS(
    "background-color",
    "rgb(248, 249, 251)",
  );
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();

  await expect(
    page.getByRole("button", { name: "Account menu" }),
  ).toBeVisible();
  await expect(
    await page.request.patch("/api/account/theme", {
      headers: { origin: new URL(page.url()).origin },
      data: {
        themeConfig: {
          lightThemeId: "default",
          darkThemeId: "default",
          customThemes: [],
        },
      },
    }),
  ).toBeOK();
  await page.reload();
  await openAppearance(page);
  const dark = page.getByRole("button", { name: "Use dark theme" });
  await dark.click();
  await expect(dark).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page.locator("body")).toHaveCSS(
    "background-color",
    "rgb(14, 17, 22)",
  );
  await expect(page.locator("#theme-color")).toHaveAttribute(
    "content",
    "#0b1917",
  );
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute(
    "data-theme-at-bootstrap",
    "dark",
  );
  await expect(page.locator("html")).toHaveAttribute(
    "data-theme-at-content",
    "dark",
  );

  await page.evaluate(() => {
    document.cookie = "concord_theme=light; Path=/; SameSite=Lax";
  });
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute(
    "data-theme-at-bootstrap",
    "dark",
  );
  await expect(page.locator("html")).toHaveAttribute(
    "data-theme-at-content",
    "dark",
  );
  await expect(page.locator("html")).toHaveClass(/dark/);

  const system = page.getByRole("button", { name: "Use system theme" });
  await system.click();
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).not.toHaveClass(/dark/);

  const light = page.getByRole("button", { name: "Use light theme" });
  await light.click();
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await expect(page.locator("#theme-color")).toHaveAttribute(
    "content",
    "#eef5f1",
  );

  await dark.click();
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveClass(/dark/);
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
    ),
  ).toBe(false);

  await signOut(page);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await expect(
    page.getByRole("button", { name: "Use dark theme" }),
  ).toHaveCount(0);
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveClass(/dark/);

  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await openAppearance(page);
  const reset = page.getByRole("button", { name: "Use system theme" });
  await reset.click();
  await expect(reset).toHaveAttribute("aria-pressed", "true");
  await signOut(page);
});

test("administrator creates a workspace and replays its durable activity", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const email = process.env.BOOTSTRAP_EMAIL ?? "admin@example.com";
  const memberEmail = process.env.MEMBER_EMAIL ?? "member@example.com";
  const password = process.env.BOOTSTRAP_PASSWORD ?? "acceptance-password";
  const suffix = `${testInfo.project.name}-${Date.now()}`;
  const name = `Acceptance ${suffix}`;

  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(
    page.getByRole("heading", { name: "Workspaces", exact: true }),
  ).toBeVisible();
  await openAppearance(page);
  const darkTheme = page.getByRole("button", { name: "Use dark theme" });
  await darkTheme.click();
  await expect(darkTheme).toHaveAttribute("aria-pressed", "true");

  await page.goBack();
  const newWorkspace = page.getByRole("button", {
    name: "New workspace",
    expanded: false,
  });
  await newWorkspace.focus();
  await page.keyboard.press("Enter");
  await expectWorkspaceNameFocus(page);
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Slug")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(newWorkspace).toBeFocused();

  await page.keyboard.press("Enter");
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Slug").fill(`acceptance-${suffix}`);
  await expect(page.getByRole("checkbox", { name: "Product" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Delivery" })).toBeChecked();
  await expect(
    page.getByRole("checkbox", { name: "Design" }),
  ).not.toBeChecked();
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page).toHaveURL(new RegExp(`/acceptance-${suffix}$`));

  await expect(
    page.getByText("created this workspace", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("finished repository setup", { exact: true }),
  ).toBeVisible({ timeout: 30_000 });
  await page.reload();
  await expect(
    page.getByText("created this workspace", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("finished repository setup", { exact: true }),
  ).toBeVisible();
  const adminNavigation = await workspaceNavigation(page);
  await expect(
    adminNavigation.getByRole("link", { name: "Stories", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Members" })).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Design", exact: true }),
  ).toHaveCount(0);

  await (
    await workspaceNavigation(page)
  )
    .getByRole("link", { name: "Sources" })
    .click();
  await expect(
    page.getByText(
      "Automatically provisioned repositories are platform-owned",
      { exact: false },
    ),
  ).toBeVisible();
  const contextSource = page
    .getByRole("article")
    .filter({ hasText: "Context repository" });
  const applicationSource = page
    .getByRole("article")
    .filter({ hasText: "Primary application" });
  await expect(
    contextSource.getByText("Current", { exact: true }),
  ).toBeVisible();
  await expect(
    applicationSource.getByText("Current", { exact: true }),
  ).toBeVisible();
  const pinnedRevision = contextSource
    .locator("dt")
    .filter({ hasText: "Pinned revision" })
    .locator("..")
    .locator("dd");
  const managedRevision = await pinnedRevision.textContent();
  await contextSource
    .getByLabel("Repository URL")
    .fill("/tmp/werkli-context-fixture");
  await contextSource.getByLabel("Reference").fill("main");
  await contextSource
    .getByRole("button", { name: "Update connection" })
    .click();
  await expect(pinnedRevision).not.toHaveText(managedRevision!, {
    timeout: 20_000,
  });
  await expect(contextSource.getByText("Current", { exact: true })).toBeVisible(
    { timeout: 15_000 },
  );

  const applicationRevision = applicationSource
    .locator("dt")
    .filter({ hasText: "Pinned revision" })
    .locator("..")
    .locator("dd");
  const managedApplicationRevision = await applicationRevision.textContent();
  await applicationSource
    .getByLabel("Repository URL")
    .fill("/tmp/werkli-application-fixture");
  await applicationSource.getByLabel("Reference").fill("main");
  await applicationSource
    .getByRole("button", { name: "Update connection" })
    .click();
  await expect(applicationRevision).not.toHaveText(
    managedApplicationRevision!,
    { timeout: 20_000 },
  );
  await expect(
    applicationSource.getByText("Current", { exact: true }),
  ).toBeVisible({ timeout: 15_000 });
  const fixtureApplicationRevision = await applicationRevision.textContent();
  expect(fixtureApplicationRevision).toBeTruthy();

  await (
    await workspaceNavigation(page)
  )
    .getByRole("link", { name: "Code", exact: true })
    .click();
  await expect(async () => {
    await page.reload();
    await expect(page.getByText("2 indexed", { exact: true })).toBeVisible({
      timeout: 1_000,
    });
    await expect(
      page.getByText(fixtureApplicationRevision!.slice(0, 7), { exact: true }),
    ).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
  await page
    .getByRole("searchbox", { name: "Search code" })
    .fill("formatReceipt");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL(/q=formatReceipt/);
  await page.reload();
  await expect(
    page.getByRole("searchbox", { name: "Search code" }),
  ).toHaveValue("formatReceipt");
  const fileLink = page.getByRole("link", { name: /src\/receipt\.ts/ });
  await fileLink.click();
  const fileUrl = new URL(page.url());
  expect(fileUrl.pathname).toBe(
    `/acceptance-${suffix}/code/blob/src/receipt.ts`,
  );
  expect(fileUrl.searchParams.get("rev")).toBe(fixtureApplicationRevision);
  await expect(
    page.getByRole("heading", { name: "src/receipt.ts" }),
  ).toBeVisible();
  await expect(
    page.getByText(fixtureApplicationRevision!.slice(0, 7), { exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Source code")).toContainText(
    "return `Receipt ${receiptId}`;",
  );
  for (const theme of ["light", "dark"]) {
    await openAppearance(page);
    const choice = page.getByRole("button", { name: `Use ${theme} theme` });
    await choice.click();
    await expect(choice).toHaveAttribute("aria-pressed", "true");
    await page.goBack();
    await expectContrast(page.getByLabel("Source code"));
    await page.screenshot({
      path: testInfo.outputPath(`source-${theme}.png`),
      fullPage: true,
    });
  }
  await expect(
    page.getByRole("heading", { name: "src/receipt.ts" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
    ),
  ).toBe(false);

  await page
    .getByRole("navigation", { name: "Repository path" })
    .getByRole("link", { name: "Files" })
    .click();
  await expect(
    page.getByRole("searchbox", { name: "Search code" }),
  ).toBeVisible();

  await page.route(
    /\/api\/workspaces\/[^/]+\/artifacts(?:\?.*)?$/,
    async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as Record<string, unknown>;
      await route.fulfill({
        response,
        json: {
          ...body,
          indexStatus: "stale",
          sourceStatus: "stale",
          sourceRevision: "f".repeat(40),
        },
      });
    },
  );
  await (
    await workspaceNavigation(page)
  )
    .getByRole("link", { name: "Documents", exact: true })
    .click();
  await expect(async () => {
    await page.reload();
    await expect(
      page.getByRole("link", { name: /Reliable payments/ }),
    ).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
  await expect(page.getByText("Context index is catching up")).toBeVisible();
  await expect(
    page.getByRole("link", { name: /broken\.md/ }).getByText(/\d+ errors?/),
  ).toBeVisible();
  const documentSearch = page.getByRole("searchbox", {
    name: "Search documents",
  });
  await documentSearch.fill("payments");
  await page.getByLabel("Status").selectOption("active");
  await documentSearch.press("Enter");
  await expect(page).toHaveURL(/q=payments/);
  await page.reload();
  await expect(documentSearch).toHaveValue("payments");
  await expect(page.getByLabel("Status")).toHaveValue("active");
  await page.getByRole("link", { name: /Reliable payments/ }).click();
  await expect(page).toHaveURL(
    /\/artifacts\/context\/product\/features\/payments\.md/,
  );
  await expect(
    page.getByRole("heading", { name: "Reliable payments" }).first(),
  ).toBeVisible();
  const outgoing = page.locator(
    'section[aria-labelledby="outgoing-relationships-heading"]',
  );
  await expect(outgoing.getByText("implements", { exact: true })).toBeVisible();
  await expect(
    outgoing.getByRole("link", { name: "requirement-checkout" }),
  ).toBeVisible();
  await expect(
    outgoing.getByText("missing-evidence", { exact: true }),
  ).toBeVisible();
  await expect(outgoing.getByText("Unresolved", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("alert").filter({ hasText: "Not authoritative" }),
  ).toBeVisible();
  await expect(
    page.getByRole("alert").filter({ hasText: "Not authoritative" }),
  ).toContainText("../requirements/deleted.md");
  for (const theme of ["light", "dark"]) {
    await openAppearance(page);
    const choice = page.getByRole("button", { name: `Use ${theme} theme` });
    await choice.click();
    await expect(choice).toHaveAttribute("aria-pressed", "true");
    await page.goBack();
    await expectContrast(page.locator(".markdown-body p").first());
    await expectContrast(
      page.getByRole("link", { name: "the checkout requirement" }).first(),
    );
    await expectContrast(outgoing.getByText("Unresolved", { exact: true }));
    await page.screenshot({
      path: testInfo.outputPath(`artifact-${theme}.png`),
      fullPage: true,
    });
  }
  await expect(
    outgoing.getByText(/^revision [0-9a-f]{40,64}$/).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Related context" }),
  ).toBeVisible();
  await page.getByLabel("Depth").selectOption("2");
  await expect(
    page.getByRole("list", { name: "Relationships at distance 1" }),
  ).toContainText("implements");
  await expect(
    page.getByRole("list", { name: "Relationships at distance 1" }),
  ).toContainText("depends-on");
  await page.getByRole("link", { name: "the checkout requirement" }).click();
  await expect(
    page
      .getByRole("heading", { name: "Checkout requirement", exact: true })
      .first(),
  ).toBeVisible();
  const incoming = page.locator(
    'section[aria-labelledby="incoming-traceability-heading"]',
  );
  await expect(incoming.getByText("implements", { exact: true })).toBeVisible();
  await expect(
    incoming.getByText("wikilink backlink", { exact: true }),
  ).toBeVisible();
  await expect(
    incoming.getByRole("link", { name: "the checkout requirement" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "All documents" }).click();
  await expect(
    page.getByRole("heading", { name: "Documents", exact: true }),
  ).toBeVisible();
  await expect(page.locator("body")).toHaveCSS(
    "background-color",
    "rgb(14, 17, 22)",
  );
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
    ),
  ).toBe(false);

  await (
    await workspaceNavigation(page)
  )
    .getByRole("link", { name: "Members" })
    .click();
  await page.getByLabel("Account", { exact: true }).click();
  await page.getByLabel("Search accounts").fill(memberEmail);
  await page
    .getByRole("option", { name: "Administrator", exact: true })
    .click();
  await page.getByRole("button", { name: "Add member" }).click();
  const memberRow = page
    .getByRole("article")
    .filter({ has: page.getByTitle("Remove Administrator") });
  await expect(memberRow).toBeVisible();
  const productOwner = memberRow.getByRole("checkbox", {
    name: "Product owner",
  });
  await productOwner.click();
  await expect(productOwner).toBeChecked();

  await openAppearance(page);
  const systemTheme = page.getByRole("button", { name: "Use system theme" });
  await systemTheme.click();
  await expect(systemTheme).toHaveAttribute("aria-pressed", "true");
  await signOut(page);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await page.getByLabel("Email").fill(memberEmail);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("link", { name: new RegExp(name) }).click();
  const memberNavigation = await workspaceNavigation(page);
  await expect(
    memberNavigation.getByRole("link", { name: "Stories", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Members" })).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Design", exact: true }),
  ).toHaveCount(0);
  await expect(
    memberNavigation.getByRole("link", { name: "Delivery", exact: true }),
  ).toBeVisible();

  await signOut(page);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("link", { name: new RegExp(name) }).click();
  await (
    await workspaceNavigation(page)
  )
    .getByRole("link", { name: "Members" })
    .click();
  await memberRow.getByRole("button", { name: "Remove" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Remove member" })
    .click();
  await expect(memberRow).toHaveCount(0);

  const hasHorizontalOverflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth >
      document.documentElement.clientWidth,
  );
  expect(hasHorizontalOverflow).toBe(false);

  await signOut(page);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});

test("owner publishes a context draft through Forgejo review", async ({
  page,
  request,
}, testInfo) => {
  test.setTimeout(180_000);
  const forgejoUrl = process.env.FORGEJO_TEST_URL;
  const forgejoInternalUrl = process.env.FORGEJO_INTERNAL_URL;
  const token = process.env.FORGEJO_TEST_TOKEN;
  const reviewerToken = process.env.FORGEJO_REVIEWER_TOKEN;
  const privateRepository = process.env.FORGEJO_CONTEXT_REPOSITORY_FULL_NAME;
  const repository = process.env.FORGEJO_REVIEW_REPOSITORY_PREFIX
    ? `${process.env.FORGEJO_REVIEW_REPOSITORY_PREFIX}-${testInfo.project.name}`
    : privateRepository;
  if (!forgejoUrl || !forgejoInternalUrl || !token || !privateRepository)
    test.skip(true, "Forgejo acceptance fixture is not configured");

  const email = process.env.BOOTSTRAP_EMAIL ?? "admin@example.com";
  const password = process.env.BOOTSTRAP_PASSWORD ?? "acceptance-password";
  const suffix = `${testInfo.project.name}-${Date.now()}`;
  const name = `Forgejo ${suffix}`;

  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page
    .getByRole("button", { name: "New workspace", expanded: false })
    .click();
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Slug").fill(`forgejo-${suffix}`);
  const created = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/workspaces") &&
      response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Create workspace" }).click();
  const { id: workspaceId } = await (await created).json();
  await expect(page).toHaveURL(new RegExp(`/forgejo-${suffix}$`));
  await expect(
    page.getByText("finished repository setup", { exact: true }),
  ).toBeVisible({ timeout: 30_000 });
  await (
    await workspaceNavigation(page)
  )
    .getByRole("link", { name: "Settings", exact: true })
    .click();
  await expect(
    page.getByText("Direct publication", { exact: true }),
  ).toBeVisible();
  await expect(
    page
      .getByLabel("How drafts are published")
      .locator('option[value="forge_review"]'),
  ).toBeDisabled();
  await (
    await workspaceNavigation(page)
  )
    .getByRole("link", { name: "Sources", exact: true })
    .click();
  const contextSource = page
    .getByRole("article")
    .filter({ hasText: "Context repository" });
  const applicationSource = page
    .getByRole("article")
    .filter({ hasText: "Primary application" });
  await expect(contextSource.getByText("Current", { exact: true })).toBeVisible(
    { timeout: 20_000 },
  );
  await expect(
    applicationSource.getByText("Current", { exact: true }),
  ).toBeVisible({ timeout: 20_000 });
  const managedContextRevision = await contextSource
    .getByText(/^[0-9a-f]{40,64}$/)
    .textContent();
  const managedApplicationRevision = await applicationSource
    .getByText(/^[0-9a-f]{40,64}$/)
    .textContent();

  await page.getByRole("button", { name: "Connect external git host" }).click();
  await page.getByLabel("Git host base URL").fill(forgejoInternalUrl!);
  await page.getByLabel("Access token", { exact: true }).fill(token!);
  await page.getByRole("button", { name: "Test connection" }).click();
  await expect(page.getByText(/Connection succeeded for/)).toBeVisible();
  await page.getByRole("button", { name: "Save connection" }).click();
  await expect(page.getByText("Configured", { exact: true })).toBeVisible();
  await expect(page.getByLabel("New access token")).toHaveValue("");
  await expect(applicationSource.getByText(/^[0-9a-f]{40,64}$/)).toHaveText(
    managedApplicationRevision!,
  );

  const personalToken = process.env.FORGEJO_PERSONAL_TOKEN;
  expect(personalToken).toBeTruthy();
  const linked = await page.request.put(
    `/api/workspaces/${workspaceId}/git-forge/personal`,
    {
      headers: { origin: new URL(page.url()).origin },
      data: {
        provider: "forgejo",
        baseUrl: forgejoInternalUrl,
        token: personalToken,
      },
    },
  );
  expect(linked.ok()).toBe(true);
  await page
    .getByRole("button", { name: "Load accessible repositories" })
    .click();
  await expect(page.getByText(/accessible repositories loaded/)).toBeVisible();
  await contextSource.getByLabel("Forgejo repository").click();
  await expect(
    page.getByRole("option").filter({ hasText: privateRepository! }),
  ).toBeVisible();
  const escapedRepository = repository!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  await page
    .getByRole("option", { name: new RegExp(`${escapedRepository}.*main`) })
    .click();
  await contextSource
    .getByRole("button", { name: "Connect Forgejo repository" })
    .click();
  await expect(contextSource.getByText(/^[0-9a-f]{40,64}$/)).not.toHaveText(
    managedContextRevision!,
    { timeout: 20_000 },
  );
  await expect(contextSource.getByText("Current", { exact: true })).toBeVisible(
    { timeout: 20_000 },
  );
  await expect(
    applicationSource.getByText("Current", { exact: true }),
  ).toBeVisible();
  await expect(applicationSource.getByText(/^[0-9a-f]{40,64}$/)).toHaveText(
    managedApplicationRevision!,
  );
  const revision = contextSource.getByText(/^[0-9a-f]{40,64}$/);
  const firstRevision = await revision.textContent();
  expect(firstRevision).toBeTruthy();

  await (
    await workspaceNavigation(page)
  )
    .getByRole("link", { name: "Settings", exact: true })
    .click();
  await page
    .getByLabel("How drafts are published")
    .selectOption("forge_review");
  await page.getByRole("button", { name: "Save policy" }).click();
  await expect(
    page.getByText("Pull request review required", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(/authoritative only after Forgejo reports the merge/),
  ).toBeVisible();

  await (
    await workspaceNavigation(page)
  )
    .getByRole("link", { name: "Documents", exact: true })
    .click();
  await page
    .getByRole("link", { name: "New document", exact: true })
    .first()
    .click();
  const artifactId = `review-${suffix}`;
  const artifactPath = `context/product/requirements/${artifactId}.md`;
  const title = `Reviewed context ${suffix}`;
  await page.getByLabel("Other document type").selectOption("requirement");
  await page.getByRole("button", { name: /Git metadata/ }).click();
  await page.getByLabel("Repository path").fill(artifactPath);
  await page.getByLabel("Stable ID").fill(artifactId);
  await page.getByLabel("Title").fill(title);
  await page.getByLabel("Status").selectOption("proposed");
  await page.getByLabel("Owners").fill("acceptance@example.com");
  await page.getByLabel("Owners").press("Enter");
  await page.getByLabel("Capabilities").fill("product");
  await page.getByLabel("Content (Markdown)").fill("Initial review draft.\n");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await expect(page).toHaveURL(/\/drafts\/\d+$/);

  const confirmation = page.getByRole("dialog", { name: "Check changes" });
  for (const theme of ["dark", "light"]) {
    await openAppearance(page);
    const choice = page.getByRole("button", { name: `Use ${theme} theme` });
    await choice.click();
    await expect(choice).toHaveAttribute("aria-pressed", "true");
    await page.goBack();
    await page.getByLabel("Markdown body").fill("Reviewed through Forgejo.\n");
    await page.getByRole("button", { name: "Request review" }).click();
    await confirmation.getByText("Exact Git diff").click();
    await expect(confirmation.locator("pre")).toContainText(
      "Reviewed through Forgejo.",
    );
    await expectContrast(confirmation.locator("pre"));
    await page.screenshot({
      path: testInfo.outputPath(`diff-${theme}.png`),
      fullPage: true,
    });
    await confirmation
      .getByRole("button", { name: "Continue editing" })
      .click();
    await expect(confirmation).toHaveCount(0);
  }
  await page.getByRole("button", { name: "Request review" }).click();
  await confirmation.getByRole("button", { name: "Request review" }).click();

  await expect(page.getByText("Review open", { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  const pullRequestLink = page.getByRole("link", {
    name: /Open pull request #\d+ in Forgejo/i,
  });
  await expect(pullRequestLink).toBeVisible();
  const pullRequestNumber = Number(
    (await pullRequestLink.getAttribute("href"))?.match(/\/pulls\/(\d+)$/)?.[1],
  );
  expect(pullRequestNumber).toBeGreaterThan(0);
  await page.getByText("Review version details", { exact: true }).click();
  const branchRow = page.locator("dd").filter({ hasText: /^werkli\/drafts\// });
  await expect(branchRow).toBeVisible();
  const branch = await branchRow.textContent();
  expect(branch).toBeTruthy();
  await expect(
    page.getByText(firstRevision!, { exact: true }).last(),
  ).toBeVisible();

  const authorization = { authorization: `token ${token}` };
  const pullRequests = await request.get(
    `${forgejoUrl}/api/v1/repos/${repository}/pulls?state=all&limit=50`,
    { headers: authorization },
  );
  expect(pullRequests.ok()).toBe(true);
  const matchingPullRequests = (
    (await pullRequests.json()) as Array<{
      number: number;
      head: { ref: string };
    }>
  ).filter((pullRequest) => pullRequest.head.ref === branch);
  expect(matchingPullRequests).toHaveLength(1);
  expect(matchingPullRequests[0]?.number).toBe(pullRequestNumber);

  const approval = await request.post(
    `${forgejoUrl}/api/v1/repos/${repository}/pulls/${pullRequestNumber}/reviews`,
    {
      headers: { authorization: `token ${reviewerToken ?? token}` },
      data: { event: "APPROVED", body: "Acceptance review approved" },
    },
  );
  if (reviewerToken) expect(approval.ok()).toBe(true);
  if (approval.ok())
    await expect(
      page.getByText("Approved, waiting for merge", { exact: true }),
    ).toBeVisible({ timeout: 20_000 });
  else expect([403, 422]).toContain(approval.status());

  const merge = await request.post(
    `${forgejoUrl}/api/v1/repos/${repository}/pulls/${pullRequestNumber}/merge`,
    {
      headers: authorization,
      data: { Do: "merge", delete_branch_after_merge: false },
    },
  );
  expect(merge.ok()).toBe(true);
  let mergedRevision = "";
  await expect
    .poll(
      async () => {
        const pullRequest = await request.get(
          `${forgejoUrl}/api/v1/repos/${repository}/pulls/${pullRequestNumber}`,
          { headers: authorization },
        );
        if (!pullRequest.ok()) return "";
        const body = (await pullRequest.json()) as {
          merged: boolean;
          merge_commit_sha: string | null;
        };
        mergedRevision = body.merge_commit_sha ?? "";
        return body.merged && Boolean(mergedRevision);
      },
      { timeout: 30_000 },
    )
    .toBe(true);

  await expect(
    page.getByText("Changes published", { exact: true }),
  ).toBeVisible({ timeout: 30_000 });
  await page
    .getByText("Publication receipt and exact Markdown", { exact: true })
    .click();
  await expect(
    page.getByText("Authoritative revision", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(mergedRevision, { exact: true })).toBeVisible();
  await expect(
    page.getByText("Reviewed through Forgejo.", { exact: false }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
    ),
  ).toBe(false);
  await expect(page.getByText(token!)).toHaveCount(0);
  if (reviewerToken) await expect(page.getByText(reviewerToken)).toHaveCount(0);
});
