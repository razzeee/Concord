import { expect, test } from "@playwright/test";

test("Find gaps previews the current view and starts the chosen scope", async ({
  page,
}) => {
  const workspaceId = "11111111-2222-4333-8444-555555555555";
  const base = `/api/workspaces/${workspaceId}`;
  const revision = "a".repeat(40);
  const artifact = {
    artifactId: "11111111-2222-4333-8444-555555555556",
    id: "story-receipt",
    title: "Download receipts",
    type: "story",
    path: "context/product/stories/receipt.md",
    authoritative: true,
    status: "approved",
    capabilities: ["product"],
    owners: [],
    properties: {},
    links: [],
    relationships: [],
    errors: [],
    markdown: "Customers can download receipts.",
  };
  const repositories = ["Web", "Mobile"].map((name, i) => ({
    name,
    id: `11111111-2222-4333-8444-55555555555${i}`,
    revision,
    generation: 1,
  }));
  const started: unknown[] = [];
  let status = "queued";
  let id = "11111111-2222-4333-8444-555555555557";
  const scan = () => ({
    id,
    revision,
    scope: "published",
    status,
    createdAt: "2026-07-14T12:00:00Z",
    completedAt: status === "queued" ? null : "2026-07-14T12:01:00Z",
    errorCode: status === "partial" ? "design_unavailable" : null,
    storyCount: ["partial", "completed"].includes(status) ? 1 : null,
    retryId: null as string | null,
  });
  const previous: ReturnType<typeof scan>[] = [];
  await page.route("/api/**", (route) => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    if (pathname === `${base}/events`)
      return route.fulfill({ contentType: "text/event-stream", body: "" });
    if (pathname === `${base}/gap-scans/preview`) {
      const input = request.postDataJSON();
      return route.fulfill({
        json: {
          previewId: "b".repeat(64),
          documentCount: input.documentIds?.length ?? 4,
          documentIds: input.documentIds ?? [artifact.artifactId],
          focus: input.focus ?? "",
          repositories: repositories.filter(
            (r) => !input.repositoryIds || input.repositoryIds.includes(r.id),
          ),
          designs: [],
        },
      });
    }
    if (pathname === `${base}/gap-scans`) {
      if (request.method() === "GET")
        return route.fulfill({
          json: started.length ? [scan(), ...previous] : [],
        });
      started.push(request.postDataJSON());
      return route.fulfill({ status: 202, json: scan() });
    }
    if (
      pathname === `${base}/gap-scans/${id}/cancel` ||
      pathname === `${base}/gap-scans/${id}/retry`
    ) {
      const cancel = pathname.endsWith("/cancel");
      if (!cancel) {
        const retryId = "11111111-2222-4333-8444-555555555558";
        previous.push({ ...scan(), retryId });
        id = retryId;
      }
      status = cancel ? "cancelled" : "queued";
      return route.fulfill({ status: cancel ? 200 : 202, json: scan() });
    }
    const responses: Record<string, unknown> = {
      "/api/session": {
        user: {
          id: "aaaaaaaa-2222-4333-8444-555555555555",
          name: "Sam Lee",
          email: "sam@example.com",
        },
      },
      "/api/account/theme": { themePreference: "system" },
      "/api/workspaces": [
        {
          id: workspaceId,
          slug: "atlas",
          name: "Atlas",
          actions: ["workspace.view", "product.use"],
          roles: ["product_owner"],
          capabilities: ["core", "product"],
          archivedAt: null,
          aiValidationEnabled: true,
        },
      ],
      [`${base}/repositories`]: [
        { kind: "context", revision, url: "https://git.example/context.git" },
      ],
      [`${base}/penpot/sources`]: { sources: [] },
      [`${base}/analysis-sessions`]: { sessions: [] },
      [`${base}/pull-requests`]: { pullRequests: [] },
      [`${base}/drafts`]: { drafts: [] },
      [`${base}/stories/drafts`]: { drafts: [] },
      [`${base}/artifacts`]: {
        sourceStatus: "current",
        sourceRevision: revision,
        indexedRevision: revision,
        indexStatus: "current",
        artifacts: searchParams.get("type") === "feature" ? [] : [artifact],
      },
      [`${base}/artifact`]: {
        sourceStatus: "current",
        sourceRevision: revision,
        indexedRevision: revision,
        indexStatus: "current",
        artifact,
        backlinks: [],
        incomingRelationships: [],
        outgoingRelationships: [],
      },
      [`${base}/artifacts/${artifact.artifactId}/neighborhood`]: {
        nodes: [],
        edges: [],
      },
    };
    return route.fulfill({ json: responses[pathname] ?? [] });
  });
  const dialog = page.getByRole("dialog");
  const find = page.getByRole("button", { name: "Find gaps" });
  for (const [path, label] of [
    ["", "Workspace"],
    ["/artifacts", "Current list"],
    [`/artifacts/${artifact.path}`, "Download receipts"],
    ["/product?q=receipts", "Current list"],
  ] as const) {
    await page.goto(`/atlas${path}`);
    await find.click({ timeout: 8000 });
    await expect(dialog).toContainText(label);
    await expect(dialog).toContainText(path ? "1 document" : "4 documents");
    await expect(dialog).toContainText("2 repositories");
    if (!path.startsWith("/product")) {
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
    }
  }
  await dialog.getByLabel("Focus").fill("Download receipts");
  await dialog.getByRole("button", { name: "Clear repositories" }).click();
  await expect(dialog).toContainText("0 repositories");
  await dialog.getByRole("button", { name: "Select all repositories" }).click();
  await expect(dialog).toContainText("2 repositories");
  await dialog.getByLabel("Mobile").click();
  await expect(dialog).toContainText("1 repository");
  await dialog.getByRole("button", { name: "Start scan" }).click();
  await expect(dialog).toContainText("Scan queued");
  expect(started).toEqual([
    {
      documentIds: [artifact.artifactId],
      focus: "Download receipts",
      repositoryIds: [repositories[0]!.id],
      designIds: [],
      previewId: "b".repeat(64),
    },
  ]);
  await dialog.getByRole("button", { name: "Done" }).click();
  await page.goto("/atlas");
  await find.click();
  await dialog
    .getByRole("button", { name: "Cancel scan" })
    .click({ timeout: 4000 });
  await expect(dialog).toContainText("Scan cancelled");
  await dialog.getByRole("button", { name: "Retry scan" }).click();
  await expect(dialog).toContainText("Scan queued");
  await expect(dialog).toContainText("Scan cancelled");
  await expect(dialog.getByRole("button", { name: "Retry scan" })).toHaveCount(
    0,
  );
  status = "partial";
  await page.keyboard.press("Escape");
  await expect(find).toContainText("Partial results");
  await find.click();
  await expect(dialog).toContainText("Designs unavailable");
  await expect(dialog).toContainText("1 published story");
  status = "completed";
  await page.reload();
  await expect(find).toContainText("Scan complete");
});
