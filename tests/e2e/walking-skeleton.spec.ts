import { expect, test } from "@playwright/test";
import { openAccountSettings, signOut } from "./account-menu";
import { selectComboboxOption } from "./combobox";
import { expectContrast } from "./contrast";
import { workspaceNavigation } from "./workspace-navigation";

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

  await openAccountSettings(page);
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
    "#141415",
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

  await openAccountSettings(page);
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
    "#f7f7f6",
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

  await page.keyboard.press("Escape");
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
  await openAccountSettings(page);
  const reset = page.getByRole("button", { name: "Use system theme" });
  await reset.click();
  await expect(reset).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await signOut(page);
});

test("administrator creates a workspace and replays its durable activity", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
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
  await openAccountSettings(page);
  const darkTheme = page.getByRole("button", { name: "Use dark theme" });
  await darkTheme.click();
  await expect(darkTheme).toHaveAttribute("aria-pressed", "true");

  await page.keyboard.press("Escape");
  const newWorkspace = page.getByRole("button", { name: "New workspace" });
  await newWorkspace.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("dialog", { name: "New workspace" }),
  ).toBeVisible();
  await expect(page.getByLabel("Name")).toBeFocused();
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
  await workspaceNavigation(page);
  await expect(
    page.getByRole("link", { name: "Stories", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Members" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Design" })).toHaveCount(0);

  await (
    await workspaceNavigation(page)
  )
    .getByRole("link", { name: "Sources" })
    .click();
  await expect(
    page.getByText(
      "Automatically provisioned repositories are platform-owned.",
      { exact: false },
    ),
  ).toBeVisible();
  const contextSource = page
    .locator(".repository-card")
    .filter({ hasText: "Context repository" });
  const applicationSource = page
    .locator(".repository-card")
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
    .fill("/tmp/concord-context-fixture");
  await contextSource.getByLabel("Reference").fill("main");
  await contextSource
    .getByRole("button", { name: "Update connection" })
    .click();
  await expect(pinnedRevision).not.toHaveText(managedRevision!);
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
    .fill("/tmp/concord-application-fixture");
  await applicationSource.getByLabel("Reference").fill("main");
  await applicationSource
    .getByRole("button", { name: "Update connection" })
    .click();
  await expect(applicationRevision).not.toHaveText(managedApplicationRevision!);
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
    await expect(page.getByText("Index current", { exact: true })).toBeVisible({
      timeout: 1_000,
    });
  }).toPass({ timeout: 20_000 });
  await expect(
    page.getByText("/tmp/concord-application-fixture", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("2 total files", { exact: true })).toBeVisible();
  await expect(page.getByText("2 indexed", { exact: true })).toBeVisible();
  await expect(page.getByText("0 excluded", { exact: true })).toBeVisible();
  await expect(page.getByText(/binary 0/)).toBeVisible();
  await page
    .getByRole("searchbox", { name: "Search code" })
    .fill("formatReceipt");
  await page.getByLabel("Scope").selectOption("symbols");
  await page.getByLabel("Symbol kinds").selectOption("function");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL(/q=formatReceipt/);
  await page.reload();
  await expect(
    page.getByRole("searchbox", { name: "Search code" }),
  ).toHaveValue("formatReceipt");
  await expect(page.getByLabel("Scope")).toHaveValue("symbols");
  await expect(page.getByLabel("Symbol kinds")).toHaveValues(["function"]);
  await expect(
    page.getByRole("heading", { name: "formatReceipt" }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("link", { name: /formatReceipt/ })
      .getByText("function", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("src/receipt.ts", { exact: true })).toBeVisible();
  await expect(
    page.getByText("line 3, column 1", { exact: true }),
  ).toBeVisible();
  const symbolLink = page.getByRole("link", { name: /formatReceipt/ });
  const symbolHref = await symbolLink.getAttribute("href");
  expect(symbolHref).toContain(`connectionId=`);
  expect(symbolHref).toContain(`revision=${fixtureApplicationRevision}`);
  expect(symbolHref).toContain("path=src%2Freceipt.ts");
  await symbolLink.click();
  await expect(
    page.getByRole("heading", { name: "src/receipt.ts" }),
  ).toBeVisible();
  await expect(
    page.getByText("Primary application", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByText(fixtureApplicationRevision!, { exact: true }).first(),
  ).toBeVisible();
  await expect(page.getByLabel("Source code")).toContainText(
    "return `Receipt ${receiptId}`;",
  );
  for (const theme of ["light", "dark"]) {
    await openAccountSettings(page);
    const choice = page.getByRole("button", { name: `Use ${theme} theme` });
    await choice.click();
    await expect(choice).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await expectContrast(page.getByLabel("Source code"));
    await page.screenshot({
      path: testInfo.outputPath(`source-${theme}.png`),
      fullPage: true,
    });
  }
  await expect(
    page.getByRole("heading", { name: "formatReceipt" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
    ),
  ).toBe(false);

  await page.getByRole("link", { name: "All code" }).click();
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
      page.getByRole("heading", { name: "Reliable payments" }),
    ).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
  await expect(
    page.getByText(
      "The source has moved. Showing the last completed index as a fallback while indexing catches up.",
    ),
  ).toBeVisible();
  await expect(
    page
      .getByRole("link", { name: /screen broken\.md context/ })
      .getByText(/validation errors/),
  ).toBeVisible();
  await page.getByRole("searchbox", { name: "Search" }).fill("payments");
  await page.getByLabel("Type").selectOption(["feature", "requirement"]);
  await page.getByLabel("Status").selectOption("active");
  await page.getByLabel("Owner").fill("product@example.com");
  await page.getByLabel("Capability").selectOption("product");
  await page.getByRole("searchbox", { name: "Search" }).press("Enter");
  await expect(page).toHaveURL(/q=payments/);
  expect(new URL(page.url()).searchParams.get("type")).toBe(
    '["feature","requirement"]',
  );
  await page.reload();
  await expect(page.getByRole("searchbox", { name: "Search" })).toHaveValue(
    "payments",
  );
  await expect(page.getByLabel("Type")).toHaveValues([
    "feature",
    "requirement",
  ]);
  await expect(page.getByText("1 result", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("list", { name: "Active filters" }),
  ).toContainText("product@example.com");
  await page.getByRole("heading", { name: "Reliable payments" }).click();
  await expect(page.getByText("feature-payments")).toBeVisible();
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
    page.getByText("Unresolved: ../requirements/deleted.md", { exact: true }),
  ).toBeVisible();
  for (const theme of ["light", "dark"]) {
    await openAccountSettings(page);
    const choice = page.getByRole("button", { name: `Use ${theme} theme` });
    await choice.click();
    await expect(choice).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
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
    page.getByRole("link", { name: "Deleted requirement" }),
  ).toHaveCount(0);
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
  await page.getByLabel("Email").fill(memberEmail);
  await page.getByRole("button", { name: "Add member" }).click();
  const memberRow = page
    .locator(".member-list article")
    .filter({ hasText: memberEmail });
  await expect(memberRow).toBeVisible();
  await page
    .getByLabel(`Role for ${memberEmail}`)
    .selectOption("product_owner");
  await expect(page.getByLabel(`Role for ${memberEmail}`)).toHaveValue(
    "product_owner",
  );

  await openAccountSettings(page);
  const systemTheme = page.getByRole("button", { name: "Use system theme" });
  await systemTheme.click();
  await expect(systemTheme).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await signOut(page);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await page.getByLabel("Email").fill(memberEmail);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("link", { name: new RegExp(name) }).click();
  await workspaceNavigation(page);
  await expect(
    page.getByRole("link", { name: "Stories", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Members" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Design" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Delivery" })).toHaveCount(0);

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
  await page
    .locator(".member-list article")
    .filter({ hasText: memberEmail })
    .getByRole("button", { name: "Remove" })
    .click();
  await expect(
    page.locator(".member-list article").filter({ hasText: memberEmail }),
  ).toHaveCount(0);

  const hasHorizontalOverflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth >
      document.documentElement.clientWidth,
  );
  expect(hasHorizontalOverflow).toBe(false);

  await signOut(page);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});

test("engineer starts and replays evidence-backed analysis after reviewer denial", async ({
  page,
  baseURL,
}, testInfo) => {
  test.setTimeout(90_000);
  const email = process.env.BOOTSTRAP_EMAIL ?? "admin@example.com";
  const password = process.env.BOOTSTRAP_PASSWORD ?? "acceptance-password";
  const suffix = `${testInfo.project.name}-${Date.now()}`;
  const name = `Sessions ${suffix}`;

  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("button", { name: "New workspace" }).click();
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Slug").fill(`sessions-${suffix}`);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page).toHaveURL(new RegExp(`/sessions-${suffix}$`));
  await expect(
    page.getByText("finished repository setup", { exact: true }),
  ).toBeVisible({ timeout: 30_000 });

  await (
    await workspaceNavigation(page)
  )
    .getByRole("link", { name: "Sources" })
    .click();
  const contextSource = page
    .locator(".repository-card")
    .filter({ hasText: "Context repository" });
  const contextRevision = contextSource
    .locator("dt")
    .filter({ hasText: "Pinned revision" })
    .locator("..")
    .locator("dd");
  const managedContextRevision = await contextRevision.textContent();
  await contextSource
    .getByLabel("Repository URL")
    .fill("/tmp/concord-context-fixture");
  await contextSource.getByLabel("Reference").fill("main");
  await contextSource
    .getByRole("button", { name: "Update connection" })
    .click();
  await expect(contextRevision).not.toHaveText(managedContextRevision!);
  await (
    await workspaceNavigation(page)
  )
    .getByRole("link", { name: "Documents", exact: true })
    .click();
  await expect(async () => {
    await page.reload();
    await expect(
      page.getByRole("heading", { name: "Reliable payments" }),
    ).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 20_000 });

  await (
    await workspaceNavigation(page)
  )
    .getByRole("link", { name: "Code", exact: true })
    .click();
  await expect(async () => {
    await page.reload();
    await expect(page.getByText("Index current", { exact: true })).toBeVisible({
      timeout: 1_000,
    });
  }).toPass({ timeout: 20_000 });

  const currentWorkspaceId = new URL(page.url()).pathname.split("/")[2]!;
  await page.goto(`/workspaces/${currentWorkspaceId}/sessions`);
  await expect(
    page.getByRole("heading", { name: "Analysis sessions" }),
  ).toBeVisible();
  await page.getByLabel("Task reference").fill("task-13");
  await page.getByLabel("Instruction").fill("Review the pinned sources");
  await expect(page.getByRole("checkbox", { name: "Core" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Product" })).toBeChecked();
  await page.getByRole("button", { name: "Start analysis" }).click();

  await expect(page).toHaveURL(/\/sessions\/[0-9a-f-]+$/);
  await expect(
    page.getByRole("status", { name: "Analysis status" }),
  ).toContainText("Waiting for approval", { timeout: 20_000 });
  await expect(
    page.getByRole("button", { name: "Approve command" }),
  ).toHaveCount(0);
  const detailUrl = page.url();
  const workspaceId = new URL(detailUrl).pathname.split("/")[2]!;
  const reviewer =
    process.env.COMMAND_REVIEWER_EMAIL ??
    process.env.MEMBER_EMAIL ??
    "member@example.com";
  expect(
    (
      await page.request.post(`/api/workspaces/${workspaceId}/members`, {
        headers: { origin: baseURL! },
        data: { email: reviewer, role: "engineer" },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post("/api/auth/login", {
        headers: { origin: baseURL! },
        data: { email: reviewer, password },
      })
    ).ok(),
  ).toBe(true);
  await page.reload();
  // Denial exercises durable continuation without substituting a mock sandbox
  // for the separately required rootless isolation acceptance.
  await page.getByRole("button", { name: "Deny command" }).click();
  await expect(
    page.getByRole("status", { name: "Analysis status" }),
  ).toContainText("Completed", { timeout: 20_000 });
  expect(
    (
      await page.request.post("/api/auth/login", {
        headers: { origin: baseURL! },
        data: { email, password },
      })
    ).ok(),
  ).toBe(true);
  await page.reload();
  await expect(
    page.getByText("Command outcome: review_denied.", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Analysis of task-13" }),
  ).toBeVisible();
  await expect(
    page.getByText("Analyzing task: Review the pinned sources"),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: /context\/product\// }).first(),
  ).toBeVisible();
  await expect(
    page.getByText("Coverage complete", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Uncertainty low", { exact: true }),
  ).toBeVisible();

  await page.reload();
  await expect(page).toHaveURL(detailUrl);
  await expect(
    page.getByRole("status", { name: "Analysis status" }),
  ).toContainText("Completed");
  await expect(
    page.getByText("Analyzing task: Review the pinned sources"),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Analysis of task-13" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
    ),
  ).toBe(false);

  await page.getByRole("link", { name: "All sessions" }).click();
  await expect(page.getByRole("link", { name: /task-13/ })).toBeVisible();
});

test("owner publishes a context draft through Forgejo review", async ({
  page,
  request,
}, testInfo) => {
  test.setTimeout(90_000);
  const forgejoUrl = process.env.FORGEJO_TEST_URL;
  const forgejoInternalUrl = process.env.FORGEJO_INTERNAL_URL;
  const token = process.env.FORGEJO_TEST_TOKEN;
  const reviewerToken = process.env.FORGEJO_REVIEWER_TOKEN;
  const repository = process.env.FORGEJO_CONTEXT_REPOSITORY_FULL_NAME;
  if (!forgejoUrl || !forgejoInternalUrl || !token || !repository)
    test.skip(true, "Forgejo acceptance fixture is not configured");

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
  await expect(page).toHaveURL(new RegExp(`/forgejo-${suffix}$`));
  await (
    await workspaceNavigation(page)
  )
    .getByRole("link", { name: "Sources" })
    .click();
  await expect(
    page.getByText("Direct publication", { exact: true }),
  ).toBeVisible();
  await expect(
    page
      .getByLabel("How drafts are published")
      .locator('option[value="forge_review"]'),
  ).toBeDisabled();
  const contextSource = page
    .locator(".repository-card")
    .filter({ hasText: "Context repository" });
  const applicationSource = page
    .locator(".repository-card")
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

  await page.getByLabel("Forgejo base URL").fill(forgejoInternalUrl!);
  await page.getByLabel("Access token", { exact: true }).fill(token!);
  await page.getByRole("button", { name: "Test connection" }).click();
  await expect(page.getByText(/Connection succeeded for/)).toBeVisible();
  await page.getByRole("button", { name: "Save connection" }).click();
  await expect(page.getByText("Configured", { exact: true })).toBeVisible();
  await expect(page.getByLabel("New access token")).toHaveValue("");
  await expect(applicationSource.getByText(/^[0-9a-f]{40,64}$/)).toHaveText(
    managedApplicationRevision!,
  );

  await page
    .getByRole("button", { name: "Load accessible repositories" })
    .click();
  await expect(page.getByText(/accessible repositories loaded/)).toBeVisible();
  const escapedRepository = repository!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  await selectComboboxOption(contextSource.getByLabel("Forgejo repository"), {
    label: new RegExp(`${escapedRepository}.*main`),
  });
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
    page.getByText("Forgejo review required", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(/authoritative only after Forgejo reports the merge/),
  ).toBeVisible();

  await (
    await workspaceNavigation(page)
  )
    .getByRole("link", { name: "Documents", exact: true })
    .click();
  await page.getByRole("link", { name: "New draft" }).click();
  const artifactId = `review-${suffix}`;
  const artifactPath = `context/product/requirements/${artifactId}.md`;
  const title = `Reviewed context ${suffix}`;
  await page.getByLabel("Repository path").fill(artifactPath);
  await page.getByLabel("Stable ID").fill(artifactId);
  await page.getByLabel("Title").fill(title);
  await page.getByLabel("Type").selectOption("requirement");
  await page.getByLabel("Status").selectOption("proposed");
  await page.getByLabel("Owners").fill("acceptance@example.com");
  await page.getByLabel("Capabilities").fill("product");
  await page.getByLabel("Markdown body").fill("Initial review draft.\n");
  await page.getByRole("button", { name: "Create draft" }).click();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await expect(
    page.getByText("Forgejo review will be required", { exact: true }),
  ).toBeVisible();

  await page.getByLabel("Markdown body").fill("Reviewed through Forgejo.\n");
  await page.getByRole("button", { name: "Save and preview" }).click();
  await expect(page.getByText("Snapshot valid", { exact: true })).toBeVisible();
  await expect(
    page.getByText("Reviewed through Forgejo.", { exact: false }).last(),
  ).toBeVisible();
  for (const theme of ["dark", "light"]) {
    await openAccountSettings(page);
    const choice = page.getByRole("button", { name: `Use ${theme} theme` });
    await choice.click();
    await expect(choice).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await expectContrast(page.locator("pre").first());
    await expectContrast(page.locator("pre").last());
    await expectContrast(page.getByText("Snapshot valid", { exact: true }));
    await page.screenshot({
      path: testInfo.outputPath(`diff-${theme}.png`),
      fullPage: true,
    });
  }
  await page.getByRole("button", { name: "Send for Forgejo review" }).click();

  await expect(page.getByText("Review open", { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  const pullRequestHeading = page.getByText(/Pull request #\d+/, {
    exact: true,
  });
  await expect(pullRequestHeading).toBeVisible();
  const pullRequestNumber = Number(
    (await pullRequestHeading.textContent())?.match(/\d+/)?.[0],
  );
  expect(pullRequestNumber).toBeGreaterThan(0);
  const branchRow = page
    .locator("dd")
    .filter({ hasText: /^concord\/drafts\// });
  await expect(branchRow).toBeVisible();
  const branch = await branchRow.textContent();
  expect(branch).toBeTruthy();
  await expect(
    page.getByText(firstRevision!, { exact: true }).last(),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Open pull request in Forgejo" }),
  ).toHaveAttribute("href", new RegExp(`/pulls/${pullRequestNumber}$`));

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
      page.getByText("Review approved", { exact: true }),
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
    page.getByText("Merged and authoritative", { exact: true }),
  ).toBeVisible({ timeout: 30_000 });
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
