import { expect, test } from "@playwright/test";

test("Find gaps is available on Gaps and Documents and starts the chosen scope", async ({
  page,
}) => {
  const workspaceId = "11111111-2222-4333-8444-555555555555";
  const base = `/api/workspaces/${workspaceId}`;
  const revision = "a".repeat(40);
  const artifact = {
    artifactId: "11111111-2222-4333-8444-555555555556",
    id: "story-eclipse",
    title: "Track lunar eclipses",
    type: "story",
    path: "context/product/stories/eclipse.md",
    authoritative: true,
    status: "approved",
    capabilities: ["product"],
    owners: [],
    properties: {},
    links: [],
    relationships: [],
    errors: [],
    markdown: "Observers can track lunar eclipses.",
  };
  const repositories = ["Web", "Mobile"].map((name, i) => ({
    name,
    id: `11111111-2222-4333-8444-55555555555${i}`,
    revision,
    generation: 1,
  }));
  const design = {
    id: "11111111-2222-4333-8444-555555555559",
    name: "Observer screens",
    snapshotId: "11111111-2222-4333-8444-555555555560",
  };
  const started: unknown[] = [];
  let status = "queued";
  let id = "11111111-2222-4333-8444-555555555557";
  const scan = () => ({
    comparison:
      status === "completed"
        ? { baselineId: "11111111-2222-4333-8444-555555555559", checked: 1 }
        : null,
    id,
    revision,
    scope: "published",
    status,
    createdAt: "2026-07-14T12:00:00Z",
    completedAt: status === "queued" ? null : "2026-07-14T12:01:00Z",
    errorCode: status === "partial" ? "design_unavailable" : null,
    storyCount: ["partial", "completed"].includes(status) ? 1 : null,
    includeIdeas: scans.has(`${base}/gap-scans/${id}`),
    retryId: null as string | null,
  });
  const previous: ReturnType<typeof scan>[] = [];
  const selection = {
    documentCount: 1,
    repositories,
    designs: [design],
    focus: artifact.title,
  };
  const foundGapId = "11111111-2222-4333-8444-555555555574";
  const resultFor = (entry: ReturnType<typeof scan>) => ({
    ...entry,
    selection,
    ideas: [],
  });
  const saved: unknown[] = [];
  const idea = {
    sourceTitle: artifact.title,
    title: "Plan an observation",
    description:
      "As an observer, I want a reminder before a lunar eclipse so I have time to set up my telescope.",
  };
  const scans = new Map<string, object>();
  const results = [
    { ideasUnavailable: true, ideas: [] },
    { ideas: [] },
    { ideas: [idea] },
  ];
  await page.route("/api/**", (route) => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    if (pathname === `${base}/events`)
      return route.fulfill({ contentType: "text/event-stream", body: "" });
    if (pathname === `${base}/gaps` && searchParams.get("scanId") === id)
      return route.fulfill({
        json: {
          openCount: 1,
          items: [
            {
              id: foundGapId,
              evidence: { title: "Lunar eclipse notification" },
              reason: "The story has no acceptance criteria for notifications.",
            },
          ],
        },
      });
    if (pathname === `${base}/gap-scans/preview`) {
      const input = request.postDataJSON();
      return route.fulfill({
        json: {
          previewId: "b".repeat(64),
          documentCount: input.documentIds?.length ?? 4,
          includeDelivery: input.includeDelivery ?? true,
          documentIds: input.documentIds ?? [artifact.artifactId],
          focus: input.focus ?? "",
          repositories: repositories.filter(
            (r) => !input.repositoryIds || input.repositoryIds.includes(r.id),
          ),
          designs: input.designIds?.length === 0 ? [] : [design],
        },
      });
    }
    if (pathname === `${base}/gap-scans`) {
      if (request.method() === "GET")
        return route.fulfill({
          json: started.length ? [scan(), ...previous] : [],
        });
      const input = request.postDataJSON();
      if (input.includeIdeas) {
        previous.unshift(scan());
        id = crypto.randomUUID();
        status = "completed";
        scans.set(`${base}/gap-scans/${id}`, {
          ...resultFor(scan()),
          includeIdeas: true,
          selection: { ...selection, includeIdeas: true },
          ...results.shift(),
        });
      }
      started.push(input);
      return route.fulfill({
        status: 202,
        json: scans.get(`${base}/gap-scans/${id}`) ?? resultFor(scan()),
      });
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
      return route.fulfill({
        status: cancel ? 200 : 202,
        json: cancel
          ? { ...resultFor(scan()), selection: null }
          : resultFor(scan()),
      });
    }
    if (scans.has(pathname))
      return route.fulfill({ json: scans.get(pathname) });
    if (pathname.startsWith(`${base}/gap-scans/`)) {
      const entry = [scan(), ...previous].find((item) =>
        pathname.endsWith(`/${item.id}`),
      );
      return entry
        ? route.fulfill({ json: resultFor(entry) })
        : route.fulfill({
            status: 404,
            json: { message: "Scan was not found" },
          });
    }
    if (pathname === `${base}/drafts` && request.method() === "POST") {
      saved.push(request.postDataJSON());
      return route.fulfill({ status: 201, json: { number: 1 } });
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
          actions: ["workspace.view", "product.use", "delivery.use"],
          roles: ["product_owner", "engineer"],
          capabilities: ["core", "product", "design", "delivery"],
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
      [`${base}/gaps`]: { items: [], openCount: 0 },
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
  const view = page.getByRole("main", { name: "Gaps", exact: true });
  const find = page.getByRole("button", { name: "Find gaps" });
  const history = view.getByRole("link", { name: "Scan history", exact: true });
  const goToNewScan = async () => {
    await view.getByRole("link", { name: "New scan", exact: true }).click();
    await expect(
      view.getByRole("heading", { name: "New gap scan" }),
    ).toBeVisible();
  };
  for (const [path, heading] of [
    ["", "Atlas"],
    [`/artifacts/${artifact.path}`, artifact.title],
    ["/product", "Stories"],
  ] as const) {
    await page.goto(`/atlas${path}`);
    await expect(
      page.getByRole("heading", { name: heading, exact: true }),
    ).toBeVisible();
    await expect(find).toHaveCount(0);
  }
  for (const [path, label, count] of [
    ["/gaps", "Workspace", 4],
    ["/artifacts", "Current list", 1],
  ] as const) {
    await page.goto(`/atlas${path}`);
    await find.click({ timeout: 8000 });
    await expect(page).toHaveURL(/\/gaps\/scans\/new$/);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(view).toContainText(label);
    await expect(view).toContainText(
      count === 1 ? "1 document" : "4 documents",
    );
    await expect(view).toContainText("2 repositories");
    await expect(view).toContainText("1 design");
    await expect(view.getByLabel("Check merge receipts")).toBeChecked();
    await expect(view.getByLabel("Include product ideas")).not.toBeChecked();
    await expect(view.getByLabel("Full scan")).not.toBeChecked();
    if (path === "/gaps") {
      await view.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(page).toHaveURL(/\/atlas\/gaps$/);
      await history.click();
      await goToNewScan();
      await view.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(page).toHaveURL(/\/atlas\/gaps\/scans$/);
    }
  }
  await page.reload();
  await expect(view).toContainText("1 document");
  const details = view.getByText("What the scan checks");
  const scanRules = view.getByText(
    /compares static JSX control labels and duration constants with published text/,
  );
  await expect(scanRules).toBeHidden();
  await details.click();
  await expect(scanRules).toBeVisible();
  await details.click();
  await expect(scanRules).toBeHidden();

  await view.getByLabel(design.name).click();
  await expect(view).toContainText("0 designs");
  await view.getByLabel(design.name).click();
  await expect(view).toContainText("1 design");
  await view.getByLabel("Focus").fill(artifact.title);
  await view.getByRole("button", { name: "Clear repositories" }).click();
  await expect(view).toContainText("0 repositories");
  await expect(view.getByLabel("Check merge receipts")).toBeDisabled();
  await view.getByRole("button", { name: "Select all repositories" }).click();
  await expect(view).toContainText("2 repositories");
  await view.getByLabel("Mobile").click();
  await expect(view).toContainText("1 repository");
  const delivery = view.getByLabel("Check merge receipts");
  await delivery.click();
  await expect(delivery).not.toBeChecked();
  await delivery.click();
  await expect(delivery).toBeChecked();
  await view.getByLabel("Full scan").click();
  await view.getByLabel("Full scan").click();
  await expect(view.getByLabel("Full scan")).not.toBeChecked();
  await view.getByLabel("Full scan").click();
  const start = view.getByRole("button", { name: "Start scan" });
  await start.click();
  await expect(page).toHaveURL(`/atlas/gaps/scans/${id}`);
  await expect(view).toContainText("Scan queued");
  expect(started).toEqual([
    {
      documentIds: [artifact.artifactId],
      focus: artifact.title,
      fullScan: true,
      includeIdeas: false,
      includeDelivery: true,
      repositoryIds: [repositories[0]!.id],
      designIds: [design.id],
      previewId: "b".repeat(64),
    },
  ]);
  await page.reload();
  await view.getByRole("button", { name: "Cancel scan" }).click();
  await expect(view).toContainText("Scan cancelled");
  await expect(
    view.getByRole("region", { name: "Scan sources" }),
  ).toContainText("1 document");
  const cancelledPath = new URL(page.url()).pathname;
  await view.getByRole("button", { name: "Retry scan" }).click();
  await expect(page).not.toHaveURL(cancelledPath);
  await expect(view).toContainText("Scan queued");
  await page.goBack();
  await expect(view.getByRole("link", { name: "Open retry" })).toBeVisible();
  await view.getByRole("link", { name: "Open retry" }).click();
  status = "partial";
  await page.reload();
  await expect(view).toContainText("Designs unavailable");
  await expect(view).toContainText("1 published story");
  await expect(
    view.getByRole("link", { name: /Lunar eclipse notification/ }),
  ).toHaveAttribute("href", `/atlas/gaps?gap=${foundGapId}`);
  status = "completed";
  await page.reload();
  await expect(view).toContainText("Scan complete");
  await expect(view).toContainText("Changes since");
  await history.click();
  await expect(
    view.getByRole("link", { name: /Scan cancelled/ }),
  ).toBeVisible();
  await goToNewScan();
  await expect(view.getByLabel("Full scan")).not.toBeChecked();
  const toggle = view.getByLabel("Include product ideas");
  await toggle.click();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  for (const message of [
    "Product ideas are unavailable",
    "No product ideas for this scan.",
  ]) {
    await toggle.click();
    await start.click();
    await expect(view).toContainText(message);
    await expect(
      view.getByRole("button", { name: "Preview story" }),
    ).toHaveCount(0);
    await history.click();
    await goToNewScan();
    await expect(toggle).not.toBeChecked();
  }
  await toggle.click();
  await start.click();
  await expect(view).toContainText(idea.title);
  await page.reload();
  await expect(view).toContainText(idea.title);
  await history.click();
  const ideasRuns = view.getByRole("link", {
    name: /Scan complete.*Product ideas/,
  });
  await ideasRuns.nth(1).click();
  await expect(view).toContainText("No product ideas for this scan.");
  await history.click();
  await ideasRuns.first().click();
  await expect(view).toContainText(idea.title);
  expect(started[1]).toMatchObject({ includeIdeas: true });
  await view.getByRole("button", { name: "Preview story" }).click();
  const title = page.getByLabel("Title", { exact: true });
  await expect(title).toHaveValue(idea.title);
  expect(saved).toEqual([]);
  await title.fill("Remind me before an eclipse");
  await expect
    .poll(() => saved)
    .toMatchObject([
      {
        artifact: {
          type: "story",
          title: "Remind me before an eclipse",
          markdown: expect.stringContaining(idea.description),
        },
      },
    ]);
});
