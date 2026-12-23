import { expect, test, type Route } from "@playwright/test";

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
  await page.route("/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/artifact"))
      return route.fulfill({
        status: 404,
        json: { error: { message: "Story not found" } },
      });
    if (path.endsWith("/pull-requests"))
      return route.fulfill({ json: { pullRequests: [] } });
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
            roles: ["engineer"],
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
  for (const scenario of [
    "editor",
    "no edit access",
    "deleted story",
    "host merge",
  ]) {
    const checkStoryRecovery =
      entry.startsWith("delivery") && scenario === "no edit access";
    const title = checkStoryRecovery
      ? "Delivery shows partial story PR counts, recovery and the merge receipt without edit access"
      : `${entry} shows the merge receipt for ${scenario}`;
    test(title, async ({ page }) => {
      const workspaceId = "625d32a1-88c4-4004-ba31-9fc5cfc57149";
      const connectionId = "22222222-2222-4222-8222-222222222222";
      let head = "c".repeat(40);
      const editor = scenario !== "no edit access" && scenario !== "host merge";
      const hostMerged = scenario === "host merge";
      let recorded = false;
      let savedFollowUp = false;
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
        applicationConnectionId: connectionId,
        applicationSourceGeneration: 3,
        storyRevision: "a".repeat(40),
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
        storyPath,
        storyRevision: thread.storyRevision,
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
      if (hostMerged) {
        pr.state = "merged";
        thread.status = "merged";
      }
      const mergeReceipt = {
        receiptId: 42,
        reviewedHead: head,
        merged: true,
        repositoryFullName: "team/app",
        connectionId,
        sourceGeneration: 3,
        pullRequestUrl: thread.pullRequestUrl,
        pullRequestNumber: 7,
        mergeCommitSha: entry.startsWith("delivery") ? "b".repeat(40) : null,
        contextUpdated: false,
        updatedStoryPath: null,
        linkedStoryPath: storyPath,
        linkedStoryId: story.id,
        storyOutcome: entry.startsWith("delivery")
          ? "requires_review"
          : "story_changed",
      };
      const draft = {
        id: thread.id,
        number: 2,
        path: storyPath,
        status: "draft",
        artifact: story,
        mergeReceipt,
        baseRevision: "a".repeat(40),
        createdAt: thread.updatedAt,
        updatedAt: thread.updatedAt,
      };
      await page.route(
        (url) => url.pathname.startsWith("/api/"),
        async (route) => {
          const { pathname: path, searchParams } = new URL(
            route.request().url(),
          );
          if (
            path === `${base}/pull-requests` &&
            searchParams.get("connectionId") !== connectionId
          )
            return route.fulfill({
              json: {
                repositoryFullName: "team/primary",
                pullRequests: [
                  {
                    ...pr,
                    url: "https://forge.example/team/primary/pulls/7",
                    title: "Other change",
                    state: "merged",
                  },
                ],
              },
            });
          if (path === `${base}/pull-requests/7/diff`) {
            expect(searchParams.get("sourceGeneration")).toBe("3");
            expect(searchParams.get("connectionId")).toBe(connectionId);
            if (entry === "workbench/1" && !reopened)
              expect(searchParams.get("threadId")).toBe(thread.id);
          }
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
              mergeReceiptId: mergeReceipt.receiptId,
              path: storyPath,
              baseRevision: "a".repeat(40),
            });
            savedFollowUp = true;
            return route.fulfill({
              status: 201,
              json: draft,
            });
          }
          if (path === `${base}/pull-requests/7/merge`) {
            const payload = route.request().postDataJSON();
            expect(payload).toMatchObject({
              connectionId,
              sourceGeneration: 3,
              expectedPullRequestUrl: thread.pullRequestUrl,
            });
            if (scenario === "editor") head = "d".repeat(40);
            if (payload.expectedHeadRevision !== head)
              return route.fulfill({
                status: 409,
                json: {
                  error: {
                    code: "review_head_changed",
                    message: "The pull request head changed.",
                  },
                },
              });
            expect(payload.recordHostMerge ?? false).toBe(hostMerged);
            recorded = true;
            mergeReceipt.reviewedHead = head;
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
                roles: [
                  reopened ? (editor ? "product_owner" : "viewer") : "engineer",
                ],
                capabilities: ["core", "product", "delivery"],
                actions: [
                  "workspace.view",
                  ...(!reopened ? ["engineering.use", "delivery.use"] : []),
                  ...(editor ? ["product.use"] : []),
                ],
              },
            ],
            [`${base}/repositories`]: [
              {
                id: connectionId,
                kind: "application",
                sourceGeneration: 3,
                provider: { fullName: "team/app" },
              },
            ],
            [`${base}/workbench/threads`]: [thread],
            [`${base}/workbench/threads/1`]: detail,
            [`${base}/workbench/threads/${thread.id}`]: detail,
            [`${base}/pull-requests`]: {
              connectionId,
              sourceGeneration: 3,
              pullRequests: [
                {
                  ...pr,
                  headSha: head,
                  ...(recorded && {
                    mergeReceipt,
                    mergeSha: "b".repeat(40),
                  }),
                },
                {
                  ...pr,
                  headSha: head,
                  number: 8,
                  storyPath: null,
                  storyRevision: null,
                  title: "Update invoices",
                  state: "open",
                  url: "https://forge.example/team/app/pulls/8",
                },
              ],
              provider: "forgejo",
              repositoryFullName: "team/app",
              repositoryUrl: "https://forge.example/team/app",
            },
            [`${base}/pull-requests/7/diff`]: {
              partial: scenario === "editor",
              headSha: head,
              changedFiles: [{ path: "src/checkout.ts", status: "M" }],
              diff: `diff --git a/src/checkout.ts b/src/checkout.ts\n@@ -1 +1 @@\n-total = subtotal\n+total = subtotal + tax`,
            },
            [`${base}/pull-requests/7/merge`]: mergeReceipt,
            [`${base}/stories/${story.id}/browser-checks`]: {
              criteria: [],
              attempts: [],
            },
            [`${base}/pull-requests/8/diff`]: {
              headSha: head,
              changedFiles: [],
              diff: "",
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
            [`${base}/drafts`]: { drafts: savedFollowUp ? [draft] : [] },
            [`${base}/drafts/2`]: draft,
            [`${base}/drafts/${thread.id}`]: draft,
            [`${base}/stories/drafts`]: {
              drafts: savedFollowUp ? [draft] : [],
            },
            [`${base}/analysis-sessions`]: { sessions: [] },
            [`${base}/schedules`]: { schedules: [] },
          };
          await route.fulfill({ json: responses[path] ?? [] });
        },
      );
      const deliveryPath = `/billing/delivery?pr=7&connectionId=${connectionId}&sourceGeneration=3`;
      if (checkStoryRecovery) {
        const header = page.locator("header").filter({ hasText: "Checkout" });
        let primaryResponse: "empty" | "disconnected" | "merged" = "empty";
        const failedSources = async (route: Route) => {
          if (new URL(route.request().url()).searchParams.has("connectionId"))
            return route.fulfill({
              json: {
                repositoryFullName:
                  primaryResponse === "merged" ? null : "team/app",
                pullRequests: [],
                delivery: { unavailable: primaryResponse !== "merged" },
              },
            });
          if (primaryResponse !== "merged")
            return route.fulfill({
              json: {
                repositoryFullName:
                  primaryResponse === "empty" ? "team/primary" : null,
                pullRequests: [],
              },
            });
          return route.fallback();
        };
        const prRoute = `**${base}/pull-requests?**`;
        await page.route(prRoute, failedSources);
        await page.clock.install();
        await page.goto(`/billing/artifacts/${storyPath}`);
        await expect(
          header.getByText("No pull requests found in available repositories", {
            exact: true,
          }),
        ).toBeVisible();
        primaryResponse = "disconnected";
        await page.clock.fastForward(30_000);
        await expect(
          header.getByText("Pull requests unavailable", { exact: true }),
        ).toBeVisible();
        primaryResponse = "merged";
        await page.clock.fastForward(30_000);
        await expect(
          header.getByText("Partial pull request count: 1 merged", {
            exact: true,
          }),
        ).toBeVisible();
        await expect(
          page.getByRole("link", { name: "PR #7: Other change" }),
        ).toBeVisible();
        await page.unroute(prRoute, failedSources);
        await page.clock.fastForward(30_000);
        await expect(
          header.getByText("Pull requests: 1 merged, 1 open", {
            exact: true,
          }),
        ).toBeVisible();
        const link = header.getByRole("link", { name: "Review PR #7" });
        const sidebarLink = page.getByRole("link", { name: "PR #7 open" });
        for (const [title, repo] of [
          ["Other change", "primary"],
          ["Implement checkout", "app"],
        ]) {
          await expect(
            page.getByRole("link", { name: `PR #7: ${title}` }),
          ).toHaveAttribute(
            "href",
            `https://forge.example/team/${repo}/pulls/7`,
          );
        }
        await expect(link).toHaveAttribute(
          "href",
          new RegExp(`connectionId=${connectionId}`),
        );
        await sidebarLink.click();
        await expect(page.locator("#delivery-pr-7")).toContainText(
          "#7 Implement checkout",
        );
        await page.goBack();
        await link.click();
        await expect(page).toHaveURL(/sourceGeneration=3/);
        expect(new URL(page.url()).searchParams.get("prUrl")).toBe(pr.url);
        await expect(page.locator("#delivery-pr-7")).toContainText(
          "#7 Implement checkout",
        );
      } else
        await page.goto(
          entry.startsWith("delivery") ? deliveryPath : `/billing/${entry}`,
        );
      await page.reload();
      if (scenario === "editor") await page.clock.install();
      const mergeControls = entry.startsWith("delivery")
        ? page.locator("#delivery-pr-7")
        : page;
      const merge = mergeControls.getByRole("button", {
        name: hostMerged ? "Record host merge" : "Merge PR",
        exact: true,
      });
      await merge.click();
      if (scenario === "editor") {
        await expect(
          page.getByRole("alert").filter({ hasText: "head changed" }),
        ).toBeVisible();
        await merge.click();
      }
      const receipt = page.locator('[data-slot="toast"]');
      await expect(receipt).toContainText("Merged PR #7");
      const reason =
        mergeReceipt.storyOutcome === "requires_review"
          ? "This workspace requires context review."
          : "The story changed";
      await expect(receipt).toContainText(reason);
      await expect(receipt).toContainText(storyPath);
      if (mergeReceipt.mergeCommitSha)
        await expect(receipt).toContainText("bbbbbbbb");
      const action = receipt.getByRole("button", {
        name: "Open current story",
      });
      if (scenario === "editor") {
        await page.clock.fastForward(6000);
        storyLookup.resolve();
        if (entry.startsWith("delivery"))
          await page.getByRole("link", { name: "Open current story" }).click();
        else await action.click();
        await page.getByRole("button", { name: "Edit story" }).click();
        await page
          .getByLabel("Title", { exact: true })
          .fill("Follow up on the merge");
        await expect(page).toHaveURL(/\/billing\/drafts\/2/);
        await expect(
          page.getByRole("link", { name: "team/app #7" }),
        ).toBeVisible();
        if (mergeReceipt.mergeCommitSha)
          await expect(
            page.getByText(mergeReceipt.mergeCommitSha, { exact: true }),
          ).toBeVisible();
        if (entry.startsWith("delivery")) {
          await page.goto(deliveryPath);
          await page
            .getByRole("link", { name: "Back to recent pull requests" })
            .click();
          await page.getByRole("link", { name: /Update invoices/ }).click();
          await expect(
            page
              .locator("#delivery-pr-8")
              .getByRole("button", { name: "Merge PR" }),
          ).toBeEnabled();
        }
      } else {
        if (scenario === "deleted story")
          await expect(receipt).toContainText("unavailable for editing");
        await expect(action).toHaveCount(0);
      }
      reopened = true;
      if (scenario === "editor") {
        await page.goto("/billing/product");
        await page
          .getByRole("link", { name: "Merge receipt: team/app #7" })
          .click();
        await page.reload();
        await expect(page).toHaveURL(/#merge-receipt-42$/);
        await expect(page).not.toHaveURL(
          /mergeReceiptId|mergePr|mergeRevision/,
        );
        const reference = page.getByRole("link", { name: "team/app #7" });
        await expect(reference).toHaveAttribute("href", thread.pullRequestUrl);
        await expect(page.locator("#merge-receipt-42")).toContainText(reason);
      }
      await page.goto(deliveryPath);
      await page.reload();
      const row = page.locator("#delivery-pr-7");
      await expect(row).toContainText(reason);
      await expect(row).toContainText("team/app #7");
      await expect(row).toContainText(storyPath);
      const followUp = row.getByRole("link", { name: "Open current story" });
      if (scenario === "editor") {
        await followUp.click();
        await expect(page).not.toHaveURL(/[?&]rev=/);
        await page.getByRole("button", { name: "Edit story" }).click();
        await page
          .getByLabel("Title", { exact: true })
          .fill("Follow up on the merge");
        await expect(page).toHaveURL(/\/billing\/drafts\/2/);
        await page.reload();
        await expect(
          page.getByRole("link", { name: "team/app #7" }),
        ).toBeVisible();
        await expect(
          page.getByText("b".repeat(40), { exact: true }),
        ).toHaveCount(mergeReceipt.mergeCommitSha ? 1 : 0);
        draft.mergeReceipt = {
          ...mergeReceipt,
          receiptId: 43,
          pullRequestNumber: 8,
          pullRequestUrl: thread.pullRequestUrl.replace(/7$/, "8"),
        };
        await page.goto(deliveryPath);
        await followUp.click();
        await page.getByRole("button", { name: "Edit story" }).click();
        await expect(
          page.getByText(/already linked to the merge/),
        ).toBeVisible();
        const patch = page.waitForRequest(
          (request) =>
            request.method() === "PATCH" &&
            request.url().endsWith(`/drafts/${thread.id}`),
        );
        await page
          .getByLabel("Title", { exact: true })
          .fill("Keep the existing merge link");
        expect((await patch).postDataJSON()).not.toHaveProperty(
          "mergeReceiptId",
        );
      } else {
        if (scenario === "deleted story")
          await expect(row).toContainText("unavailable for editing");
        await expect(followUp).toHaveCount(0);
      }
    });
  }
}
