import { expect, test } from "@playwright/test";

test("Product can reopen earlier findings, retry a failed validation and cancel the queued retry", async ({
  page,
}, testInfo) => {
  const workspaceId = "11111111-2222-4333-8444-555555555555";
  const userId = "aaaaaaaa-2222-4333-8444-555555555555";
  const workspace = {
    archivedAt: null as string | null,
    id: workspaceId,
    name: "Atlas",
    slug: "atlas",
    actions: ["workspace.view", "product.use"],
    roles: ["product_owner"],
    capabilities: ["core", "product"],
  };
  const base = `/api/workspaces/${workspaceId}`;
  const path = "context/product/stories/notifications.md";
  const revision = "a".repeat(40);
  let historical = false;
  const story = {
    id: "story-notifications",
    type: "story",
    path,
    title: "Notification preferences",
    status: "approved",
    authoritative: true,
    owners: [],
    capabilities: ["product"],
    markdown: "## Acceptance criteria\nSaved preferences apply immediately.",
    properties: {},
    relationships: [],
    errors: [],
    links: [],
  };
  const previous = {
    id: "bbbbbbbb-2222-4333-8444-555555555555",
    number: 1,
    status: "completed",
    stale: false,
    requestedByUserId: userId,
    origin: { kind: "artifact", artifactId: story.id },
    executionProvenance: { model: "reviewer" },
    sources: [
      {
        kind: "context",
        availability: "available",
        revision,
        connectionId: workspaceId,
      },
      {
        kind: "code",
        availability: "available",
        revision,
        connectionId: userId,
        sourceGeneration: 1,
      },
    ],
  };
  const latest = {
    ...previous,
    id: "cccccccc-2222-4333-8444-555555555555",
    number: 2,
    status: "queued",
  };
  const list = `${base}/analysis-sessions`;
  const sessions = [previous];
  const detail = `${list}/${latest.id}`;
  let canRetryValidation = false;
  let indexedRevision = revision;
  const draft = {
    id: "dddddddd-2222-4333-8444-555555555555",
    number: 3,
    path,
    status: "stale",
    existing: true,
    baseRevision: revision,
    artifact: story,
    updatedAt: "2026-01-01T00:00:00.000Z",
    findingSources: [] as unknown[],
  };
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    async (route) => {
      const url = new URL(route.request().url());
      if (
        url.pathname === `${base}/drafts/${draft.id}` &&
        route.request().method() === "PATCH"
      ) {
        const { expectedUpdatedAt, findingSelection, ...artifact } = route
          .request()
          .postDataJSON();
        expect(expectedUpdatedAt).toBe(draft.updatedAt);
        expect(findingSelection).toEqual({
          sessionId: previous.id,
          findingIds: ["finding"],
        });
        draft.artifact = artifact;
        draft.findingSources = [{ ...findingSelection, revision }];
        return route.fulfill({ json: draft });
      }
      if (
        url.pathname === `${detail}/retry` ||
        url.pathname === `${detail}/cancel`
      ) {
        expect(route.request().method()).toBe("POST");
        expect(route.request().postDataJSON()).toEqual({});
        latest.status = url.pathname.endsWith("/retry")
          ? "queued"
          : "cancelled";
        return route.fulfill({ json: { session: latest } });
      }
      if (url.pathname.startsWith(list))
        expect(url.searchParams.get("artifactId")).toBe(story.id);
      const responses: Record<string, unknown> = {
        "/api/session": {
          user: {
            id: userId,
            name: "Product contributor",
            email: "product@example.com",
          },
        },
        "/api/workspaces": [workspace],
        "/api/account/theme": { themePreference: "system" },
        [`${base}/artifact`]: {
          artifact: story,
          indexedRevision,
          sourceRevision: indexedRevision,
          historical,
          indexStatus: "current",
          sourceStatus: "current",
          backlinks: [],
          incomingRelationships: [],
          outgoingRelationships: [],
        },
        [`${base}/artifacts`]: {
          artifacts: [story],
          indexedRevision: revision,
          indexStatus: "current",
        },
        [`${base}/pull-requests`]: { pullRequests: [] },
        [`${base}/drafts`]: { drafts: [draft] },
        [`${base}/drafts/3`]: draft,
        [`${base}/drafts/${draft.id}`]: draft,
        [`${base}/context-evidence`]: { artifact: story },
        [`${base}/code/file`]: { path: "src/notify.ts", revision },
        [list]: { sessions },
        [detail]: {
          session: {
            ...latest,
            error:
              latest.status === "failed"
                ? {
                    code: "agent_unavailable",
                    message: "The agent was unavailable.",
                    retryable: true,
                  }
                : null,
          },
          findings: [],
          canRetryValidation,
        },
        [`${list}/${previous.id}`]: {
          session: previous,
          findings: [
            {
              id: "finding",
              title: "Missing email acceptance criterion",
              summary:
                "Specify whether saved preferences apply to email notifications.",
              uncertainty: "medium",
              evidenceCoverage: { level: "partial" },
              evidenceReferences: [
                { source: "context", reference: path, revision },
                {
                  source: "code",
                  reference: "src/notify.ts:12:0-15:1",
                  revision,
                },
              ],
              relationships: [],
            },
          ],
        },
      };
      return route.fulfill({ json: responses[url.pathname] ?? [] });
    },
  );
  await page.clock.install();
  await page.goto(`/atlas/artifacts/${path}`);
  const validationTab = page.getByRole("link", { name: "Story validation" });
  const storyText = page.getByText("Saved preferences apply immediately.");
  await expect(storyText).toBeVisible();
  const header = page.locator("header").filter({ hasText: story.title });
  const navigation =
    testInfo.project.name === "desktop"
      ? page.locator('a[aria-current="location"][title="Stories"]')
      : page.getByRole("button", { name: "Workspace navigation: Stories" });
  await expect(navigation).toBeVisible();
  await expect(header).toContainText("Latest validation #1: 1 finding");
  previous.stale = true;
  await page.clock.fastForward(16_000);
  await expect(header).toContainText("Latest validation #1: out of date");
  previous.stale = false;
  sessions.unshift(latest);
  await page.clock.fastForward(16_000);
  await expect(header).toContainText("Latest validation #2: queued");
  await expect(page.getByText("Validated", { exact: true })).toHaveCount(0);
  const history = page.getByLabel("Validation history");
  await expect(history).toBeHidden();
  await validationTab.press("Enter");
  await expect(navigation).toBeVisible();
  await expect(validationTab).toHaveAttribute("aria-current", "page");
  await expect(storyText).toBeHidden();
  await expect(history).toHaveValue(latest.id);
  await expect(history.locator("option:checked")).toContainText("Queued");
  latest.status = "running";
  await page.clock.fastForward(3000);
  await expect(header).toContainText("Latest validation #2: running");
  latest.status = "failed";
  await page.clock.fastForward(3000);
  await expect(header).toContainText("Latest validation #2: failed");
  await expect(history.locator("option:checked")).toContainText("Failed");
  await expect(page.getByText("The agent was unavailable.")).toBeVisible();
  const retry = page.getByRole("button", { name: "Retry", exact: true });
  await expect(retry).toHaveCount(0);
  canRetryValidation = true;
  await page.clock.fastForward(16_000);
  await expect(retry).toBeVisible();
  await history.selectOption(previous.id);
  const finding = page.getByText("Missing email acceptance criterion");
  await expect(finding).toBeVisible();
  await expect(header).toContainText("Latest validation #2: failed");
  await expect(page.getByRole("heading", { name: "1 finding" })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Pinned sources" }),
  ).toBeVisible();
  const sources = page.getByRole("button", { name: "Used 2 sources" });
  await expect(sources).toHaveAttribute("aria-expanded", "false");
  await sources.click();
  await expect(
    page.getByLabel("Evidence references").getByText(path),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Continue in worktree" }),
  ).toHaveCount(0);
  await history.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: testInfo.outputPath("validation-history.png"),
    animations: "disabled",
  });
  await page.getByRole("checkbox", { name: "Include in story" }).click();
  await expect(
    page.getByRole("link", { name: "Open shared changes #3" }),
  ).toHaveAttribute("href", /\/drafts\/3$/);
  await expect(
    page.getByRole("button", { name: "Preview changes" }),
  ).toHaveCount(0);
  draft.status = "draft";
  await page.clock.fastForward(6000);
  await page.getByRole("button", { name: "Preview changes" }).click();
  const preview = page.getByLabel("Proposed Markdown");
  await expect(preview).toContainText(
    "Specify whether saved preferences apply to email notifications.",
  );
  draft.updatedAt = "2026-01-01T01:00:00.000Z";
  draft.artifact = { ...story, markdown: "Another editor's note" };
  await page.clock.fastForward(6000);
  await expect(
    page.getByText("Another editor saved changes.", { exact: false }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Preview latest changes" }).click();
  await expect(preview).toContainText("Another editor's note");
  await preview.evaluate((element) =>
    element.scrollIntoView({ block: "center" }),
  );
  await page.screenshot({
    path: testInfo.outputPath("proposal.png"),
    animations: "disabled",
  });
  await page
    .getByRole("button", { name: "Add findings to story", exact: true })
    .click();
  await expect(page).toHaveURL(/\/drafts\/3/);
  await page.reload();
  const evidence = page.getByRole("region", {
    name: "Findings behind these changes",
  });
  await expect(evidence).toContainText("Missing email acceptance criterion");
  await expect(evidence).toContainText(revision);
  await expect(evidence.getByRole("link", { name: path })).toHaveAttribute(
    "href",
    /context-evidence/,
  );
  await expect(
    evidence.getByRole("link", { name: "src/notify.ts:12:0-15:1" }),
  ).toHaveAttribute("href", /code\/blob\/src\/notify\.ts\?.*#L12/);
  await page.screenshot({
    path: testInfo.outputPath("draft.png"),
    animations: "disabled",
  });
  await page.goBack();
  indexedRevision = "b".repeat(40);
  await page.reload();
  await expect(validationTab).toHaveAttribute("aria-current", "page");
  await expect(history).toHaveValue("");
  await expect(header).not.toContainText("Latest validation #2: failed");
  await history.selectOption(previous.id);
  await expect(
    page.getByRole("checkbox", { name: /Stale finding/ }),
  ).toBeDisabled();
  await history.selectOption(latest.id);
  await expect(history.locator("option:checked")).toContainText("at aaaaaaa");
  await expect(
    page.getByText("This validation covers an earlier story revision."),
  ).toBeVisible();
  await retry.click();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByText("Cancelled", { exact: true })).toBeVisible();
  latest.status = "running";
  indexedRevision = revision;
  await page.reload();
  await expect(header).toContainText("Latest validation #2: running");
  await history.selectOption(previous.id);
  await expect(finding).toBeVisible();
  latest.status = "completed";
  await page.clock.fastForward(6000);
  await expect(header).toContainText("Latest validation #2: no findings");
  await expect(history).toHaveValue(previous.id);
  await expect(page.getByText("Validation #1", { exact: true })).toBeVisible();
  await expect(finding).toBeVisible();
  await history.selectOption(latest.id);
  await expect(
    page.getByText("Validation #2 reported no findings."),
  ).toBeVisible();
  const documents = encodeURIComponent(JSON.stringify({ q: "notifications" }));
  await page.goto(`/atlas/artifacts/${path}?documents=${documents}`);
  await expect(header).toContainText("Latest validation #2: no findings");
  await expect(page.getByRole("main", { name: "Documents" })).toBeVisible();
  await validationTab.press("Enter");
  await expect(
    page.getByRole("link", { name: "All documents" }),
  ).toHaveAttribute("href", /q=notifications/);
  await expect(page.getByRole("main", { name: "Documents" })).toBeVisible();
  historical = true;
  await page.reload();
  await history.selectOption(previous.id);
  await expect(finding).toBeVisible();
  await expect(
    page.getByRole("checkbox", { name: "Include in story" }),
  ).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("historical-findings.png"),
    animations: "disabled",
  });
  historical = false;
  workspace.archivedAt = new Date().toISOString();
  workspace.actions = ["workspace.view"];
  await page.reload();
  await history.selectOption(previous.id);
  await expect(finding).toBeVisible();
  await expect(retry).toHaveCount(0);
});
