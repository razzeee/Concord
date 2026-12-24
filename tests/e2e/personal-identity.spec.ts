import { expect, test } from "@playwright/test";

for (const colorScheme of ["light", "dark"] as const) {
  test(`a private installation shows the permanent handle in ${colorScheme} mode`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
    const user = {
      id: crypto.randomUUID(),
      name: "Ada",
      email: "ada@example.test",
      themePreference: "system",
    };
    await page.route("**/api/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (!path.startsWith("/api/")) return route.continue();
      if (path === "/api/session") return route.fulfill({ json: { user } });
      if (path === "/api/account/theme")
        return route.fulfill({ json: { themePreference: "system" } });
      if (path === "/api/account/federation")
        return route.fulfill({
          json: {
            handle: "ada",
            domain: "werkli.example.test",
            enabled: false,
            operatorEnabled: false,
            originReady: false,
            proxyReady: false,
            version: crypto.randomUUID(),
            workspaces: [],
          },
        });
      return route.fulfill({ json: [] });
    });
    await page.goto("/-/settings/profile");
    const section = page.getByRole("region", { name: "Personal identity" });
    await expect(section.getByText("@ada@werkli.example.test")).toBeVisible();
    await expect(section.getByText(/permanent/)).toBeVisible();
    await expect(section.getByRole("textbox")).toHaveCount(0);
    await expect(
      section.getByRole("button", { name: "Enable identity" }),
    ).toBeDisabled();
  });
  test(`choose and revoke a personal identity in ${colorScheme} mode`, async ({
    page,
  }, info) => {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    const workspaceId = crypto.randomUUID();
    const user = {
      id: crypto.randomUUID(),
      name: "Ada",
      email: "ada@example.test",
      themePreference: "system",
    };
    let handle: string | null = null;
    let version: string | null = null;
    let enabled = false;
    let allowed = false;
    await page.route("**/api/**", (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (!path.startsWith("/api/")) return route.continue();
      if (path === "/api/session") return route.fulfill({ json: { user } });
      if (path === "/api/account/theme")
        return route.fulfill({ json: { themePreference: "system" } });
      if (path !== "/api/account/federation")
        return route.fulfill({ json: [] });
      if (request.method() === "PUT") {
        const change = request.postDataJSON();
        expect(change.previous).toBe(version);
        if (change.handle === "taken")
          return route.fulfill({
            status: 409,
            json: {
              error: {
                code: "reserved_handle",
                message: "That handle is reserved.",
                requestId: "taken",
              },
            },
          });
        expect(change.handle).toBe("ada");
        if (change.workspaceId) {
          expect(change.workspaceId).toBe(workspaceId);
          allowed = change.enabled;
        } else {
          handle = change.handle;
          enabled = change.enabled;
          allowed = false;
        }
        version = crypto.randomUUID();
      }
      return route.fulfill({
        json: {
          handle,
          enabled,
          version,
          domain: "social.example.test",
          operatorEnabled: true,
          originReady: true,
          proxyReady: true,
          workspaces: enabled
            ? [{ id: workspaceId, name: "Checkout", allowed, available: true }]
            : [],
        },
      });
    });
    await page.goto("/-/settings/profile");
    const section = page.getByRole("region", { name: "Personal identity" });
    await expect(
      section.getByText(/link your replies across projects/),
    ).toBeVisible();
    const handleInput = section.getByLabel("Handle", { exact: true });
    await handleInput.fill("taken");
    await handleInput.press("Enter");
    await expect(section.getByRole("alert")).toHaveText(
      "That handle is reserved.",
    );
    await handleInput.fill("ada");
    await expect(section.getByRole("alert")).toHaveCount(0);
    await section.screenshot({
      path: info.outputPath(`handle-${colorScheme}.png`),
    });
    await section
      .getByRole("button", { name: "Create personal identity" })
      .press("Enter");
    await expect(
      section.locator("form").getByText("@ada@social.example.test", {
        exact: true,
      }),
    ).toBeVisible();
    const allow = section
      .getByRole("group", { name: "Where to use this handle" })
      .getByRole("checkbox", { name: "Checkout" });
    await expect(allow).not.toBeChecked();
    await allow.press("Space");
    await expect(allow).toBeChecked();
    await expect(allow).toBeEnabled();
    await section.screenshot({
      path: info.outputPath(`identity-${colorScheme}.png`),
    });
    await allow.click();
    await expect(allow).not.toBeChecked();
    await section.getByRole("button", { name: "Disable identity" }).click();
    await section.getByRole("button", { name: "Enable identity" }).click();
    await expect(allow).not.toBeChecked();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(page.viewportSize()!.width);
  });
}
