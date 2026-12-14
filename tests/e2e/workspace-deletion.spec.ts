import { expect, test } from "@playwright/test";

test("only owners can delete in Settings and recover from Workspaces", async ({
  page,
}) => {
  const workspace = {
    id: "e7c233f9-85f3-4f69-83bb-393af3dce68f",
    name: "Garden",
    slug: "garden",
    roles: ["viewer"],
    inheritedOnly: true,
    organizationName: "Growers",
    organizationRole: "admin",
    capabilities: ["core"],
    actions: ["workspace.view", "workspace.setup"],
    archivedAt: null,
  };
  let expiresAt: string | null = null;
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (
        path === `/api/workspaces/${workspace.id}` &&
        request.method() === "DELETE"
      )
        expiresAt = "2030-01-30T12:00:00Z";
      if (
        path === `/api/workspaces/${workspace.id}/recover` &&
        request.method() === "POST"
      )
        expiresAt = null;
      const data: Record<string, unknown> = {
        "/api/session": {
          user: { id: workspace.id, name: "Robin", email: "robin@example.com" },
        },
        "/api/workspaces": expiresAt ? [] : [workspace],
        [`/api/workspaces/${workspace.id}/storage`]: {
          bytes: 0,
          warning: null,
        },
        "/api/owned-workspaces":
          workspace.organizationRole === "owner"
            ? [{ ...workspace, expiresAt }]
            : [],
        "/api/organizations": { organizations: [], canCreate: true },
        "/api/workspace-invitations": [],
      };
      return route.fulfill({ json: data[path] ?? { ...workspace, expiresAt } });
    },
  );
  await page.goto("/garden/settings");
  await expect(
    page.getByRole("button", { name: "Archive workspace" }),
  ).toBeVisible();
  const remove = page.getByRole("button", {
    name: "Delete workspace",
    exact: true,
  });
  await expect(remove).toHaveCount(0);
  workspace.organizationRole = "owner";
  await page.goto("/");
  const link = page.getByRole("link", { name: /Garden/ });
  await expect(link).toBeVisible();
  await expect(page.getByRole("button", { name: /Delete/ })).toHaveCount(0);
  await page.goto("/garden/settings");
  await remove.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Delete Garden?" });
  await expect(dialog).toContainText("30 days");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await remove.click();
  await dialog
    .getByRole("button", { name: "Delete workspace", exact: true })
    .click();
  await expect(page).toHaveURL("/");
  await expect(link).toHaveCount(0);
  await expect(page.getByText(/2030/)).toBeVisible();
  const pending = Promise.withResolvers<void>();
  await page.route("**/api/owned-workspaces", async (route) => {
    await pending.promise;
    await route.fulfill({ status: 503, json: { message: "Unavailable" } });
  });
  await page.reload();
  await expect(
    page.getByText("Checking for deleted workspaces..."),
  ).toBeVisible();
  await expect(page.getByText("No workspaces yet")).toHaveCount(0);
  pending.resolve();
  await expect(
    page.getByText("Could not load deleted workspaces"),
  ).toBeVisible();
  await expect(page.getByText("No workspaces yet")).toHaveCount(0);
  await page.unroute("**/api/owned-workspaces");
  await page.getByRole("button", { name: /retry|try again/i }).click();
  await page.getByRole("button", { name: "Recover Garden" }).click();
  await expect(link).toBeVisible();
});
