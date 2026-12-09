import { expect, test } from "@playwright/test";

for (const entry of ["delivery?pr=7", "workbench/1"]) {
  for (const scenario of ["editor", "no edit access", "deleted story"]) {
    test(`${entry} shows the merge receipt for ${scenario}`, async ({
      page,
    }) => {
      const workspaceId = "625d32a1-88c4-4004-ba31-9fc5cfc57149";
      const editor = scenario !== "no edit access";
      const storyLookup = Promise.withResolvers<void>();
      await page.emulateMedia({
        colorScheme: entry.startsWith("workbench") ? "dark" : "light",
      });
      const base = `/api/workspaces/${workspaceId}`;
      const storyPath = "context/product/stories/checkout.md";
      const thread = {
        id: "11111111-1111-4111-8111-111111111111",
        number: 1,
        title: "Implement checkout",
        status: "active",
        branch: "checkout",
        baseBranch: "main",
        storyPath,
        pullRequestNumber: 7,
        pullRequestUrl: "https://forge.example/team/app/pulls/7",
        updatedAt: new Date().toISOString(),
      };
      const pr = {
        number: 7,
        title: "Implement checkout",
        body: "",
        state: "open",
        headRef: "checkout",
        baseRef: "main",
        url: thread.pullRequestUrl,
      };
      const story = {
        id: "story-checkout",
        type: "story",
        path: storyPath,
        title: "Checkout",
        status: "proposed",
        authoritative: true,
        owners: [],
        capabilities: ["product"],
        markdown: "Checkout",
        properties: {},
        links: [],
        relationships: [],
        errors: [],
      };
      await page.route(
        (url) => url.pathname.startsWith("/api/"),
        async (route) => {
          const path = new URL(route.request().url()).pathname;
          if (path === `${base}/artifact` && scenario === "editor")
            await storyLookup.promise;
          if (path === `${base}/artifact` && scenario === "deleted story")
            return route.fulfill({
              status: 404,
              json: { error: { message: "Story not found" } },
            });
          if (path === `${base}/drafts` && route.request().method() === "POST")
            return route.fulfill({
              status: 201,
              json: { id: thread.id, number: 2 },
            });
          if (path === `${base}/pull-requests/7/merge`) {
            pr.state = "closed";
            thread.status = "merged";
          }
          if (path.endsWith("/stream")) return route.fulfill({ status: 204 });
          const detail = {
            thread,
            view: {
              busy: false,
              items: [],
              activeTools: [],
              pendingQuestions: [],
              queuedInputs: 0,
            },
            diff: { changedFiles: [], diff: "" },
          };
          const responses: Record<string, unknown> = {
            "/api/session": {
              user: { name: "Engineer", email: "eng@example.test" },
            },
            "/api/workspaces": [
              {
                id: workspaceId,
                slug: "billing",
                name: "Billing",
                role: "engineer",
                capabilities: ["core", "product", "delivery"],
                actions: [
                  "workspace.view",
                  "engineering.use",
                  "delivery.use",
                  ...(editor ? ["product.use"] : []),
                ],
              },
            ],
            [`${base}/workbench/threads`]: [thread],
            [`${base}/workbench/threads/1`]: detail,
            [`${base}/workbench/threads/${thread.id}`]: detail,
            [`${base}/pull-requests`]: {
              pullRequests: [
                pr,
                {
                  ...pr,
                  number: 8,
                  title: "Update invoices",
                  state: "open",
                  url: "https://forge.example/team/app/pulls/8",
                },
              ],
              provider: "forgejo",
              repositoryFullName: "team/app",
              repositoryUrl: "https://forge.example/team/app",
            },
            [`${base}/pull-requests/7/diff`]: { changedFiles: [], diff: "" },
            [`${base}/pull-requests/7/merge`]: {
              merged: true,
              pullRequestNumber: 7,
              mergeCommitSha: "b".repeat(40),
              contextUpdated: false,
              updatedStoryPath: null,
              linkedStoryPath: storyPath,
              storyOutcome: "story_changed",
            },
            [`${base}/artifacts`]: {
              artifacts: [story],
              indexedRevision: "a".repeat(40),
            },
            [`${base}/artifact`]: {
              artifact: story,
              indexStatus: "current",
              sourceStatus: "current",
              indexedRevision: "a".repeat(40),
              sourceRevision: "a".repeat(40),
              incomingRelationships: [],
              outgoingRelationships: [],
              backlinks: [],
            },
            [`${base}/drafts`]: { drafts: [] },
            [`${base}/drafts/2`]: {
              id: thread.id,
              number: 2,
              path: storyPath,
              status: "draft",
              artifact: story,
              baseRevision: "a".repeat(40),
              createdAt: thread.updatedAt,
              updatedAt: thread.updatedAt,
            },
            [`${base}/analysis-sessions`]: { sessions: [] },
            [`${base}/schedules`]: { schedules: [] },
          };
          await route.fulfill({ json: responses[path] ?? [] });
        },
      );
      await page.goto(`/billing/${entry}`);
      if (scenario === "editor") await page.clock.install();
      const mergeControls = entry.startsWith("delivery")
        ? page.locator("#delivery-pr-7")
        : page;
      await mergeControls
        .getByRole("button", { name: "Merge PR", exact: true })
        .click();
      const receipt = page.locator('[data-slot="toast"]');
      await expect(receipt).toContainText("Merged PR #7");
      await expect(receipt).toContainText("The story changed");
      await expect(receipt).toContainText("bbbbbbbb");
      const action = receipt.getByRole("button", { name: "Open story" });
      if (scenario === "editor") {
        if (entry.startsWith("delivery"))
          await expect(
            page
              .locator("#delivery-pr-8")
              .getByRole("button", { name: "Merge PR" }),
          ).toBeEnabled();
        await page.clock.fastForward(6000);
        storyLookup.resolve();
        await action.click();
        await page.getByRole("button", { name: "Edit draft" }).click();
        await expect(page).toHaveURL(/\/billing\/drafts\/2/);
        await expect(
          page.getByText("b".repeat(40), { exact: true }),
        ).toBeVisible();
      } else {
        if (scenario === "deleted story")
          await expect(receipt).toContainText("unavailable for editing");
        await expect(action).toHaveCount(0);
      }
    });
  }
}
