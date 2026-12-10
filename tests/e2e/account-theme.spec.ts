import { expect, test } from "@playwright/test";
import { openAccountSettings, signOut } from "./account-menu";
import { expectContrast } from "./contrast";

test.beforeEach(async ({ page, baseURL }) => {
  const response = await page.request.post("/api/auth/login", {
    headers: { origin: baseURL! },
    data: {
      email: process.env.BOOTSTRAP_EMAIL ?? "admin@example.com",
      password: process.env.BOOTSTRAP_PASSWORD ?? "acceptance-password",
    },
  });
  expect(response.ok()).toBe(true);
  expect(
    (
      await page.request.patch("/api/account/theme", {
        headers: { origin: baseURL! },
        data: {
          themePreference: "light",
          themeConfig: {
            lightThemeId: "default",
            darkThemeId: "default",
            customThemes: [],
          },
        },
      })
    ).ok(),
  ).toBe(true);
  await page.goto("/");
  await openAccountSettings(page);
  await expect(
    page.getByRole("button", { name: "Use light theme" }),
  ).toHaveAttribute("aria-pressed", "true");
});

for (const scheme of ["light", "dark"] as const) {
  test(`the selected theme is visually distinct at rest and on hover in ${scheme} mode`, async ({
    page,
  }, testInfo) => {
    await page.emulateMedia({ colorScheme: scheme });
    const unselected = page.getByRole("button", {
      name: `Use ${scheme === "light" ? "dark" : "light"} theme`,
    });
    for (const theme of [scheme, "system"]) {
      const selected = page.getByRole("button", { name: `Use ${theme} theme` });
      await selected.click();
      await expect(selected).toBeEnabled();
      await expect(selected).toHaveAttribute("aria-pressed", "true");
      await expect(unselected).toHaveAttribute("aria-pressed", "false");
      await page.mouse.move(0, 0);
      await expectContrast(selected, "background-color", 3);
      await expectContrast(selected, "background-color", 3, unselected);
      await expectContrast(selected);
      await selected.hover();
      await expectContrast(selected, "background-color", 3);
      await expectContrast(selected, "background-color", 3, unselected);
      await expectContrast(selected);
      await unselected.hover();
      await expectContrast(selected, "background-color", 3, unselected);
      await expectContrast(unselected);
      await page.screenshot({
        path: testInfo.outputPath(`selected-${theme}-${scheme}.png`),
      });
    }
  });
}

test("theme choices and account screens have readable text, controls, and keyboard focus in both themes", async ({
  page,
}, testInfo) => {
  for (const theme of ["dark", "light"] as const) {
    const choice = page.getByRole("button", { name: `Use ${theme} theme` });
    await choice.focus();
    await page.keyboard.press("Space");
    await expect(choice).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("html")).toHaveAttribute(
      "data-theme-preference",
      theme,
    );
    await expect(
      page.getByRole("group", { name: "Color theme" }),
    ).toBeVisible();
    await expectContrast(choice);
    await expect(choice).toBeEnabled();
    await choice.focus();
    await expect(choice).toBeFocused();
    expect(
      await choice.evaluate((element) => element.matches(":focus-visible")),
    ).toBe(true);
    await expectContrast(choice, "border-top-color", 3);
    await page.keyboard.press("Escape");
    await expectContrast(page.getByRole("button", { name: "Account menu" }));
    await expectContrast(
      page.getByRole("heading", { name: "Workspaces", exact: true }),
    );
    const newWorkspace = page.getByRole("button", {
      name: "New workspace",
      expanded: false,
    });
    await expectContrast(newWorkspace);
    await page.screenshot({
      path: testInfo.outputPath(`account-${theme}.png`),
      fullPage: true,
    });
    await newWorkspace.click();
    await expect(page.getByLabel("Name", { exact: true })).toBeFocused();
    await expectContrast(
      page.getByLabel("Name", { exact: true }),
      "border-top-color",
      3,
    );
    await expectContrast(
      page.getByRole("dialog").locator('[data-slot="dialog-description"]'),
    );
    await page.keyboard.press("Escape");
    if (theme === "dark") await openAccountSettings(page);
  }
  await signOut(page);
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator("html")).toHaveCSS("color-scheme", theme);
    await expectContrast(
      page.getByText("Use your Concord account to open your workspaces."),
    );
    await expectContrast(page.getByRole("button", { name: "Sign in" }));
    await page.getByLabel("Email").focus();
    await expectContrast(page.getByLabel("Email"), "border-top-color", 3);
    await page.screenshot({
      path: testInfo.outputPath(`login-${theme}.png`),
      fullPage: true,
    });
  }
});

test("a failed theme save announces the failure, restores the saved choice, and can be retried", async ({
  page,
}) => {
  await page.route("**/api/account/theme", async (route) => {
    if (route.request().method() === "PATCH") {
      await route.fulfill({
        status: 503,
        json: { error: { message: "Theme storage unavailable" } },
      });
    } else await route.continue();
  });
  const dark = page.getByRole("button", { name: "Use dark theme" });
  await dark.click();
  const alert = page
    .getByRole("dialog", { name: "Account settings" })
    .getByRole("alert");
  await expect(alert).toContainText("Could not update account");
  await expect(alert).toContainText("Theme storage unavailable");
  await expectContrast(alert.locator('[data-slot="alert-description"]'));
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await expect(
    page.getByRole("button", { name: "Use light theme" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(dark).toBeEnabled();
  await page.unroute("**/api/account/theme");
  await dark.click();
  await expect(dark).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(alert).toHaveCount(0);
  await expect(dark).toBeEnabled();
  await page.reload();
  await openAccountSettings(page);
  await expect(dark).toHaveAttribute("aria-pressed", "true");
});

test("a refreshed session applies an account preference changed in another session", async ({
  page,
  playwright,
  baseURL,
}) => {
  const other = await playwright.request.newContext({
    baseURL,
    extraHTTPHeaders: { origin: baseURL! },
  });
  try {
    expect(
      (
        await other.post("/api/auth/login", {
          data: {
            email: process.env.BOOTSTRAP_EMAIL ?? "admin@example.com",
            password: process.env.BOOTSTRAP_PASSWORD ?? "acceptance-password",
          },
        })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await other.patch("/api/account/theme", {
          data: { themePreference: "dark" },
        })
      ).ok(),
    ).toBe(true);
    await page.clock.install();
    await page.clock.fastForward(11_000);
    const refreshed = page.waitForResponse("**/api/session");
    await page.evaluate(() =>
      window.dispatchEvent(new Event("visibilitychange")),
    );
    expect((await refreshed).ok()).toBe(true);
    await expect(
      page.getByRole("button", { name: "Use dark theme" }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expect(page.locator("body")).toHaveCSS(
      "background-color",
      "rgb(14, 17, 22)",
    );
  } finally {
    await other.dispose();
  }
});

test("a new browser applies the saved account theme before its first authenticated render", async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  await page.getByRole("button", { name: "Use dark theme" }).click();
  await expect(
    page.getByRole("button", { name: "Use dark theme" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByRole("button", { name: "Use dark theme" }),
  ).toBeEnabled();
  const other = await browser.newContext({
    baseURL,
    colorScheme: "light",
    viewport: page.viewportSize(),
    isMobile: testInfo.project.use.isMobile,
  });
  try {
    await other.addInitScript(() => {
      const observer = new MutationObserver(() => {
        if (document.querySelector("header")) {
          document.documentElement.dataset.firstAuthenticatedTheme =
            document.documentElement.classList.contains("dark")
              ? "dark"
              : "light";
          observer.disconnect();
        }
      });
      observer.observe(document, { childList: true, subtree: true });
    });
    const freshPage = await other.newPage();
    await freshPage.goto("/login");
    await expect(freshPage.locator("html")).toHaveAttribute(
      "data-theme-at-bootstrap",
      "light",
    );
    await freshPage
      .getByLabel("Email")
      .fill(process.env.BOOTSTRAP_EMAIL ?? "admin@example.com");
    await freshPage
      .getByLabel("Password")
      .fill(process.env.BOOTSTRAP_PASSWORD ?? "acceptance-password");
    await freshPage.getByRole("button", { name: "Sign in" }).click();
    await expect(freshPage.locator("html")).toHaveAttribute(
      "data-first-authenticated-theme",
      "dark",
    );
    await freshPage.route("**/api/account/theme", (route) =>
      route.fulfill({
        status: 503,
        json: { error: { message: "Temporarily unavailable" } },
      }),
    );
    await freshPage.reload();
    await expect(freshPage.locator("html")).toHaveAttribute(
      "data-theme-at-bootstrap",
      "light",
    );
    await expect(freshPage.locator("html")).toHaveAttribute(
      "data-first-authenticated-theme",
      "dark",
    );
    await freshPage.unroute("**/api/account/theme");
    await freshPage.reload();
    await expect(freshPage.locator("html")).toHaveAttribute(
      "data-theme-at-bootstrap",
      "dark",
    );
    await expect(freshPage.locator("html")).toHaveAttribute(
      "data-first-authenticated-theme",
      "dark",
    );
  } finally {
    await other.close();
  }
});

test("a pending theme save stays selected during refresh and failure restores the latest account preference", async ({
  page,
  baseURL,
}) => {
  await page.route("**/api/account/theme", async (route) => {
    if (route.request().method() === "PATCH") {
      await page.waitForResponse("**/api/session");
      await route.fulfill({
        status: 503,
        json: { error: { message: "Theme storage unavailable" } },
      });
    } else await route.continue();
  });
  const dark = page.getByRole("button", { name: "Use dark theme" });
  await dark.click();
  await expect(dark).toHaveAttribute("aria-pressed", "true");
  await expect(dark).toBeDisabled();
  await expect(page.locator("html")).toHaveClass(/dark/);
  expect(
    (
      await page.request.patch("/api/account/theme", {
        headers: { origin: baseURL! },
        data: { themePreference: "system" },
      })
    ).ok(),
  ).toBe(true);
  await page.emulateMedia({ colorScheme: "light" });
  await page.clock.install();
  await page.clock.fastForward(11_000);
  await page.evaluate(() =>
    window.dispatchEvent(new Event("visibilitychange")),
  );
  await expect(
    page.getByRole("dialog", { name: "Account settings" }).getByRole("alert"),
  ).toContainText("Could not update account");
  await expect(
    page.getByRole("button", { name: "Use system theme" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("html")).not.toHaveClass(/dark/);
});

test("navigation does not replace a pending theme choice with the cached session preference", async ({
  page,
}) => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/account/theme", async (route) => {
    if (route.request().method() === "PATCH") await pending;
    await route.continue();
  });
  try {
    const dark = page.getByRole("button", { name: "Use dark theme" });
    await dark.click();
    await expect(dark).toBeDisabled();
    await page.keyboard.press("Escape");
    await page.getByRole("link", { name: "Concord", exact: true }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    release();
    await openAccountSettings(page);
    await expect(dark).toBeEnabled();
    await expect(dark).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("html")).toHaveClass(/dark/);
  } finally {
    release();
  }
});

test("a session refresh started before a successful save cannot restore the old theme", async ({
  page,
}) => {
  let release!: () => void;
  let captured!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const snapshot = new Promise<void>((resolve) => {
    captured = resolve;
  });
  await page.route("**/api/session", async (route) => {
    const response = await route.fetch();
    captured();
    await pending;
    await route.fulfill({ response });
  });
  try {
    await page.clock.install();
    await page.clock.fastForward(11_000);
    await page.evaluate(() =>
      window.dispatchEvent(new Event("visibilitychange")),
    );
    await snapshot;
    const dark = page.getByRole("button", { name: "Use dark theme" });
    const refreshCancelled = page.waitForEvent("requestfailed", {
      predicate: (request) =>
        new URL(request.url()).pathname === "/api/session",
    });
    await dark.click();
    await expect(dark).toBeEnabled();
    release();
    await refreshCancelled;
    // Flush query notifications and browser frames after the delayed response.
    await page.clock.runFor(100);
    await expect(dark).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("html")).toHaveClass(/dark/);
  } finally {
    release();
  }
});

test("programmer presets apply immediately, persist across reload, and can be switched from the command palette", async ({
  page,
}) => {
  await page.getByRole("button", { name: "Apply Catppuccin theme" }).click();
  await expect(page.locator("html")).toHaveAttribute(
    "data-theme-id",
    "catppuccin",
  );
  await expect(page.locator("html")).toHaveCSS("--background", "#eff1f5");

  await page.reload();
  await expect(page.locator("html")).toHaveAttribute(
    "data-theme-id",
    "catppuccin",
  );
  await expect(page.locator("html")).toHaveCSS("--background", "#eff1f5");

  await page
    .getByRole("button", { name: "Search or jump to commands" })
    .click();
  await page.getByRole("dialog").getByRole("combobox").fill("Dracula");
  await page.getByRole("option", { name: /Theme: Dracula/i }).click();
  await expect(page.locator("html")).toHaveAttribute(
    "data-theme-id",
    "dracula",
  );
  await expect(page.locator("html")).toHaveClass(/dark/);
});

test("users can create a custom theme with live preview and import a VS Code JSONC theme", async ({
  page,
}) => {
  await page.getByRole("button", { name: "New theme" }).click();
  const editor = page.getByRole("dialog", { name: "Theme editor" });
  await expect(editor).toBeVisible();
  await editor.getByLabel("Theme name").fill("Ocean Studio");
  await editor.getByLabel("Background swatch Solarized").click();
  await expect(page.locator("html")).toHaveCSS("--background", "#fdf6e3");
  await editor.getByRole("button", { name: "Save theme" }).click();
  await expect(editor).toBeHidden();
  await expect(page.locator("html")).toHaveAttribute(
    "data-theme-id",
    "ocean-studio",
  );

  await openAccountSettings(page);
  await page.getByRole("button", { name: "Import theme" }).click();
  await page.getByLabel("Theme JSON").fill(`{
    // VS Code JSONC sample
    "name": "Nordic Import",
    "type": "dark",
    "colors": {
      "editor.background": "#2e3440",
      "editor.foreground": "#eceff4",
      "button.background": "#88c0d0",
    },
  }`);
  await page.getByRole("button", { name: "Import & apply" }).click();
  await expect(page.locator("html")).toHaveAttribute(
    "data-theme-id",
    "nordic-import",
  );
  await expect(page.locator("html")).toHaveClass(/dark/);
});
