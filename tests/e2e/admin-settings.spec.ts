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
        case "/api/admin/federation/pause":
          return route.fulfill({
            json: {
              paused: false,
              installationPaused: false,
              version: ":",
              changedBy: null,
            },
          });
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
  await page.getByRole("button", { name: "Needs review (1)" }).press("Enter");
  await expect(page.getByLabel("Decision reason")).toHaveValue(
    "Confirmed spam",
  );
  await uphold.click();
  await expect(page.getByText("No reports need review.")).toBeVisible();
  await page.getByRole("button", { name: "All (1)" }).click();
  await expect(page.getByText("Confirmed spam")).toBeVisible();
  await expect(uphold).toHaveCount(0);
});

test("operators block and restore a domain from Reports", async ({ page }) => {
  const user = await mockSession(page, true);
  let paused = false;
  const saving = Promise.withResolvers<void>();
  let stale = true;
  await page.route("**/api/admin/federation/pause", async (route) => {
    if (route.request().method() === "PUT") {
      expect(route.request().postDataJSON()).toEqual({
        paused: !paused,
        previous: String(paused),
      });
      await saving.promise;
      if (stale) {
        stale = false;
        return route.fulfill({
          status: 409,
          json: {
            error: {
              message:
                "Check the current federation settings before trying again.",
            },
          },
        });
      }
      paused = !paused;
    }
    return route.fulfill({
      json: {
        paused,
        installationPaused: paused,
        version: String(paused),
        changedBy: user.name,
      },
    });
  });
  await page.route("**/api/admin/reports", (route) =>
    route.fulfill({ json: [] }),
  );
  let version = 0;
  const target = "peer.example";
  await page.route("**/api/admin/federation/blocks", (route) => {
    if (route.request().method() === "PUT") {
      expect(route.request().postDataJSON()).toEqual({
        kind: "domain",
        target,
        previous: version,
        blocked: version === 0,
        reason: version ? "Reviewed" : "Spam",
      });
      version++;
    }
    return route.fulfill({
      json: {
        version,
        active:
          version === 1
            ? [{ scope: "installation", kind: "domain", target }]
            : [],
        history: version
          ? [
              {
                kind: "domain",
                target,
                actorId: user.id,
                name: user.name,
                blocked: version === 1,
                reason: version === 1 ? "Spam" : "Reviewed",
                at: new Date().toISOString(),
              },
            ]
          : [],
      },
    });
  });
  await page.goto("/admin/reports");
  const pauseButton = page.getByRole("button", { name: "Pause federation" });
  await pauseButton.press("Enter");
  await expect(page.getByRole("button", { name: "Saving…" })).toBeDisabled();
  saving.resolve();
  await expect(page.getByRole("alert")).toBeVisible();
  await pauseButton.click();
  const resumeButton = page.getByRole("button", { name: "Resume federation" });
  await expect(resumeButton).toBeEnabled();
  await resumeButton.click();
  await expect(pauseButton).toBeEnabled();
  await page.getByText("Installation blocks", { exact: true }).click();
  await page.getByLabel("Domain", { exact: true }).check();
  await page.getByLabel("Domain name").fill(target);
  await page.getByLabel("Reason").fill("Spam");
  await page.getByRole("button", { name: "Block domain" }).click();
  await page.getByText("Recent changes").click();
  await expect(page.getByText(/Ada blocked peer.example/)).toBeVisible();
  await page.getByRole("button", { name: "Unblock" }).click();
  await page.getByLabel("Reason").fill("Reviewed");
  await page.getByRole("button", { name: "Confirm unblock" }).click();
  await expect(page.getByText(/Ada unblocked peer.example/)).toBeVisible();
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
        callbackUrl: "https://werkli.example.org/api/auth/oidc/callback",
        httpsReady: true,
      },
    }),
  );
  let paused = false;
  let revision = 0;
  await page.route("**/api/admin/invitations", (route) => {
    expect(route.request().method()).toBe("GET");
    return route.fulfill({ json: { paused, revision } });
  });
  await page.route("**/api/admin/invitations/policy", (route) => {
    expect(route.request().method()).toBe("PUT");
    expect(route.request().postDataJSON()).toEqual({
      paused: !paused,
      revision,
    });
    paused = !paused;
    revision++;
    return route.fulfill({ status: 204 });
  });
  await page.goto("/admin/auth");
  const mode = page.getByRole("combobox", { name: "Registration" });
  await expect(mode).toHaveValue("closed");
  await expect(mode.locator("option")).toHaveText(["Closed", "Public"]);
  const pause = page.getByRole("button", { name: "Pause invitations" });
  const resume = page.getByRole("button", { name: "Resume invitations" });
  await pause.click();
  await expect(resume).toBeEnabled();
  await page.reload();
  await expect(mode).toHaveValue("closed");
  await resume.click();
  await expect(pause).toBeEnabled();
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
  await expect(page.getByLabel("Invite by email")).toHaveCount(0);
  await page.getByRole("button", { name: "Pause signup" }).click();
  await expect(
    page.getByRole("button", { name: "Resume signup" }),
  ).toBeEnabled();
  await expect(pause).toBeEnabled();
  await page.reload();
  await page.getByRole("button", { name: "Resume signup" }).click();
  await expect(
    page.getByRole("button", { name: "Pause signup" }),
  ).toBeEnabled();
  await mode.selectOption("closed");
  await expect(mode).toHaveValue("closed");
  await expect(pause).toBeEnabled();
  policy.source = "environment";
  await page.reload();
  await expect(mode).toBeDisabled();
  await expect(mode).toHaveValue("closed");
});

test("administrators preview the permanent handle for a new local user", async ({
  page,
}) => {
  const user = await mockSession(page, true);
  await page.route("**/api/auth/handle", (route) =>
    route.fulfill({ json: { handle: "guest", domain: "werkli.example.org" } }),
  );
  await page.route("**/api/admin/users", (route) => {
    if (route.request().method() === "POST") {
      expect(route.request().postDataJSON()).toMatchObject({
        handle: "guest_2",
        isAdministrator: false,
      });
      return route.fulfill({
        status: 201,
        json: {
          ...user,
          email: "guest@example.org",
          name: "Guest",
          isAdministrator: false,
        },
      });
    }
    return route.fulfill({ json: { users: [], configuredOidcIssuer: null } });
  });
  await page.goto("/admin/users");
  await page.getByRole("button", { name: "New user" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("@guest@werkli.example.org")).toBeVisible();
  await expect(dialog.getByText(/permanent.*Git history/)).toBeVisible();
  await dialog.getByLabel("Name", { exact: true }).fill("Guest");
  await dialog.getByLabel("Email", { exact: true }).fill("guest@example.org");
  await dialog.getByLabel("Initial password").fill("private-password");
  await dialog.getByLabel("Handle", { exact: true }).fill("guest_2");
  await expect(dialog.getByText("@guest_2@werkli.example.org")).toBeVisible();
  await dialog.getByRole("button", { name: "Create user" }).click();
  await expect(dialog).toHaveCount(0);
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
  let suggested = "guest";
  await page.route("**/api/auth/handle", (route) =>
    route.fulfill({
      json: { handle: suggested, domain: "werkli.example.org" },
    }),
  );
  await page.route("**/api/auth/signup/request", (route) => {
    expect(route.request().postDataJSON()).toEqual({
      email,
      version: "database:2:0",
    });
    return route.fulfill({ status: 204 });
  });
  await page.route("**/api/auth/signup/verify", (route) => {
    if (route.request().postDataJSON().handle === "guest") {
      suggested = "guest2";
      return route.fulfill({
        status: 409,
        json: {
          error: {
            code: "reserved_handle",
            message: "That handle is reserved. Choose another handle.",
            requestId: "taken",
          },
        },
      });
    }
    expect(route.request().postDataJSON()).toEqual({
      handle: "guest_3",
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
  const handle = page.getByLabel("Handle", { exact: true });
  await expect(handle).toHaveValue("guest");
  await expect(page.getByText("@guest@werkli.example.org")).toBeVisible();
  await expect(page.getByText(/permanent.*Git history/)).toBeVisible();
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByText(/That handle is reserved/)).toBeVisible();
  await page.getByRole("button", { name: "Suggest another" }).click();
  await expect(handle).toHaveValue("guest2");
  await handle.fill("guest_3");
  await expect(page.getByText("@guest_3@werkli.example.org")).toBeVisible();
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});

test("old account invitation links clear the token and show sign-in", async ({
  page,
}) => {
  const token = "a".repeat(43);
  await page.route("**/api/auth/options", (route) =>
    route.fulfill({ json: { oidcEnabled: false } }),
  );
  await page.route("**/api/auth/signup", (route) =>
    route.fulfill({ json: { version: null } }),
  );
  const posts: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/api/auth/"))
      posts.push(request.url());
  });
  await page.goto(`/login#invite=${token}`);
  await expect(page).toHaveURL("/login");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Create account" }),
  ).toHaveCount(0);
  expect(posts).toEqual([]);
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
    process.env.WERKLI_BUILD_COMMIT?.trim() ||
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
  await page.getByRole("button", { name: "Search or jump to" }).click();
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
  await page.getByRole("button", { name: "Search or jump to" }).click();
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
