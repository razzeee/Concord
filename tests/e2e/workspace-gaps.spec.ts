import { expect, test, type Page } from "@playwright/test";
import type { GetApiWorkspacesWorkspaceIdGaps200ItemsItemActivityItem as GapActivity } from "../../apps/web/src/api/generated/models/getApiWorkspacesWorkspaceIdGaps200ItemsItemActivityItem";

async function workspaceGaps(page: Page) {
  const workspaceId = "11111111-2222-4333-8444-555555555555";
  const base = `/api/workspaces/${workspaceId}`;
  const revision = "a".repeat(40);
  const evidence = {
    stableId: "requirement-refund",
    title: "Refund deadline",
    path: "context/product/requirements/refund.md",
    quote: "Customers can request refunds within 30 days.",
    revision,
  };
  const sam = { id: "aaaaaaaa-2222-4333-8444-555555555555", name: "Sam Lee" };
  const alex = { id: "alex", name: "Alex Bell" };
  const gap = {
    version: "a".repeat(64),
    id: "refund",
    kind: "inconsistent",
    impact: "High",
    status: "open",
    documentType: "requirement",
    feature: { id: "feature-refunds", title: "Refunds" },
    assignee: null,
    scope: "published",
    reason:
      "The requirement and story give customers different refund deadlines.",
    impactReason: "Customers could miss the deadline for a refund.",
    uncertainty: "The sources disagree about which deadline applies.",
    evidence,
    relatedEvidence: {
      ...evidence,
      stableId: "story-refund",
      title: "Request a refund",
      path: "context/product/stories/refund.md",
      quote: "Customers can request refunds within 60 days.",
    },
    actions: ["Edit the requirement", "Draft a corrective story"],
    activity: [
      { action: { type: "found" }, actor: sam, at: "2026-03-16T10:00:00Z" },
      { action: { type: "dismiss" }, actor: sam, at: "2026-03-16T10:01:00Z" },
      {
        action: {
          type: "evidence_changed",
          reason:
            "The deadline in story-refund changed from 45 days to 60 days.",
        },
        actor: alex,
        at: "2026-03-16T10:02:00Z",
      },
    ],
  };
  const receipt = {
    ...gap,
    id: "receipt",
    kind: "missing",
    impact: "Medium",
    status: "in_progress",
    feature: null,
    documentType: "feature",
    evidence: {
      ...evidence,
      title: "Download receipts",
      path: "context/product/features/receipts.md",
      quote: "Customers must be able to download receipts.",
    },
    relatedEvidence: undefined,
    actions: ["Draft a story", "Link an existing story"],
    impactReason: "Delivery planning may overlook receipt downloads.",
    uncertainty: "A story may describe the outcome in other words.",
    activity: [
      ...gap.activity,
      {
        action: { type: "draft_created" },
        actor: alex,
        at: "2026-03-17T11:00:00Z",
      },
    ],
    reason: "No published story covers receipt downloads.",
    proposal: {
      kind: "draft",
      draftNumber: 7,
      href: "/atlas/drafts/7",
      revision,
    },
  };
  const designEvidence = {
    match: "suggested",
    sourceId: "11111111-2222-4333-8444-555555555556",
    snapshotId: "11111111-2222-4333-8444-555555555557",
    revision: "4:1",
    object: {
      id: "board-refund",
      kind: "board",
      name: "Request a refund",
      pageId: "refunds",
      sourceUrl: "https://design.example/view?board-id=board-refund",
    },
  };
  const code = {
    ...gap,
    id: "mobile",
    evidence: { ...evidence, title: "Mobile refund policy" },
    reason:
      "The requirement specifies 30 days. The constant in store/mobile specifies 45 days.",
    relatedEvidence: {
      stableId: "mobile",
      title: "store/mobile",
      path: "src/Checkout.tsx",
      revision: "c".repeat(40),
      quote: "requestRefundsWithinDays = 45",
      code: { line: 7, generation: 1 },
    },
  };
  const items = [
    gap,
    receipt,
    {
      ...gap,
      id: "refund-board",
      kind: "unlinked",
      impact: "Low",
      documentType: "story",
      evidence: gap.relatedEvidence,
      relatedEvidence: undefined,
      designEvidence,
      reason: "The board matches the story title but has no confirmed link.",
      impactReason: "Reviewers have to find the design by hand.",
      uncertainty: "The same name may refer to a different design.",
      actions: ["Review the suggested Penpot link"],
    },
    code,
    {
      ...gap,
      id: "delivery",
      documentType: "story",
      kind: "missing",
      evidence: gap.relatedEvidence,
      relatedEvidence: undefined,
      reason: "No published acceptance evidence links to story-refund.",
      impactReason:
        "Reviewers cannot tell whether the refund met the criteria.",
      uncertainty: "The team may have recorded acceptance elsewhere.",
      actions: ["Review the merge receipts"],
      deliveryEvidence: [
        {
          receiptId: 83,
          repositoryId: workspaceId,
          generation: 1,
          repository: "store/web",
          pullRequestNumber: 7,
          revision: "b".repeat(40),
          mergedRevision: true,
        },
      ],
    },
    ...Array.from({ length: 17 }, (_, i) => ({
      ...gap,
      id: `order-${i}`,
      feature: { id: "orders", title: "Order history" },
      assignee: i === 0 ? alex : null,
      evidence: { ...evidence, title: `Order policy ${i + 1}` },
    })),
  ];
  const activity: GapActivity[] = [
    {
      actor: sam,
      action: { type: "report" },
      at: "2026-03-18T10:00:00Z",
    },
  ];
  const manual = {
    ...gap,
    id: "manual",
    relatedEvidence: undefined,
    actions: [],
    kind: "incomplete",
    reason: "The policy omits the refund method.",
    impact: "Medium",
    impactReason: "Customers need to know where the money goes.",
    uncertainty: "A workspace member reported this gap. No scan verified it.",
    activity,
  };
  const decisions = [
    { type: "assign", userId: alex.id },
    { type: "comment", text: "Please check the card refund policy." },
    {
      type: "impact",
      impact: "High",
      reason: "The release depends on this policy.",
    },
    { type: "dismiss", reason: "Covered by the payment policy." },
    { type: "reopen" },
    { type: "resolve" },
    { type: "reopen" },
  ] as const;
  let reported = false;
  let step = 0;
  await page.route("/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === `${base}/gaps` && route.request().method() === "POST") {
      expect(route.request().postDataJSON()).toEqual({
        artifactId: "policy",
        quote: evidence.quote,
        kind: manual.kind,
        reason: manual.reason,
        impact: manual.impact,
        impactReason: manual.impactReason,
      });
      reported = true;
      return route.fulfill({ status: 201, json: { id: manual.id } });
    }
    if (path === `${base}/gaps/manual/actions`) {
      expect(route.request().postDataJSON()).toEqual({
        version: manual.version,
        action: decisions[step],
      });
      const action = decisions[step++]!;
      manual.version = String(step).repeat(64);
      manual.activity.push({
        actor: sam,
        at: `2026-03-18T10:0${step}:00Z`,
        action:
          action.type === "assign" ? { type: "assign", member: alex } : action,
      });
      if (action.type === "impact") {
        manual.impact = "High";
        manual.impactReason = action.reason;
      }
      manual.status =
        action.type === "dismiss"
          ? "dismissed"
          : action.type === "resolve"
            ? "resolved"
            : "open";
      return route.fulfill({ json: { id: manual.id } });
    }
    if (path === `${base}/events`)
      return route.fulfill({ contentType: "text/event-stream", body: "" });
    const artifact = {
      artifactId: "policy",
      id: evidence.stableId,
      path: evidence.path,
      type: "requirement",
      status: "approved",
      capabilities: ["product"],
      owners: [],
      properties: {},
      links: [],
      relationships: [],
      errors: [],
      title: evidence.title,
      authoritative: true,
      markdown: evidence.quote,
    };
    const responses: Record<string, unknown> = {
      "/api/session": {
        user: {
          id: "aaaaaaaa-2222-4333-8444-555555555555",
          name: "Sam Lee",
          email: "sam@example.com",
        },
      },
      [`${base}/member-identities`]: [
        {
          id: "aaaaaaaa-2222-4333-8444-555555555555",
          name: "Sam Lee",
          handle: "@sam@team.example",
        },
      ],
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
      [`${base}/gap-assignees`]: [sam, alex],
      [`${base}/gaps`]: {
        openCount: reported && manual.status === "open" ? 21 : 20,
        items: reported
          ? [...items, { ...manual, assignee: step ? alex : null }]
          : items,
      },
      [`${base}/repositories`]: [
        { kind: "context", revision, url: "https://git.example/context.git" },
      ],
      [`${base}/stories/drafts`]: { drafts: [] },
      [`${base}/analysis-sessions`]: { sessions: [] },
      [`${base}/pull-requests`]: { pullRequests: [] },
      [`${base}/penpot/sources`]: { sources: [] },
      [`${base}/drafts`]: { drafts: [] },
      [`${base}/artifacts`]: {
        sourceStatus: "current",
        sourceRevision: revision,
        indexedRevision: revision,
        indexStatus: "current",
        artifacts: [artifact],
      },
      [`${base}/artifact`]: {
        artifact,
        historical: true,
        indexedRevision: evidence.revision,
        backlinks: [],
        incomingRelationships: [],
        outgoingRelationships: [],
      },
      [`${base}/artifacts/policy/neighborhood`]: {
        indexedRevision: evidence.revision,
        nodes: [],
        edges: [],
      },
    };
    return route.fulfill({ json: responses[path] ?? [] });
  });
  return {
    evidence,
    gap,
    code,
    manual,
    alex,
    decisions,
    designEvidence,
    items,
  };
}

test("withdraw confirmed drafts when a gap changes or becomes inaccessible", async ({
  page,
}) => {
  const { items, gap, code } = await workspaceGaps(page);
  await page.goto("/atlas/gaps");
  for (const title of [gap.evidence.title, code.evidence.title])
    await page.getByRole("checkbox", { name: `Select ${title}` }).check();
  await page.getByRole("button", { name: "Preview drafts" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("checkbox").nth(0).check();
  await dialog.getByRole("checkbox").nth(1).check();
  await expect(
    dialog.getByRole("button", { name: "Save 2 drafts" }),
  ).toBeEnabled();
  gap.version = "b".repeat(64);
  items.splice(items.indexOf(code), 1);
  await expect(dialog).toContainText("Skipped: The gap changed.");
  await expect(dialog).toContainText("Skipped: Access is no longer available.");
  await expect(dialog).not.toContainText(code.relatedEvidence.title);
  await expect(
    dialog.getByRole("button", { name: "Save 0 drafts" }),
  ).toBeDisabled();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Clear selection" }).click();
  await expect(page.getByRole("checkbox", { checked: true })).toHaveCount(0);
});

test("save only confirmed gap drafts and retry only the failed save", async ({
  page,
}) => {
  await workspaceGaps(page);
  const saves: string[] = [];
  const owners: string[][] = [];
  let requestId: string | undefined;
  await page.route("**/drafts", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const body = route.request().postDataJSON();
    saves.push(body.gap.id);
    owners.push(body.artifact.owners);
    if (body.gap.id === "mobile") {
      if (!requestId) {
        requestId = body.requestId;
        return route.fulfill({ status: 503 });
      }
      expect(body.requestId).toBe(requestId);
    }
    return route.fulfill({ status: 201, json: { number: saves.length } });
  });
  await page.goto("/atlas/gaps");
  for (const title of [
    "Refund deadline",
    "Mobile refund policy",
    "Order policy 1",
  ])
    await page
      .getByRole("checkbox", { name: `Select ${title}`, exact: true })
      .check();
  const preview = page.getByRole("button", { name: "Preview drafts" });
  await page
    .getByRole("checkbox", { name: "Select Mobile refund policy" })
    .scrollIntoViewIfNeeded();
  await expect(preview).toBeInViewport();
  await preview.click();
  await expect(page.getByLabel("Proposed text")).toHaveCount(3);
  await page.getByLabel("Include draft").nth(0).check();
  await page.getByLabel("Include draft").nth(1).check();
  expect(saves).toEqual([]);
  await page.getByRole("button", { name: "Save 2 drafts" }).click();
  await expect(page.getByText("Draft saved")).toHaveCount(1);
  await page.getByRole("button", { name: "Retry failed" }).click();
  await expect(page.getByText("Draft saved")).toHaveCount(2);
  expect(saves).toEqual(["refund", "mobile", "mobile"]);
  expect(owners[0]).toEqual(["@sam@team.example"]);
});

for (const action of ["Dismiss", "Resolve"] as const) {
  test(`${action} selected gaps and withhold stale and restricted evidence`, async ({
    page,
  }) => {
    const { gap, code } = await workspaceGaps(page);
    const changed: string[] = [];
    await page.route("**/gaps/*/actions", (route) => {
      const id = route.request().url().split("/").at(-2)!;
      const body = route.request().postDataJSON();
      expect(body).toEqual({
        version: gap.version,
        action:
          action === "Dismiss"
            ? { type: "dismiss", reason: "Already covered." }
            : { type: "resolve" },
      });
      if (id === gap.id) return route.fulfill({ status: 409 });
      if (id === code.id)
        return route.fulfill({
          status: 403,
          json: { error: { message: code.relatedEvidence.quote } },
        });
      changed.push(id);
      return route.fulfill({ json: { id } });
    });
    await page.goto("/atlas/gaps");
    for (const title of [
      "Refund deadline",
      "Mobile refund policy",
      "Order policy 1",
      "Order policy 2",
    ])
      await page
        .getByRole("checkbox", { name: `Select ${title}`, exact: true })
        .check();
    await page.getByRole("button", { name: action, exact: true }).click();
    const dialog = page.getByRole("dialog");
    if (action === "Dismiss")
      await dialog.getByLabel("Reason for dismissal").fill("Already covered.");
    expect(changed).toEqual([]);
    await dialog.getByRole("button", { name: `${action} 4 gaps` }).click();
    await expect(dialog).toContainText("Skipped: The gap or document changed.");
    await expect(dialog).toContainText(
      "Skipped: Access is no longer available.",
    );
    await expect(dialog).not.toContainText(code.evidence.title);
    await expect(dialog).not.toContainText(code.relatedEvidence.quote);
    await expect(
      dialog.getByText(action === "Dismiss" ? "Dismissed" : "Resolved", {
        exact: true,
      }),
    ).toHaveCount(2);
    expect(changed).toEqual(["order-0", "order-1"]);
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(page.getByRole("checkbox", { checked: true })).toHaveCount(0);
  });
}

test("review a correction before saving linked work", async ({ page }) => {
  const { gap } = await workspaceGaps(page);
  let saved = false;
  await page.route("**/drafts", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const body = route.request().postDataJSON();
    expect(body.gap).toEqual({ id: gap.id, version: gap.version });
    expect(body.artifact.markdown).toBe(gap.relatedEvidence.quote);
    await page.route("**/api/workspaces/*/drafts/7", (request) =>
      request.fulfill({
        json: {
          ...body,
          id: "3f6b8899-6c4c-4c31-9312-90754a8be101",
          number: 7,
          status: "draft",
          baseRevision: gap.evidence.revision,
          updatedAt: "2026-03-19T10:00:00Z",
          conflicts: [],
        },
      }),
    );
    Object.assign(gap, {
      status: "in_progress",
      proposal: {
        kind: "draft",
        draftNumber: 7,
        href: "/atlas/drafts/7",
        revision: gap.evidence.revision,
      },
    });
    saved = true;
    return route.fulfill({ status: 201, json: { number: 7 } });
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/atlas/gaps?kind=inconsistent&gap=refund");
  const detail = page.getByRole("article");
  await expect(detail).toContainText(gap.relatedEvidence.quote);
  const source = detail
    .getByRole("blockquote")
    .filter({ hasText: gap.evidence.path });
  const hash = source.getByTitle(gap.evidence.revision);
  await expect(hash).toHaveText(gap.evidence.revision);
  expect(await hash.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(
    true,
  );
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await source
    .getByRole("button", { name: `Copy revision ${gap.evidence.revision}` })
    .press("Enter");
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(gap.evidence.revision);
  await detail
    .getByRole("button", { name: "Draft a corrective story" })
    .click();
  const confirm = page.getByRole("button", { name: "Save linked draft" });
  await expect(page.getByLabel("Proposed text")).toHaveValue(/30 days/);
  await expect(confirm).toBeEnabled();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toHaveCount(0);
  expect(saved).toBe(false);
  await detail.getByRole("button", { name: "Edit the requirement" }).click();
  await expect(page.getByLabel("Proposed text")).toHaveValue(
    gap.relatedEvidence.quote,
  );
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect.poll(() => saved).toBe(true);
  const linked = detail.getByRole("link", { name: "Open draft #7" });
  await expect(linked).toBeVisible();
  const evidence = detail.getByRole("link", { name: gap.evidence.title });
  await expect(evidence).toHaveAttribute(
    "href",
    `/atlas/artifacts/${gap.evidence.path}?rev=${gap.evidence.revision}`,
  );
  await evidence.press("Enter");
  await expect(
    page.getByText(`Published revision ${gap.evidence.revision.slice(0, 7)}`),
  ).toBeVisible();
  await page.getByRole("link", { name: "Back to gap" }).press("Enter");
  await linked.press("Enter");
  await expect(
    page.getByRole("heading", { name: gap.evidence.title }),
  ).toBeVisible();
  await page.reload();
  await page.getByRole("link", { name: "Back to gap" }).press("Enter");
  await expect(linked).toBeVisible();
  await expect(page).toHaveURL(/gaps\/refund\?kind=inconsistent/);
});

test("a missing gap keeps a way back to filtered results", async ({ page }) => {
  await workspaceGaps(page);
  await page.goto("/atlas/gaps/unavailable?kind=inconsistent");
  await expect(page.getByRole("article")).toContainText(
    "This gap is unavailable.",
  );
  await page.getByRole("link", { name: "Back to gaps" }).click();
  await expect(page).toHaveURL("/atlas/gaps?kind=inconsistent");
  await expect(
    page.getByRole("link", { name: /Refund deadline/ }),
  ).toBeVisible();
});

test("restore the list position after reloading a gap or visiting evidence", async ({
  page,
}) => {
  const { evidence } = await workspaceGaps(page);
  await page.goto("/atlas/gaps?status=open");
  const row = page.getByRole("link", { name: /Refund deadline/ });
  for (const visitEvidence of [false, true]) {
    await row.evaluate((el) => el.scrollIntoView({ block: "end" }));
    const top = await page.evaluate(() => window.scrollY);
    expect(top).toBeGreaterThan(0);
    await row.click();
    const source = page
      .getByRole("article")
      .getByRole("link", { name: evidence.title });
    await expect(source).toBeVisible();
    if (visitEvidence) {
      await source.click();
      await page
        .getByRole("link", { name: "Back to gap", exact: true })
        .click();
    } else await page.reload();
    await expect(source).toBeVisible();
    await page.getByRole("link", { name: "Back to gaps" }).click();
    await expect(row).toBeFocused();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(top);
  }
});

test("search cited evidence and return to the same gap after reload", async ({
  page,
}) => {
  await workspaceGaps(page);
  await page.goto("/atlas/gaps?kind=inconsistent");
  const search = page.getByRole("searchbox", { name: "Search gaps" });
  await search.pressSequentially("checkout.tsx");
  const row = page.getByRole("link", { name: /Mobile refund policy/ });
  await expect(page.getByText("1 gap", { exact: true })).toBeVisible();
  await row.press("Enter");
  await expect(page).toHaveURL(/gaps\/mobile\?/);
  await page.reload();
  await page.getByRole("link", { name: "Back to gaps", exact: true }).click();
  await expect(row).toBeFocused();
  await expect(search).toHaveValue("checkout.tsx");
  await expect(page.getByRole("combobox", { name: "Kind" })).toHaveValue(
    "inconsistent",
  );
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(search).toHaveValue("");
  await expect(
    page.getByRole("link", { name: /Download receipts/ }),
  ).toBeVisible();
});

test("browse consolidated gaps and return to the selected finding", async ({
  page,
  isMobile,
}) => {
  const { evidence, gap, code, designEvidence } = await workspaceGaps(page);
  const revision = evidence.revision;
  await page.goto("/atlas/product");
  if (isMobile)
    await page.getByRole("button", { name: /Workspace navigation/ }).click();
  await page
    .getByRole("link", { name: /Gaps.*20 open/i })
    .click({ timeout: 6000 });
  await expect(page.getByRole("heading", { name: "Refunds" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Unlinked" })).toBeVisible();
  const filter = (name: string, label: string) =>
    page.getByRole("combobox", { name }).selectOption({ label });
  const refund = page.getByRole("link", { name: /Refund deadline/ });
  const download = page.getByRole("link", { name: /Download receipts/ });
  await expect(download).toBeVisible();
  for (const [name, label, reset] of [
    ["Kind", "Missing", "All kinds"],
    ["Impact", "Medium", "All impacts"],
    ["Document type", "Feature", "All types"],
    ["Source", "Draft", "All sources"],
    ["Status", "In progress", "Unresolved"],
  ] as const) {
    await filter(name, label);
    await expect(refund).toHaveCount(0);
    await expect(download).toBeVisible();
    await filter(name, reset);
  }
  await filter("Assignee", "Alex Bell");
  await expect(refund).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Order policy 1 / })).toHaveCount(
    1,
  );
  await filter("Assignee", "Unassigned");
  await filter("Status", "Open");
  await expect(download).toHaveCount(0);
  await expect(refund).toBeVisible();
  await filter("Source", "Delivery");
  await expect(refund).toHaveCount(0);
  await page.getByRole("link", { name: /Request a refund/ }).click();
  const delivery = page.getByRole("article");
  await expect(delivery).toContainText("store/web");
  await expect(delivery).toContainText("Receipt #83");
  await expect(delivery).toContainText("b".repeat(40));
  await page.goBack();
  await filter("Source", "All sources");
  await expect(refund).toBeVisible();
  await refund.scrollIntoViewIfNeeded();
  const top = await page.evaluate(() => window.scrollY);
  expect(top).toBeGreaterThan(0);
  await refund.click();
  const detail = page.getByRole("article");
  await expect(detail).toContainText(evidence.quote);
  await expect(detail).toContainText(gap.relatedEvidence.quote);
  await expect(detail).toContainText(revision);
  await expect(detail).toContainText("Sam Lee");
  await expect(detail).toContainText("Draft a corrective story");
  await expect(detail).toContainText("Edit the requirement");
  await expect(detail).toContainText("Alex Bell found changed evidence");
  await expect(detail).toContainText("45 days to 60 days");
  await detail.getByRole("link", { name: "Back to gaps" }).click();
  await expect(refund).toBeFocused();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(top);
  await expect(page.getByRole("combobox", { name: "Status" })).toHaveValue(
    "open",
  );
  await refund.press("Enter");
  await expect(detail).toBeVisible();
  await page.goBack();
  await expect(refund).toBeFocused();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(top);
  await filter("Status", "In progress");
  await download.click();
  await expect(
    detail.getByRole("link", { name: "Open draft #7" }),
  ).toHaveAttribute("href", "/atlas/drafts/7");
  await expect(detail).toContainText("Alex Bell created the linked draft.");
  await expect(detail.getByRole("heading", { name: "Activity" })).toHaveCount(
    1,
  );
  await expect(detail).toContainText("Sam Lee found this gap in a scan.");
  await page.goBack();
  await expect(detail).toBeHidden();
  await filter("Impact", "High");
  await expect(page.getByText("No gaps match these filters.")).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(download).toBeVisible();
  await expect(refund).toBeVisible();
  await filter("Source", "Penpot");
  await expect(refund).toHaveCount(0);
  await expect(download).toHaveCount(0);
  await page.getByRole("link", { name: /Request a refund/ }).click();
  await expect(
    detail.getByRole("heading", { name: "Suggested Penpot match" }),
  ).toBeVisible();
  await expect(
    detail.getByRole("link", { name: "Board: Request a refund" }),
  ).toHaveAttribute("href", designEvidence.object.sourceUrl);
  await expect(detail).toContainText("Revision 4:1");
  await expect(detail).toContainText(`Snapshot ${designEvidence.snapshotId}`);
  await expect(detail).toContainText("Object board-refund");
  await detail.getByRole("link", { name: "Back to gaps" }).click();
  await filter("Source", "All sources");
  await expect(refund).toBeVisible();
  await expect(download).toBeVisible();
  await filter("Source", "Application code");
  await expect(refund).toHaveCount(0);
  const mobile = page.getByRole("link", { name: /Mobile refund policy/ });
  await mobile.click();
  await expect(detail).toContainText(code.relatedEvidence.quote);
  await expect(detail).toContainText("src/Checkout.tsx:7");
  await expect(detail).toContainText(code.relatedEvidence.revision);
  await detail.getByRole("button", { name: "Edit the requirement" }).click();
  await expect(page.getByLabel("Proposed text")).toHaveValue(evidence.quote);
  await expect(
    page.getByRole("button", { name: "Save linked draft" }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.goBack();
  await expect(mobile).toBeFocused();
  await filter("Source", "All sources");
  await expect(refund).toBeVisible();
  await page.goto("/atlas/product");
  await page.getByRole("heading", { name: "Stories", exact: true }).waitFor();
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog").getByRole("combobox").fill("Gaps");
  await page.getByRole("option", { name: "Gaps", exact: true }).click();
  await expect(refund).toBeVisible();
});

test("report a gap and review another member's changes before deciding", async ({
  page,
}) => {
  const { evidence, manual, alex, decisions } = await workspaceGaps(page);
  evidence.quote = "Customers can request refunds within **30 days**.";
  const detail = page.getByRole("article");
  const filter = (name: string, label: string) =>
    page.getByRole("combobox", { name }).selectOption({ label });
  await page.goto("/atlas");
  await page.getByRole("link", { name: "Triage gaps" }).click();
  const report = page.getByRole("button", { name: "Report a gap" });
  await report.focus();
  await page.evaluate(() => window.scrollTo(0, 300));
  const listTop = await page.evaluate(() => window.scrollY);
  expect(listTop).toBeGreaterThan(0);
  await page.keyboard.press("Enter");
  const form = page.getByRole("dialog");
  await form.getByText("Read published text").click();
  await expect(form.getByText("30 days", { exact: true })).toBeVisible();
  await form.getByText("View raw Markdown").click();
  await expect(form.locator("pre")).toHaveText(evidence.quote);
  await form.getByText("View raw Markdown").click();
  await expect(form.locator("pre")).toBeHidden();
  await form.getByLabel("What is missing or incorrect?").fill(manual.reason);
  await form.getByLabel("Why this impact?").fill(manual.impactReason);
  const submit = form.getByRole("button", { name: "Submit report" });
  await expect(submit).toBeDisabled();
  await form.getByLabel("Evidence quote").fill(evidence.quote);
  await submit.click();
  await expect(detail).toContainText("Sam Lee reported the gap");
  await page.getByRole("link", { name: "Back to gaps" }).click();
  await expect(report).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(listTop);
  await page.goForward();
  await expect(detail).toContainText("Sam Lee reported the gap");
  await detail
    .getByRole("combobox", { name: "Assignee" })
    .selectOption(alex.id);
  await expect(detail).toContainText("Sam Lee assigned to Alex Bell");
  const click = async (name: string) =>
    detail.getByRole("button", { name, exact: true }).click();
  await detail.getByLabel("Comment").fill(decisions[1].text);
  manual.version = "c".repeat(64);
  manual.activity.push({
    actor: alex,
    action: { type: "comment", text: "I checked the receipt." },
    at: "2026-03-18T10:01:30Z",
  });
  await expect(detail.getByRole("alert")).toContainText("This gap changed", {
    timeout: 10000,
  });
  await expect(detail).toContainText("I checked the receipt.");
  await click("Review changes");
  await expect(detail.getByLabel("Comment")).toHaveValue(decisions[1].text);
  await click("Post comment");
  await expect(detail.getByText(decisions[1].text)).toBeVisible();
  await click("Change impact");
  await detail.getByLabel("New impact").selectOption("High");
  await expect(
    detail.getByRole("button", { name: "Save impact" }),
  ).toBeDisabled();
  await detail.getByLabel("Why this impact?").fill(decisions[2].reason);
  await click("Save impact");
  await expect(detail).toContainText("Sam Lee changed impact to High");
  await click("Dismiss");
  await detail.getByLabel(/Reason for dismissal/).fill(decisions[3].reason);
  await click("Confirm dismissal");
  await expect(detail).toContainText("Sam Lee dismissed the gap");
  await page.goBack();
  const row = page.getByRole("link", { name: /The policy omits/ });
  await expect(row).toHaveCount(0);
  await filter("Assignee", "Alex Bell");
  await filter("Status", "Dismissed");
  await row.click();
  await click("Reopen");
  await expect(detail).toContainText("Sam Lee reopened the gap");
  await click("Resolve");
  await expect(detail).toContainText("Sam Lee resolved the gap");
  await click("Reopen");
  await expect(
    detail
      .getByRole("listitem")
      .filter({ hasText: "Sam Lee reopened the gap" }),
  ).toHaveCount(2);
});
