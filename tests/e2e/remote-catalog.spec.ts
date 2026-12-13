import { expect, test } from "@playwright/test";

test("an administrator can review and withdraw a read operation without enabling it", async ({
  page,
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
    affectedProfiles: [],
    checkedAt: null as string | null,
    operations: [] as (typeof operation)[],
  };
  let created = false;
  let version = 0;
  let enabled = false;
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (!path.startsWith("/api/")) return route.continue();
    if (path === "/api/session")
      return route.fulfill({
        json: {
          user: {
            id,
            name: "Ada",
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
    if (path.endsWith("/repositories")) return route.fulfill({ json: [] });
    if (path.endsWith("/web-search")) {
      if (request.method() === "PUT") {
        const body = request.postDataJSON();
        expect(body.version).toBe(version++);
        enabled = body.provider === "tavily";
        expect(body.credential).toBe(
          enabled ? `test-key-${version}` : undefined,
        );
      }
      return route.fulfill({
        json: {
          version,
          provider: enabled ? "tavily" : null,
          credentialRef: enabled ? id : null,
          rotatedAt: enabled ? new Date().toISOString() : null,
        },
      });
    }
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
      expect(body.version).toBe(connection.version++);
      if (body.action === "test") {
        connection.checkedAt = new Date().toISOString();
        connection.operations = [operation];
      } else if (body.action === "review") {
        expect(body).toMatchObject({ access: "public", confirmReadOnly: true });
        operation.approved = body.operations.includes(identity);
      } else if (body.action === "remove") {
        created = false;
        return route.fulfill({ json: { deleted: true } });
      }
      return route.fulfill({ json: connection });
    }
    return route.fulfill({ status: 404 });
  });
  await page.goto("/library/settings");
  const search = page
    .locator("section")
    .filter({
      has: page.getByRole("heading", { name: "Web search", exact: true }),
    });
  await expect(search.getByText("Disabled", { exact: true })).toBeVisible();
  for (const action of ["Enable Tavily", "Replace key"]) {
    const key = search.getByLabel("Tavily API key");
    await key.fill(`test-key-${version + 1}`);
    await search.getByRole("button", { name: action }).press("Enter");
    await expect(key).toHaveValue("");
    await expect(search.getByText("Enabled", { exact: true })).toBeVisible();
  }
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
  }
  await page.getByRole("button", { name: "Remove connection" }).click();
  await expect(page.getByText(connection.origin)).toHaveCount(0);
});
