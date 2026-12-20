import { expect, test, type Page } from "@playwright/test";
import { expectContrast } from "./contrast";
import { workspaceNavigation } from "./workspace-navigation";

for (const tab of ["Stories", "Documents"]) {
  test(`workspace navigation selects ${tab} for ${tab === "Stories" ? "a restored Story" : "a saved Requirement"}`, async ({
    page,
  }) => {
    const workspaceId = "2ec2e12b-826b-4eb8-a51b-49912c035be1";
    const id = "2ec2e12b-826b-4eb8-a51b-49912c035be2";
    const email = "author@example.com";
    const story = tab === "Stories";
    const edit = {
      requestId: id,
      existing: true,
      baseRevision: "a".repeat(40),
      path: `context/product/${story ? "stories" : "requirements"}/refund-limit.md`,
      artifact: {
        id: "refund-limit",
        type: story ? "story" : "requirement",
        title: "Refund limit",
        status: "proposed",
        owners: [email],
        capabilities: ["product"],
        relationships: [],
        markdown:
          "## Description\n\nLimit refunds to the amount paid.\n\n## Acceptance criteria\n\nShow the limit.",
      },
    };
    if (story)
      await page.addInitScript(
        ({ key, edit, copyId }) => {
          const mapping = `concord:story-copy:${edit.requestId}`;
          if (!sessionStorage.getItem(mapping)) {
            sessionStorage.setItem(mapping, copyId);
            localStorage.setItem(
              key + copyId,
              JSON.stringify({ edit, savedAt: Date.now() }),
            );
          }
          const setItem = Storage.prototype.setItem;
          Storage.prototype.setItem = function (name, value) {
            if (
              name === key.replace("concord:", "werkli:") + copyId ||
              name === `werkli:story-copy:${edit.requestId}`
            )
              throw new DOMException("Storage full", "QuotaExceededError");
            setItem.call(this, name, value);
          };
        },
        {
          key: `concord:context-edit:1:${workspaceId}:${encodeURIComponent(email)}:`,
          copyId: crypto.randomUUID(),
          edit,
        },
      );
    const base = `/api/workspaces/${workspaceId}`;
    const responses: Record<string, unknown> = {
      "/api/session": {
        user: { id: crypto.randomUUID(), name: "Author", email },
      },
      "/api/workspaces": [
        {
          id: workspaceId,
          slug: "shop",
          name: "Shop",
          roles: ["admin"],
          capabilities: ["core", "product"],
          actions: ["workspace.view", "product.use"],
          contextPublicationMode: "direct",
        },
      ],
      [`${base}/repositories`]: [
        {
          kind: "context",
          status: "current",
          url: "https://git.example/context",
          revision: edit.baseRevision,
        },
      ],
      [`${base}/artifacts`]: { artifacts: [] },
      [`${base}/artifact`]: {
        artifact: { ...edit.artifact, path: edit.path },
        indexedRevision: edit.baseRevision,
      },
      [`${base}/drafts/2`]: {
        ...edit,
        id,
        workspaceId,
        number: 2,
        status: "draft",
        updatedAt: "2026-01-01T00:00:00.000Z",
        savedBy: email,
      },
    };
    await page.route("/api/**", (route) =>
      route.fulfill({
        json: responses[new URL(route.request().url()).pathname] ?? [],
      }),
    );
    await page.goto(
      story ? `/shop/changes/${id}?restore=true` : "/shop/drafts/2",
    );
    if (story) {
      const description = page.getByLabel("Description", { exact: true });
      await expect(description).toHaveValue(/Limit refunds/);
      await description.fill("Refund the original amount.");
      await page.reload();
      await expect(description).toHaveValue("Refund the original amount.");
    } else await expect(page.getByText(/Last saved by/)).toBeVisible();
    const navigation = await workspaceNavigation(page);
    await expect(navigation.locator("[aria-current]")).toHaveAccessibleName(
      tab,
    );
    const toggle = page.getByRole("button", { name: /^Workspace navigation:/ });
    if (await toggle.isVisible()) await expect(toggle).toHaveText(tab);
  });
}

test("the overview retries missing decisions and shows a scheduled question only once", async ({
  page,
}) => {
  const id = "2ec2e12b-826b-4eb8-a51b-49912c035be1";
  const base = `/api/workspaces/${id}`;
  let outage = true;
  await page.route("/api/**", async (route) => {
    const { pathname, searchParams } = new URL(route.request().url());
    if (pathname === `${base}/events`)
      return route.fulfill({ contentType: "text/event-stream", body: "" });
    if (
      pathname === `${base}/workbench/threads` &&
      searchParams.has("active")
    ) {
      if (!searchParams.has("cursor"))
        return route.fulfill({
          headers: { "x-werkli-next-cursor": "older" },
          json: [
            {
              id: "idle",
              number: 9,
              status: "active",
              title: "Completed analysis",
              pendingQuestionCount: 0,
            },
          ],
        });
      if (outage)
        return route.fulfill({
          status: 503,
          json: { error: { message: "Unavailable" } },
        });
      return route.fulfill({
        json: [
          {
            id,
            number: 8,
            status: "active",
            title: "Confirm invoice schedule",
            pendingQuestionCount: 1,
          },
        ],
      });
    }
    const responses: Record<string, unknown> = {
      "/api/session": {
        user: { name: "Engineer", email: "engineer@example.com" },
      },
      "/api/account/theme": { themePreference: "system" },
      "/api/workspaces": [
        {
          id,
          slug: "billing",
          name: "Billing",
          roles: ["engineer"],
          capabilities: ["core"],
          actions: ["workspace.view", "engineering.use", "schedules.manage"],
        },
      ],
      [`${base}/schedules`]: {
        schedules: [
          {
            id,
            name: "Invoice run",
            needsAttention: true,
            attentionKind: "question",
            attentionThreadId: id,
          },
        ],
      },
      [`${base}/artifacts`]: { artifacts: [] },
      [`${base}/penpot/sources`]: { sources: [] },
      [`${base}/pull-requests`]: { pullRequests: [] },
      [`${base}/analysis-sessions`]: { sessions: [] },
    };
    return route.fulfill({ json: responses[pathname] ?? [] });
  });
  await page.goto("/billing");
  await expect(
    page.getByRole("button", { name: "Retry threads" }),
  ).toBeVisible();
  await expect(page.getByText(/all caught up/)).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: /Active threads/ }),
  ).toContainText("Unavailable");
  outage = false;
  await page.getByRole("button", { name: "Retry threads" }).click();
  await expect(
    page.getByRole("link", { name: /Confirm invoice schedule/ }),
  ).toHaveAttribute("href", "/billing/workbench/8");
  await expect(page.getByText("Invoice run")).toHaveCount(0);
  await expect(page.getByText("Recent threads")).toBeVisible();
  await expect(
    page.getByRole("link", { name: /Active threads/ }),
  ).toContainText("2");
});

async function readerWorkspaces(page: Page, signedIn: boolean) {
  const session = {
    user: {
      name: "Reader",
      email: "reader@example.com",
      themePreference: "system",
    },
  };
  await page.route("/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/auth/login") {
      signedIn = true;
      return route.fulfill({ json: session });
    }
    if (path === "/api/session")
      return signedIn
        ? route.fulfill({ json: session })
        : route.fulfill({ status: 401, json: { message: "Sign in" } });
    if (path === "/api/workspaces")
      return route.fulfill({
        json: ["Billing", "Orders"].map((name) => ({
          name,
          slug: name.toLowerCase(),
          id: name,
          roles: ["viewer"],
          capabilities: ["core"],
          actions: ["workspace.view"],
        })),
      });
    if (path.endsWith("/artifacts"))
      return route.fulfill({
        json: {
          artifacts: [],
          sourceStatus: "current",
          indexStatus: "current",
        },
      });
    return route.fulfill({ json: [] });
  });
  return session.user;
}

test("password sign-in returns to the requested workspace and document filters", async ({
  page,
}) => {
  const reader = await readerWorkspaces(page, false);
  await page.goto("/billing/artifacts?q=refund");
  await expect(page).toHaveTitle("Sign in · Werkli");
  await page
    .getByRole("img", { name: "Werkli" })
    .evaluate((image: HTMLImageElement) => image.decode());
  await page.getByLabel("Email").fill(reader.email);
  await page.getByLabel("Password").fill("reader-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === "/billing/artifacts" &&
      url.searchParams.get("q") === "refund",
  );
  await expect(
    page.getByRole("searchbox", { name: "Search documents" }),
  ).toHaveValue("refund");
  await page.getByRole("link", { name: "Werkli", exact: true }).click();
  await expect(page).toHaveURL("/");
});

test("keyboard users can bypass workspace navigation and tab out of the expanded menu", async ({
  page,
}) => {
  await readerWorkspaces(page, true);
  await page.goto("/billing/artifacts");
  const published = page.getByRole("tab", { name: /Published/ });
  await expect(published).toBeVisible();
  await page.getByRole("button", { name: "Account menu" }).focus();
  await page.keyboard.press("Tab");
  const skip = page.getByRole("button", { name: "Skip to workspace content" });
  await expect(skip).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main", { name: "Documents" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(published).toBeFocused();

  await page.setViewportSize({ width: 320, height: 400 });
  const nav = await workspaceNavigation(page);
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth,
    ),
  ).toBe(true);
  await nav.getByRole("link").last().focus();
  await page.keyboard.press("Tab");
  await expect(nav).toBeHidden();
  await expect(published).toBeFocused();
  await expect(published).toBeInViewport({ ratio: 1 });
});

test("the command palette respects shortcut modifiers and restores focus on dismissal", async ({
  page,
}) => {
  await readerWorkspaces(page, true);
  await page.goto("/billing/artifacts");
  const search = page.getByRole("searchbox", { name: "Search documents" });
  await search.focus();
  const dialog = page.getByRole("dialog", { name: "Command Palette" });
  await page.keyboard.press("Control+Shift+k");
  await expect(search).toBeFocused();
  await page.keyboard.down("Control");
  await page.keyboard.down("k");
  await expect(dialog.getByRole("combobox")).toBeFocused();
  await page.keyboard.down("k");
  await page.keyboard.up("k");
  await page.keyboard.up("Control");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(search).toBeFocused();

  const trigger = page.getByRole("button", {
    name: "Search or jump to",
  });
  await trigger.press("Enter");
  const close = dialog.getByRole("button", { name: "Close" });
  await expectContrast(close, "color", 3);
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(trigger).toBeFocused();
});

test("narrow navigation keeps labels after collapsing the sidebar and closes on Escape or selection", async ({
  page,
}) => {
  await readerWorkspaces(page, true);
  await page.setViewportSize({ width: 1024, height: 720 });
  await page.goto("/billing/artifacts");
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await page.setViewportSize({ width: 360, height: 640 });
  const toggle = page.getByRole("button", {
    name: "Workspace navigation: Documents",
  });
  const nav = await workspaceNavigation(page);
  await expect(nav.getByText("Documents")).toBeVisible();
  await nav.getByText("Code").focus();
  await page.keyboard.press("Escape");
  await expect(toggle).toBeFocused();
  await expect(nav).toBeHidden();
  await page.keyboard.press("Enter");
  await nav.getByRole("link").last().focus();
  await page.keyboard.press("Tab");
  await expect(nav).toBeHidden();
  await toggle.press("Enter");
  await nav.getByText("Documents").click();
  await expect(nav).toBeHidden();
  await expect(toggle).toBeFocused();
  const documentsUrl = page.url();
  const switcher = page.getByRole("button", {
    name: "Switch workspace: Billing",
  });
  await switcher.press("Enter");
  await page.getByRole("menuitem", { name: /Orders/ }).click();
  await expect(page).toHaveURL("/orders");
  await page.goBack();
  await expect(page).toHaveURL(documentsUrl);
  await expect(toggle).toBeVisible();
  await expect(nav).toBeHidden();
  await page.goForward();
  await expect(page).toHaveURL("/orders");
  await expect(nav).toBeHidden();
  await page.goBack();
  await expect(page).toHaveURL(documentsUrl);
  await page.setViewportSize({ width: 1024, height: 720 });
  await switcher.press("Enter");
  await page.keyboard.press("Escape");
  await expect(switcher).toBeFocused();
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await expect(nav.getByText("Documents")).toBeVisible();
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog").getByRole("combobox").fill("Orders");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL("/orders");
});

test("replayed setup failures can be retried after an earlier recovery", async ({
  page,
}) => {
  const id = "2ec2e12b-826b-4eb8-a51b-49912c035be1";
  const base = `/api/workspaces/${id}`;
  const threadId = "67185429-5fa8-4529-be4c-91b54c85f719";
  const events = [
    "workspace.provisioning_failed",
    "workspace.provisioning_retry_requested",
    "workspace.provisioning_failed",
  ];
  await page.route("/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === `${base}/events`) {
      const body = events
        .map(
          (type, i) =>
            `event: ${type}\ndata: ${JSON.stringify({ id: i + 1, workspaceId: id, type, payload: {} })}\n\n`,
        )
        .join("");
      return route.fulfill({ contentType: "text/event-stream", body });
    }
    if (path === `/api/system/workspaces/${id}/provisioning/retry`) {
      events.push("workspace.provisioning_retry_requested", "workspace.ready");
      return route.fulfill({ status: 202, json: { workspaceId: id } });
    }
    const responses: Record<string, unknown> = {
      "/api/session": {
        user: {
          name: "Operator",
          email: "operator@example.com",
          isAdministrator: true,
        },
      },
      "/api/account/theme": { themePreference: "system" },
      "/api/workspaces": [
        {
          id,
          slug: "operations",
          name: "Operations",
          roles: ["engineer"],
          capabilities: ["core"],
          actions: ["workspace.view", "reviews.manage"],
        },
      ],
      [`${base}/artifacts`]: { artifacts: [] },
      [`${base}/pull-requests`]: { pullRequests: [] },
      [`${base}/penpot/sources`]: { sources: [] },
      [`${base}/workbench/threads`]: [],
      [`${base}/workbench/threads/${threadId}`]: {
        thread: { id: threadId, number: 31 },
      },
      [`${base}/analysis-sessions`]: {
        sessions: [
          {
            id: "pending",
            status: "waiting_for_approval",
            instruction: "Review the older thread",
            origin: { kind: "task", taskId: `workbench:${threadId}` },
          },
        ],
      },
    };
    return route.fulfill({ json: responses[path] ?? [] });
  });
  await page.goto("/operations");
  const toggle = page.getByRole("button", {
    name: "Workspace navigation: Overview",
  });
  if (await toggle.isVisible())
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
  const navigation = await workspaceNavigation(page);
  await expect(
    navigation.getByRole("link", { name: "Documents" }),
  ).toHaveAttribute("href", /\/artifacts/);
  await expect(page.locator(`a[href$="/modules/design"]`)).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: /Review the older thread/ }),
  ).toHaveAttribute("href", "/operations/workbench/31");
  const retry = page.getByRole("button", { name: "Retry setup" });
  await Promise.all([
    page.waitForResponse(
      (response) =>
        response.url().endsWith("/provisioning/retry") &&
        response.status() === 202,
    ),
    retry.click(),
  ]);
  await page.reload();
  await workspaceNavigation(page);
  await expect(navigation).toBeVisible();
  await expect(retry).toHaveCount(0);
  await expect(
    navigation.getByRole("link", { name: "Analysis sessions" }),
  ).toHaveCount(0);
});

test("opens empty Documents and Code collections from workspace navigation and global search", async ({
  page,
}) => {
  const id = "2ec2e12b-826b-4eb8-a51b-49912c035be1";
  const base = `/api/workspaces/${id}`;
  await page.route("/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const responses: Record<string, unknown> = {
      "/api/session": { user: { name: "Viewer", email: "viewer@example.com" } },
      "/api/workspaces": [
        {
          id,
          slug: "empty-workspace",
          name: "Empty workspace",
          roles: ["viewer"],
          capabilities: ["core"],
          actions: ["workspace.view"],
        },
      ],
      [`${base}/artifacts`]: {
        artifacts: [],
        indexStatus: "current",
        sourceStatus: "current",
      },
      [`${base}/code`]: {
        files: [],
        fileMatchCount: 0,
        indexStatus: "current",
        sourceStatus: "current",
        indexedRevision: "a".repeat(40),
        repository: { url: "https://git.example/app", ref: "main" },
        coverage: { indexedFileCount: 0, excludedFileCount: 0 },
      },
    };
    return route.fulfill({ json: responses[path] ?? [] });
  });
  await page.goto("/empty-workspace/artifacts/");
  await expect(
    page.getByRole("heading", { name: "Documents", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("No documents match")).toBeVisible();
  await (
    await workspaceNavigation(page)
  )
    .getByRole("link", { name: "Code", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Code", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("No indexed files in this folder."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Search or jump to" }).click();
  await page.getByRole("dialog").getByRole("combobox").fill("Documents");
  await page.getByRole("option", { name: "Documents", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Documents", exact: true }),
  ).toBeVisible();
});
