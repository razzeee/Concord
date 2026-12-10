import { expect, test } from "@playwright/test";
import { workspaceNavigation } from "./workspace-navigation";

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
  await page.route("**/api/**", async (route) => {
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
  await page.route("**/api/**", async (route) => {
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
  await page
    .getByRole("button", { name: "Search or jump to commands" })
    .click();
  await page.getByRole("dialog").getByRole("combobox").fill("Documents");
  await page.getByRole("option", { name: "Documents", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Documents", exact: true }),
  ).toBeVisible();
});
