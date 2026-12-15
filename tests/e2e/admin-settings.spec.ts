import { expect, test, type Page } from "@playwright/test";
import { openAccountSettings } from "./account-menu";
import { version as webVersion } from "../../apps/web/package.json";

async function mockSession(page: Page, isAdministrator: boolean) {
  const user = {
    id: "20000000-0000-4000-8000-000000000001",
    name: "Ada",
    email: "ada@example.test",
    isAdministrator,
    themePreference: "system",
  };
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    (route) => {
      switch (new URL(route.request().url()).pathname) {
        case "/api/session":
          return route.fulfill({ json: { user, impersonation: null } });
        case "/api/account/theme":
          return route.fulfill({ json: { themePreference: "system" } });
        case "/api/workspaces":
          return route.fulfill({ json: [] });
        default:
          return route.fulfill({ status: 404, json: {} });
      }
    },
  );
  return user;
}

test("private abuse reports require reasons from both participants", async ({
  page,
}, info) => {
  await page.emulateMedia({
    colorScheme: info.project.name === "narrow" ? "dark" : "light",
  });
  const reporter = await mockSession(page, false);
  const revision = "20000000-0000-4000-8000-000000000003";
  await page.route("**/api/reports", (route) => {
    expect(route.request().postDataJSON()).toEqual({
      target: "account",
      revision,
      contributor: 0,
      reason: "Repeated spam",
    });
    return route.fulfill({ status: 204 });
  });
  await page.goto(`/report/${revision}/0`);
  const send = page.getByRole("button", { name: "Send report" });
  await expect(send).toBeDisabled();
  await page.getByLabel("Reason").fill("Repeated spam");
  await send.click();
  await expect(page.getByText("Report sent")).toBeVisible();
  await page.goto("/admin/reports");
  await expect(page).toHaveURL(/\/$/);
  await mockSession(page, true);
  const report = {
    id: revision,
    reporterId: reporter.id,
    target: "account",
    targetId: "20000000-0000-4000-8000-000000000002",
    reason: "Repeated spam",
    revision,
    publicUrl: null,
    createdAt: new Date().toISOString(),
  };
  let decision: object | null = null;
  await page.route("**/api/admin/reports", (route) =>
    route.fulfill({ json: [{ ...report, decision }] }),
  );
  await page.route(`**/api/admin/reports/${revision}/decision`, (route) => {
    const body = route.request().postDataJSON();
    expect(body).toEqual({ outcome: "upheld", reason: "Confirmed spam" });
    decision = {
      ...body,
      actorId: report.targetId,
      decidedAt: new Date().toISOString(),
    };
    return route.fulfill({ status: 204 });
  });
  await page.goto("/admin/users");
  await page.getByRole("link", { name: "Reports" }).click();
  await expect(page.getByText("Repeated spam")).toBeVisible();
  const uphold = page.getByRole("button", { name: "Uphold" });
  await expect(uphold).toBeDisabled();
  await page.getByLabel("Decision reason").fill("Confirmed spam");
  await uphold.click();
  await expect(page.getByText("Confirmed spam")).toBeVisible();
  await expect(uphold).toHaveCount(0);
});

test("administrators suspend and restore a workspace from Reports", async ({
  page,
}, info) => {
  await page.emulateMedia({
    colorScheme: info.project.name === "desktop" ? "light" : "dark",
  });
  await mockSession(page, true);
  const workspace = {
    scope: "workspace",
    name: "Garden",
    id: "20000000-0000-4000-8000-000000000003",
    suspended: false,
  };
  await page.route("**/api/admin/reports", (route) =>
    route.fulfill({ json: [] }),
  );
  await page.route("**/api/admin/suspensions", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: [workspace] });
    expect(route.request().postDataJSON()).toEqual({
      scope: workspace.scope,
      id: workspace.id,
      suspended: !workspace.suspended,
      reason: workspace.suspended ? "Appeal accepted" : "Repeated spam",
    });
    workspace.suspended = !workspace.suspended;
    return route.fulfill({ status: 204 });
  });
  await page.goto("/admin/reports");
  await expect(page.getByText("No reports yet.")).toBeVisible();
  await page
    .getByRole("button", { name: "Manage suspensions" })
    .click({ timeout: 5000 });
  await expect(page.getByText("Garden")).toBeVisible();
  const suspend = page.getByRole("button", { name: "Suspend workspace" });
  await suspend.click();
  const reason = page.getByLabel("Reason");
  const confirm = page.getByRole("button", { name: "Confirm suspension" });
  await expect(confirm).toBeDisabled();
  await reason.fill("Repeated spam");
  await confirm.click();
  await page.getByRole("button", { name: "Restore workspace" }).click();
  await expect(reason).toHaveValue("");
  await reason.fill("Appeal accepted");
  await page.getByRole("button", { name: "Confirm restoration" }).click();
  await expect(suspend).toBeVisible();
});

test("administrators give a reason to suspend and restore a user", async ({
  page,
}) => {
  const admin = await mockSession(page, true);
  const user = {
    ...admin,
    id: "20000000-0000-4000-8000-000000000002",
    name: "Casey",
    email: "casey@example.test",
    isAdministrator: false,
    createdAt: "2026-03-01T00:00:00Z",
    oidcIdentities: [],
    suspended: false,
    deactivatedAt: null as string | null,
  };
  const inactive = {
    ...user,
    id: "20000000-0000-4000-8000-000000000003",
    name: "Sam",
    email: "sam@example.test",
    deactivatedAt: "2026-03-02T00:00:00Z",
  };
  await page.route("**/api/admin/users", (route) =>
    route.fulfill({
      json: { users: [user, inactive], configuredOidcIssuer: null },
    }),
  );
  await page.route(`**/api/admin/users/${user.id}`, (route) => {
    const { suspension } = route.request().postDataJSON();
    expect(suspension.reason).toBe("Account review");
    user.suspended = suspension.suspended;
    user.deactivatedAt = user.suspended ? new Date().toISOString() : null;
    return route.fulfill({ json: user });
  });
  await page.goto("/admin/users");
  const row = page.getByRole("article").filter({ hasText: "Casey" });
  await expect(row).toBeVisible();
  for (const action of ["Suspend", "Restore"]) {
    if (action === "Suspend") {
      await row
        .getByRole("button", { name: "Actions for Casey" })
        .press("Enter");
      await page.getByRole("menuitem", { name: action }).press("Enter");
    } else {
      await row.getByRole("button", { name: action, exact: true }).click();
    }
    const dialog = page.getByRole("dialog");
    const confirm = dialog.getByRole("button", { name: action });
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel("Reason").fill("Account review");
    await confirm.click();
    await expect(dialog).toBeHidden();
    if (action === "Suspend") {
      await expect(row.getByText("Suspended", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Deactivated (1)" }).click();
      await expect(row).toHaveCount(0);
      await page.getByRole("button", { name: "Suspended (1)" }).click();
      await expect(page.getByText("Sam", { exact: true })).toHaveCount(0);
      await expect(row.getByRole("button", { name: "Reactivate" })).toHaveCount(
        0,
      );
    }
  }
  await expect(row.getByText("Active", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "All (2)" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(row.getByText("Suspended", { exact: true })).toHaveCount(0);
});

test("administrators can change registration unless the deployment sets it", async ({
  page,
}) => {
  await mockSession(page, true);
  let policy = { mode: "closed", revision: 0, source: "database" };
  await page.route("**/api/admin/auth/registration", (route) => {
    if (route.request().method() === "PUT") {
      const { mode, revision } = route.request().postDataJSON();
      expect(revision).toBe(policy.revision);
      policy = { mode, revision: revision + 1, source: "database" };
    }
    return route.fulfill({ json: policy });
  });
  await page.route("**/api/admin/auth/oidc", (route) =>
    route.fulfill({
      json: {
        source: "none",
        enabled: false,
        autoProvisionUsers: true,
        allowedEmailDomains: [],
        callbackUrl: "https://concord.example.org/api/auth/oidc/callback",
        httpsReady: true,
      },
    }),
  );
  await page.goto("/admin/auth");
  const mode = page.getByRole("combobox", { name: "Registration" });
  await expect(mode).toHaveValue("closed");
  const send = page.getByRole("button", { name: "Send invitation" });
  await expect(send).toHaveCount(0);
  let paused = false;
  let revision = 0;
  const pending: { id: string; email: string; createdAt: string }[] = [];
  await page.route("**/api/admin/invitations", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: { pending, paused, revision } });
    expect(route.request().postDataJSON()).toEqual({
      email: "guest@example.org",
    });
    pending.push({
      id: "20000000-0000-4000-8000-000000000002",
      email: "guest@example.org",
      createdAt: new Date().toISOString(),
    });
    return route.fulfill({ status: 204 });
  });
  await page.route("**/api/admin/invitations/policy", (route) => {
    expect(route.request().postDataJSON()).toEqual({
      paused: !paused,
      revision,
    });
    paused = !paused;
    revision++;
    return route.fulfill({ status: 204 });
  });
  await page.route(
    "**/api/admin/invitations/20000000-0000-4000-8000-000000000002",
    (route) => {
      expect(route.request().method()).toBe("DELETE");
      pending.pop();
      return route.fulfill({ status: 204 });
    },
  );
  await mode.selectOption("invitation-only");
  await expect(mode).toHaveValue("invitation-only");
  await page.getByLabel("Invite by email").fill("guest@example.org");
  await send.click();
  await expect(page.getByText("Invitation requested")).toBeVisible();
  const revoke = page.getByRole("button", { name: /Revoke/ });
  await expect(revoke).toBeVisible();
  await page.getByRole("button", { name: "Pause invitations" }).click();
  await expect(send).toBeDisabled();
  await revoke.click();
  await expect(revoke).toHaveCount(0);
  await page.getByRole("button", { name: "Resume invitations" }).click();
  await expect(send).toBeEnabled();
  await expect(revoke).toHaveCount(0);
  await page.reload();
  await expect(mode).toHaveValue("invitation-only");
  let signup = { paused: false, revision: 0 };
  await page.route("**/api/admin/auth/signup", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: signup });
    expect(route.request().postDataJSON()).toEqual({
      paused: !signup.paused,
      revision: signup.revision,
    });
    signup = { paused: !signup.paused, revision: signup.revision + 1 };
    return route.fulfill({ status: 204 });
  });
  await mode.selectOption("public");
  await page.getByRole("button", { name: "Pause signup" }).click();
  await expect(send).toBeEnabled();
  await page.reload();
  await page.getByRole("button", { name: "Resume signup" }).click();
  await expect(
    page.getByRole("button", { name: "Pause signup" }),
  ).toBeEnabled();
  await mode.selectOption("closed");
  await expect(mode).toHaveValue("closed");
  await expect(send).toHaveCount(0);
  policy.source = "environment";
  await page.reload();
  await expect(mode).toBeDisabled();
  await expect(mode).toHaveValue("closed");
});

test("public signup sends a verification link before asking for a password", async ({
  page,
}) => {
  await page.route("**/api/auth/signup", (route) =>
    route.fulfill({ json: { version: "database:2:0", oidc: true } }),
  );
  await page.route("**/api/auth/options", (route) =>
    route.fulfill({ json: { oidcEnabled: true } }),
  );
  const email = "guest@example.org";
  const token = "z".repeat(43);
  await page.route("**/api/auth/signup/request", (route) => {
    expect(route.request().postDataJSON()).toEqual({
      email,
      version: "database:2:0",
    });
    return route.fulfill({ status: 204 });
  });
  await page.route("**/api/auth/signup/verify", (route) => {
    expect(route.request().postDataJSON()).toEqual({
      email,
      token,
      name: "Guest",
      password: "private-password",
    });
    return route.fulfill({ status: 204 });
  });
  await page.goto("/login");
  await page
    .getByRole("button", { name: "Create an account" })
    .click({ timeout: 5000 });
  await expect(page.getByLabel("Password")).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Sign up with single sign-on" }),
  ).toHaveAttribute("href", "/api/auth/oidc/start?signup=database%3A2%3A0");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByRole("button", { name: "Send verification link" }).click();
  await expect(
    page.getByText("Check your email", { exact: true }),
  ).toBeVisible();
  await page.goto("about:blank");
  await page.goto(`/login#verify=${token}`);
  await page.getByLabel("Name", { exact: true }).fill("Guest");
  expect(page.url()).not.toContain(token);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password").fill("private-password");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});

test("the recipient confirms the invited address before signing in", async ({
  page,
}) => {
  const token = "a".repeat(43);
  await page.route("**/api/auth/options", (route) =>
    route.fulfill({ json: { oidcEnabled: false } }),
  );
  await page.route("**/api/auth/invitations/accept", (route) => {
    expect(route.request().postDataJSON()).toEqual({
      token,
      name: "Guest",
      email: "guest@example.org",
      password: "private-password",
    });
    return route.fulfill({ status: 204 });
  });
  await page.goto(`/login#invite=${token}`);
  await expect(
    page.getByRole("heading", { name: "Accept invitation" }),
  ).toBeVisible();
  expect(page.url()).not.toContain(token);
  await page.getByLabel("Name").fill("Guest");
  await page.getByLabel("Email").fill("guest@example.org");
  await page.getByLabel("Password").fill("private-password");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});

test("administrators find the build in System settings", async ({ page }) => {
  await mockSession(page, true);
  await page.goto("/");

  await openAccountSettings(page);
  const account = page.getByRole("main", { name: "Account settings" });
  await expect(account).toBeVisible();
  await expect(account.getByText("Web version", { exact: true })).toHaveCount(
    0,
  );
  await expect(account.getByText("Commit", { exact: true })).toHaveCount(0);

  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("menuitem", { name: "System settings" }).click();
  await expect(
    page.getByRole("heading", { name: "System settings" }),
  ).toBeVisible();
  const build = page.getByRole("region", { name: "Web build" });
  await expect(build.getByText("Version", { exact: true })).toBeVisible();
  await expect(build.getByText("Commit", { exact: true })).toBeVisible();
  await expect(build.getByText(webVersion, { exact: true })).toBeVisible();
  const expectedCommit =
    process.env.CONCORD_BUILD_COMMIT?.trim() ||
    /^(?:[a-f0-9]{40}|[a-f0-9]{64}|Unknown)$/;
  await expect(build.getByText(expectedCommit, { exact: true })).toBeVisible();
  await page.reload();
  await expect(build).toBeVisible();

  for (const [name, path] of [
    ["Authentication", "/admin/auth"],
    ["Users", "/admin/users"],
  ] as const) {
    await page.getByRole("link", { name, exact: true }).click();
    await expect(page).toHaveURL(path);
    const systemSettings = page.getByRole("link", { name: "System settings" });
    await systemSettings.click();
    await expect(build).toBeVisible();
    await expect(systemSettings).toHaveAttribute("aria-current", "page");
  }

  await page.getByRole("link", { name: "Back to workspaces" }).click();
  await page
    .getByRole("button", { name: "Search or jump to commands" })
    .click();
  await page.getByRole("option", { name: "System settings" }).click();
  await expect(build).toBeVisible();

  await page.getByRole("link", { name: "Back to workspaces" }).click();
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("option", { name: "System settings" }).click();
  await expect(build).toBeVisible();
});

test("non-administrators cannot open System settings", async ({ page }) => {
  await mockSession(page, false);
  await page.goto("/admin/settings");
  await expect(page).toHaveURL("/");
  await page.getByRole("button", { name: "Account menu" }).click();
  await expect(
    page.getByRole("menuitem", { name: "System settings" }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "Search or jump to commands" })
    .click();
  await expect(
    page.getByRole("option", { name: "System settings" }),
  ).toHaveCount(0);
  for (const path of ["/admin/auth", "/admin/users"]) {
    await page.goto(path);
    await expect(page.getByRole("main").getByRole("alert")).toContainText(
      "Administrator access is required",
    );
    await expect(
      page.getByRole("link", { name: "System settings" }),
    ).toHaveCount(0);
  }
});

for (const { reason, status, destination } of [
  { reason: "administrator access is revoked", status: 200, destination: "/" },
  { reason: "the session expires", status: 401, destination: "/login" },
]) {
  test(`System settings closes when ${reason}`, async ({ page }) => {
    const user = await mockSession(page, true);
    await page.goto("/admin/settings");
    const build = page.getByRole("region", { name: "Web build" });
    await expect(build).toBeVisible();

    await page.route("**/api/session", (route) =>
      route.fulfill({
        status,
        json:
          status === 401
            ? {}
            : {
                user: { ...user, isAdministrator: false },
                impersonation: null,
              },
      }),
    );
    await page.clock.install();
    await page.clock.fastForward(11_000);
    const refreshed = page.waitForResponse("**/api/session");
    await page.evaluate(() =>
      window.dispatchEvent(new Event("visibilitychange")),
    );
    expect((await refreshed).status()).toBe(status);
    await expect(page).toHaveURL(destination);
    await expect(build).toHaveCount(0);
  });
}
