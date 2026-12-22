import { expect, test } from "@playwright/test";

test("Owners and Admins manage an organization while Members read its workspaces", async ({
  page: operator,
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(90000);
  const origin = new URL(baseURL!).origin;
  const suffix = crypto.randomUUID().slice(0, 8);
  const name = `Orchard ${suffix}`;
  const password = process.env.BOOTSTRAP_PASSWORD ?? "acceptance-password";
  const login = await operator.request.post("/api/auth/login", {
    headers: { origin },
    data: {
      email: process.env.BOOTSTRAP_EMAIL ?? "admin@example.com",
      password,
    },
  });
  expect(login.ok()).toBeTruthy();
  const manager = `manager-${suffix}@example.com`;
  const reader = `reader-${suffix}@example.com`;
  const managerName = "Robin Manager";
  const readerName = "Sam Reader";
  async function participant(email: string, name: string) {
    const data = { email, password: `local-${suffix}-password` };
    const account = await operator.request.post("/api/admin/users", {
      headers: { origin },
      data: { name, ...data, handle: email.split("@")[0]!.replace("-", "_") },
    });
    expect(account.ok()).toBeTruthy();
    const participant = await browser.newPage({
      baseURL,
      viewport: operator.viewportSize(),
    });
    expect(
      (
        await participant.request.post("/api/auth/login", {
          headers: { origin },
          data,
        })
      ).ok(),
    ).toBeTruthy();
    return participant;
  }
  const page = await participant(`owner-${suffix}@example.com`, "Alex Owner");
  await page.goto("/");
  await expect(
    page.getByRole("button", { name: "Organizations" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Organizations" }).click();
  await page.getByLabel("Organization name").fill(name);
  await page.getByRole("button", { name: "Create organization" }).click();
  const [admin, member] = await Promise.all([
    participant(manager, managerName),
    participant(reader, readerName),
  ]);
  await page.getByLabel("Member email").fill(manager);
  await page.getByLabel("New member role").selectOption("admin");
  await page.getByRole("button", { name: "Add member" }).click();
  await expect(page.getByLabel(`Role for ${managerName}`)).toHaveValue("admin");
  await admin.goto("/");
  await admin.getByRole("button", { name: "Organizations" }).click();
  await expect(
    admin.getByRole("button", { name: "Delete organization" }),
  ).toHaveCount(0);
  await admin.getByLabel("Member email").fill(reader);
  await admin.getByRole("button", { name: "Add member" }).click();
  await expect(page.getByLabel(`Role for ${readerName}`)).toHaveValue(
    "member",
    {
      timeout: 10000,
    },
  );
  const membersDialog = page.getByRole("dialog", { name: "Organizations" });
  await expect(
    membersDialog.getByText(readerName, { exact: true }),
  ).toBeVisible();
  await expect(membersDialog.getByText(reader, { exact: true })).toHaveCount(0);
  await membersDialog.screenshot({ path: testInfo.outputPath("members.png") });
  await page.getByLabel(`Role for ${readerName}`).selectOption("owner");
  await expect(admin.getByLabel(`Role for ${readerName}`)).toBeDisabled({
    timeout: 10000,
  });
  await page.getByLabel(`Role for ${readerName}`).selectOption("member");
  await expect(admin.getByLabel(`Role for ${readerName}`)).toBeEnabled({
    timeout: 10000,
  });
  await admin.keyboard.press("Escape");
  await admin.getByRole("button", { name: "New workspace" }).first().click();
  await admin.getByLabel("Workspace owner").selectOption({ label: name });
  await admin.getByLabel("Name", { exact: true }).fill(name);
  await admin.getByRole("button", { name: "Create workspace" }).click();
  await expect(admin).toHaveURL(new RegExp(`/orchard-${suffix}`));
  await admin.goto(`/orchard-${suffix}/settings`);
  await expect(
    admin.getByRole("heading", { name: "Workspace settings" }),
  ).toBeVisible();
  await expect(admin.getByText("Remote MCP connections")).toHaveCount(0);
  await expect(admin.getByText("Manage workspace access tokens")).toHaveCount(
    0,
  );
  await admin.goto(`/orchard-${suffix}`);
  await admin.getByRole("link", { name: "Manage workspace members" }).click();
  await expect(admin.getByRole("button", { name: "Add member" })).toBeVisible();
  await member.goto("/");
  await member.getByRole("link", { name: new RegExp(name) }).click();
  await expect(member).toHaveURL(new RegExp(`/orchard-${suffix}`));
  await expect(member.getByText(`Owned by ${name}`)).toBeVisible();
  await expect(member.getByText(/created this workspace/)).toBeVisible();
  await expect(
    member.getByRole("link", { name: "Manage workspace members" }),
  ).toHaveCount(0);
  await member.goto("/");
  await member.getByRole("button", { name: "Organizations" }).click();
  await expect(member.getByText("Your role: Member")).toBeVisible();
  await expect(member.getByLabel("Member email")).toHaveCount(0);
  const row = admin.getByRole("article").filter({ hasText: readerName });
  await expect(row.getByText("Inherited access: Member")).toBeVisible();
  await admin.getByLabel("Account", { exact: true }).click();
  await admin.getByLabel("Search accounts").fill(reader);
  await admin.getByRole("option", { name: readerName }).click();
  await admin.getByRole("button", { name: "Add member" }).click();
  await expect(
    admin.locator('[data-slot="toast"]').getByText(`Added ${readerName}`),
  ).toBeVisible();
  await expect(row.getByText("Direct assignment")).toBeVisible();
  await expect(row.getByText("Inherited access: Member")).toBeVisible();
  await page.getByLabel(`Remove ${readerName}`).click();
  const retain = page.getByLabel(`Keep ${name}`);
  await expect(retain).not.toBeChecked();
  await retain.check();
  await page.getByRole("button", { name: "Confirm removal" }).click();
  await expect(page.getByLabel(`Role for ${readerName}`)).toHaveCount(0);
  await admin.reload();
  await expect(row.getByText("Outside collaborator")).toBeVisible();
  await member.goto("/");
  const workspace = member.getByRole("link", { name: new RegExp(name) });
  await expect(workspace).toBeVisible();
  await expect(workspace).not.toContainText("Outside collaborator");
  await row.getByRole("button", { name: "Remove" }).click();
  await admin
    .getByRole("button", { name: "Remove member", exact: true })
    .click();
  await expect(row).toHaveCount(0);
  await expect(
    member.getByRole("link", { name: new RegExp(name) }),
  ).toHaveCount(0, { timeout: 10000 });
  await page.getByRole("button", { name: "Delete organization" }).click();
  await page.getByRole("button", { name: "Confirm deletion" }).click();
  await expect(
    page.getByText("Transfer or delete the organization's workspaces first"),
  ).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByLabel("Organization", { exact: true }).selectOption("");
  await page.getByLabel("Organization name").fill("Empty organization");
  await page.getByRole("button", { name: "Create organization" }).click();
  await page.getByRole("button", { name: "Delete organization" }).click();
  await page.getByRole("button", { name: "Confirm deletion" }).click();
  await expect(page.getByLabel(`Role for ${managerName}`)).toHaveValue("admin");
  await admin.close();
  await member.close();
  await page.close();
});
