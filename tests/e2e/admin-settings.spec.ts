import { expect, test, type Page } from "@playwright/test";
import { openAccountSettings } from "./account-menu";
import { version as webVersion } from "../../apps/web/package.json";

async function mockSession(page: Page, isAdministrator: boolean) {
  const user = {
    id: "20000000-0000-4000-8000-000000000001",
    name: "Ada",
    email: "ada@example.test",
    isAdministrator,
    themePreference: "system",
  };
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    (route) => {
      switch (new URL(route.request().url()).pathname) {
        case "/api/session":
          return route.fulfill({ json: { user, impersonation: null } });
        case "/api/account/theme":
          return route.fulfill({ json: { themePreference: "system" } });
        case "/api/workspaces":
          return route.fulfill({ json: [] });
        default:
          return route.fulfill({ status: 404, json: {} });
      }
    },
  );
  return user;
}

test("administrators can change registration unless the deployment sets it", async ({
  page,
}) => {
  await mockSession(page, true);
  let policy = { mode: "closed", revision: 0, source: "database" };
  await page.route("**/api/admin/auth/registration", (route) => {
    if (route.request().method() === "PUT") {
      const { mode, revision } = route.request().postDataJSON();
      expect(revision).toBe(policy.revision);
      policy = { mode, revision: revision + 1, source: "database" };
    }
    return route.fulfill({ json: policy });
  });
  await page.route("**/api/admin/auth/oidc", (route) =>
    route.fulfill({
      json: {
        source: "none",
        enabled: false,
        autoProvisionUsers: true,
        allowedEmailDomains: [],
        callbackUrl: "https://concord.example.org/api/auth/oidc/callback",
        httpsReady: true,
      },
    }),
  );
  await page.goto("/admin/auth");
  const mode = page.getByRole("combobox", { name: "Registration" });
  await expect(mode).toHaveValue("closed");
  await mode.selectOption("invitation-only");
  await expect(mode).toHaveValue("invitation-only");
  await page.reload();
  await expect(mode).toHaveValue("invitation-only");
  await mode.selectOption("closed");
  await expect(mode).toHaveValue("closed");
  policy.source = "environment";
  await page.reload();
  await expect(mode).toBeDisabled();
  await expect(mode).toHaveValue("closed");
});

test("administrators find the build in System settings", async ({ page }) => {
  await mockSession(page, true);
  await page.goto("/");

  await openAccountSettings(page);
  const account = page.getByRole("dialog", { name: "Account settings" });
  await expect(account).toBeVisible();
  await expect(account.getByText("Web version", { exact: true })).toHaveCount(
    0,
  );
  await expect(account.getByText("Commit", { exact: true })).toHaveCount(0);
  await account.getByRole("button", { name: "Close", exact: true }).click();

  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("menuitem", { name: "System settings" }).click();
  await expect(
    page.getByRole("heading", { name: "System settings" }),
  ).toBeVisible();
  const build = page.getByRole("region", { name: "Web build" });
  await expect(build.getByText("Version", { exact: true })).toBeVisible();
  await expect(build.getByText("Commit", { exact: true })).toBeVisible();
  await expect(build.getByText(webVersion, { exact: true })).toBeVisible();
  const expectedCommit =
    process.env.CONCORD_BUILD_COMMIT?.trim() ||
    /^(?:[a-f0-9]{40}|[a-f0-9]{64}|Unknown)$/;
  await expect(build.getByText(expectedCommit, { exact: true })).toBeVisible();
  await page.reload();
  await expect(build).toBeVisible();

  for (const [name, path] of [
    ["Authentication", "/admin/auth"],
    ["Users", "/admin/users"],
  ] as const) {
    await page.getByRole("link", { name, exact: true }).click();
    await expect(page).toHaveURL(path);
    const systemSettings = page.getByRole("link", { name: "System settings" });
    await systemSettings.click();
    await expect(build).toBeVisible();
    await expect(systemSettings).toHaveAttribute("aria-current", "page");
  }

  await page.getByRole("link", { name: "Back to workspaces" }).click();
  await page
    .getByRole("button", { name: "Search or jump to commands" })
    .click();
  await page.getByRole("option", { name: "System settings" }).click();
  await expect(build).toBeVisible();

  await page.getByRole("link", { name: "Back to workspaces" }).click();
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("option", { name: "System settings" }).click();
  await expect(build).toBeVisible();
});

test("non-administrators cannot open System settings", async ({ page }) => {
  await mockSession(page, false);
  await page.goto("/admin/settings");
  await expect(page).toHaveURL("/");
  await page.getByRole("button", { name: "Account menu" }).click();
  await expect(
    page.getByRole("menuitem", { name: "System settings" }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "Search or jump to commands" })
    .click();
  await expect(
    page.getByRole("option", { name: "System settings" }),
  ).toHaveCount(0);
  for (const path of ["/admin/auth", "/admin/users"]) {
    await page.goto(path);
    await expect(page.getByRole("main").getByRole("alert")).toContainText(
      "Administrator access is required",
    );
    await expect(
      page.getByRole("link", { name: "System settings" }),
    ).toHaveCount(0);
  }
});

for (const { reason, status, destination } of [
  { reason: "administrator access is revoked", status: 200, destination: "/" },
  { reason: "the session expires", status: 401, destination: "/login" },
]) {
  test(`System settings closes when ${reason}`, async ({ page }) => {
    const user = await mockSession(page, true);
    await page.goto("/admin/settings");
    const build = page.getByRole("region", { name: "Web build" });
    await expect(build).toBeVisible();

    await page.route("**/api/session", (route) =>
      route.fulfill({
        status,
        json:
          status === 401
            ? {}
            : {
                user: { ...user, isAdministrator: false },
                impersonation: null,
              },
      }),
    );
    await page.clock.install();
    await page.clock.fastForward(11_000);
    const refreshed = page.waitForResponse("**/api/session");
    await page.evaluate(() =>
      window.dispatchEvent(new Event("visibilitychange")),
    );
    expect((await refreshed).status()).toBe(status);
    await expect(page).toHaveURL(destination);
    await expect(build).toHaveCount(0);
  });
}
