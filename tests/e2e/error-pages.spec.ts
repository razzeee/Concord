import { expect, test } from "@playwright/test";

test("the cached theme applies before the account theme arrives", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.addInitScript(() => {
    localStorage.setItem(
      "concord:theme-boot:v1",
      JSON.stringify({
        themePreference: "dark",
        darkId: "custom",
        darkVars: { "--background": "#123456" },
      }),
    );
  });
  let initial: string[] | undefined;
  await page.route("/api/account/theme", async (route) => {
    initial = await page.evaluate(() => {
      const root = document.documentElement;
      return [
        root.style.colorScheme,
        root.style.getPropertyValue("--background"),
      ];
    });
    await route.fulfill({ json: { themePreference: "light" } });
  });
  await page.goto("/missing/unknown/page");
  expect(initial).toEqual(["dark", "#123456"]);
  await expect(
    page.getByRole("heading", { name: "404 Page not found" }),
  ).toBeVisible();
  await expect(page.locator("html")).toHaveCSS("color-scheme", "light");
  await expect(page.locator("html")).not.toHaveAttribute("style", /#123456/);
});

for (const [path, status] of [
  ["/missing/unknown/page", 404],
  ["/failed", 500],
] as const) {
  test(`${status} switches to the still illustration for reduced motion`, async ({
    page,
  }) => {
    await page.route("/api/**", (route) =>
      route.fulfill({ status: 500, json: {} }),
    );
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(path);
    const image = page.getByRole("img", { name: /sparrow/i });
    const loadedSource = () =>
      image.evaluate((img: HTMLImageElement) =>
        img.complete && img.naturalWidth
          ? new URL(img.currentSrc).pathname
          : "",
      );
    await expect.poll(loadedSource).toBe(`/brand/werkli-${status}.webp`);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect.poll(loadedSource).toBe(`/brand/werkli-${status}.svg`);
  });
}

test("an unknown path needs no session to show 404 or reach home", async ({
  page,
}) => {
  await page.route("/api/**", () => {});
  await page.goto("/missing/unknown/page");
  await expect(
    page.getByRole("heading", { name: "404 Page not found" }),
  ).toBeVisible();
  await expect(
    page.getByRole("img", { name: /sparrow.*runaway page/i }),
  ).toBeVisible();
  await page.keyboard.press("Tab");
  const home = page.getByRole("link", { name: "Go to workspaces" });
  await expect(home).toBeFocused();
  await Promise.all([
    page.waitForRequest("/api/session"),
    page.keyboard.press("Enter"),
  ]);
  await expect(page).toHaveURL("/");
  await expect(
    page.getByRole("heading", { name: "500 Server error" }),
  ).toBeVisible({ timeout: 15000 });
});

test("a stalled workspace list times out once and can be retried", async ({
  page,
}) => {
  let stalled = true;
  await page.route("/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/session")
      return route.fulfill({
        json: { user: { name: "Member", email: "member@example.com" } },
      });
    if (path === "/api/workspaces") {
      if (stalled) return;
      return route.fulfill({ json: [] });
    }
    if (path === "/api/organizations")
      return route.fulfill({ json: { organizations: [], canCreate: false } });
    return route.abort();
  });
  await Promise.all([page.waitForRequest("/api/workspaces"), page.goto("/")]);
  await expect(
    page.getByRole("heading", { name: "500 Server error" }),
  ).toBeVisible({ timeout: 15000 });
  await expect(page).toHaveTitle("500 Server error · Werkli");
  stalled = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "Workspaces" })).toBeVisible();
  await expect(page).toHaveTitle("Workspaces · Werkli");
  await expect(page.getByRole("button", { name: "New workspace" })).toHaveCount(
    0,
  );
});

for (const signedIn of [false, true]) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`${signedIn ? "member" : "visitor"} can recover from a failed read in ${colorScheme} mode`, async ({
      page,
    }, testInfo) => {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      const writes: string[] = [];
      let failed = true;
      await page.route("/api/**", (route) => {
        const request = route.request();
        if (request.method() !== "GET") writes.push(request.method());
        const path = new URL(request.url()).pathname;
        if (path === "/api/account/theme") return route.abort();
        if (signedIn && path === "/api/session")
          return route.fulfill({
            json: { user: { name: "Member", email: "member@example.com" } },
          });
        if (failed)
          return route.fulfill({
            status: 500,
            json: { error: { message: "private details at server.ts:42" } },
          });
        if (!signedIn) return route.fulfill({ status: 401, json: {} });
        return route.fulfill({ json: [] });
      });
      await page.goto("/unlisted");
      await expect(page.locator("html")).toHaveCSS("color-scheme", colorScheme);
      await expect(
        page.getByRole("heading", { name: "500 Server error" }),
      ).toBeVisible();
      await expect(
        page.getByRole("img", { name: /sparrow.*server/i }),
      ).toBeVisible();
      await expect(page.locator("body")).not.toContainText("private details");
      await expect(
        page.getByRole("link", { name: "Go to workspaces" }),
      ).toHaveAttribute("href", "/");
      await page.screenshot({ path: testInfo.outputPath("500.png") });
      failed = false;
      const retry = page.getByRole("button", { name: "Try again" });
      await retry.focus();
      await page.keyboard.press("Tab");
      await expect(
        page.getByRole("link", { name: "Go to workspaces" }),
      ).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(retry).toBeFocused();
      await page.keyboard.press("Enter");
      if (!signedIn) {
        await expect(page).toHaveURL("/login");
        await page.goto("/missing/unknown/page");
      }
      await expect(
        page.getByRole("heading", { name: "404 Page not found" }),
      ).toBeVisible();
      await expect(page.locator("body")).not.toContainText("unlisted");
      await page.screenshot({ path: testInfo.outputPath("404.png") });
      expect(writes).toEqual([]);
    });
  }
}
