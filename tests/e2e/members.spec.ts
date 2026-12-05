import { expect, test } from "@playwright/test";

test("the members page refreshes its prefetched list after each change", async ({
  page,
}) => {
  const workspaceId = "10000000-0000-4000-8000-000000000001";
  const base = `/api/workspaces/${workspaceId}/members`;
  const owner = {
    id: "owner",
    name: "Owner",
    email: "owner@example.com",
    role: "admin",
  };
  const members = [owner];
  let listReads = 0;

  await page.route("**/api/**", async (route) => {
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
            role: "admin",
            capabilities: ["core"],
            actions: ["members.manage"],
          },
        ],
      });
    if (path === base && request.method() === "GET") {
      listReads++;
      return route.fulfill({ json: members });
    }
    if (path === base && request.method() === "POST") {
      const { email, role } = request.postDataJSON();
      members.push({ id: "guest", name: "Guest", email, role });
      return route.fulfill({ status: 201, json: members[1] });
    }
    if (path === `${base}/guest` && request.method() === "PATCH") {
      members[1]!.role = request.postDataJSON().role;
      return route.fulfill({ json: members[1] });
    }
    if (path === `${base}/guest` && request.method() === "DELETE") {
      members.pop();
      return route.fulfill({ status: 204 });
    }
    return route.fulfill({ status: 404 });
  });

  await page.goto(`/members/members`);
  await expect(
    page.getByRole("heading", { name: owner.name, exact: true }),
  ).toBeVisible();
  expect(listReads).toBe(1);
  await page.getByLabel("Email", { exact: true }).fill("guest@example.com");
  await page.getByRole("button", { name: "Add member" }).click();
  const guest = page
    .getByRole("article")
    .filter({ hasText: "guest@example.com" });
  const role = guest.getByRole("combobox");
  await expect(role).toHaveValue("viewer");
  await role.selectOption("engineer");
  await expect(role).toHaveValue("engineer");
  await guest.getByRole("button", { name: "Remove" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Remove member" })
    .click();
  await expect(guest).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: owner.name, exact: true }),
  ).toBeVisible();
});
