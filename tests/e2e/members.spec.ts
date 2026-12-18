import { expect, test } from "@playwright/test";

test("inherited access is separate from direct workspace roles", async ({
  page,
}) => {
  const id = "10000000-0000-4000-8000-000000000002";
  const user = { id: "owner", name: "Ada", email: "ada@example.test" };
  const responses: Record<string, unknown> = {
    "/api/session": { user },
    "/api/account/theme": { themePreference: "system" },
    "/api/workspaces": [
      {
        id,
        slug: "orchard",
        name: "Orchard",
        organizationName: "Garden",
        roles: ["viewer"],
        capabilities: ["core"],
        actions: ["members.manage"],
      },
    ],
    [`/api/workspaces/${id}/members`]: [
      {
        ...user,
        roles: ["viewer"],
        organizationRole: "owner",
        inheritedOnly: true,
        actions: ["members.manage"],
      },
      {
        id: "member",
        name: "Sam",
        email: "sam@example.test",
        roles: ["viewer"],
        organizationRole: "member",
        inheritedOnly: false,
        actions: ["workspace.view"],
      },
    ],
  };
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    (route) => {
      const path = new URL(route.request().url()).pathname;
      return route.fulfill(
        path in responses ? { json: responses[path] } : { status: 404 },
      );
    },
  );
  await page.goto("/orchard/members");
  await expect(page.getByText("Can manage members: 1")).toBeVisible();
  await page.getByRole("button", { name: "Inherited only (1)" }).click();
  await expect(page.getByRole("article")).toContainText(
    "Inherited access: Owner",
  );
  await expect(page.getByRole("article").getByRole("checkbox")).toHaveCount(0);
  await page.getByRole("button", { name: "Viewer (1)" }).click();
  await expect(page.getByRole("article")).toContainText("Sam");
  await page.getByRole("button", { name: "Remove roles" }).click();
  await expect(page.getByRole("alertdialog")).toContainText(
    "Sam will keep inherited access through Garden.",
  );
  await page.keyboard.press("Escape");
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
});

test("the members page refreshes its prefetched list after each change", async ({
  page,
}, testInfo) => {
  const workspaceId = "10000000-0000-4000-8000-000000000001";
  const base = `/api/workspaces/${workspaceId}/members`;
  const owner = {
    id: "owner",
    name: "Owner",
    email: "owner@example.com",
    roles: ["admin"],
  };
  const members = [{ id: owner.id, name: owner.name, roles: owner.roles }];
  const account = {
    id: "guest",
    name: "Guest",
    pending: false,
  };
  let listReads = 0;

  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path === "/api/session")
        return route.fulfill({ json: { user: owner } });
      if (path === "/api/account/theme")
        return route.fulfill({ json: { themePreference: "system" } });
      if (path === "/api/workspaces")
        return route.fulfill({
          json: [
            {
              id: workspaceId,
              name: "Members",
              slug: "members",
              roles: ["admin"],
              capabilities: ["core"],
              actions: ["members.manage"],
            },
          ],
        });
      if (path === `/api/workspaces/${workspaceId}/member-options`) {
        const { query, roster } = request.postDataJSON();
        return route.fulfill({
          json:
            query === "guest@example.com" &&
            (!roster || members.some((member) => member.id === account.id))
              ? [account]
              : [],
        });
      }
      if (path === base && request.method() === "GET") {
        listReads++;
        return route.fulfill({ json: members });
      }
      if (path === base && request.method() === "POST") {
        const { roles, userId } = request.postDataJSON();
        expect(userId).toBe(account.id);
        expect(request.postDataJSON()).not.toHaveProperty("email");
        members.push({ id: "guest", name: "Guest", roles });
        return route.fulfill({ status: 201, json: members[1] });
      }
      if (path === `${base}/guest` && request.method() === "PATCH") {
        members[1]!.roles = request.postDataJSON().roles;
        return route.fulfill({ json: members[1] });
      }
      if (path === `${base}/guest` && request.method() === "DELETE") {
        members.pop();
        return route.fulfill({ status: 204 });
      }
      return route.fulfill({ status: 404 });
    },
  );

  await page.goto(`/members/members`);
  await expect(
    page.getByRole("heading", { name: owner.name, exact: true }),
  ).toBeVisible();
  expect(listReads).toBe(1);
  const picker = page.getByLabel("Account", { exact: true });
  const invite = page.getByRole("button", { name: "Invite member" });
  await expect(invite).toBeDisabled();
  await picker.click();
  const search = page.getByLabel("Search accounts");
  await search.fill("unknown@example.com");
  await expect(page.getByText("No matching accounts.")).toBeVisible();
  await search.fill("guest@example.com");
  await expect(page.getByRole("option", { name: "Guest" })).toBeVisible();
  await search.press("Enter");
  await expect(picker).toContainText(account.name);
  await expect(invite).toBeEnabled();
  await page.getByRole("button", { name: "Add member" }).click();
  const guest = page.getByRole("article").filter({ hasText: "Guest" });
  await expect(guest.getByText("guest@example.com")).toHaveCount(0);
  const filter = page.getByRole("searchbox", { name: "Filter members" });
  await filter.fill("guest@example.com");
  await expect(page.getByRole("article")).toHaveCount(1);
  await expect(guest).toBeVisible();
  await filter.clear();
  await expect(page.getByRole("article")).toHaveCount(2);
  const viewer = guest.getByRole("checkbox", { name: "Viewer" });
  const engineer = guest.getByRole("checkbox", { name: "Engineer" });
  await expect(viewer).toBeChecked();
  await guest.screenshot({ path: testInfo.outputPath("member.png") });
  await engineer.click();
  await expect(engineer).toBeChecked();
  await expect(viewer).toBeChecked();
  await viewer.click();
  await expect(viewer).not.toBeChecked();
  await expect(engineer).toBeDisabled();
  await page.getByRole("button", { name: "Engineer (1)" }).press("Enter");
  await guest.getByRole("button", { name: "Remove" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Remove member" })
    .click();
  await expect(guest).toHaveCount(0);
  await expect(page.getByText("No members match your filter.")).toBeVisible();
  await page.getByRole("button", { name: "All (1)" }).click();
  await expect(invite).toBeDisabled();
  await expect(
    page.getByRole("heading", { name: owner.name, exact: true }),
  ).toBeVisible();
});
