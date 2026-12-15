import { expect, test } from "@playwright/test";
import { openAccountSettings } from "./account-menu";

for (const scheme of ["light", "dark"] as const) {
  test(`GitHub sign-in and reversible account linking in ${scheme} mode`, async ({
    page,
  }, info) => {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    let signedIn = false;
    let linked = false;
    let enabled = false;
    const user = {
      id: "e7c233f9-85f3-4f69-83bb-393af3dce68f",
      name: "Robin",
      email: "robin@example.com",
      themePreference: scheme,
    };
    await page.route(
      (url) => url.pathname.startsWith("/api/"),
      (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (path === "/api/session" && !signedIn)
          return route.fulfill({
            status: 401,
            json: { error: { code: "unauthorized" } },
          });
        if (path === "/api/account/github/link") {
          expect(request.postDataJSON()).toEqual({ confirm: true });
          linked = true;
          return route.fulfill({ json: { url: "/?github=linked" } });
        }
        if (path === "/api/account/github/unlink") {
          expect(request.postDataJSON()).toEqual({
            confirm: true,
            subject: "123",
          });
          linked = false;
          return route.fulfill({ status: 204 });
        }
        const data: Record<string, unknown> = {
          "/api/auth/options": { oidcEnabled: false, githubEnabled: enabled },
          "/api/auth/signup": { version: null },
          "/api/session": { user },
          "/api/organizations": { organizations: [], canCreate: true },
          "/api/account/identities": {
            hasLocalPassword: true,
            oidcIdentities: [],
            github: { enabled: true, subject: linked ? "123" : null },
          },
        };
        return route.fulfill({ json: data[path] ?? [] });
      },
    );
    const options = page.waitForResponse("**/api/auth/options");
    await page.goto("/login");
    await options;
    await expect(
      page.getByRole("button", { name: "Sign in", exact: true }),
    ).toBeVisible();
    const github = page.getByRole("link", { name: "Sign in with GitHub" });
    await expect(github).toHaveCount(0);
    await page.screenshot({
      path: info.outputPath("disabled.png"),
      fullPage: true,
    });
    enabled = true;
    await page.reload();
    await expect(github).toHaveAttribute("href", "/api/auth/github/start");
    await page.screenshot({
      path: info.outputPath("login.png"),
      fullPage: true,
    });
    signedIn = true;
    await page.goto("/");
    await openAccountSettings(page);
    await page.getByRole("link", { name: "Sign-in", exact: true }).click();
    await page
      .getByText("Linked single sign-on")
      .evaluate((el) => el.scrollIntoView({ block: "center" }));
    await page.screenshot({ path: info.outputPath("settings.png") });
    const link = page.getByRole("button", { name: "Link GitHub", exact: true });
    await link.click();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    expect(linked).toBe(false);
    await link.click();
    await page.getByRole("button", { name: "Continue to GitHub" }).click();
    await page
      .getByRole("button", { name: "Unlink GitHub", exact: true })
      .click();
    await page.getByRole("button", { name: "Confirm unlink" }).click();
    await expect(link).toBeVisible();
    expect(linked).toBe(false);
    signedIn = false;
    await page.goto("/login?github=failed");
    await expect(page.getByText(/GitHub sign-in failed/)).toBeVisible();
  });
}
