import { expect, test } from "@playwright/test";

const workspaceId = "10000000-0000-4000-8000-000000000042";

test("member can open Connections from settings to create, inspect, copy, and revoke a workspace access token", async ({
  page,
}) => {
  const member = {
    id: "20000000-0000-4000-8000-000000000001",
    name: "Ada Engineer",
    email: "ada@example.test",
    isAdministrator: false,
    themePreference: "system",
  };
  const now = Date.now();
  const tokens: Array<{
    id: string;
    workspaceId: string;
    userId: string;
    userName: string;
    userEmail: string;
    name: string;
    tokenPrefix: string;
    scopes: string[];
    expiresAt: string | null;
    lastUsedAt: string | null;
    revokedAt: string | null;
    revokedByUserId: string | null;
    createdAt: string;
  }> = [
    {
      id: "30000000-0000-4000-8000-000000000001",
      workspaceId,
      userId: member.id,
      userName: member.name,
      userEmail: member.email,
      name: "Expired Laptop",
      tokenPrefix: "concord_pat_111111",
      scopes: ["workbench:read"],
      expiresAt: new Date(now - 24 * 60 * 60 * 1000).toISOString(),
      lastUsedAt: new Date(now - 2 * 24 * 60 * 60 * 1000).toISOString(),
      revokedAt: null,
      revokedByUserId: null,
      createdAt: new Date(now - 10 * 24 * 60 * 60 * 1000).toISOString(),
    },
    {
      id: "30000000-0000-4000-8000-000000000002",
      workspaceId,
      userId: member.id,
      userName: member.name,
      userEmail: member.email,
      name: "Old Revoked Token",
      tokenPrefix: "concord_pat_222222",
      scopes: ["workbench:read", "workbench:write"],
      expiresAt: null,
      lastUsedAt: null,
      revokedAt: new Date(now - 3 * 60 * 60 * 1000).toISOString(),
      revokedByUserId: member.id,
      createdAt: new Date(now - 5 * 24 * 60 * 60 * 1000).toISOString(),
    },
  ];

  const createdSecret = `concord_pat_${"a1b2c3d4".repeat(6)}`;
  let impersonating = false;

  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (!path.startsWith("/api/")) return route.continue();

    if (path === "/api/session") {
      return route.fulfill({
        json: {
          user: member,
          impersonation: impersonating
            ? { impersonator: { name: "Administrator" } }
            : null,
        },
      });
    }
    if (path === "/api/account/theme") {
      return route.fulfill({ json: { themePreference: "system" } });
    }
    if (path === "/api/workspaces") {
      return route.fulfill({
        json: [
          {
            id: workspaceId,
            name: "Bridge Workspace",
            slug: "bridge-workspace",
            capabilities: ["core"],
            roles: ["engineer"],
            actions: ["workspace.view", "engineering.use", "reviews.manage"],
            contextPublicationMode: "direct",
            workbenchPermissionMode: "supervised",
            archivedAt: null,
            createdAt: new Date(now - 30 * 24 * 60 * 60 * 1000).toISOString(),
          },
        ],
      });
    }
    if (path === `/api/workspaces/${workspaceId}/repositories`) {
      return route.fulfill({ json: [] });
    }
    if (path === `/api/workspaces/${workspaceId}/git-forge`) {
      return route.fulfill({
        status: 404,
        json: {
          error: { code: "not_found", message: "None", requestId: "r1" },
        },
      });
    }
    if (
      path === `/api/workspaces/${workspaceId}/access-tokens` &&
      request.method() === "GET"
    ) {
      return route.fulfill({ json: tokens });
    }
    if (
      path === `/api/workspaces/${workspaceId}/access-tokens` &&
      request.method() === "POST"
    ) {
      const body = request.postDataJSON() as {
        name: string;
        scopes: string[];
        expiresAt?: string | null;
      };
      const next = {
        id: crypto.randomUUID(),
        workspaceId,
        userId: member.id,
        userName: member.name,
        userEmail: member.email,
        name: body.name,
        tokenPrefix: createdSecret.slice(0, 18),
        scopes: body.scopes,
        expiresAt: body.expiresAt ?? null,
        lastUsedAt: null,
        revokedAt: null,
        revokedByUserId: null,
        createdAt: new Date().toISOString(),
      };
      tokens.unshift(next);
      return route.fulfill({
        status: 201,
        json: { token: next, secret: createdSecret },
      });
    }
    if (
      path.startsWith(`/api/workspaces/${workspaceId}/access-tokens/`) &&
      request.method() === "DELETE"
    ) {
      const id = path.split("/").pop()!;
      const target = tokens.find((t) => t.id === id);
      if (target) {
        target.revokedAt = new Date().toISOString();
        target.revokedByUserId = member.id;
      }
      return route.fulfill({ status: 204 });
    }
    return route.fulfill({ status: 404 });
  });

  await page.goto("/bridge-workspace/settings");
  await page
    .getByRole("link", { name: "Manage workspace access tokens" })
    .click();
  await expect(page.getByRole("tab", { name: "Connections" })).toHaveAttribute(
    "aria-selected",
    "true",
  );

  const section = page.getByRole("region", {
    name: "Workbench clients (ACP)",
  });
  await expect(section).toBeVisible();
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  for (const [name, value] of Object.entries({
    CONCORD_URL: new URL(page.url()).origin,
    CONCORD_WORKSPACE_ID: workspaceId,
  })) {
    await section.getByRole("button", { name: `Copy ${name}` }).click();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(value);
  }

  await expect(section.getByText("Expired Laptop")).toBeVisible();
  await expect(section.getByText("Expired", { exact: true })).toBeVisible();
  await expect(section.getByText("Old Revoked Token")).toBeVisible();
  await expect(section.getByText("Revoked", { exact: true })).toBeVisible();

  await section.getByLabel("Token label").fill("T3 Code Desktop");
  await section.getByRole("checkbox", { name: "workbench:write" }).click();
  await section.getByLabel("Expiration").selectOption("30d");
  await section.getByRole("button", { name: "Create token" }).click();

  await expect(section.getByText(createdSecret, { exact: true })).toBeVisible();
  const snippet = section.locator("pre");
  await expect(snippet).toBeHidden();
  await section
    .getByRole("button", { name: "JSON for clients that use acpAgents" })
    .click();
  await expect(snippet).toBeVisible();
  await expect(snippet).toContainText("concord-acp");
  await expect(snippet).toContainText(workspaceId);
  await expect(snippet).toContainText(createdSecret);
  await section.getByRole("button", { name: "Copy JSON", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(await snippet.textContent());

  const newRow = section.locator("li", { hasText: "T3 Code Desktop" });
  await expect(newRow).toBeVisible();
  await expect(newRow.getByText("Active", { exact: true })).toBeVisible();
  await expect(newRow.getByText("Never used")).toBeVisible();

  impersonating = true;
  await page.reload();
  await expect(section.getByText(/non-impersonated session/)).toBeVisible();
  await expect(
    section.getByRole("button", { name: "Create token" }),
  ).toHaveCount(0);
  await expect(newRow.getByRole("button", { name: "Revoke" })).toHaveCount(0);
  impersonating = false;
  await page.reload();
  await newRow.getByRole("button", { name: "Revoke" }).click();
  const dialog = page.getByRole("alertdialog", {
    name: "Revoke workspace access token?",
  });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Revoke token" }).click();

  await expect(newRow.getByText("Revoked", { exact: true })).toBeVisible();
  await expect(newRow.getByRole("button", { name: "Revoke" })).toHaveCount(0);

  await section.getByLabel("Token label").fill("Progress subscriber");
  const milestones = section.getByRole("checkbox", {
    name: "workbench:milestones",
  });
  await milestones.press("Space");
  await expect(milestones).toBeChecked();
  await section.getByRole("checkbox", { name: "workbench:read" }).click();
  await expect(milestones).not.toBeChecked();
  await milestones.press("Space");
  await expect(
    section.getByRole("checkbox", { name: "workbench:read" }),
  ).not.toBeChecked();
  await section.getByRole("button", { name: "Create token" }).click();
  const subscriber = section.locator("li", { hasText: "Progress subscriber" });
  await expect(subscriber.getByText("workbench:milestones")).toBeVisible();
  await expect(subscriber.getByText("workbench:read")).toHaveCount(0);
  await expect(section.getByText("Last-Event-ID")).toBeVisible();

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1,
  );
  expect(overflow).toBe(false);
});

test("workspace admin with members.manage can view and revoke another member's token", async ({
  page,
}, testInfo) => {
  const admin = {
    id: "20000000-0000-4000-8000-000000000010",
    name: "Grace Admin",
    email: "grace@example.test",
    isAdministrator: true,
    themePreference: "system",
  };
  const now = Date.now();
  const tokens = [
    {
      id: "30000000-0000-4000-8000-000000000099",
      workspaceId,
      userId: "20000000-0000-4000-8000-000000000099",
      userName: "Teammate Bob",
      userEmail: "bob@example.test",
      name: "Bob Zed Client",
      tokenPrefix: "concord_pat_999999",
      scopes: ["workbench:read", "workbench:approve"],
      expiresAt: null,
      lastUsedAt: new Date(now - 10 * 60 * 1000).toISOString(),
      revokedAt: null as string | null,
      revokedByUserId: null as string | null,
      createdAt: new Date(now - 60 * 60 * 1000).toISOString(),
    },
  ];

  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (!path.startsWith("/api/")) return route.continue();

    if (path === "/api/session") {
      return route.fulfill({ json: { user: admin } });
    }
    if (path === "/api/account/theme") {
      return route.fulfill({ json: { themePreference: "system" } });
    }
    if (path === "/api/workspaces") {
      return route.fulfill({
        json: [
          {
            id: workspaceId,
            name: "Admin Workspace",
            slug: "admin-workspace",
            capabilities: ["core"],
            roles: ["admin"],
            actions: [
              "workspace.view",
              "workspace.setup",
              "members.manage",
              "engineering.use",
              "reviews.manage",
            ],
            contextPublicationMode: "direct",
            workbenchPermissionMode: "supervised",
            archivedAt: null,
            createdAt: new Date(now - 30 * 24 * 60 * 60 * 1000).toISOString(),
          },
        ],
      });
    }
    if (path === `/api/workspaces/${workspaceId}/repositories`) {
      return route.fulfill({ json: [] });
    }
    if (path === `/api/workspaces/${workspaceId}/git-forge`) {
      return route.fulfill({
        status: 404,
        json: {
          error: { code: "not_found", message: "None", requestId: "r1" },
        },
      });
    }
    if (path === `/api/workspaces/${workspaceId}/command-access-policy`) {
      return route.fulfill({ json: { destinations: [], secretNames: [] } });
    }
    if (
      path === `/api/workspaces/${workspaceId}/access-tokens` &&
      request.method() === "GET"
    ) {
      return route.fulfill({ json: tokens });
    }
    if (
      path ===
        `/api/workspaces/${workspaceId}/access-tokens/${tokens[0]!.id}` &&
      request.method() === "DELETE"
    ) {
      tokens[0]!.revokedAt = new Date().toISOString();
      tokens[0]!.revokedByUserId = admin.id;
      return route.fulfill({ status: 204 });
    }
    return route.fulfill({ status: 404 });
  });

  await page.goto("/admin-workspace/agents?tab=mcp");
  await expect(page).toHaveURL(/\/agents\?tab=connections#mcp-server$/);
  await expect(
    page.getByRole("heading", { name: "MCP server", exact: true }),
  ).toBeInViewport();

  const section = page.getByRole("region", {
    name: "Workbench clients (ACP)",
  });
  await expect(section).toBeVisible();

  const row = section.locator("li", { hasText: "Bob Zed Client" });
  await expect(row).toBeVisible();
  await expect(row.getByText("Teammate Bob")).toBeVisible();
  await expect(row.getByText("bob@example.test")).toHaveCount(0);
  await row.screenshot({ path: testInfo.outputPath("token-owner.png") });

  await row.getByRole("button", { name: "Revoke" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Revoke token" })
    .click();
  await expect(row.getByText("Revoked", { exact: true })).toBeVisible();
});
