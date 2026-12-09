import { expect, test } from "@playwright/test";

test("reopening Workbench waits for the host PR status before offering Push", async ({
  page,
}) => {
  const workspaceId = "625d32a1-88c4-4004-ba31-9fc5cfc57149";
  const thread = {
    id: "11111111-1111-4111-8111-111111111111",
    number: 1,
    title: "Implement checkout",
    branch: "checkout",
    baseBranch: "main",
    storyPath: "context/product/stories/checkout.md",
    status: "active",
    pullRequestNumber: 7,
    pullRequestUrl: "https://forge.example/team/mobile/pulls/7",
    applicationConnectionId: "22222222-2222-4222-8222-222222222222",
    updatedAt: new Date().toISOString(),
  };
  let detailRequested = Promise.withResolvers<void>();
  let hostChecked = Promise.withResolvers<void>();
  let hostState = "closed";
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/artifact"))
      return route.fulfill({
        status: 404,
        json: { error: { message: "Story not found" } },
      });
    if (path.endsWith("/stream")) return route.fulfill({ status: 204 });
    if (path === "/api/session")
      return route.fulfill({
        json: { user: { name: "Teammate", email: "teammate@example.test" } },
      });
    if (path === "/api/workspaces")
      return route.fulfill({
        json: [
          {
            id: workspaceId,
            slug: "billing",
            name: "Billing",
            role: "engineer",
            capabilities: ["core", "delivery"],
            actions: ["workspace.view", "engineering.use", "delivery.use"],
          },
        ],
      });
    if (path.endsWith("/workbench/threads"))
      return route.fulfill({ json: [thread] });
    if (path.endsWith(`/threads/${thread.id}`) || path.endsWith("/threads/1")) {
      detailRequested.resolve();
      await hostChecked.promise;
      return route.fulfill({
        json: {
          thread: {
            ...thread,
            status: hostState === "merged" ? "merged" : "active",
            pullRequestClosed: hostState === "closed",
            mergeRevision: hostState === "merged" ? "b".repeat(40) : null,
          },
          view: {
            busy: false,
            items: [],
            activeTools: [],
            pendingQuestions: [],
            queuedInputs: 0,
          },
          diff: { changedFiles: [], diff: "" },
        },
      });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto("/billing/workbench/1");
  await detailRequested.promise;
  const push = page.getByRole("button", { name: "Push to PR" });
  await expect(push).toHaveCount(0);
  hostChecked.resolve();
  await expect(
    page.getByRole("link", { name: "PR #7 · Closed without merge" }),
  ).toBeVisible();
  await expect(push).toHaveCount(0);
  hostState = "open";
  await page.reload();
  await expect(push).toBeVisible();
  await page.getByRole("link", { name: "Published story" }).click();
  await expect(page).toHaveURL(/\/artifacts\//);
  hostState = "merged";
  detailRequested = Promise.withResolvers<void>();
  hostChecked = Promise.withResolvers<void>();
  await page.goBack();
  await detailRequested.promise;
  await expect(push).toHaveCount(0);
  hostChecked.resolve();
  await expect(
    page.getByRole("link", { name: "PR #7 · Merged at bbbbbbbb" }),
  ).toBeVisible();
  await expect(push).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Merge PR" })).toHaveCount(0);
});

for (const entry of ["delivery?pr=7", "workbench/1"]) {
  for (const scenario of ["editor", "no edit access", "deleted story"]) {
    test(`${entry} shows the merge receipt for ${scenario}`, async ({
      page,
    }) => {
      const workspaceId = "625d32a1-88c4-4004-ba31-9fc5cfc57149";
      const editor = scenario !== "no edit access";
      let reopened = false;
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
      const mergeReceipt = {
        merged: true,
        pullRequestNumber: 7,
        mergeCommitSha: entry.startsWith("delivery") ? "b".repeat(40) : null,
        contextUpdated: false,
        updatedStoryPath: null,
        linkedStoryPath: storyPath,
        storyOutcome: entry.startsWith("delivery")
          ? "requires_review"
          : "story_changed",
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
          if (
            path === `${base}/drafts` &&
            route.request().method() === "POST"
          ) {
            expect(route.request().postDataJSON()).toMatchObject({
              path: storyPath,
              baseRevision: "a".repeat(40),
            });
            return route.fulfill({
              status: 201,
              json: { id: thread.id, number: 2 },
            });
          }
          if (path === `${base}/pull-requests/7/merge`) {
            pr.state = "merged";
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
              user: reopened
                ? { name: "Another member", email: "member@example.test" }
                : { name: "Engineer", email: "eng@example.test" },
            },
            "/api/workspaces": [
              {
                id: workspaceId,
                slug: "billing",
                name: "Billing",
                role: reopened
                  ? editor
                    ? "product_owner"
                    : "viewer"
                  : "engineer",
                capabilities: ["core", "product", "delivery"],
                actions: [
                  "workspace.view",
                  ...(!reopened ? ["engineering.use", "delivery.use"] : []),
                  ...(editor ? ["product.use"] : []),
                ],
              },
            ],
            [`${base}/workbench/threads`]: [thread],
            [`${base}/workbench/threads/1`]: detail,
            [`${base}/workbench/threads/${thread.id}`]: detail,
            [`${base}/pull-requests`]: {
              pullRequests: [
                {
                  ...pr,
                  ...(pr.state === "merged" && {
                    mergeReceipt,
                    mergeSha: "b".repeat(40),
                  }),
                },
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
            [`${base}/pull-requests/7/merge`]: mergeReceipt,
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
      const reason =
        mergeReceipt.storyOutcome === "requires_review"
          ? "This workspace requires context review."
          : "The story changed";
      await expect(receipt).toContainText(reason);
      if (mergeReceipt.mergeCommitSha)
        await expect(receipt).toContainText("bbbbbbbb");
      const action = receipt.getByRole("button", {
        name: "Open current story",
      });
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
          page.getByText("Merge reference: PR #7", { exact: false }),
        ).toBeVisible();
        if (mergeReceipt.mergeCommitSha)
          await expect(
            page.getByText(mergeReceipt.mergeCommitSha, { exact: true }),
          ).toBeVisible();
      } else {
        if (scenario === "deleted story")
          await expect(receipt).toContainText("unavailable for editing");
        await expect(action).toHaveCount(0);
      }
      reopened = true;
      await page.goto("/billing/delivery?pr=7");
      await page.reload();
      const row = page.locator("#delivery-pr-7");
      await expect(row).toContainText(reason);
      const followUp = row.getByRole("link", { name: "Open current story" });
      if (scenario === "editor") {
        await followUp.click();
        await expect(page).not.toHaveURL(/[?&]rev=/);
        await page.getByRole("button", { name: "Edit draft" }).click();
        await expect(page).toHaveURL(/\/billing\/drafts\/2/);
        await page.reload();
        await expect(
          page.getByText("Merge reference: PR #7", { exact: false }),
        ).toContainText("b".repeat(40));
      } else {
        if (scenario === "deleted story")
          await expect(row).toContainText("unavailable for editing");
        await expect(followUp).toHaveCount(0);
      }
    });
  }
}
