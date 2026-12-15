import { expect, test } from "@playwright/test";
import { openAccountSettings } from "./account-menu";

for (const scheme of ["light", "dark"] as const) {
  test(`account deletion explains retained history and requires confirmation in ${scheme} mode`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    const user = {
      id: "e7c233f9-85f3-4f69-83bb-393af3dce68f",
      name: "Robin",
      email: "robin@example.com",
      themePreference: scheme,
    };
    let deleted = false;
    await page.route(
      (url) => url.pathname.startsWith("/api/"),
      (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (path === "/api/account/delete") {
          expect(request.postDataJSON()).toEqual({ email: user.email });
          deleted = true;
          return route.fulfill({ status: 204 });
        }
        if (path === "/api/session" && deleted)
          return route.fulfill({
            status: 401,
            json: { error: { code: "unauthorized" } },
          });
        const data: Record<string, unknown> = {
          "/api/session": { user },
          "/api/organizations": { organizations: [], canCreate: true },
          "/api/account/identities": {
            hasLocalPassword: true,
            oidcIdentities: [],
          },
        };
        return route.fulfill({ json: data[path] ?? [] });
      },
    );
    await page.goto("/");
    await openAccountSettings(page);
    const start = page.getByRole("button", {
      name: "Delete account",
      exact: true,
    });
    await start.click();
    await expect(
      page
        .getByRole("dialog", { name: "Delete your account?" })
        .getByText(/Ghost/),
    ).toBeVisible();
    const confirm = page.getByRole("button", {
      name: "Permanently delete account",
    });
    await expect(confirm).toBeDisabled();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    expect(deleted).toBe(false);
    await start.click();
    await page.getByLabel("Confirm your email address").fill(user.email);
    await confirm.click();
    await expect(
      page.getByRole("button", { name: "Sign in", exact: true }),
    ).toBeVisible();
    expect(deleted).toBe(true);
  });
}
