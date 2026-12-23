import { expect, test } from "@playwright/test";
import { workspaceNavigation } from "./workspace-navigation";
import { mapExternalIssuesToContextBatch } from "../../apps/worker/src/imports/mapper";
import { parse } from "yaml";

const WORKSPACE_ID = "11111111-2222-4333-8444-555555555555";
const BASE = `/api/workspaces/${WORKSPACE_ID}`;

function createWorkspacePayload(role: "admin" | "product_owner" | "viewer") {
  return {
    id: WORKSPACE_ID,
    name: "Acme Product",
    slug: "acme-product",
    roles: [role],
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
    contextPublicationMode: "forge_review",
    archivedAt: null,
  };
}

test.describe("Workspace Import", () => {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`Sources shows exhausted Story reviews until recovery in ${colorScheme}`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      const deliveryId = "72c02d7e-91a6-4272-b929-087e25fb9a34";
      let recovered = false;
      await page.route("**/api/**", (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === `${BASE}/events`)
          return route.fulfill({ contentType: "text/event-stream", body: "" });
        if (path === `${BASE}/git-forge`)
          return route.fulfill({ status: 404, json: { error: "Not found" } });
        const responses: Record<string, unknown> = {
          "/api/session": {
            user: {
              id: WORKSPACE_ID,
              name: "Author",
              email: "author@example.com",
            },
          },
          "/api/workspaces": [createWorkspacePayload("admin")],
          [`${BASE}/git-forge/exhausted-reviews`]: recovered
            ? []
            : [{ provider: "github", deliveryId }],
        };
        return route.fulfill({ json: responses[path] ?? [] });
      });
      await page.goto("/acme-product/repositories");
      await expect(page.getByText(deliveryId, { exact: false })).toBeVisible();
      await expect(
        page.getByText(/redeliver the original signed webhook/i),
      ).toBeVisible();
      recovered = true;
      await page.reload();
      await expect(page.getByText(deliveryId, { exact: false })).toHaveCount(0);
    });
  }

  test("retries a failed history load before showing an empty history", async ({
    page,
  }) => {
    let unavailable = true;
    await page.route(
      (url) => url.pathname.startsWith("/api/"),
      (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === `${BASE}/imports` && unavailable) {
          return route.fulfill({ status: 503, json: { error: "Unavailable" } });
        }
        if (path === `${BASE}/events`)
          return route.fulfill({ contentType: "text/event-stream", body: "" });
        const responses: Record<string, unknown> = {
          "/api/session": {
            user: {
              id: WORKSPACE_ID,
              name: "Author",
              email: "author@example.com",
            },
          },
          "/api/workspaces": [createWorkspacePayload("product_owner")],
          [`${BASE}/imports`]: { imports: [] },
        };
        return route.fulfill({ json: responses[path] ?? [] });
      },
    );

    await page.goto("/acme-product/repositories/import");
    const empty = page.getByText(/No imports/);
    await expect(
      page.getByText("Could not load recent imports."),
    ).toBeVisible();
    await expect(empty).toHaveCount(0);
    unavailable = false;
    await page.getByRole("button", { name: "Retry loading imports" }).click();
    await expect(empty).toBeVisible();
  });

  for (const colorScheme of ["light", "dark"] as const) {
    test(`authors open editors directly and import from empty Stories in ${colorScheme}`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await page.route(
        (url) => url.pathname.startsWith("/api/"),
        (route) => {
          const path = new URL(route.request().url()).pathname;
          if (path === `${BASE}/events`)
            return route.fulfill({
              contentType: "text/event-stream",
              body: "",
            });
          const responses: Record<string, unknown> = {
            "/api/session": {
              user: {
                id: WORKSPACE_ID,
                name: "Author",
                email: "author@example.com",
              },
            },
            "/api/account/theme": { themePreference: "system" },
            "/api/workspaces": [createWorkspacePayload("product_owner")],
            [`${BASE}/repositories`]: [
              {
                kind: "context",
                url: "https://git.example/acme/context.git",
                revision: "a".repeat(40),
                status: "current",
              },
            ],
            [`${BASE}/artifacts`]: {
              artifacts: [],
              sourceStatus: "current",
              indexStatus: "current",
            },
            [`${BASE}/penpot/sources`]: { sources: [] },
            [`${BASE}/prompts`]: { prompts: [] },
            [`${BASE}/stories/drafts`]: { drafts: [] },
            [`${BASE}/drafts`]: { drafts: [] },
            [`${BASE}/imports`]: { imports: [] },
            [`${BASE}/analysis-sessions`]: { sessions: [] },
            [`${BASE}/pull-requests`]: { pullRequests: [] },
          };
          return route.fulfill({ json: responses[path] ?? [] });
        },
      );
      const overview = "/acme-product";
      const stories = `${overview}/product`;
      await page.goto(stories);
      await expect(page.getByText("No stories yet")).toBeVisible();
      const emptyImport = page.getByRole("link", { name: "Import stories" });
      await expect(emptyImport).toBeVisible();
      await emptyImport.click();
      await expect(page).toHaveURL(/\/repositories\/import$/);
      await page.goBack();
      await expect(page.getByText("No stories yet")).toBeVisible();
      const createStory = page.getByRole("button", {
        name: "New story",
        exact: true,
      });
      await expect(createStory).toHaveCount(1);
      await createStory.focus();
      await page.keyboard.press("Tab");
      await expect(
        page.getByRole("button", { name: "More story actions" }),
      ).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await expect(
        page.getByRole("menuitem", { name: "Import stories" }),
      ).toBeFocused();
      await expect(page.getByRole("menu")).toBeInViewport({ ratio: 1 });
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(/\/repositories\/import$/);
      await page.goBack();
      await expect(emptyImport).toBeVisible();
      async function runCommand(name: string) {
        await page.keyboard.press("Control+k");
        await page.getByRole("combobox", { name: /Search pages/ }).fill(name);
        await expect(
          page.getByRole("option", { name, exact: true }),
        ).toBeEnabled();
        await page.keyboard.press("Enter");
      }
      await runCommand("Import stories");
      await expect(page).toHaveURL(/\/repositories\/import$/);
      for (const [name, list, action] of [
        [
          "New document",
          `${overview}/artifacts`,
          page.getByRole("link", { name: "New document", exact: true }),
        ],
        ["New story", stories, createStory],
      ] as const) {
        const editor =
          name === "New story"
            ? page.getByLabel("Acceptance criteria", { exact: true })
            : page.getByLabel(/document type/i);
        await page.goto(overview);
        await expect(action).toBeVisible();
        await expect(action).toBeInViewport({ ratio: 1 });
        await action.click();
        await expect(editor).toBeEditable();
        await page.goto(list);
        const entries =
          name === "New story" ? [action] : [action.first(), action.last()];
        for (const entry of entries) {
          await expect(action).toHaveCount(entries.length);
          await entry.click();
          await expect(editor).toBeEditable();
          await page.goBack();
        }
        await runCommand(name);
        await expect(editor).toBeEditable();
      }
    });
  }

  test("recovers a reloaded Story review and follows direct publication through context indexing", async ({
    page,
  }) => {
    const reviewId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const directId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const batch = mapExternalIssuesToContextBatch(
      [
        {
          kind: "story",
          provider: "github",
          externalId: "#55",
          keyPrefix: "gh-55",
          title: "Refund a payment",
          externalUrl: "https://github.com/acme/direct/issues/55",
          bodyMarkdown: "Show the original payment.",
          status: "proposed",
          externalStatus: "open",
          labels: [],
          milestone: null,
          assignees: [
            { id: 17, name: "alice" },
            { id: 18, name: "unknown" },
          ],
          reporter: "pm",
          parentExternalId: null,
        },
      ],
      {
        storyOwner: "@admin@team.example",
        importingUser: WORKSPACE_ID,
        verifiedAccounts: new Map([[17, "@ada@team.example"]]),
        existingFiles: [],
        enabledCapabilities: ["core", "product"],
      },
    );
    const file = batch.files[0]!;
    const [, frontmatter, markdown] = file.content.split("---\n");
    const properties = parse(frontmatter!);
    const revision = "a".repeat(40);
    const context = {
      id: WORKSPACE_ID,
      kind: "context",
      url: "https://git.example/acme/context.git",
      ref: "main",
      revision,
      status: "current",
    };
    const common = {
      workspaceId: WORKSPACE_ID,
      kind: "stories",
      provider: "github",
      canCancel: false,
      progress: {},
      warnings: [],
    };
    const review = {
      ...common,
      id: reviewId,
      status: "running",
      stage: "publishing",
      canRecoverReview: false,
      sourceConfig: { repository: "acme/review" },
      summary: { publicationMode: "forge_review", commitSha: revision },
      errorCode: null as string | null,
    };
    const direct = {
      ...common,
      id: directId,
      status: "succeeded",
      stage: "completed",
      sourceConfig: { repository: "acme/direct" },
      warnings: batch.warnings,
      summary: { publicationMode: "direct", commitSha: revision },
      contextIndexStatus: "pending",
    };
    const posts: string[] = [];
    const reviewUrl = "https://git.example/acme/context/pulls/7";
    await page.route(
      (url) => url.pathname.startsWith("/api/"),
      async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (route.request().method() === "POST") {
          posts.push(path);
          if (path === `${BASE}/imports/stories`) {
            expect(route.request().postDataJSON().repository).toBe(
              "acme/review",
            );
            return route.fulfill({ status: 202, json: review });
          }
          if (path === `${BASE}/imports/${reviewId}/recover-review`) {
            expect(route.request().postData()).toBeNull();
            Object.assign(review, {
              canRecoverReview: false,
              status: "succeeded",
              stage: "completed",
              summary: {
                ...review.summary,
                pullRequestNumber: 7,
                pullRequestUrl: reviewUrl,
              },
            });
            return route.fulfill({ status: 204 });
          }
          if (path === `${BASE}/repositories/context/synchronize`) {
            direct.contextIndexStatus = "completed";
            return route.fulfill({ status: 202, json: context });
          }
        }
        if (path === `${BASE}/events`)
          return route.fulfill({ contentType: "text/event-stream", body: "" });
        if (path === `${BASE}/git-forge`)
          return route.fulfill({
            status: 404,
            json: { error: { code: "not_found" } },
          });
        const responses: Record<string, unknown> = {
          "/api/session": {
            user: {
              id: WORKSPACE_ID,
              name: "Admin",
              email: "admin@example.com",
            },
          },
          "/api/workspaces": [
            {
              ...createWorkspacePayload("admin"),
              contextPublicationMode: "direct",
            },
          ],
          [`${BASE}/repositories`]: [context],
          [`${BASE}/imports`]: { imports: [review, direct] },
          [`${BASE}/drafts`]: { drafts: [] },
          [`${BASE}/stories/drafts`]: { drafts: [] },
          [`${BASE}/analysis-sessions`]: { sessions: [] },
          [`${BASE}/pull-requests`]: { pullRequests: [] },
          [`${BASE}/member-identities`]: [
            { id: "reader", name: "Ada Jones", handle: "@ada@team.example" },
            { id: WORKSPACE_ID, name: "Admin", handle: "@admin@team.example" },
          ],
          [`${BASE}/artifact`]: {
            artifact: {
              ...properties,
              path: file.path,
              properties,
              authoritative: true,
              markdown,
              errors: [],
              links: [],
            },
            delivery: properties.delivery,
            deliveryHistory: [],
            indexedRevision: revision,
            sourceRevision: revision,
            indexStatus: "current",
            sourceStatus: "current",
            historical: false,
            backlinks: [],
            incomingRelationships: [],
            outgoingRelationships: [],
          },
          [`${BASE}/stories/${file.stableId}/browser-checks`]: {
            criteria: [],
            attempts: [],
          },
          [`${BASE}/imports/code/preflight`]: {
            ready: false,
            state: "not_ready",
          },
          [`${BASE}/artifacts`]: { artifacts: [], indexStatus: "current" },
        };
        return route.fulfill({ json: responses[path] ?? [] });
      },
    );

    const receiptUrl = "/acme-product/repositories/import";
    await page.goto(receiptUrl);
    const reviewReceipt = page.getByTestId(`import-run-${reviewId}`);
    const directReceipt = page.getByTestId(`import-run-${directId}`);
    await expect(reviewReceipt).toContainText("Publishing canonical context");
    await expect(
      reviewReceipt.getByRole("button", { name: "Cancel" }),
    ).toHaveCount(0);
    await expect(directReceipt).toContainText("waiting for context indexing");
    const history = page.getByRole("region", { name: "Recent imports" });
    await expect(history.getByRole("heading", { level: 3 })).toHaveText([
      /In progress\s*2/,
    ]);
    Object.assign(direct, {
      contextIndexStatus: "unavailable",
      missingContextIds: ["story-receipt"],
    });
    await page.reload();
    await expect(directReceipt).toContainText("story-receipt");
    await expect(history.getByRole("heading", { level: 3 })).toHaveText([
      /In progress\s*1/,
      /Needs attention\s*1/,
    ]);
    Object.assign(direct, { missingContextIds: null });
    await page.reload();
    await expect(
      directReceipt.getByRole("link", { name: "Check the context source" }),
    ).toHaveAttribute("href", "/acme-product/repositories#context");

    Object.assign(review, {
      status: "failed",
      stage: "failed",
      errorCode: "review_result_uncertain",
      canRecoverReview: true,
    });
    direct.contextIndexStatus = "failed";
    await page.reload();
    await expect(
      reviewReceipt.getByRole("button", { name: "Retry" }),
    ).toHaveCount(0);
    await page.getByLabel("Repository (owner/repo)").fill("acme/review");
    const token = page.getByLabel("One-time PAT / API token");
    await token.fill("unused-replay-token");
    await page.getByRole("button", { name: "Start story import" }).click();
    await expect(reviewReceipt).toBeFocused();
    await expect(token).toHaveValue("");
    await reviewReceipt
      .getByRole("button", { name: "Check for pull request" })
      .click();
    await expect(
      reviewReceipt.getByRole("link", { name: "Review Pull Request #7" }),
    ).toHaveAttribute("href", reviewUrl);
    await directReceipt.getByRole("button", { name: /1 warning/i }).click();
    await expect(directReceipt).toContainText(
      "No verified member match for unknown (18)",
    );
    await expect(directReceipt).toContainText("context indexing failed");
    await directReceipt
      .getByRole("link", { name: "Open the context source" })
      .click();
    await expect(page).toHaveURL(/repositories#context$/);
    await page
      .locator("#context")
      .getByRole("button", { name: "Synchronize" })
      .click();
    await expect
      .poll(() => posts)
      .toEqual([
        `${BASE}/imports/stories`,
        `${BASE}/imports/${reviewId}/recover-review`,
        `${BASE}/repositories/context/synchronize`,
      ]);

    await page.goto(receiptUrl);
    await page.reload();
    await expect(
      reviewReceipt.getByRole("link", { name: "Review Pull Request #7" }),
    ).toHaveAttribute("href", reviewUrl);
    await directReceipt.getByRole("link", { name: "Published" }).click();
    await expect(page.getByRole("tab", { name: /Stories/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page.goto(`/acme-product/artifacts/${file.path}`);
    await page.reload();
    await expect(page.getByText("Ada Jones", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("combobox", { name: "Delivery status" }),
    ).toHaveValue("not-started");
  });

  test("opens indexed Code and recovers the primary source from a reloaded import receipt", async ({
    page,
  }) => {
    const revision = "a".repeat(40);
    const newerRevision = "b".repeat(40);
    const primary = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      kind: "primary_application",
      url: "https://git.example/acme/app.git",
      ref: "main",
      revision,
      generation: 2,
      status: "current",
    };
    const run = {
      id: WORKSPACE_ID,
      kind: "code",
      status: "succeeded",
      stage: "completed",
      sourceConfig: { sourceUrl: "https://git.example/upstream.git" },
      summary: { revision },
      progress: {},
      warnings: [],
      applicationIndexStatus: "failed",
      applicationIndexErrorCode: "application_index_failed",
      currentIndexErrorCode: "application_index_failed" as string | null,
      browsableRevision: null as string | null,
    };
    const posts: string[] = [];
    await page.route(
      (url) => url.pathname.startsWith("/api/"),
      async (route) => {
        const url = new URL(route.request().url());
        const path = url.pathname;
        const directory = url.searchParams.get("directory");
        const inSrc = directory === "src";
        if (route.request().method() === "POST") {
          posts.push(path);
          if (path === `${BASE}/repositories/primary_application/synchronize`) {
            run.browsableRevision = newerRevision;
            run.currentIndexErrorCode = null;
            return route.fulfill({ status: 202, json: primary });
          }
        }
        if (path === `${BASE}/events`)
          return route.fulfill({ contentType: "text/event-stream", body: "" });
        if (path === `${BASE}/git-forge`)
          return route.fulfill({
            status: 404,
            json: { error: { code: "not_found" } },
          });
        const responses: Record<string, unknown> = {
          "/api/session": {
            user: {
              id: WORKSPACE_ID,
              name: "Admin",
              email: "admin@example.com",
            },
          },
          "/api/workspaces": [createWorkspacePayload("admin")],
          [`${BASE}/repositories`]: [
            primary,
            { ...primary, kind: "application", id: WORKSPACE_ID },
          ],
          [`${BASE}/imports`]: { imports: [run] },
          [`${BASE}/imports/code/preflight`]: {
            ready: true,
            state: "has_existing_commits",
          },
          [`${BASE}/code`]: {
            repository: { connectionId: primary.id, ref: "main" },
            indexedRevision: run.browsableRevision,
            sourceStatus: "current",
            indexStatus: inSrc ? "stale" : "current",
            sourceRevision: inSrc ? revision : run.browsableRevision,
            coverage: { indexedFileCount: 2, excludedFileCount: 0 },
            sourceGeneration: 2,
            fileMatchCount: inSrc ? 1 : 0,
            folders: inSrc ? ["src/components"] : directory ? [] : ["src"],
            files: inSrc
              ? [
                  {
                    path: "src/main.ts",
                    byteCount: 10,
                    connectionId: primary.id,
                    sourceGeneration: 2,
                    revision: newerRevision,
                  },
                ]
              : [],
          },
          [`${BASE}/code/file`]: {
            repository: { connectionId: primary.id, ref: "main" },
            indexedRevision: newerRevision,
            sourceStatus: "current",
            indexStatus: "current",
            path: "src/main.ts",
            byteCount: 10,
            content: "export {};",
            language: "typescript",
          },
        };
        return route.fulfill({ json: responses[path] ?? [] });
      },
    );
    const receiptUrl = "/acme-product/repositories/import";
    await page.goto(receiptUrl);
    await page.reload();
    const receipt = page.getByTestId(`import-run-${WORKSPACE_ID}`);
    const recover = receipt.getByRole("link", {
      name: "Open primary application source",
    });
    await expect(receipt.getByRole("button", { name: "Retry" })).toHaveCount(0);
    await recover.click();
    await expect(page).toHaveURL(/repositories#primary_application$/);
    await page
      .locator("#primary_application")
      .getByRole("button", { name: "Synchronize" })
      .click();
    await expect
      .poll(() => posts)
      .toEqual([`${BASE}/repositories/primary_application/synchronize`]);
    await page.goto(receiptUrl);
    await page.reload();
    await expect(receipt).toContainText("Indexing failed");
    await expect(receipt).toContainText("Imported revision: aaaaaaaa");
    await expect(receipt).toContainText("Currently indexed: bbbbbbbb");
    await expect(recover).toHaveCount(0);
    await receipt.getByRole("link", { name: "Browse Code" }).click();
    await page.getByRole("link", { name: "src", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`rev=${newerRevision}`));
    const srcUrl = new URL(page.url());
    expect(srcUrl.pathname).toBe("/acme-product/code/tree/src");
    expect(srcUrl.searchParams.has("directory")).toBe(false);
    const [folderRequest] = await Promise.all([
      page.waitForRequest(
        (request) => new URL(request.url()).pathname === `${BASE}/code`,
      ),
      page.reload(),
    ]);
    expect(
      Object.fromEntries(new URL(folderRequest.url()).searchParams),
    ).toMatchObject({
      directory: "src",
      connectionId: primary.id,
      sourceGeneration: "2",
      revision: newerRevision,
    });
    await page.getByRole("link", { name: "components", exact: true }).click();
    await expect(page).toHaveURL(/\/code\/tree\/src\/components\?/);
    await page
      .getByRole("navigation", { name: "Repository path" })
      .getByRole("link", { name: "src" })
      .click();
    await expect(page).toHaveURL(srcUrl.href);

    const file = page.getByRole("link", { name: /main\.ts/ });
    await expect(file).toBeVisible();
    await expect(page.getByText("Viewing a pinned revision")).toBeVisible();
    await expect(
      page.getByText("Application index is catching up"),
    ).toHaveCount(0);
    await expect(file).toHaveAttribute(
      "href",
      new RegExp(`rev=${newerRevision}`),
    );
    await file.click();
    await expect(page).toHaveURL(/\/code\/blob\/src\/main\.ts\?/);
    await expect(
      page.getByRole("heading", { name: "src/main.ts" }),
    ).toBeVisible();
    await page
      .getByRole("navigation", { name: "Repository path" })
      .getByRole("link", { name: "src" })
      .click();
    await expect(file).toBeVisible();
    await page
      .getByRole("navigation", { name: "Repository path" })
      .getByRole("link", { name: "Files" })
      .click();
    await expect(
      page.getByRole("link", { name: "src", exact: true }),
    ).toBeVisible();
    run.applicationIndexStatus = "completed";
    run.browsableRevision = revision;
    await page.goto(receiptUrl);
    await page.reload();
    await expect(receipt).toContainText("Werkli indexed the imported revision");
    await receipt.getByRole("link", { name: "Browse Code" }).click();
    await expect(
      page.getByRole("link", { name: "src", exact: true }),
    ).toBeVisible();
    run.applicationIndexStatus = "failed";
    run.applicationIndexErrorCode = "snapshot_too_large";
    run.browsableRevision = null;
    run.currentIndexErrorCode = "snapshot_too_large";
    await page.goto(receiptUrl);
    await page.reload();
    await expect(receipt).toContainText(
      "Push a smaller revision to the managed branch",
    );
    await expect(
      receipt.getByRole("link", { name: "Browse Code" }),
    ).toHaveCount(0);
    await expect(recover).toBeVisible();
    expect(posts).toEqual([
      `${BASE}/repositories/primary_application/synchronize`,
    ]);
  });

  test("resumes a document and a story import after the context repository recovers", async ({
    page,
  }) => {
    let revision: string | null = null;
    let status = "stale";
    let indexStatus = "failed";
    let workspaceResponse: Promise<void> | undefined;
    let isMember = true;
    await page.clock.install();
    const workspace = createWorkspacePayload("admin");
    await page.route(
      (url) => url.pathname.startsWith("/api/"),
      async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === "/api/workspaces") await workspaceResponse;
        if (path === `${BASE}/drafts` && route.request().method() === "POST") {
          return route.fulfill({
            status: 404,
            json: {
              error: { code: "not_found", message: "Workspace was not found" },
            },
          });
        }
        if (
          path === `${BASE}/imports/stories` &&
          route.request().method() === "POST"
        ) {
          return route.fulfill({
            status: 403,
            json: {
              error: {
                code: "role_forbidden",
                message: "Your role cannot import stories.",
              },
            },
          });
        }
        if (path === `${BASE}/artifacts` && !revision) {
          return route.fulfill({
            status: 409,
            json: {
              error: {
                code: "context_not_indexed",
                message: "Context repository is not indexed",
              },
            },
          });
        }
        const responses: Record<string, unknown> = {
          "/api/session": {
            user: {
              id: WORKSPACE_ID,
              email: "admin@example.com",
              name: "Admin",
            },
          },
          "/api/workspaces": isMember ? [workspace] : [],
          [`${BASE}/repositories`]: [
            {
              kind: "context",
              url: "https://git.example/acme/context.git",
              status,
              revision,
              activeGitHostCurrent: false,
            },
          ],
          [`${BASE}/artifacts`]: {
            artifacts: [],
            sourceStatus: "current",
            indexStatus,
          },
          [`${BASE}/drafts`]: { drafts: [] },
          [`${BASE}/imports`]: { imports: [] },
        };
        return route.fulfill({ json: responses[path] ?? [] });
      },
    );
    await page.goto("/acme-product/artifacts");
    const sources = page.getByRole("link", { name: /Open Sources/ });
    await expect(sources).toHaveAttribute(
      "href",
      "/acme-product/repositories#context",
    );
    await expect(page.getByRole("link", { name: "New document" })).toHaveCount(
      0,
    );
    await page.keyboard.press("Control+k");
    await page
      .getByRole("option", { name: "New document Context repository required" })
      .click();
    await expect(page).toHaveURL(/\/drafts\/new$/);
    await expect(sources).toHaveAttribute("target", "_blank");
    await page.getByRole("link", { name: "All documents" }).click();
    revision = "a".repeat(40);
    await page.getByRole("button", { name: "Check again" }).click();
    await expect(page.getByText("No documents match")).toBeVisible();
    const failedIndex = page.getByText("Context indexing failed");
    await expect(failedIndex).toBeVisible();
    indexStatus = "current";
    await page.clock.fastForward(15_000);
    await expect(failedIndex).toHaveCount(0);
    await page.getByRole("link", { name: "New document" }).first().click();
    const title = page.getByLabel("Title", { exact: true });
    await title.fill("Partial refunds");
    revision = null;
    await page.evaluate(() =>
      window.dispatchEvent(new Event("visibilitychange")),
    );
    await expect(sources).toHaveAttribute("target", "_blank");
    await expect(title).toHaveCount(0);
    revision = "b".repeat(40);
    workspace.capabilities = ["core", "design"];
    workspace.actions = ["workspace.view", "design.use"];
    let releaseWorkspace!: () => void;
    workspaceResponse = new Promise((resolve) => {
      releaseWorkspace = resolve;
    });
    const repositoryResponse = page.waitForResponse(`**${BASE}/repositories`);
    await page.getByRole("button", { name: "Check again" }).click();
    await repositoryResponse;
    await expect(
      page.getByText("Checking the context repository..."),
    ).toBeVisible();
    await expect(title).toHaveCount(0);
    releaseWorkspace();
    await expect(title).toHaveValue("Partial refunds");
    await expect(page.getByLabel("Document type", { exact: true })).toHaveValue(
      "flow",
    );

    Object.assign(workspace, createWorkspacePayload("admin"));
    await page.goto("/acme-product/repositories/import");
    const token = page.getByLabel("One-time PAT / API token");
    await expect(sources).toBeVisible();
    await expect(token).toHaveCount(0);
    status = "current";
    await page.getByRole("button", { name: "Check again" }).click();
    await expect(
      page.getByText(/Connect the context repository to an active Git host/),
    ).toBeVisible();
    workspace.contextPublicationMode = "direct";
    await page.getByRole("button", { name: "Check again" }).click();
    const repository = page.locator("#story-repo");
    await repository.fill("acme/issues");
    await token.fill("first-host-test-token");
    await page.locator("#story-base-url").fill("https://issues.example.com");
    await expect(token).toHaveValue("");
    await expect(repository).toHaveValue("acme/issues");
    await token.fill("temporary-test-value");
    status = "unavailable";
    await page.evaluate(() =>
      window.dispatchEvent(new Event("visibilitychange")),
    );
    await expect(token).toHaveCount(0);
    status = "current";
    await page.getByRole("button", { name: "Check again" }).click();
    await expect(repository).toHaveValue("acme/issues");
    await expect(token).toHaveValue("");
    workspace.capabilities = ["core", "design"];
    workspace.actions = ["workspace.view", "design.use"];
    workspaceResponse = new Promise((resolve) => {
      releaseWorkspace = resolve;
    });
    await token.fill("expired-permission-test-token");
    await page.getByRole("button", { name: "Start story import" }).click();
    await expect(
      page.getByText("Checking story import setup..."),
    ).toBeVisible();
    await expect(token).toHaveCount(0);
    releaseWorkspace();
    await expect(page.getByText("Import not available")).toBeVisible();
    await page.goto("/acme-product/drafts/new");
    await expect(page.getByLabel("Document type", { exact: true })).toHaveValue(
      "flow",
    );
    await expect(page.getByRole("button", { name: /^Feature/ })).toHaveCount(0);
    await title.fill("Refund flow");
    await page.getByRole("button", { name: /Git metadata/ }).click();
    await page
      .getByLabel("Repository path")
      .fill("context/product/features/refund.md");
    await expect(
      page.getByRole("button", { name: "Save draft" }),
    ).toBeDisabled();
    await expect(
      page.getByText(/Use a Markdown file in context\/design\/flows/),
    ).toBeVisible();
    await page.getByLabel("Repository path").fill("");
    workspaceResponse = new Promise((resolve) => {
      releaseWorkspace = resolve;
    });
    isMember = false;
    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(
      page.getByText("Checking the context repository..."),
    ).toBeVisible();
    await expect(title).toHaveCount(0);
    releaseWorkspace();
    await expect(
      page.getByRole("heading", { name: "404 Page not found" }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Go to workspaces" }),
    ).toHaveAttribute("href", "/");
  });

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
    await workspaceNavigation(page);
    const dismiss = callout.getByRole("button", { name: "Dismiss" });
    if (test.info().project.use.hasTouch) {
      await dismiss.tap();
      await expect(navigation).toBeHidden();
    } else {
      await dismiss.click();
    }
    await expect(callout).toHaveCount(0);
    await workspaceNavigation(page);
    await navigation
      .getByRole("link", { name: "Sources", exact: true })
      .click();
    await page.getByRole("link", { name: /Import existing sources/i }).click();
    await expect(page).toHaveURL(/\/repositories\/import$/);
    await page.getByRole("link", { name: "Back to Sources" }).click();
    await expect(page).toHaveURL(/\/repositories$/);

    await page.goto(`/acme-product/product`);
    const more = page.getByRole("button", { name: "More story actions" });
    await expect(more).toBeVisible();
    await expect(
      page.getByRole("button", { name: "New story" }),
    ).toBeDisabled();
    await more.press("ArrowDown");
    const importStories = page.getByRole("menuitem", {
      name: "Import stories",
    });
    await expect(importStories).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(more).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(importStories).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/repositories\/import$/);
    await expect(
      page.getByText("Import Stories", { exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel("One-time PAT / API token")).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: /Open Sources/ }),
    ).toHaveAttribute("href", "/acme-product/repositories#context");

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
    await expect(
      page.getByText(/Ask a workspace admin to update Sources/),
    ).toBeVisible();
    await page.goto("/acme-product/drafts/new");
    await expect(
      page.getByRole("heading", { name: "New document" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Save draft" })).toHaveCount(
      0,
    );
    await expect(
      page.getByText(/Ask a workspace admin to update Sources/),
    ).toBeVisible();

    role = "viewer";
    await page.goto("/acme-product");
    await expect(
      page.getByRole("heading", { name: "Acme Product" }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "New document" })).toHaveCount(
      0,
    );
    await expect(page.getByRole("button", { name: "New story" })).toHaveCount(
      0,
    );
    await workspaceNavigation(page);
    await expect(
      navigation.getByRole("link", { name: "Sources", exact: true }),
    ).toHaveCount(0);
    await page.goto("/acme-product/product");
    await expect(page.getByText("No stories yet")).toBeVisible();
    await expect(more).toHaveCount(0);
    await expect(page.getByRole("button", { name: "New story" })).toHaveCount(
      0,
    );
    await page.keyboard.press("Control+k");
    await expect(
      page.getByRole("option", { name: "Stories", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("option", {
        name: /New story|New document|Import stories/,
      }),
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
            currentIndexErrorCode: "snapshot_too_large",
          };
          imports.unshift(created);
          return route.fulfill({ status: 202, json: created });
        }
        if (path === `${BASE}/imports/stories` && req.method() === "POST") {
          const body = req.postDataJSON() as Record<string, unknown>;
          const queued = body.repository === "acme/cancel-me";
          const created = {
            id: queued
              ? "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
              : "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
            workspaceId: WORKSPACE_ID,
            kind: "stories",
            provider: body.provider,
            status: queued ? "queued" : "running",
            stage: queued ? "queued" : "fetching_issues",
            canCancel: true,
            sourceConfig: {
              repository: body.repository,
              baseUrl: body.baseUrl,
            },
            progress: queued ? {} : { fetchedCount: 12 },
            summary: null,
            warnings: [],
            errorCode: null,
            errorMessage: null,
            createdByUserId: "00000000-0000-4000-8000-000000000001",
            createdAt: new Date().toISOString(),
            startedAt: queued ? null : new Date().toISOString(),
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
            target.canCancel = false;
          }
          return route.fulfill({ status: 200, json: target });
        }
        if (path === `${BASE}/imports` && req.method() === "GET") {
          pollCount += 1;
          const runningStory = imports.find(
            (i) =>
              i.id === "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" &&
              i.status === "running",
          );
          if (runningStory && pollCount >= 3) {
            runningStory.status = "succeeded";
            runningStory.stage = "completed";
            runningStory.canCancel = false;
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
          [`${BASE}/repositories`]: [
            {
              kind: "context",
              url: "https://git.example/acme/context.git",
              revision: "a".repeat(40),
              status: "current",
              activeGitHostCurrent: true,
            },
          ],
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
      page.getByText(/10,000 tracked files and 32 MiB/i),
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
    await page.getByRole("button", { name: /1 warning/i }).click();
    await expect(
      page.getByText(/Parent feature #10 was not found/i),
    ).toHaveCount(0);

    pollCount = 0;
    await page.locator("#story-repo").fill("acme/cancel-me");
    await page.locator("#story-token").fill("ghp_cancel_token");
    await page.getByRole("button", { name: "Start story import" }).click();
    await expect(page.getByText(/A story import is queued/)).toBeVisible();
    const receipt = page.getByTestId(
      "import-run-dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    );
    await expect(receipt).toContainText("Waiting for a worker");
    await expect(page.locator("#story-token")).toHaveCount(0);
    const cancelBtn = page.getByRole("button", { name: "Cancel" }).first();
    await expect(cancelBtn).toBeVisible();
    await cancelBtn.click();
    await expect(receipt.getByText("Cancelled", { exact: true })).toBeVisible();
    await expect(page.locator("#story-repo")).toHaveValue("acme/cancel-me");
    await expect(page.locator("#story-token")).toHaveValue("");
  });
});
