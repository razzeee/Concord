import { expect, test } from "@playwright/test";
import { workspaceNavigation } from "./workspace-navigation";

const WORKSPACE_ID = "11111111-2222-4333-8444-555555555555";
const BASE = `/api/workspaces/${WORKSPACE_ID}`;

function createWorkspacePayload(role: "admin" | "product_owner" | "viewer") {
  return {
    id: WORKSPACE_ID,
    name: "Acme Product",
    slug: "acme-product",
    role,
    capabilities: ["core", "product"],
    actions:
      role === "admin"
        ? [
            "workspace.view",
            "workspace.setup",
            "members.manage",
            "repositories.manage",
            "product.use",
          ]
        : role === "product_owner"
          ? ["workspace.view", "product.use"]
          : ["workspace.view"],
    contextPublicationMode: "forgejo_review",
    archivedAt: null,
  };
}

test.describe("Workspace Import", () => {
  test("verifies entry points (Overview callout + dismiss, Sources, Stories, Cmd+K) and RBAC section gating", async ({
    page,
  }) => {
    let role: "admin" | "product_owner" | "viewer" = "admin";

    await page.route(
      (u) => u.pathname.startsWith("/api/"),
      async (route) => {
        const url = new URL(route.request().url());
        const path = url.pathname;
        if (path === `${BASE}/events`) {
          return route.fulfill({ contentType: "text/event-stream", body: "" });
        }
        const map: Record<string, unknown> = {
          "/api/session": {
            user: {
              id: "00000000-0000-4000-8000-000000000001",
              name: "Admin User",
              email: "admin@example.com",
              isAdministrator: true,
            },
          },
          "/api/account/theme": { themePreference: "system" },
          "/api/workspaces": [createWorkspacePayload(role)],
          [`${BASE}/artifacts`]: { artifacts: [] },
          [`${BASE}/stories/drafts`]: { drafts: [] },
          [`${BASE}/drafts`]: { drafts: [] },
          [`${BASE}/prompts`]: { prompts: [] },
          [`${BASE}/pull-requests`]: { pullRequests: [] },
          [`${BASE}/penpot/sources`]: { sources: [] },
          [`${BASE}/analysis-sessions`]: { sessions: [] },
          [`${BASE}/workbench/threads`]: [],
          [`${BASE}/agents`]: [],
          [`${BASE}/command-access-policy`]: {
            destinations: [],
            secretNames: [],
          },
          [`${BASE}/repositories`]: [
            {
              id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
              workspaceId: WORKSPACE_ID,
              kind: "primary_application",
              url: "http://forgejo:3000/concord/app.git",
              ref: "main",
              status: "current",
              revision: "1".repeat(40),
              sourceTimestamp: new Date().toISOString(),
              synchronizedAt: new Date().toISOString(),
              errorCode: null,
              provider: { fullName: "concord/app", defaultBranch: "main" },
            },
          ],
          [`${BASE}/forgejo`]: {
            id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
            workspaceId: WORKSPACE_ID,
            baseUrl: "http://forgejo:3000",
            account: { id: 1, username: "concord" },
            status: "current",
            errorCode: null,
            credentialConfigured: true,
            generation: 1,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
          [`${BASE}/imports`]: { imports: [] },
          [`${BASE}/imports/code/preflight`]: {
            ready: true,
            state: "seed_only",
            reason: null,
            repositoryId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            repositoryFullName: "concord/app",
            defaultBranch: "main",
            seedRevision: "1".repeat(40),
            branchCount: 1,
            tagCount: 0,
          },
        };
        return route.fulfill({ json: map[path] ?? [] });
      },
    );

    await page.goto("/acme-product");
    const navigation = await workspaceNavigation(page);
    await expect(
      navigation.getByRole("link", { name: "Import", exact: true }),
    ).toHaveCount(0);
    const callout = page.getByTestId("import-onboarding-callout");
    await callout.getByRole("link", { name: "Open import" }).click();
    await expect(page).toHaveURL(/\/repositories\/import$/);
    await page.goBack();
    await callout.getByRole("button", { name: "Dismiss" }).click();
    await expect(callout).toHaveCount(0);
    await navigation
      .getByRole("link", { name: "Sources", exact: true })
      .click();
    await page.getByRole("link", { name: /Import existing sources/i }).click();
    await expect(page).toHaveURL(/\/repositories\/import$/);
    await page.getByRole("link", { name: "Back to Sources" }).click();
    await expect(page).toHaveURL(/\/repositories$/);

    await page.goto(`/acme-product/product`);
    await page.getByRole("link", { name: /Import stories/i }).click();
    await expect(page).toHaveURL(/\/repositories\/import$/);

    for (const name of ["Import code", "Import stories"]) {
      await page.getByRole("link", { name: "Back to Sources" }).click();
      await page.keyboard.press("Control+k");
      await page.getByRole("option", { name, exact: true }).click();
      await expect(page).toHaveURL(/\/repositories\/import$/);
    }

    role = "product_owner";
    await page.goto(`/acme-product/import`);
    await expect(page).toHaveURL(/\/repositories\/import$/);
    await expect(page).toHaveTitle(/^Import · /);
    await workspaceNavigation(page);
    await expect(
      navigation.getByRole("link", { name: "Sources", exact: true }),
    ).toHaveAttribute("href", "/acme-product/repositories/import");
    await expect(
      page.getByText("Import Stories", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText("Import Code", { exact: true })).toHaveCount(0);

    role = "viewer";
    await page.goto("/acme-product");
    await workspaceNavigation(page);
    await expect(
      navigation.getByRole("link", { name: "Sources", exact: true }),
    ).toHaveCount(0);
  });

  test("handles destructive Code replace confirmation, Story import with warnings/PR link, cancellation, and pre-filled retry with cleared tokens", async ({
    page,
  }) => {
    const imports: Array<Record<string, unknown>> = [
      {
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        workspaceId: WORKSPACE_ID,
        kind: "code",
        provider: "git",
        status: "failed",
        stage: "failed",
        sourceConfig: {
          sourceUrl: "https://github.com/acme/failed-repo.git",
          username: "octocat",
          replaceExisting: false,
        },
        progress: {},
        summary: {
          sourceUrl: "https://github.com/acme/failed-repo.git",
          pushStarted: false,
        },
        warnings: [],
        errorCode: "repository_unavailable",
        errorMessage: "Could not clone repository",
        createdByUserId: "00000000-0000-4000-8000-000000000001",
        createdAt: new Date().toISOString(),
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        cancelRequestedAt: null,
        applicationIndexStatus: null,
        applicationIndexErrorCode: null,
      },
    ];

    let pollCount = 0;

    await page.route(
      (u) => u.pathname.startsWith("/api/"),
      async (route) => {
        const req = route.request();
        const path = new URL(req.url()).pathname;
        if (path === `${BASE}/events`) {
          return route.fulfill({ contentType: "text/event-stream", body: "" });
        }
        if (path === `${BASE}/imports/code` && req.method() === "POST") {
          const body = req.postDataJSON() as Record<string, unknown>;
          expect(body.replaceExisting).toBe(true);
          const created = {
            id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
            workspaceId: WORKSPACE_ID,
            kind: "code",
            provider: "git",
            status: "succeeded",
            stage: "completed",
            sourceConfig: { sourceUrl: body.sourceUrl, replaceExisting: true },
            progress: { branchCount: 3, tagCount: 2 },
            summary: {
              sourceUrl: body.sourceUrl,
              defaultBranch: "main",
              branchCount: 3,
              tagCount: 2,
              revision: "a".repeat(40),
              sourceGeneration: 2,
            },
            warnings: [],
            errorCode: null,
            errorMessage: null,
            createdByUserId: "00000000-0000-4000-8000-000000000001",
            createdAt: new Date().toISOString(),
            startedAt: new Date().toISOString(),
            finishedAt: new Date().toISOString(),
            cancelRequestedAt: null,
            applicationIndexStatus: "failed",
            applicationIndexErrorCode: "snapshot_too_large",
          };
          imports.unshift(created);
          return route.fulfill({ status: 202, json: created });
        }
        if (path === `${BASE}/imports/stories` && req.method() === "POST") {
          const body = req.postDataJSON() as Record<string, unknown>;
          const created = {
            id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
            workspaceId: WORKSPACE_ID,
            kind: "stories",
            provider: body.provider,
            status: "running",
            stage: "fetching_issues",
            sourceConfig: {
              repository: body.repository,
              baseUrl: body.baseUrl,
            },
            progress: { fetchedCount: 12 },
            summary: null,
            warnings: [],
            errorCode: null,
            errorMessage: null,
            createdByUserId: "00000000-0000-4000-8000-000000000001",
            createdAt: new Date().toISOString(),
            startedAt: new Date().toISOString(),
            finishedAt: null,
            cancelRequestedAt: null,
            applicationIndexStatus: null,
            applicationIndexErrorCode: null,
          };
          imports.unshift(created);
          return route.fulfill({ status: 202, json: created });
        }
        if (
          path ===
            `${BASE}/imports/dddddddd-dddd-4ddd-8ddd-dddddddddddd/cancel` &&
          req.method() === "POST"
        ) {
          const target = imports.find(
            (i) => i.id === "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
          );
          if (target) {
            target.cancelRequestedAt = new Date().toISOString();
            target.status = "cancelled";
            target.stage = "cancelled";
          }
          return route.fulfill({ status: 200, json: target });
        }
        if (path === `${BASE}/imports` && req.method() === "GET") {
          pollCount += 1;
          const runningStory = imports.find(
            (i) =>
              i.id === "dddddddd-dddd-4ddd-8ddd-dddddddddddd" &&
              i.status === "running",
          );
          if (runningStory && pollCount >= 3) {
            runningStory.status = "succeeded";
            runningStory.stage = "completed";
            runningStory.summary = {
              provider: "github",
              publicationMode: "forgejo_review",
              importedFeatureCount: 1,
              importedStoryCount: 11,
              skippedExistingCount: 2,
              warningCount: 1,
              pullRequestNumber: 14,
              pullRequestUrl: "http://forgejo:3000/concord/context/pulls/14",
            };
            runningStory.warnings = [
              {
                externalId: "#99",
                code: "missing_parent_feature",
                message:
                  "Parent feature #10 was not found; imported as an unlinked story.",
              },
            ];
          }
          return route.fulfill({ json: { imports } });
        }
        if (path === `${BASE}/imports/code/preflight`) {
          return route.fulfill({
            json: {
              ready: true,
              state: "has_existing_commits",
              reason: null,
              repositoryId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
              repositoryFullName: "concord/app",
              defaultBranch: "main",
              seedRevision: "1".repeat(40),
              branchCount: 2,
              tagCount: 1,
            },
          });
        }
        const map: Record<string, unknown> = {
          "/api/session": {
            user: {
              id: "00000000-0000-4000-8000-000000000001",
              name: "Admin User",
              email: "admin@example.com",
              isAdministrator: true,
            },
          },
          "/api/account/theme": { themePreference: "system" },
          "/api/workspaces": [createWorkspacePayload("admin")],
        };
        return route.fulfill({ json: map[path] ?? [] });
      },
    );

    await page.goto(`/acme-product/repositories/import`);

    await expect(
      page.getByText(/Failure occurred before pushing/i),
    ).toBeVisible();
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(page.locator("#code-source-url")).toHaveValue(
      "https://github.com/acme/failed-repo.git",
    );
    await expect(page.locator("#code-username")).toHaveValue("octocat");
    await expect(page.locator("#code-token")).toHaveValue("");

    const codeSubmit = page.getByRole("button", {
      name: /Replace & import code/i,
    });
    await expect(codeSubmit).toBeDisabled();
    await page.locator("#code-token").fill("ghp_ephemeral_code_token");
    await page.getByRole("checkbox").click();
    await expect(codeSubmit).toBeEnabled();
    await codeSubmit.click();

    await expect(page.locator("#code-token")).toHaveValue("");
    await expect(
      page.getByText(/exceeds size limit \(code import succeeded\)/i),
    ).toBeVisible();

    await page.locator("#story-repo").fill("acme/app");
    await page.locator("#story-token").fill("ghp_ephemeral_story_token");
    await page.getByRole("button", { name: "Start story import" }).click();
    await expect(page.locator("#story-token")).toHaveValue("");

    await expect(
      page.getByRole("link", { name: /Review Pull Request #14/i }),
    ).toBeVisible({
      timeout: 10_000,
    });
    await page.getByRole("button", { name: /1 warning/i }).click();
    await expect(
      page.getByText(/Parent feature #10 was not found/i),
    ).toBeVisible();

    pollCount = 0;
    await page.locator("#story-repo").fill("acme/cancel-me");
    await page.locator("#story-token").fill("ghp_cancel_token");
    await page.getByRole("button", { name: "Start story import" }).click();
    await expect(page.locator("#story-token")).toHaveValue("");
    const cancelBtn = page.getByRole("button", { name: "Cancel" }).first();
    await expect(cancelBtn).toBeVisible();
    await cancelBtn.click();
    await expect(
      page.getByText("cancelled", { exact: true }).first(),
    ).toBeVisible();
  });
});
