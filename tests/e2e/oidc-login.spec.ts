import { expect, test } from "@playwright/test";

test("new single sign-on users confirm a permanent handle before account creation", async ({
  page,
}) => {
  await page.route("**/api/auth/handle", (route) =>
    route.fulfill({
      json: { handle: "member_123", domain: "werkli.example.org" },
    }),
  );
  await page.route("**/api/auth/signup/oidc", (route) => {
    expect(route.request().postDataJSON()).toEqual({ handle: "ada" });
    return route.fulfill({ json: { signedIn: false } });
  });
  await page.goto("/login?oidc=handle");
  await expect(page.getByText("@member_123@werkli.example.org")).toBeVisible();
  await expect(page.getByText(/permanent.*Git history/)).toBeVisible();
  await expect(page.getByLabel("Password")).toHaveCount(0);
  await page.getByLabel("Handle", { exact: true }).fill("ada");
  await expect(page.getByText("@ada@werkli.example.org")).toBeVisible();
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(
    page.getByText(/Account created. Sign in with single sign-on/),
  ).toBeVisible();
});

test("visitors can find operator policies and report abuse throughout registration", async ({
  page,
}) => {
  const operatorLinks = {
    privacy: "https://example.test/privacy",
    terms: "https://example.test/terms",
    acceptableUse: "https://example.test/use",
    abuse: "mailto:abuse@example.test",
    imprint: "https://example.test/imprint",
  };
  await page.route("**/api/auth/options", (route) =>
    route.fulfill({ json: { oidcEnabled: false, operatorLinks } }),
  );
  await page.route("**/api/auth/signup", (route) =>
    route.fulfill({ json: { version: "public:1:1", oidc: false } }),
  );
  const checkLinks = async () => {
    for (const [name, href] of Object.entries({
      "Privacy policy": operatorLinks.privacy,
      Terms: operatorLinks.terms,
      "Acceptable use": operatorLinks.acceptableUse,
      "Report abuse": operatorLinks.abuse,
      Imprint: operatorLinks.imprint,
    })) {
      const link = page.getByRole("link", { name, exact: true });
      await expect(link).toHaveAttribute("href", href);
      await link.scrollIntoViewIfNeeded();
      await expect(link).toBeInViewport({ ratio: 1 });
    }
  };
  await page.goto("/login");
  await checkLinks();
  await page.getByRole("button", { name: "Create an account" }).click();
  await expect(page.getByText("Send verification link")).toBeVisible();
  await checkLinks();
  await page.goto("/login#verify=fixture");
  await expect(
    page.getByRole("button", { name: "Create account" }),
  ).toBeVisible();
  await checkLinks();
  await page.goto("/login#invite=fixture");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await checkLinks();
});

test("the login page offers single sign-on only when enabled and keeps password sign-in available", async ({
  page,
}) => {
  let enabled = false;
  await page.route("**/api/auth/options", (route) =>
    route.fulfill({ json: { oidcEnabled: enabled } }),
  );
  const options = page.waitForResponse("**/api/auth/options");
  await page.goto("/login");
  await options;
  await expect(page.getByLabel("Email", { exact: true })).toBeInViewport({
    ratio: 1,
  });
  await expect(
    page.getByRole("button", { name: "Sign in", exact: true }),
  ).toBeInViewport({ ratio: 1 });
  await expect(
    page.getByRole("navigation", { name: "Operator policies and contact" }),
  ).toHaveCount(0);
  await expect(
    page.getByText(/sign up|register|create an account/i),
  ).toHaveCount(0);
  const sso = page.getByRole("link", { name: "Sign in with single sign-on" });
  await expect(sso).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Sign in", exact: true }),
  ).toBeVisible();
  enabled = true;
  await page.reload();
  await expect(sso).toHaveAttribute("href", "/api/auth/oidc/start");
  await page.route("**/api/auth/oidc/start", (route) =>
    route.fulfill({ status: 302, headers: { Location: "/login?oidc=failed" } }),
  );
  await sso.click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "Single sign-on failed",
  );
  await expect(page.getByLabel("Email", { exact: true })).toBeEditable();
  await expect(page.getByLabel("Password", { exact: true })).toBeEditable();
});
