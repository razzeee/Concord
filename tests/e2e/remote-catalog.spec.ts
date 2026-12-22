import { expect, test } from "@playwright/test";

test("an administrator can review a read and enable or withdraw scoped access", async ({
  page,
  context,
}) => {
  const workspaceId = "10000000-0000-4000-8000-000000000042";
  const id = "20000000-0000-4000-8000-000000000042";
  const identity = `mcp:${id}:lookup`;
  const operation = {
    name: "lookup",
    identity,
    description: "Find a page by title. <script>alert(1)</script>",
    inputSchema: { type: "object", properties: { title: { type: "string" } } },
    outputSchema: { type: "object" },
    approved: false,
  };
  const connection = {
    id,
    origin: "https://docs.example.test",
    version: 1,
    credentialRef: null,
    rotatedAt: null,
    status: "disabled",
    affectedProfiles: [] as string[],
    repositoryIds: [] as string[],
    profileIds: [] as string[],
    checkedAt: null as string | null,
    operations: [] as (typeof operation)[],
  };
  let created = false;
  let version = 0;
  let enabled = false;
  let searchEndpoint: string | null = null;
  const other = await context.newPage();
  await other.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await context.route("**/api/**", async (route) => {
    const request = route.request();
    const teammate = request.frame().page() === other;
    const path = new URL(request.url()).pathname;
    if (!path.startsWith("/api/")) return route.continue();
    if (path === "/api/session")
      return route.fulfill({
        json: {
          user: {
            id: teammate ? "30000000-0000-4000-8000-000000000042" : id,
            name: teammate ? "Grace" : "Ada",
            email: "ada@example.test",
            themePreference: "system",
            isAdministrator: false,
          },
          impersonation: null,
        },
      });
    if (path === "/api/workspaces")
      return route.fulfill({
        json: [
          {
            id: workspaceId,
            name: "Library",
            slug: "library",
            roles: ["admin"],
            capabilities: ["core"],
            actions: ["workspace.view", "workspace.setup"],
            archivedAt: null,
            contextPublicationMode: "direct",
            workbenchPermissionMode: "supervised",
            createdAt: new Date().toISOString(),
          },
        ],
      });
    if (path.endsWith("/storage"))
      return route.fulfill({
        json: teammate
          ? { bytes: 1_100_000_000, warning: "reached" }
          : { bytes: 950_000_000, warning: "near" },
      });
    if (path.endsWith("/web-search")) {
      if (request.method() === "PUT") {
        const body = request.postDataJSON();
        expect(body.version).toBe(version++);
        enabled = body.provider === "searxng";
        expect(Object.keys(body).sort()).toEqual(["provider", "version"]);
      }
      return route.fulfill({
        json: {
          version,
          provider: enabled ? "searxng" : null,
          endpoint: searchEndpoint,
        },
      });
    }
    if (path.endsWith("/repositories"))
      return route.fulfill({
        json: [
          {
            id,
            kind: "primary_application",
            url: "https://git.example.test/library/catalog",
          },
        ],
      });
    if (path.endsWith("/agents"))
      return route.fulfill({
        json: [
          {
            id,
            scope: "workspace_bot",
            enabled: true,
            name: "Documentation reviewer",
          },
        ],
      });
    if (path.endsWith("/command-access-policy"))
      return route.fulfill({ json: { destinations: [], secretNames: [] } });
    if (path.endsWith("/remote-connections")) {
      if (request.method() === "POST") {
        expect(request.postDataJSON()).toEqual({
          endpoint: `${connection.origin}/mcp`,
        });
        created = true;
        return route.fulfill({ status: 201, json: connection });
      }
      return route.fulfill({ json: created ? [connection] : [] });
    }
    if (path.endsWith(`/remote-connections/${id}`)) {
      const body = request.postDataJSON();
      if (body.version !== connection.version)
        return route.fulfill({
          status: 409,
          json: {
            error: { code: "conflict", message: "Check the latest settings." },
          },
        });
      expect(body.version).toBe(connection.version++);
      if (body.action === "test") {
        connection.checkedAt = new Date().toISOString();
        connection.operations = [operation];
      } else if (body.action === "review") {
        expect(body).toMatchObject({ access: "public", confirmReadOnly: true });
        operation.approved = body.operations.includes(identity);
      } else if (body.action === "enable") {
        expect(body).toMatchObject({ repositoryIds: [id], profileIds: [id] });
        connection.profileIds = [id];
        connection.affectedProfiles = [id];
        connection.repositoryIds = [id];
        connection.status = "enabled";
      } else if (body.action === "disable") {
        connection.status = "disabled";
        connection.profileIds = [];
        connection.affectedProfiles = [];
        connection.repositoryIds = [];
      } else if (body.action === "remove") {
        created = false;
        return route.fulfill({ json: { deleted: true } });
      }
      return route.fulfill({ json: connection });
    }
    return route.fulfill({ status: 404 });
  });
  await page.goto("/library/settings");
  await expect(page.getByText("950 MB used")).toBeVisible();
  await expect(page.getByText(/approaching 1 GB/)).toBeVisible();
  const search = page
    .getByRole("heading", { name: "Web search", exact: true })
    .locator("xpath=ancestor::section[1]");
  const enableSearch = search.getByRole("button", { name: "Enable search" });
  await expect(search.getByText("Unavailable", { exact: true })).toBeVisible();
  await expect(enableSearch).toBeDisabled();
  searchEndpoint = "http://searxng:8080/search";
  await page.reload();
  await expect(search.getByText("Disabled", { exact: true })).toBeVisible();
  await expect(
    search.getByText(`Search endpoint: ${searchEndpoint}`),
  ).toBeVisible();
  await enableSearch.press("Enter");
  await expect(search.getByText("Enabled", { exact: true })).toBeVisible();
  await search.getByRole("button", { name: "Disable search" }).click();
  await expect(search.getByText("Disabled", { exact: true })).toBeVisible();
  await page
    .getByLabel("HTTPS endpoint")
    .fill(`${connection.origin}/mcp`, { timeout: 8000 });
  await page.getByRole("button", { name: "Add connection" }).click();
  await page.getByRole("button", { name: "Test connection" }).click();
  await expect(page.getByText(operation.description)).toBeVisible();
  await page.getByText("View contracts").click();
  await expect(page.getByText(/"title":/)).toBeVisible();
  const choice = page.getByRole("checkbox", { name: "lookup" });
  const confirm = page.getByRole("checkbox", { name: /I verified/ });
  const save = page.getByRole("button", { name: "Save review" });
  for (const approved of [true, false]) {
    await choice.press("Space");
    await expect(save).toBeDisabled();
    await confirm.click();
    await save.click();
    await expect(
      page.getByText(approved ? "1 approved" : "0 approved", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Disabled", { exact: true }).first(),
    ).toBeVisible();
    if (approved) {
      const enable = page.getByRole("button", { name: "Enable connection" });
      await expect(enable).toBeDisabled({ timeout: 2000 });
      await page.getByRole("checkbox", { name: /git.example.test/ }).click();
      await page
        .getByRole("checkbox", { name: "Documentation reviewer" })
        .press("Space");
      await enable.click();
      await expect(
        page.getByText("Enabled", { exact: true }).first(),
      ).toBeVisible();
      await expect(
        page.getByText("Profiles: Documentation reviewer"),
      ).toBeVisible();
      await other.goto("/library/settings");
      await expect(other.getByText("1.1 GB used")).toBeVisible();
      await expect(other.getByText(/reached 1 GB/)).toBeVisible();
      const stale = other.getByRole("button", { name: "Disable connection" });
      await expect(stale).toBeVisible();
      await page
        .getByRole("button", { name: "Disable connection" })
        .press("Enter");
      await expect(enable).toBeDisabled();
      const disabledVersion = connection.version;
      const conflict = other.waitForResponse(
        (response) => response.status() === 409,
      );
      await stale.press("Enter");
      await conflict;
      await expect(stale).toHaveCount(0);
      expect(connection.version).toBe(disabledVersion);
      await other
        .getByRole("checkbox", { name: /git.example.test/ })
        .press("Space");
      await other
        .getByRole("checkbox", { name: "Documentation reviewer" })
        .press("Space");
      await other
        .getByRole("button", { name: "Enable connection" })
        .press("Enter");
      await expect(stale).toBeVisible();
      await expect(
        other.getByText("Profiles: Documentation reviewer"),
      ).toBeVisible();
      await page.reload();
      await page.getByRole("button", { name: "Disable connection" }).click();
      await expect(enable).toBeDisabled();
    }
  }
  await page.getByRole("button", { name: "Remove connection" }).click();
  await expect(page.getByText(connection.origin)).toHaveCount(0);
});
