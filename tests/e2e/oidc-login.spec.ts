import { expect, test } from "@playwright/test";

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
