import { expect, test } from "@playwright/test";

test("browse consolidated gaps and return to the selected finding", async ({
  page,
  isMobile,
}) => {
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
  const gap = {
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
    activity: [{ kind: "found", actor: "Sam Lee", at: "2026-03-16T10:00:00Z" }],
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
      { kind: "draft_created", actor: "Alex Bell", at: "2026-03-17T11:00:00Z" },
    ],
    reason: "No published story covers receipt downloads.",
    proposal: {
      kind: "draft",
      draftNumber: 7,
      href: "/atlas/drafts/7",
      revision,
    },
  };
  const items = [
    gap,
    receipt,
    ...Array.from({ length: 18 }, (_, i) => ({
      ...gap,
      id: `order-${i}`,
      feature: { id: "orders", title: "Order history" },
      assignee: i === 0 ? { id: "alex", name: "Alex Bell" } : null,
      evidence: { ...evidence, title: `Order policy ${i + 1}` },
    })),
  ];
  await page.route("/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === `${base}/events`)
      return route.fulfill({ contentType: "text/event-stream", body: "" });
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
      [`${base}/gaps`]: { openCount: 19, items },
      [`${base}/repositories`]: [
        { kind: "context", revision, url: "https://git.example/context.git" },
      ],
      [`${base}/stories/drafts`]: { drafts: [] },
      [`${base}/drafts`]: { drafts: [] },
      [`${base}/artifacts`]: {
        sourceStatus: "current",
        sourceRevision: revision,
        indexedRevision: revision,
        indexStatus: "current",
        artifacts: [],
      },
    };
    return route.fulfill({ json: responses[path] ?? [] });
  });
  await page.goto("/atlas/product");
  if (isMobile)
    await page.getByRole("button", { name: /Workspace navigation/ }).click();
  await page
    .getByRole("link", { name: /Gaps.*19 open/i })
    .click({ timeout: 6000 });
  await expect(page.getByRole("heading", { name: "Refunds" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Unlinked" })).toBeVisible();
  const filter = (name: string, label: string) =>
    page.getByRole("combobox", { name }).selectOption({ label });
  const refund = page.getByRole("button", { name: /Refund deadline/ });
  const download = page.getByRole("button", { name: /Download receipts/ });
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
  await expect(
    page.getByRole("button", { name: /Order policy 1 / }),
  ).toHaveCount(1);
  await filter("Assignee", "Unassigned");
  await filter("Status", "Open");
  await expect(download).toHaveCount(0);
  await expect(refund).toBeVisible();
  await refund.scrollIntoViewIfNeeded();
  const top = await page.evaluate(() => window.scrollY);
  expect(top).toBeGreaterThan(0);
  await refund.click();
  const detail = isMobile
    ? page.getByRole("article")
    : page.getByRole("dialog");
  await expect(detail).toContainText(evidence.quote);
  await expect(detail).toContainText(gap.relatedEvidence.quote);
  await expect(detail).toContainText(revision);
  await expect(detail).toContainText("Sam Lee");
  await expect(detail).toContainText("Draft a corrective story");
  await expect(detail).toContainText("Edit the requirement");
  await detail
    .getByRole("button", { name: isMobile ? "Back to gaps" : "Close" })
    .click();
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
  await expect(detail.getByRole("link", { name: "Draft #7" })).toHaveAttribute(
    "href",
    "/atlas/drafts/7",
  );
  await expect(detail).toContainText("Alex Bell created the linked draft.");
  if (isMobile) await page.goBack();
  else await page.keyboard.press("Escape");
  await expect(detail).toBeHidden();
  await filter("Impact", "High");
  await expect(page.getByText("No gaps match these filters.")).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(download).toBeVisible();
  await expect(refund).toBeVisible();
  await page.goto("/atlas/product");
  await page.getByRole("heading", { name: "Stories", exact: true }).waitFor();
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog").getByRole("combobox").fill("Gaps");
  await page.getByRole("option", { name: "Gaps", exact: true }).click();
  await expect(refund).toBeVisible();
});
