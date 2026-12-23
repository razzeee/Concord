import { expect, test, type Route } from "@playwright/test";
import { issueStream } from "./issue-stream";

for (const start of [
  "code file",
  "new thread",
  "targeted story",
  "published story",
  "historical published story",
  "disconnected story",
  "continued analysis",
  "continued analysis without tab storage",
] as const) {
  test(`${start}: choose a repository before starting Workbench`, async ({
    page,
    browser,
  }) => {
    const workspaceId = "11111111-2222-4333-8444-555555555555";
    const continuedAnalysis = start.startsWith("continued analysis");
    const storageBlocked = start === "continued analysis without tab storage";
    const base = `/api/workspaces/${workspaceId}`;
    const currentRevision = "b".repeat(40);
    const historicalRevision = "c".repeat(40);
    const story = {
      id: "story-notifications",
      path: "context/product/stories/notifications.md",
      title: "Notification preferences",
      type: "story",
      status: start === "published story" ? "proposed" : "approved",
      owners: ["Engineer"],
      capabilities: ["product"],
      markdown:
        "## Description\nLet people choose which notifications to receive.\n\n## Acceptance criteria\nSaved preferences apply immediately.\n",
      relationships: [],
      links: [],
      errors: [],
      authoritative: true,
      properties: {
        target_repository_id:
          start === "disconnected story" || continuedAnalysis
            ? "44444444-2222-4333-8444-555555555555"
            : start === "historical published story"
              ? "22222222-2222-4333-8444-555555555555"
              : "33333333-2222-4333-8444-555555555555",
      },
    };
    const apps = [
      {
        id: "22222222-2222-4333-8444-555555555555",
        kind: "primary_application",
        name: "atlas/web",
        description: "Account settings and the web dashboard.",
      },
      {
        id: "33333333-2222-4333-8444-555555555555",
        kind: "application",
        name: "atlas/api",
        description: "Account data and the API used by both clients.",
      },
    ];
    const analysis = {
      id: "55555555-2222-4333-8444-555555555555",
      number: 1,
      status: "completed",
      origin: { kind: "artifact", artifactId: story.id },
      instruction: "Validate notification preferences",
      executionProvenance: { model: "fixture" },
      sources: [
        {
          kind: "context",
          availability: "available",
          revision: "b".repeat(40),
        },
        {
          kind: "code",
          availability: "available",
          connectionId: apps[0]!.id,
          revision: "a".repeat(40),
        },
      ],
    };
    const newerAnalysis = {
      ...analysis,
      id: "66666666-2222-4333-8444-555555555555",
      number: 2,
    };
    let newerValidation = false;
    let creations = 0;
    let deliveryWrites = 0;
    const thread = {
      id: workspaceId,
      number: 1,
      title: story.title,
      status: "active",
      branch: "preferences",
      baseBranch: "main",
      updatedAt: new Date().toISOString(),
      storyPath: story.path,
      storyRevision: currentRevision,
      storyArtifactId: story.id,
    };
    const teammate =
      start === "published story"
        ? await browser.newPage({ viewport: page.viewportSize() })
        : undefined;
    const mockWorkspaceApi =
      (client: typeof page) =>
      async (route: Route): Promise<void> => {
        const url = new URL(route.request().url());
        const path = url.pathname;
        const historical =
          url.searchParams.get("revision") === historicalRevision;
        if (path === `${base}/git-forge`)
          return route.fulfill({
            status: 404,
            json: { error: { message: "No external host" } },
          });
        const responses: Record<string, unknown> = {
          "/api/session": {
            user: {
              id: client === teammate ? apps[0]!.id : workspaceId,
              name: "Engineer",
              email: "engineer@example.test",
            },
          },
          "/api/account/theme": { themePreference: "system" },
          "/api/workspaces": [
            {
              id: workspaceId,
              slug: "atlas",
              name: "Atlas",
              roles: ["admin"],
              actions: [
                "workspace.view",
                "repositories.manage",
                "engineering.use",
                "product.use",
              ],
              capabilities: ["core", "product"],
            },
          ],
          [`${base}/repositories`]: apps.map((repo) => ({
            ...repo,
            sourceGeneration: 3,
            workspaceId,
            ref: "main",
            revision: "a".repeat(40),
            status: "current",
            url: `https://git.example/${repo.name}.git`,
            provider: {
              type: "forgejo",
              fullName: repo.name,
              connectionId: "host",
            },
            ...(start === "targeted story" &&
              repo.kind === "application" && {
                activeGitHost: true,
                activeRepository: {
                  connectionId: workspaceId,
                  externalRepositoryId: 2,
                  fullName: repo.name,
                  description: repo.description,
                },
                provider: {
                  type: "forgejo",
                  fullName: "atlas/replacement",
                  connectionId: "host",
                },
                description: "Pending replacement",
              }),
          })),
          [`${base}/agents/models`]: [
            {
              agentId: workspaceId,
              name: "Engineer",
              provider: "local",
              defaultModel: "fixture",
              models: [{ id: "fixture", name: "Fixture" }],
              allowedCapabilities: ["core"],
            },
          ],
          [`${base}/artifacts`]: {
            indexStatus: "current",
            indexedRevision: "b".repeat(40),
            artifacts:
              start === "new thread"
                ? []
                : [
                    {
                      ...story,
                      activeThread:
                        start === "published story" && creations
                          ? thread.number
                          : undefined,
                    },
                  ],
          },
          [`${base}/artifact`]: {
            artifact: historical
              ? { ...story, properties: { target_repository_id: apps[1]!.id } }
              : story,
            indexedRevision: historical ? historicalRevision : currentRevision,
            sourceRevision: currentRevision,
            historical,
            indexStatus: "current",
            sourceStatus: "current",
            backlinks: [],
            incomingRelationships: [],
            outgoingRelationships: [],
          },
          [`${base}/analysis-sessions`]: {
            sessions: continuedAnalysis
              ? newerValidation
                ? [newerAnalysis, analysis]
                : [analysis]
              : [],
          },
          [`${base}/analysis-sessions/${analysis.id}`]: {
            session: analysis,
            findings: [],
            events: [],
          },
          [`${base}/analysis-sessions/${newerAnalysis.id}`]: {
            session: newerAnalysis,
            findings: [],
            events: [],
          },
          [`${base}/analysis-sessions/${analysis.id}/continue`]: {
            id: workspaceId,
            number: 1,
          },
          [`${base}/pull-requests`]: { pullRequests: [] },
          [`${base}/code/file`]: {
            path: "src/notify.ts",
            content: "export const notify = true;",
            language: "typescript",
            repository: { ref: "main", connectionId: apps[1]!.id },
            sourceGeneration: 3,
            indexedRevision: currentRevision,
            sourceRevision: currentRevision,
            indexStatus: "current",
            sourceStatus: "current",
            byteCount: 27,
          },
          [`${base}/drafts`]: { drafts: [] },
          [`${base}/stories/${story.id}/browser-checks`]: {
            criteria: [],
            attempts: [],
          },
          [`${base}/workbench/threads`]:
            start === "published story" && creations ? [thread] : [],
        };
        if (path === `${base}/stories/delivery`) {
          deliveryWrites++;
          return route.fulfill({
            json: { revision: "d".repeat(40), reviewUrl: null },
          });
        }
        if (
          start === "published story" &&
          (path === `${base}/workbench/threads/1` ||
            path === `${base}/workbench/threads/${workspaceId}`)
        )
          return route.fulfill({
            json: {
              thread,
              view: {
                busy: false,
                items: [],
                activeTools: [],
                pendingQuestions: [],
                queuedInputs: 0,
              },
              diff: { changedFiles: [], diff: "" },
              commands: [],
              viewers: [],
              commandGrants: [],
              canApproveCommands: false,
            },
          });
        if (
          path === `${base}/workbench/threads` &&
          route.request().method() === "POST"
        ) {
          creations++;
          return route.fulfill({
            status: 201,
            json:
              start === "published story"
                ? {
                    ...thread,
                    deliveryError: "Git did not confirm the change.",
                  }
                : { id: workspaceId, number: 1 },
          });
        }
        return route.fulfill({ json: responses[path] ?? [] });
      };
    for (const client of [page, teammate])
      if (client)
        await client.route(
          (url) => url.pathname.startsWith("/api/"),
          mockWorkspaceApi(client),
        );
    if (start === "code file") {
      await page.goto(
        `/atlas/code/blob/src/notify.ts?connectionId=${apps[1]!.id}&sourceGeneration=3&rev=${currentRevision}`,
      );
      await page
        .getByRole("button", { name: "Start Workbench thread" })
        .click();
      const request = page.waitForRequest(
        (req) =>
          req.method() === "POST" && req.url().endsWith("/workbench/threads"),
      );
      await page
        .getByRole("button", { name: "Start thread", exact: true })
        .click();
      expect((await request).postDataJSON()).toMatchObject({
        repositoryId: apps[1]!.id,
        sourceGeneration: 3,
        expectedRevision: currentRevision,
      });
      return;
    }
    if (start === "new thread") {
      await page.addInitScript(() =>
        Object.defineProperty(crypto, "randomUUID", { value: undefined }),
      );
      await page.goto("/atlas/repositories");
      await expect(
        page.getByRole("article").filter({ hasText: "atlas/api" }),
      ).toContainText(apps[1]!.description);
    }
    if (continuedAnalysis) {
      if (storageBlocked)
        await page.addInitScript(() => {
          Object.defineProperty(window, "sessionStorage", {
            get() {
              throw new DOMException("Storage is blocked", "SecurityError");
            },
          });
        });
      await page.goto(`/atlas/artifacts/${story.path}`);
      await page.getByRole("link", { name: "Story validation" }).click();
      const picker = page.getByLabel("Continue analysis in repository");
      const submit = page.getByRole("button", {
        name: "Continue in worktree",
      });
      await expect(picker).toHaveValue("");
      await expect(submit).toBeDisabled();
      await picker.selectOption(apps[1]!.id);
      const continuation = `**/analysis-sessions/${analysis.id}/continue`;
      await page.route(continuation, (route) => route.abort(), { times: 2 });
      const nextRequest = () =>
        page.waitForRequest(
          (req) =>
            req.method() === "POST" &&
            req.url().endsWith(`/analysis-sessions/${analysis.id}/continue`),
        );
      const request = nextRequest();
      await submit.click();
      const original = (await request).postDataJSON();
      expect(original).toEqual({
        repositoryId: apps[1]!.id,
        requestId: expect.any(String),
      });
      const retryApi = page.getByRole("button", {
        name: `Retry continuation in atlas/api, attempt ${original.requestId.slice(0, 8)}`,
      });
      await expect(retryApi).toBeEnabled();
      if (storageBlocked)
        await expect(
          page.getByText("Retry before reloading.", { exact: false }),
        ).toBeVisible();
      await page
        .getByRole("button", { name: "Dismiss retry for atlas/api" })
        .click();
      await expect(retryApi).toHaveCount(0);
      await page.getByRole("button", { name: "Undo" }).click();
      await expect(retryApi).toBeEnabled();
      const secondRepository = storageBlocked ? apps[1]! : apps[0]!;
      await picker.selectOption(secondRepository.id);
      const second = nextRequest();
      await page
        .getByRole("button", { name: "Start another worktree" })
        .click();
      const secondAttempt = (await second).postDataJSON();
      expect(secondAttempt.repositoryId).toBe(secondRepository.id);
      expect(secondAttempt.requestId).not.toBe(original.requestId);
      const retryOther = page.getByRole("button", {
        name: `Retry continuation in ${secondRepository.name}, attempt ${secondAttempt.requestId.slice(0, 8)}`,
      });
      await expect(retryOther).toBeEnabled();
      if (!storageBlocked) {
        await page.evaluate(() =>
          sessionStorage.setItem("block-next-read", "1"),
        );
        await page.addInitScript(() => {
          if (!sessionStorage.getItem("block-next-read")) return;
          sessionStorage.removeItem("block-next-read");
          const getItem = Storage.prototype.getItem;
          Storage.prototype.getItem = function (key) {
            if (key.includes("werkli.analysis-continuations"))
              throw new DOMException("Read denied", "SecurityError");
            return getItem.call(this, key);
          };
        });
        await page.reload();
        await expect(
          page.getByText("This tab couldn't read saved retries.", {
            exact: false,
          }),
        ).toBeVisible();
        await expect(retryApi).toHaveCount(0);
        newerValidation = true;
        await page.reload();
        await expect(page.getByLabel("Validation history")).toHaveValue(
          newerAnalysis.id,
        );
      }
      const retry = nextRequest();
      await retryApi.click();
      expect((await retry).postDataJSON()).toEqual(original);
      await expect(page).toHaveURL(/\/workbench\/1$/);
      await page.goBack();
      await expect(retryApi).toHaveCount(0);
      const retrySecond = nextRequest();
      await retryOther.click();
      expect((await retrySecond).postDataJSON()).toEqual(secondAttempt);
      await expect(page).toHaveURL(/\/workbench\/1$/);
      await page.goBack();
      newerValidation = false;
      await picker.selectOption(apps[1]!.id);
      const independent = page.waitForRequest(
        (req) => req.method() === "POST" && req.url().endsWith("/continue"),
      );
      await submit.click();
      expect((await independent).postDataJSON().requestId).not.toBe(
        original.requestId,
      );
      return;
    }
    if (start === "published story" || start === "historical published story") {
      await issueStream(page, "/stream");
      const historical = start === "historical published story";
      if (teammate) {
        await teammate.goto(`/atlas/artifacts/${story.path}`);
        await expect(
          teammate.getByRole("button", { name: "Start coding", exact: true }),
        ).toBeEnabled();
      }
      await page.goto(
        `/atlas/artifacts/${story.path}${historical ? `?rev=${historicalRevision}` : ""}`,
      );
      if (historical)
        await expect(
          page.getByText(
            `Published revision ${historicalRevision.slice(0, 7)}`,
            { exact: true },
          ),
        ).toBeVisible();
      const picker = page.getByLabel("Workbench repository");
      await expect(picker).toHaveValue(apps[1]!.id);
      await expect(
        page.getByRole("button", { name: /One-shot PR/ }),
      ).toHaveCount(0);
      if (!historical) await picker.selectOption(apps[0]!.id);
      const request = page.waitForRequest(
        (req) =>
          req.method() === "POST" &&
          new URL(req.url()).pathname === `${base}/workbench/threads`,
      );
      await page
        .getByRole("button", { name: "Start coding", exact: true })
        .click();
      const created = (await request).postDataJSON();
      expect(created).toMatchObject({
        repositoryId: apps[historical ? 1 : 0]!.id,
        storyArtifactId: story.id,
        storyPath: story.path,
        storyRevision: historical ? historicalRevision : currentRevision,
      });
      if (teammate) {
        await expect(page).toHaveURL(/\/workbench\/1$/);
        const resume = teammate.getByRole("link", { name: "Resume thread" });
        await expect(resume).toHaveAttribute("href", /workbench\/1$/, {
          timeout: 15000,
        });
        await expect(teammate).toHaveURL(`/atlas/artifacts/${story.path}`);
        await teammate.close();
        await expect(
          page.getByRole("link", { name: "Story at bbbbbbb" }),
        ).toBeVisible();
        await expect(
          page.getByText("Git did not confirm the change.", { exact: true }),
        ).toBeVisible();
        const retry = page.waitForRequest((req) =>
          req.url().endsWith("/stories/delivery"),
        );
        await page.getByRole("button", { name: "Retry delivery" }).click();
        expect((await retry).postDataJSON()).toEqual({
          path: story.path,
          baseRevision: currentRevision,
          action: "start",
        });
        await expect(
          page.getByRole("listitem", { name: "Story delivery updated" }),
        ).toBeVisible();
        await page.goto("/atlas/product");
        await page.getByRole("link", { name: "Resume thread" }).press("Enter");
        await expect(page).toHaveURL(/\/workbench\/1$/);
        await expect(
          page.getByRole("link", { name: "Story at bbbbbbb" }),
        ).toBeVisible();
        expect(creations).toBe(1);
        expect(deliveryWrites).toBe(1);
        expect(created.codingRequestId).toBeTruthy();
      } else expect(created.codingRequestId).toBeUndefined();
      return;
    }
    await page.goto(
      start === "disconnected story" ? "/atlas/product" : "/atlas/workbench",
    );
    if (start === "new thread")
      await page
        .getByRole("button", { name: "New thread", exact: true })
        .click();
    else if (start === "disconnected story")
      await page
        .getByRole("button", { name: "Start coding", exact: true })
        .click();
    else {
      const newThread = page.getByRole("button", {
        name: "New coding thread",
        exact: true,
      });
      await expect(
        page
          .getByRole("complementary", { name: "Stories and threads" })
          .getByText(story.title, { exact: true }),
      ).toBeVisible();
      await newThread.click();
      await page.getByRole("menuitem", { name: story.title }).click();
    }
    const dialog = page.getByRole("dialog");
    const picker = dialog.getByLabel("Application repository");
    await expect(picker).toHaveValue(
      start === "new thread"
        ? apps[0]!.id
        : start === "targeted story"
          ? apps[1]!.id
          : "",
    );
    if (start === "disconnected story")
      await expect(
        dialog.getByRole("button", { name: "Start thread" }),
      ).toBeDisabled();
    if (start === "targeted story") {
      await expect(picker.locator("option:checked")).toHaveText("atlas/api");
      await expect(dialog.getByText(apps[1]!.description)).toBeVisible();
    }
    const override = start === "new thread" ? apps[1]! : apps[0]!;
    await picker.selectOption(override.id);
    await expect(dialog.getByText(override.description)).toBeVisible();
    await dialog
      .getByLabel("Prompt", { exact: true })
      .fill("Implement notification preferences.");
    const request = page.waitForRequest(
      (req) =>
        req.method() === "POST" &&
        new URL(req.url()).pathname === `${base}/workbench/threads`,
    );
    await dialog.getByRole("button", { name: "Start thread" }).click();
    const payload = (await request).postDataJSON();
    expect(payload.repositoryId).toBe(override.id);
    expect(payload.sourceGeneration).toBe(3);
    if (start !== "new thread")
      expect(payload).toMatchObject({
        codingRequestId: expect.any(String),
        storyArtifactId: story.id,
        storyPath: story.path,
        storyRevision: "b".repeat(40),
      });
  });
}
