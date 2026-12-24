import { expect, test } from "@playwright/test";

test("retrying a failed invitation list can return no invitations", async ({
  page,
}, info) => {
  await page.emulateMedia({
    colorScheme: info.project.name === "desktop" ? "light" : "dark",
  });
  let available = false;
  await page.route("/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/session")
      return route.fulfill({
        json: { user: { id: "sam", name: "Sam", email: "sam@example.com" } },
      });
    if (path === "/api/account/theme")
      return route.fulfill({ json: { themePreference: "system" } });
    if (path === "/api/workspace-invitations" && !available)
      return route.fulfill({ status: 503, json: { message: "Unavailable" } });
    return route.fulfill({ json: [] });
  });
  await page.goto("/");
  const error = page.getByText("Could not load workspace invitations");
  await expect(error).toBeVisible();
  await page.locator("main").screenshot({ path: info.outputPath("retry.png") });
  available = true;
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(error).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: "Workspace invitations" }),
  ).toHaveCount(0);
});

test("an invited Product owner reconciles concurrent Story edits until the assignment ends", async ({
  page,
  browser,
  baseURL,
}, info) => {
  const id = process.env.STORY_INVITATION_WORKSPACE;
  test.skip(
    !id,
    "Requires a disposable Product workspace with synchronized context and an administrator",
  );
  test.setTimeout(90000);
  const suffix = crypto.randomUUID().slice(0, 8);
  const email = `writer-${suffix}@example.com`;
  const headers = { origin: new URL(baseURL!).origin };
  const owner = process.env.BOOTSTRAP_EMAIL ?? "admin@example.com";
  const login = await page.request.post("/api/auth/login", {
    headers,
    data: {
      email: owner,
      password: process.env.BOOTSTRAP_PASSWORD ?? "acceptance-password",
    },
  });
  expect(login.ok()).toBeTruthy();
  const {
    user: { name: ownerName },
  } = await login.json();
  const credentials = { email, password: `writer-${suffix}-password` };
  expect(
    (
      await page.request.post("/api/admin/users", {
        headers,
        data: {
          ...credentials,
          name: "Sam",
          handle: `sam_${crypto.randomUUID().slice(0, 8)}`,
        },
      })
    ).ok(),
  ).toBeTruthy();
  const writer = await browser.newPage({
    baseURL,
    viewport: page.viewportSize(),
    colorScheme: info.project.name === "desktop" ? "light" : "dark",
    reducedMotion: "reduce",
  });
  await page.emulateMedia({
    colorScheme: info.project.name === "desktop" ? "light" : "dark",
  });
  expect(
    (
      await writer.request.post("/api/auth/login", {
        headers,
        data: credentials,
      })
    ).ok(),
  ).toBeTruthy();
  const { slug } = (
    await (await page.request.get("/api/workspaces")).json()
  ).find((workspace: { id: string }) => workspace.id === id);
  const base = `/api/workspaces/${id}`;
  const created = await page.request.post(`${base}/stories/drafts`, {
    headers,
    data: {
      requestId: crypto.randomUUID(),
      artifact: {
        title: "Show receipts",
        status: "proposed",
        owners: [],
        relationships: [],
        markdown:
          "## Description\nShow the receipt.\n\n## Acceptance criteria\n- Show the total.\n",
      },
    },
  });
  expect(created.ok()).toBeTruthy();
  const draft = await created.json();
  const path = `/${slug}/drafts/${draft.number}`;
  const read = () => writer.request.get(`${base}/drafts/${draft.id}`);
  await page.goto(`/${slug}/members`);
  const form = page
    .locator("form")
    .filter({ has: page.getByLabel("Account", { exact: true }) });
  const account = form.getByLabel("Account", { exact: true });
  await account.click();
  await page.getByLabel("Search accounts").fill(email);
  await page.getByRole("option", { name: "Sam" }).click();
  await expect(account).toContainText("Sam");
  await form.getByText("Product owner", { exact: true }).click();
  await form.getByText("Viewer", { exact: true }).click();
  await form.locator("..").screenshot({ path: info.outputPath("members.png") });
  const invite = form.getByRole("button", { name: "Invite member" });
  await invite.click();
  await expect(
    page.getByLabel("Notifications").getByText("Invitation sent in Werkli"),
  ).toBeVisible();
  await writer.goto("/");
  const preview = writer.getByRole("region", { name: "Workspace invitations" });
  await expect(preview).toContainText(slug);
  await expect(preview).toContainText("Product owner");
  expect((await read()).status()).toBe(404);
  await preview.screenshot({ path: info.outputPath("invitation.png") });
  await page.reload();
  await account.click();
  await page.getByLabel("Search accounts").fill(email);
  const pending = page.getByRole("option", { name: /Sam/ });
  await expect(pending).toContainText("Invited");
  await pending.click();
  await form.getByRole("button", { name: "Revoke invitation" }).click();
  await expect(
    page.getByLabel("Notifications").getByText("Invitation revoked"),
  ).toBeVisible();
  await preview.getByRole("button", { name: "Accept invitation" }).click();
  await expect(preview).toHaveCount(0);
  expect((await read()).status()).toBe(404);
  await form.getByText("Product owner", { exact: true }).click();
  await form.getByText("Viewer", { exact: true }).click();
  await invite.click();
  await expect(preview).toBeVisible({ timeout: 20000 });
  await preview.getByRole("button", { name: "Accept invitation" }).click();
  await expect(writer.locator(`a[href="/${slug}"]`).first()).toBeVisible();
  await Promise.all([page.goto(path), writer.goto(path)]);
  const title = writer.getByLabel("Title", { exact: true });
  await expect(title).toBeEditable();
  await writer.clock.install();
  await writer.clock.pauseAt(new Date(Date.now() + 1000));
  await title.fill("Show itemized receipts");
  await page
    .getByLabel("Title", { exact: true })
    .fill("Show printable receipts");
  await page
    .getByLabel("Description", { exact: true })
    .fill("Print the receipt on request.");
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await writer.clock.resume();
  const change = writer
    .getByRole("alert")
    .filter({ hasText: "The saved draft changed" });
  await expect(change).toContainText(ownerName, { timeout: 12000 });
  await expect(title).toBeFocused();
  await expect(title).toHaveValue("Show itemized receipts");
  await expect(change).toContainText("Show printable receipts");
  await expect(
    writer.getByRole("button", { name: "Discard changes", exact: true }),
  ).toHaveCount(0);
  await change.screenshot({ path: info.outputPath("comparison.png") });
  await title.fill("Show printable itemized receipts");
  await change
    .getByRole("button", { name: "Use my edits as the resolution" })
    .click();
  await expect(writer.getByLabel("Description", { exact: true })).toHaveValue(
    "Print the receipt on request.",
  );
  await expect(writer.getByText("Saved", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue(
    "Show printable itemized receipts",
    { timeout: 12000 },
  );
  await expect(
    page.getByText("Last saved by Sam", { exact: false }),
  ).toBeVisible();
  await page.goto(`/${slug}/members`);
  await page
    .getByRole("article")
    .filter({ hasText: "Sam" })
    .getByRole("button", { name: "Remove" })
    .click();
  await page
    .getByRole("button", { name: "Remove member", exact: true })
    .click();
  await expect.poll(async () => (await read()).status()).toBe(404);
  await writer.goto(path);
  await expect(writer.getByText(/not found/i)).toBeVisible();
  await expect(title).toHaveCount(0);
  await writer.close();
});
