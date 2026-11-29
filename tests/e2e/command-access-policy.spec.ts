import { expect, test } from "@playwright/test";

test("an owner configures and clears a workspace command access policy", async ({ page, request }) => {
  const workspace = process.env.COMMAND_ACCESS_WORKSPACE;
  test.skip(!workspace, "Requires an owner, a viewer and a workspace with an empty command policy");
  await page.goto("/login");
  await page.getByLabel("Email").fill(process.env.COMMAND_ACCESS_OWNER!);
  await page.getByLabel("Password").fill(process.env.COMMAND_ACCESS_PASSWORD!);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Account menu" })).toBeVisible();
  await page.goto(`/workspaces/${workspace}/repositories`);
  const destinations = page.getByLabel("HTTPS origins (one per line)");
  const secrets = page.getByLabel("Secret names (one per line, never values)");
  const endpoint = `/api/workspaces/${workspace}/command-access-policy`;
  const save = async () => {
    const response = page.waitForResponse(r => r.url().endsWith(endpoint) && r.request().method() === "PUT");
    await page.getByRole("button", { name: "Save command access policy" }).click();
    expect((await response).status()).toBe(200);
  };
  await expect(destinations).toHaveValue("");
  await expect(secrets).toHaveValue("");
  await destinations.fill("https://packages.example.org");
  await secrets.fill("PACKAGE_READ_TOKEN");
  await save();
  await page.reload();
  await expect(destinations).toHaveValue("https://packages.example.org");
  await expect(secrets).toHaveValue("PACKAGE_READ_TOKEN");

  const headers = { origin: new URL(page.url()).origin };
  const invalid = await page.request.put(endpoint, { headers, data: { destinations: ["https://*.example.org"], secretNames: [] } });
  expect(invalid.status()).toBe(400);
  const viewer = await request.post("/api/auth/login", { headers, data: {
    email: process.env.COMMAND_ACCESS_VIEWER, password: process.env.COMMAND_ACCESS_PASSWORD,
  } });
  expect(viewer.ok()).toBe(true);
  expect((await request.get(endpoint)).status()).toBe(403);
  expect((await request.put(endpoint, { headers, data: { destinations: [], secretNames: [] } })).status()).toBe(403);
  await page.reload();
  await expect(destinations).toHaveValue("https://packages.example.org");
  await expect(secrets).toHaveValue("PACKAGE_READ_TOKEN");
  await destinations.fill("");
  await secrets.fill("");
  await save();
  await page.reload();
  await expect(destinations).toHaveValue("");
  await expect(secrets).toHaveValue("");
});
