import { expect, test, type Page } from "@playwright/test";

const workspaceId = "2ec2e12b-826b-4eb8-a51b-49912c035be1";
const draftId = "2ec2e12b-826b-4eb8-a51b-49912c035be2";
const authorId = "2ec2e12b-826b-4eb8-a51b-49912c035be3";
const authorHandle = "@author@team.example";
const draftNumber = 1;
const base = `/api/workspaces/${workspaceId}`;
const uuid =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

async function expectStoryFilters(page: Page, query: string) {
  await expect(page.getByLabel("Search stories")).toHaveValue(query);
  await expect(page.getByLabel("Sort stories")).toHaveValue("az");
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(Crypto.prototype, "randomUUID", { value: undefined });
  });
  const responses: Record<string, unknown> = {
    [`${base}/member-identities`]: [
      { id: authorId, name: "Author", handle: authorHandle },
    ],
    "/api/session": {
      user: {
        id: authorId,
        name: "Author",
        email: "author@example.com",
        isAdministrator: false,
      },
    },
    "/api/account/theme": { themePreference: "system" },
    "/api/workspaces": [
      {
        id: workspaceId,
        name: "Product workspace",
        slug: "product-workspace",
        roles: ["admin"],
        capabilities: ["core", "product", "design", "delivery"],
        actions: [
          "workspace.view",
          "product.use",
          "design.use",
          "delivery.use",
        ],
        aiValidationEnabled: true,
        contextPublicationMode: "direct",
      },
    ],
    [`${base}/artifacts`]: {
      artifacts: [],
      sourceStatus: "current",
      indexStatus: "current",
      indexedRevision: "a".repeat(40),
      sourceRevision: "a".repeat(40),
    },
    [`${base}/pull-requests`]: { pullRequests: [] },
    [`${base}/analysis-sessions`]: { sessions: [] },
    [`${base}/stories/drafts`]: { drafts: [] },
    [`${base}/drafts`]: { drafts: [] },
    [`${base}/repositories`]: [
      {
        kind: "context",
        url: "https://git.example.test/context.git",
        status: "current",
        revision: "a".repeat(40),
      },
    ],
  };
  let shared: typeof savedDocument | undefined;
  await page.context().route(
    (url) => url.pathname.startsWith("/api/"),
    (route) => {
      const path = new URL(route.request().url()).pathname;
      if (
        path === `${base}/drafts` &&
        route.request().method() === "POST" &&
        route.request().postDataJSON().artifact?.type === "story"
      ) {
        const input = route.request().postDataJSON();
        shared = {
          ...savedDocument,
          ...input,
          id: input.requestId,
          existing: Boolean(input.existing),
        };
        return route.fulfill({ status: 201, json: shared });
      }
      if (
        shared &&
        (path === `${base}/drafts/${shared.id}` ||
          path === `${base}/drafts/${shared.number}`)
      ) {
        if (route.request().method() === "PATCH") {
          const { expectedUpdatedAt, ...artifact } = route
            .request()
            .postDataJSON();
          expect(expectedUpdatedAt).toBe(shared.updatedAt);
          shared = {
            ...shared,
            artifact,
            updatedAt: new Date(Date.parse(shared.updatedAt) + 1).toISOString(),
          };
        }
        return route.fulfill({ json: shared });
      }
      if (
        [
          `${base}/drafts`,
          `${base}/stories/drafts`,
          `${base}/impact-reports/drafts`,
        ].includes(path) &&
        route.request().method() === "POST"
      ) {
        return route.fulfill({
          status: 201,
          json: { id: draftId, number: draftNumber },
        });
      }
      if (path === `${base}/drafts/${draftNumber}`)
        return route.fulfill({
          status: 404,
          json: { error: { message: "Draft not found" } },
        });
      return route.fulfill({ json: responses[path] ?? [] });
    },
  );
});

for (const kind of ["story", "document"]) {
  test(`reviews proposed edits to a published ${kind}`, async ({
    page,
  }, info) => {
    const story = kind === "story";
    const path = `context/product/${story ? "stories" : "features"}/refunds.md`;
    const revision = "a".repeat(40);
    const body = "See refunds. Keep this line. See receipts.";
    const markdown = story
      ? `## Description\n\n${body}\n\n## Acceptance criteria\n\nShow the amount.\n`
      : body;
    await page.route(`**${base}/artifact?*`, (route) =>
      route.fulfill({
        json: {
          artifact: {
            id: "refunds",
            path,
            type: story ? "story" : "feature",
            title: "Refund history",
            status: "approved",
            owners: [],
            capabilities: ["product"],
            relationships: [],
            properties: {},
            markdown,
          },
          indexedRevision: revision,
        },
      }),
    );
    const field = story ? "description" : "markdown";
    const requests: object[] = [];
    const late = Promise.withResolvers<void>();
    const writes: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "POST" && !r.url().endsWith("/suggest"))
        writes.push(r.url());
    });
    await page.route(`${base}/changes/suggest`, async (route) => {
      const { fields } = route.request().postDataJSON();
      requests.push(fields);
      if (requests.length === 3) await late.promise;
      return route.fulfill({
        json: {
          edits: [
            { field, before: "See refunds", after: "View past refunds" },
            { field, before: "See receipts", after: "Open receipts" },
          ].filter((edit) => fields[field].includes(edit.before)),
          assistance: {
            revision,
            runId: draftId,
            sources: [],
            signature: "b".repeat(64),
          },
          citations: [],
        },
      });
    });
    await page.goto(
      `/product-workspace/changes/${draftId}?path=${path}&revision=${revision}`,
    );
    const editor = page.getByLabel(story ? "Description" : "Markdown body", {
      exact: true,
    });
    await expect(editor).toHaveValue(body);
    const capture = async (state: string) => {
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
        await page.screenshot({
          path: info.outputPath(`${kind}-${state}-${colorScheme}.png`),
        });
      }
    };
    await capture("editor");
    const suggest = page.getByRole("button", {
      name: "Suggest changes",
      exact: true,
    });
    await suggest.click();
    const accept = page.getByRole("button", { name: "Accept", exact: true });
    const reject = page.getByRole("button", { name: "Reject", exact: true });
    await expect(accept).toHaveCount(2);
    expect(requests[0]).toMatchObject({
      title: "Refund history",
      [field]: body,
    });
    await expect(editor).toHaveValue(body);
    await capture("review");
    await accept.first().click();
    await reject.last().click();
    await expect(editor).toHaveValue(
      "View past refunds. Keep this line. See receipts.",
    );
    await capture("decisions");
    const undo = page.getByRole("button", { name: "Undo decision" });
    await undo.last().click();
    await accept.click();
    await expect(editor).toHaveValue(
      "View past refunds. Keep this line. Open receipts.",
    );
    await undo.first().click();
    await expect(editor).toHaveValue(
      "See refunds. Keep this line. Open receipts.",
    );
    await undo.click();
    await expect(editor).toHaveValue(body);
    await page.getByRole("button", { name: "Dismiss", exact: true }).click();
    await expect(accept).toHaveCount(0);
    await editor.fill("See receipts. See receipts.");
    await editor.focus();
    await editor.evaluate((e: HTMLTextAreaElement) =>
      e.setSelectionRange(14, 26),
    );
    const selection = page.getByRole("button", {
      name: "Suggest changes to selection",
    });
    await expect(selection).toBeVisible();
    await selection.evaluate((e) => e.scrollIntoView({ block: "center" }));
    await capture("selection");
    await selection.click();
    await expect(accept).toHaveCount(1);
    expect(requests[1]).toEqual({ [field]: "See receipts" });
    await accept.click();
    await expect(editor).toHaveValue("See receipts. Open receipts.");
    await editor.fill(body);
    await suggest.click();
    await expect(
      page.getByRole("button", { name: "Cancel suggestions" }),
    ).toBeVisible();
    const saved = page.waitForRequest(
      (r) =>
        ((r.method() === "POST" && r.url().endsWith("/drafts")) ||
          r.method() === "PATCH") &&
        JSON.stringify(r.postDataJSON()).includes("Keep my new wording."),
    );
    await editor.fill("Keep my new wording.");
    late.resolve();
    await expect(accept).toHaveCount(2);
    await expect(
      page.getByRole("alert").filter({ hasText: /changed/ }),
    ).toBeVisible();
    await expect(accept.first()).toBeDisabled();
    await expect(editor).toHaveValue("Keep my new wording.");
    await accept.first().evaluate((e) => e.scrollIntoView({ block: "center" }));
    await capture("conflict");
    if (!story) expect(writes).toEqual([]);
    if (!story)
      await page
        .getByRole("button", { name: "Save draft", exact: true })
        .click();
    const input = (await saved).postDataJSON();
    expect((input.artifact ?? input).markdown).toBe(
      markdown.replace(body, "Keep my new wording."),
    );
  });

  test(`previews and retries linked drafts from a ${kind}`, async ({
    page,
  }, info) => {
    const breakdown = [
      {
        type: "feature",
        title: "Receipt history",
        description: "Find receipts for past orders.",
      },
      {
        type: "story",
        title: "Download receipt",
        description:
          "Save a copy for [reimbursement](https://example.com/expenses).",
        criteria: "The PDF shows the **total**.",
        feature: 0,
      },
      {
        type: "requirement",
        title: "Receipt currency",
        description: "Show the original currency.",
        feature: 0,
      },
    ].map((item, i) => ({
      ...item,
      requestId: `${draftId.slice(0, -1)}${i + 3}`,
      signature: "d".repeat(64),
    }));
    await page.route(`${base}/changes/draft-${kind}`, (route) =>
      route.fulfill({
        json: {
          title: "Order receipts",
          questions: [],
          citations: [],
          breakdown,
          related: { matches: [], version: "c".repeat(64) },
          assistance: {
            runId: draftId,
            sources: [],
            revision: "a".repeat(40),
            signature: "b".repeat(64),
          },
          ...(kind === "story"
            ? {
                description: "Find order receipts.",
                acceptanceCriteria: "Show the total.",
              }
            : { markdown: "## Overview\n\nFind order receipts." }),
        },
      }),
    );
    const saves: {
      requestId: string;
      artifact: { type: string; relationships: unknown[] };
    }[] = [];
    await page.route(`${base}/drafts`, (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      if (route.request().headers()["x-werkli-story-autosave"])
        return route.fallback();
      saves.push(route.request().postDataJSON());
      if (saves.length === 2)
        return route.fulfill({
          status: 403,
          json: { error: { message: "You cannot save this draft." } },
        });
      return route.fulfill({ status: 201, json: { number: saves.length } });
    });
    await page.goto(
      `/product-workspace/${kind === "story" ? "product" : "drafts/new"}`,
    );
    if (kind === "story") await page.locator("#start-story").click();
    const title = page.getByLabel("Title", { exact: true });
    await title.fill("Receipts");
    const draft = page.getByRole("button", { name: "Draft with AI" });
    await draft.click();
    await expect(title).toHaveValue("Order receipts");
    async function capture(state: string, anchor: typeof draft) {
      await anchor.evaluate((e) => e.scrollIntoView({ block: "center" }));
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
        await page.screenshot({
          path: info.outputPath(`${kind}-${state}-${colorScheme}.png`),
        });
      }
    }
    await capture("editor", draft);
    await page.getByText("Review linked drafts").click();
    const select = (name: string) =>
      page.getByRole("checkbox", { name, exact: true });
    const feature = select("Receipt history");
    await feature.check();
    await select("Download receipt").check();
    const link = page.getByLabel("Parent feature for Download receipt");
    await link.selectOption("");
    await link.selectOption("0");
    await select("Receipt currency").check();
    const type = page.getByLabel("Type for Receipt currency");
    await type.selectOption("story");
    if (kind === "document") await feature.uncheck();
    await expect(link).toHaveValue(kind === "story" ? "0" : "");
    await capture("selection", link);
    await page.getByRole("button", { name: "Preview selected drafts" }).click();
    const preview = page.getByText("Download receipt", { exact: true });
    await expect(
      page.getByRole("button", { name: "reimbursement" }),
    ).toBeVisible();
    await expect(page.getByText("total", { exact: true })).toBeVisible();
    await capture("preview", preview);
    expect(saves).toHaveLength(0);
    await page.getByRole("button", { name: "Create selected drafts" }).click();
    const retry = page.getByRole("button", { name: "Retry failed drafts" });
    await expect(retry).toBeEnabled();
    await expect(page.getByText("You cannot save this draft.")).toBeVisible();
    await capture("partial", preview);
    if (kind === "document") {
      await page.getByRole("button", { name: "Edit selection" }).click();
      await feature.check();
      await expect(link).toHaveValue("");
      await feature.uncheck();
      await page
        .getByRole("button", { name: "Preview selected drafts" })
        .click();
    }
    await retry.click();
    await expect(page.getByRole("link", { name: /Saved draft #/ })).toHaveCount(
      kind === "story" ? 3 : 2,
    );
    await capture("saved", preview);
    const selected = kind === "story" ? breakdown : breakdown.slice(1);
    expect(saves.map((s) => s.requestId)).toEqual(
      [...selected, selected[1]!].map((item) => item.requestId),
    );
    expect(saves.at(-1)?.artifact.type).toBe("story");
    expect(
      saves.find((s) => s.requestId === breakdown[1]!.requestId)?.artifact
        .relationships,
    ).toEqual(
      kind === "story"
        ? [{ type: "part-of", target: `feature-${breakdown[0]!.requestId}` }]
        : [],
    );
    await expect(title).toHaveValue("Order receipts");
  });

  test(`chooses sources and rechecks related work for a ${kind}`, async ({
    page,
  }, info) => {
    const path = "context/product/features/ledger.md";
    const revision = "a".repeat(40);
    const assistance = {
      runId: draftId,
      sources: [path],
      revision,
      signature: "b".repeat(64),
    };
    const related = {
      version: "c".repeat(64),
      gaps: [
        { path, title: "Refund ledger", quote: "TODO: Specify the currency." },
      ],
      matches: [
        { kind: "published", path, title: "Refund ledger", number: null },
      ],
    };
    const updated = {
      version: "d".repeat(64),
      matches: [{ kind: "review", number: 42, path, title: "Refund amount" }],
    };
    await page.route(`${base}/changes/authoring-context`, (route) =>
      route.fulfill({
        json: {
          references: [{ title: "Ledger", path }],
          related: route.request().postDataJSON().outcome ? updated : related,
        },
      }),
    );
    await page.route(`${base}/changes/draft-${kind}`, (route) =>
      route.fulfill({
        json: {
          title: "Refund receipt",
          questions: [],
          citations: [],
          assistance,
          related,
          ...(kind === "story"
            ? {
                description: "Show the amount.",
                acceptanceCriteria: "The receipt shows tax.",
              }
            : { markdown: "## Overview\n\nShow the amount." }),
        },
      }),
    );
    const confirmations: string[] = [];
    const reports: unknown[] = [];
    await page.route(`${base}/gaps`, (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      reports.push(route.request().postDataJSON());
      return route.fulfill({ status: 201, json: { id: draftId } });
    });
    await page.route(`${base}/drafts`, (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      confirmations.push(route.request().postDataJSON().confirmedRelated);
      if (confirmations.length === 1)
        return route.fulfill({
          status: 409,
          json: {
            error: {
              code: "related_work_changed",
              message: "Check related work.",
            },
          },
        });
      return route.fallback();
    });
    await page.goto(
      `/product-workspace/${kind === "story" ? "product" : "drafts/new"}`,
    );
    if (kind === "story") await page.locator("#start-story").click();
    await page.getByLabel("Title", { exact: true }).fill("Receipt");
    await page.getByRole("button", { name: "Choose sources" }).click();
    const ledger = page.getByRole("checkbox", { name: /Ledger/ });
    await ledger.check();
    await ledger.uncheck();
    await ledger.check();
    const capture = async (state: string) => {
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
        await page.screenshot({
          path: info.outputPath(`${kind}-${state}-${colorScheme}.png`),
        });
      }
    };
    await ledger.evaluate((e) => e.scrollIntoView({ block: "center" }));
    await capture("sources");
    const generated = page.waitForRequest(`**${base}/changes/draft-${kind}`);
    await page.getByRole("button", { name: "Draft with AI" }).click();
    expect((await generated).postDataJSON().references).toEqual([path]);
    await expect(page.getByText(revision, { exact: false })).toBeVisible();
    const relatedHeading = page.getByText("Related work", { exact: true });
    await relatedHeading.evaluate((e) => e.scrollIntoView({ block: "center" }));
    await capture("private");
    await expect(page.getByText("TODO: Specify the currency.")).toBeVisible();
    expect(reports).toEqual([]);
    await page.getByRole("button", { name: "Add to gaps" }).click();
    await expect(page.getByText("Added to gaps")).toBeVisible();
    expect(reports).toEqual([{ path, revision }]);
    await capture("shared");
    await expect(
      page.getByRole("link", { name: /Refund ledger/ }).first(),
    ).toHaveAttribute("href", `/product-workspace/artifacts/${path}`);
    await page.context().route(`**${base}/artifact?*`, (route) =>
      route.fulfill({
        json: {
          artifact: {
            id: "ledger",
            path,
            type: "feature",
            title: "Refund ledger",
            status: "approved",
            owners: [],
            capabilities: ["product"],
            relationships: [],
            properties: {},
            markdown: "Record the amount.",
          },
          indexedRevision: revision,
        },
      }),
    );
    const popup = page.waitForEvent("popup");
    await page.getByRole("link", { name: "Suggest changes" }).click();
    const match = await popup;
    await expect(match.getByLabel("Markdown body")).toHaveValue(
      "Record the amount.",
    );
    await match.route(`${base}/changes/suggest`, (route) =>
      route.fulfill({
        json: {
          edits: [
            {
              field: "title",
              before: "Refund ledger",
              after: "Refund amounts",
            },
          ],
          assistance,
          citations: [],
        },
      }),
    );
    await match.getByRole("button", { name: "Suggest changes" }).click();
    await match.getByRole("button", { name: "Accept", exact: true }).click();
    const matchedTitle = match.getByLabel("Title", { exact: true });
    await expect(matchedTitle).toHaveValue("Refund amounts");
    await match.getByRole("button", { name: "Undo decision" }).click();
    await expect(matchedTitle).toHaveValue("Refund ledger");
    await match.close();
    const save = page.getByRole("button", { name: "Save draft", exact: true });
    if (kind !== "story") await expect(save).toBeDisabled();
    const proceed = page.getByRole("checkbox", {
      name:
        kind === "story"
          ? "Keep as a separate story"
          : "Save as a separate draft",
    });
    await proceed.evaluate((e) => e.scrollIntoView({ block: "center" }));
    await capture("published");
    await proceed.check();
    if (kind !== "story") await expect(save).toBeEnabled();
    await proceed.uncheck();
    if (kind !== "story") await expect(save).toBeDisabled();
    await proceed.check();
    if (kind !== "story") await save.click();
    await expect(
      page.getByRole("link", { name: /Refund amount/ }),
    ).toHaveAttribute("href", "/product-workspace/drafts/42");
    await expect(page.getByText(/Related work changed/)).toBeVisible();
    await expect(proceed).not.toBeChecked();
    await proceed.evaluate((e) => e.scrollIntoView({ block: "center" }));
    await capture("review");
    await proceed.check();
    if (kind !== "story") await save.click();
    await expect
      .poll(() => confirmations)
      .toEqual([related.version, updated.version]);
  });
}

for (const kind of ["story", "document"]) {
  test(`refines a ${kind} in place and keeps earlier edits`, async ({
    page,
  }) => {
    const story = kind === "story";
    const question = "Which currency should appear?";
    const description = "Customers can check a refund in order history.";
    const criteria = "Show the refunded amount.";
    const prefix = story
      ? ""
      : `## Overview\n\n${description}\n\n## Details\n\n`;
    const assistance = {
      runId: draftId,
      sources: [],
      revision: "a".repeat(40),
      signature: "b".repeat(64),
    };
    await page.route(`${base}/changes/draft-${kind}`, (route) =>
      route.fulfill({
        json: {
          title: "Refund receipt",
          ...(story
            ? { description, acceptanceCriteria: criteria }
            : { markdown: prefix + criteria }),
          questions: [question],
          citations: [],
          assistance,
        },
      }),
    );
    await page.goto(
      story ? "/product-workspace/product" : "/product-workspace/drafts/new",
    );
    if (story) await page.locator("#start-story").click();
    const title = page.getByLabel("Title", { exact: true });
    const text = page.getByLabel(
      story ? "Acceptance criteria" : "Content (Markdown)",
      { exact: true },
    );
    await title.fill("Show refunds");
    await page.getByRole("button", { name: "Draft with AI" }).click();
    await expect(text).toHaveValue(prefix + criteria);
    await title.fill("My refund receipt");
    const answer = page.getByRole("textbox", { name: "Follow-up" });
    await page
      .getByLabel("Section to refine")
      .selectOption({ label: story ? "Acceptance criteria" : "Details" });
    await answer.fill("Use euros.");
    const refine = page.getByRole("button", { name: "Refine", exact: true });
    const url = `${base}/changes/suggest`;
    const json = {
      edits: [
        {
          field: story ? "acceptanceCriteria" : "markdown",
          before: "amount",
          after: "amount in euros",
        },
      ],
      questions: [],
      citations: [],
      assistance,
    };
    await page.route(url, (route) =>
      route.fulfill({
        status: 502,
        json: { error: { message: "Provider failed" } },
      }),
    );
    await refine.click();
    await expect(page.getByText(/could not refine/i)).toBeVisible();
    await expect(answer).toHaveValue("Use euros.");
    await expect(text).toHaveValue(prefix + criteria);
    for (const action of ["cancel", "text", "status"]) {
      await text.fill(prefix + criteria);
      const release = Promise.withResolvers<void>();
      await page.route(
        url,
        async (route) => {
          await release.promise;
          await route.fulfill({ json });
        },
        { times: 1 },
      );
      const sent = page.waitForRequest(`**${url}`);
      await refine.click();
      await sent;
      const cancel = action === "cancel";
      const status = page.getByLabel(story ? "Artifact status" : "Status", {
        exact: true,
      });
      if (cancel) {
        await page.getByRole("button", { name: "Cancel refinement" }).click();
      } else if (action === "text")
        await text.fill(prefix + "Keep this change.");
      else await status.selectOption("approved");
      release.resolve();
      await expect(refine).toBeEnabled();
      await expect(text).toHaveValue(
        prefix + (action === "text" ? "Keep this change." : criteria),
      );
      await expect(page.getByText(question)).toBeVisible();
      if (action === "status") await expect(status).toHaveValue("approved");
      await expect(
        page.getByText(cancel ? "Refinement cancelled." : /Your draft changed/),
      ).toBeVisible();
    }
    await page.route(url, (route) => route.fulfill({ json }));
    const sent = page.waitForRequest(`**${url}`);
    await answer.press("Enter");
    expect((await sent).postDataJSON()).toMatchObject({
      fields: story
        ? { acceptanceCriteria: criteria }
        : { markdown: `## Details\n\n${criteria}` },
      refinement: {
        instruction: "Use euros.",
        questions: [question],
        current: { title: "My refund receipt" },
      },
    });
    await expect(text).toHaveValue(
      prefix + "Show the refunded amount in euros.",
    );
    await expect(page.getByText(question)).toHaveCount(0);
    await expect(title).toHaveValue("My refund receipt");
    if (story)
      await expect(page.getByLabel("Description", { exact: true })).toHaveValue(
        description,
      );
    await page.getByRole("button", { name: "Undo refinement" }).click();
    await expect(text).toHaveValue(prefix + criteria);
    await expect(title).toHaveValue("My refund receipt");
    await expect(page.getByText(question)).toBeVisible();
    await page.route(url, (route) =>
      route.fulfill({
        json: {
          ...json,
          edits: [
            {
              field: story ? "acceptanceCriteria" : "markdown",
              before: "amount",
              after: "amount\n\n## Another section",
            },
          ],
        },
      }),
    );
    await answer.fill("Clarify the amount.");
    await refine.click();
    await expect(page.getByText(/could not refine/i)).toBeVisible();
    await expect(text).toHaveValue(prefix + criteria);
  });
}

async function staleFirstSave(page: Page, baseRevision: string) {
  await page.route(
    `**${base}/drafts`,
    (route) =>
      route.fulfill({
        status: 409,
        json: { error: { code: "stale_base", message: "Context changed" } },
      }),
    { times: 1 },
  );
  await page.route(`**${base}/changes/rebase`, (route) =>
    route.fulfill({
      json: {
        ...route.request().postDataJSON(),
        baseRevision,
        conflicts: [],
      },
    }),
  );
}
async function resumeAutosave(page: Page) {
  await page.getByRole("button", { name: "Compare latest version" }).click();
  await expect(page.getByRole("dialog")).toContainText(
    "This does not publish them.",
  );
  const resumed = page.waitForRequest(
    (request) =>
      request.method() === "POST" && request.url().endsWith(`${base}/drafts`),
  );
  await page.getByRole("button", { name: "Apply and resume editing" }).click();
  const request = await resumed;
  await expect(
    page.getByText(/restored your edits from this device/i),
  ).toHaveCount(0);
  return request.postDataJSON();
}

test("keeps the original AI sources when the first story save needs a rebase", async ({
  page,
}) => {
  const assistance = {
    runId: draftId,
    sources: ["context/product/features/refunds.md"],
    revision: "a".repeat(40),
    signature: "b".repeat(64),
  };
  await staleFirstSave(page, "b".repeat(40));
  await page.route(`**${base}/changes/draft-story`, (route) =>
    route.fulfill({
      json: {
        title: "Refund receipt",
        description: "Find the receipt.",
        acceptanceCriteria: "Show the amount.",
        questions: [],
        citations: assistance.sources,
        assistance,
      },
    }),
  );
  await page.goto("/product-workspace/product?q=receipt&sort=az");
  await page.locator("#start-story").click();
  await page.getByLabel("Description", { exact: true }).fill("Find refunds");
  await page.getByRole("button", { name: "Draft with AI" }).click();
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue(
    "Refund receipt",
  );
  expect(await resumeAutosave(page)).toMatchObject({
    baseRevision: "b".repeat(40),
    assistance,
  });
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await page.getByLabel("Title", { exact: true }).fill("Updated receipt");
  await page.goto("/product-workspace/product?q=changed");
  const patch = page.waitForRequest((request) => request.method() === "PATCH");
  await page
    .getByRole("link", { name: "Restore unsaved edits: Updated receipt" })
    .click();
  const update = (await patch).postDataJSON();
  expect(update.title).toBe("Updated receipt");
  expect(update).not.toHaveProperty("assistance");
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "All stories" }).click();
  await expectStoryFilters(page, "receipt");
});

test("drafts a story without losing notes or intervening edits", async ({
  page,
}, info) => {
  const url = `${base}/changes/draft-story`;
  const path = "context/product/features/refunds.md";
  const assistance = {
    runId: draftId,
    sources: [path],
    revision: "a".repeat(40),
    signature: "b".repeat(64),
  };
  const json = {
    title: "Refund receipt",
    description: "Customers can check a refund in order history.",
    acceptanceCriteria: "The receipt shows the refunded amount.",
    questions: ["Which currency should appear?"],
    citations: [path],
    assistance,
    related: {
      version: "c".repeat(64),
      matches: [
        {
          kind: "draft",
          number: draftNumber,
          path: savedDocument.path,
          title: "Refund receipt",
        },
      ],
    },
  };
  await page.goto("/product-workspace/product");
  await page.locator("#start-story").click();
  const description = page.getByLabel("Description", { exact: true });
  const title = page.getByLabel("Title", { exact: true });
  const draft = page.getByRole("button", { name: "Draft with AI" });
  const notes = "Show refunds in order history";
  await staleFirstSave(page, "b".repeat(40));
  await description.fill(notes);
  const input = await resumeAutosave(page);
  expect(input.path).toBe(
    `context/product/stories/story-${input.requestId}.md`,
  );
  assistance.revision = input.baseRevision;
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await expect(draft).toBeEnabled({ timeout: 3000 });
  const slow = Promise.withResolvers<void>();
  await page.route(url, async (route) => {
    await slow.promise;
    await route.fulfill({ json });
  });
  await draft.click();
  await title.fill("My title");
  slow.resolve();
  await expect(page.getByText(/notes changed/i)).toBeVisible();
  await expect(title).toHaveValue("My title");
  await page.route(url, (route) =>
    route.fulfill({
      status: 502,
      json: { error: { message: "Provider failed" } },
    }),
  );
  await draft.click();
  await expect(page.getByText(/could not draft/i)).toBeVisible();
  await expect(description).toHaveValue(notes);
  const cancelled = Promise.withResolvers<void>();
  await page.route(url, async (route) => {
    await cancelled.promise;
    await route.fulfill({ json });
  });
  await draft.click();
  await page.getByRole("button", { name: "Cancel drafting" }).click();
  cancelled.resolve();
  await expect(description).toHaveValue(notes);
  await page.route(url, (route) => route.fulfill({ json }));
  const assisted = page.waitForRequest(
    (request) =>
      request.method() === "PATCH" &&
      request.postDataJSON().assistance?.runId === assistance.runId,
  );
  await draft.click();
  await expect(title).toHaveValue(json.title);
  expect((await assisted).postDataJSON().assistance).toEqual(assistance);
  await expect(description).toHaveValue(json.description);
  await expect(
    page.getByLabel("Acceptance criteria", { exact: true }),
  ).toHaveValue(json.acceptanceCriteria);
  await expect(page.getByText(json.questions[0]!)).toBeVisible();
  await expect(page.getByText(path, { exact: false })).toBeVisible();
  await title.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("draft-story.png") });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.screenshot({ path: info.outputPath("draft-story-dark.png") });
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(title).toHaveValue("My title");
  await expect(description).toHaveValue(notes);
  await draft.click();
  await expect(title).toHaveValue(json.title);
  const save = page.waitForRequest(
    (r) =>
      r.method() === "PATCH" && r.postDataJSON().title === "Edited receipt",
  );
  await title.fill("Edited receipt");
  expect((await save).postDataJSON()).toMatchObject({
    title: "Edited receipt",
  });
});

test("autosaves the first edit and resumes it from Stories without crypto.randomUUID", async ({
  page,
}) => {
  let shared: Record<string, unknown> | undefined;
  await page.route(`**${base}/drafts`, (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    shared = {
      ...savedDocument,
      ...route.request().postDataJSON(),
      existing: false,
    };
    return route.fulfill({ json: shared });
  });
  await page.route(`**${base}/stories/drafts`, (route) =>
    route.fulfill({ json: { drafts: shared ? [shared] : [] } }),
  );
  await page.route(`**${base}/drafts/{${draftNumber},${draftId}}`, (route) =>
    route.fulfill({ json: shared }),
  );
  await page.goto("/product-workspace/product?q=order&sort=az");
  const create = page.locator("#start-story");
  await expect(create).toBeEnabled();
  const saves: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/drafts"))
      saves.push(request.url());
  });
  await create.click();
  await expect(page.getByLabel("Title", { exact: true })).toBeVisible();
  expect(saves).toHaveLength(0);
  const [response] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.url().endsWith(`${base}/drafts`) &&
        response.request().method() === "POST",
    ),
    page.getByLabel("Title", { exact: true }).fill("Order history"),
  ]);
  expect(response.request().postDataJSON().requestId).toMatch(uuid);
  expect(response.request().postDataJSON().artifact.owners).toEqual([
    authorHandle,
  ]);
  await expect(page).toHaveURL(
    new RegExp(`/drafts/${draftNumber}[?]q=order&sort=az$`),
  );
  await expect(page.getByLabel("Title", { exact: true })).toBeFocused();
  await page.getByRole("tab", { name: "AI story review" }).click();
  await page.getByRole("tab", { name: "Edit story" }).click();
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue(
    "Order history",
  );
  await expect(page.getByRole("button", { name: "Save draft" })).toHaveCount(0);
  await page.getByRole("link", { name: "All stories" }).click();
  await expectStoryFilters(page, "order");
  await expect(
    page.getByRole("link", { name: "Order history", exact: true }),
  ).toBeVisible();
  await page.goBack();
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue(
    "Order history",
  );
  await page.getByRole("link", { name: "All stories" }).click();
  await expect(page.getByRole("tab", { name: /Drafts/ })).toHaveCount(0);
  await page.getByRole("link", { name: "Order history", exact: true }).click();
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue(
    "Order history",
  );
  expect(saves).toHaveLength(1);
});

test("compares the shared story after the first autosave response is lost", async ({
  page,
}) => {
  let saved: typeof savedDocument | undefined;
  await page.route(`**${base}/drafts`, (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    if (saved)
      return route.fulfill({
        status: 409,
        json: { error: { code: "draft_changed", message: "Already saved" } },
      });
    const data = route.request().postDataJSON();
    saved = { ...savedDocument, ...data, existing: false, id: data.requestId };
    return route.abort();
  });
  await page.route(`**${base}/stories/drafts`, (route) =>
    route.fulfill({ json: { drafts: saved ? [saved] : [] } }),
  );
  await page.route(`**${base}/drafts/*`, (route) => {
    if (saved && route.request().method() === "PATCH") {
      const { expectedUpdatedAt, ...artifact } = route.request().postDataJSON();
      expect(expectedUpdatedAt).toBe(saved.updatedAt);
      saved.artifact = artifact;
    }
    return route.fulfill({ json: saved });
  });
  await page.goto("/product-workspace/product");
  await page.locator("#start-story").click();
  const title = page.getByLabel("Title", { exact: true });
  await title.fill("Original title");
  await expect(page.getByText("Save failed", { exact: true })).toBeVisible();
  await title.fill("Revised title");
  await page.getByRole("button", { name: "Use my version on retry" }).click();
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  expect(saved?.artifact.title).toBe("Revised title");
  await expect(page).toHaveURL(/\/drafts\/1$/);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(
    `**${base}/drafts/${saved!.id}`,
    async (route) => {
      if (route.request().method() !== "PATCH") return route.fallback();
      started.resolve();
      await release.promise;
      saved!.artifact.title = route.request().postDataJSON().title;
      saved!.updatedAt = "2026-01-02T00:00:00.000Z";
      await route.abort();
    },
    { times: 1 },
  );
  await title.fill("Second update");
  await started.promise;
  await title.fill("Final title");
  release.resolve();
  await page
    .getByRole("button", { name: "Replace shared changes with my version" })
    .click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  expect(saved?.artifact.title).toBe("Final title");
});

test("recovers local edits, autosaves them and waits for publication confirmation", async ({
  page,
}) => {
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST")
      writes.push(new URL(request.url()).pathname);
  });
  await page.route(`**${base}/changes/preview`, (route) =>
    route.fulfill({
      json: {
        previousArtifact: null,
        errors: [],
        contentHash: "a".repeat(64),
        diff: "+ order history",
        markdown: "Order history",
      },
    }),
  );
  await page.route(`**${base}/changes/submit`, (route) =>
    route.fulfill({
      status: 202,
      json: {
        id: route.request().postDataJSON().requestId,
        number: draftNumber,
      },
    }),
  );
  await page.goto("/product-workspace/product");
  const empty = page.getByText("No stories yet");
  const create = page.getByRole("button", { name: "New story", exact: true });
  await expect(empty).toBeVisible();
  await create.press("Enter");
  await page.getByLabel("Title", { exact: true }).fill("Find a refund receipt");
  await page
    .getByLabel("Description", { exact: true })
    .fill("Customers can find a refund receipt in order history.");
  await page
    .getByLabel("Acceptance criteria", { exact: true })
    .fill("The receipt is still available after signing back in.");
  page.on("dialog", (dialog) => dialog.accept());
  await page.goto("/product-workspace/product");
  await expect(
    page.getByRole("link", {
      name: "Restore unsaved edits: Find a refund receipt",
    }),
  ).toBeVisible();
  await expect(empty).toHaveCount(0);
  await expect(create).toHaveCount(1);
  await page
    .getByRole("button", { name: "Discard unsaved edits", exact: true })
    .click();
  await expect(empty).toBeVisible();
  await expect(
    page.getByRole("link", {
      name: "Restore unsaved edits: Find a refund receipt",
    }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(empty).toHaveCount(0);
  await page
    .getByRole("link", { name: "Restore unsaved edits: Find a refund receipt" })
    .click();
  await expect(
    page.getByText(/Werkli restored your edits from this device/),
  ).toBeVisible();
  await expect(
    page.getByLabel("Acceptance criteria", { exact: true }),
  ).toHaveValue("The receipt is still available after signing back in.");
  const recoveredTitle = page.getByLabel("Title", { exact: true });
  await recoveredTitle.fill("Find a refund");
  await recoveredTitle.fill("Find a refund receipt");
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await expect(
    page.getByText(/restored your edits from this device/i),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Publish story", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Check changes" });
  await expect(
    dialog.getByText("Find a refund receipt", { exact: true }),
  ).toBeVisible();
  expect(writes).not.toContain(`${base}/changes/submit`);
  const screenshot = test.info().outputPath("confirmation.png");
  await dialog.screenshot({ path: screenshot });
  await test.info().attach("Story publication confirmation", {
    path: screenshot,
    contentType: "image/png",
  });
  await dialog.getByRole("button", { name: "Publish story" }).click();
  await expect(page).toHaveURL(new RegExp(`/drafts/${draftNumber}$`));
  expect(
    writes.filter((path) => path === `${base}/changes/submit`),
  ).toHaveLength(1);
  expect(writes).not.toContain(`${base}/stories/drafts`);
  expect(writes.filter((path) => path === `${base}/drafts`)).toHaveLength(1);
  await page.goto("/product-workspace/product");
  await expect(
    page.getByRole("link", { name: /Restore unsaved edits/ }),
  ).toHaveCount(0);
});

test("publishing changed scope requires Keep Done or Reopen", async ({
  page,
}) => {
  const path = "context/product/stories/receipt.md";
  const revision = "a".repeat(40);
  const artifact = {
    id: "receipt",
    type: "story",
    title: "Find a refund receipt",
    status: "approved",
    owners: ["author@example.com"],
    capabilities: ["product"],
    relationships: [],
    markdown:
      "## Description\n\nFind refunds.\n\n## Acceptance criteria\n\nShow the receipt.",
  };
  await page.route(`**${base}/artifact?*`, (route) =>
    route.fulfill({
      json: {
        artifact: {
          ...artifact,
          path,
          authoritative: true,
          properties: { delivery: { status: "done" } },
          links: [],
          errors: [],
        },
        indexStatus: "current",
        sourceStatus: "current",
        indexedRevision: revision,
        sourceRevision: revision,
        incomingRelationships: [],
        outgoingRelationships: [],
        backlinks: [],
      },
    }),
  );
  await page.route(`**${base}/changes/preview`, (route) =>
    route.fulfill({
      json: {
        previousArtifact: artifact,
        errors: [],
        contentHash: "a".repeat(64),
        diff: "+Email the receipt.",
        reopenDiff: "+status: in-progress\n+Email the receipt.",
        markdown: route.request().postDataJSON().artifact.markdown,
      },
    }),
  );
  await page.route(`**${base}/changes/submit`, (route) =>
    route.fulfill({ status: 202, json: { id: draftId, number: draftNumber } }),
  );
  await page.goto(
    `/product-workspace/changes/${draftId}?path=${path}&revision=${revision}`,
  );
  await page
    .getByLabel("Acceptance criteria", { exact: true })
    .fill("Email the receipt.");
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Publish story" }).click();
  const dialog = page.getByRole("dialog", { name: "Check changes" });
  const publish = dialog.getByRole("button", { name: "Publish story" });
  await expect(publish).toBeDisabled();
  await dialog.getByLabel("Keep Done").check();
  await expect(publish).toBeEnabled();
  await dialog.getByLabel("Reopen").check();
  await dialog.getByText("Exact Git diff").click();
  await expect(dialog.getByText(/status: in-progress/)).toBeVisible();
  const submitted = page.waitForRequest(`**${base}/changes/submit`);
  await publish.click();
  expect((await submitted).postDataJSON().deliveryDecision).toBe("reopen");
});

test("publishing a status change ignores relationship order and returns to the story", async ({
  page,
}, testInfo) => {
  const path = "context/product/stories/story-receipt.md";
  const revision = "b".repeat(40);
  await page.route(
    `**${base}/stories/story-receipt/browser-checks**`,
    (route) => route.fulfill({ json: { criteria: [], attempts: [] } }),
  );
  const artifact = {
    id: "story-receipt",
    type: "story",
    title: "Find a refund receipt",
    status: "proposed",
    owners: ["author@example.com"],
    capabilities: ["product"],
    relationships: [
      { type: "part-of", target: "feature-orders" },
      { type: "implements", target: "requirement-receipt" },
    ],
    markdown:
      "## Description\n\nFind refunds.\n\n## Acceptance criteria\n\nShow the receipt.",
  };
  await page.route(`**${base}/artifact?*`, (route) => {
    const published =
      new URL(route.request().url()).searchParams.get("revision") === revision;
    const indexedRevision = published ? revision : "a".repeat(40);
    return route.fulfill({
      json: {
        artifact: {
          ...artifact,
          path,
          status: published ? "approved" : "proposed",
          relationships: [...artifact.relationships].reverse(),
          authoritative: true,
          properties: {},
          links: [],
          errors: [],
        },
        indexStatus: "current",
        sourceStatus: "current",
        indexedRevision,
        sourceRevision: indexedRevision,
        incomingRelationships: [],
        outgoingRelationships: [],
        backlinks: [],
      },
    });
  });
  await page.route(`**${base}/changes/preview`, (route) =>
    route.fulfill({
      json: {
        previousArtifact: artifact,
        errors: [],
        contentHash: "a".repeat(64),
        diff: "-status: proposed\n+status: approved",
        markdown: artifact.markdown,
      },
    }),
  );
  const published = {
    id: draftId,
    number: draftNumber,
    path,
    status: "published",
    artifact: { ...artifact, status: "approved" },
    publishedRevision: revision,
  };
  await page.route(`**${base}/changes/submit`, (route) =>
    route.fulfill({
      json: { ...published, status: "publishing", publishedRevision: null },
    }),
  );
  await page.route(`**${base}/drafts/${draftNumber}`, (route) =>
    route.fulfill({ json: published }),
  );
  await page.goto(`/product-workspace/artifacts/${path}?q=refund&sort=az`);
  await page.getByRole("button", { name: "Edit story", exact: true }).click();
  await expect(page.getByRole("link", { name: "All stories" })).toHaveAttribute(
    "href",
    /product\?q=refund&sort=az/,
  );
  await page
    .getByLabel("Artifact status", { exact: true })
    .selectOption("approved");
  await page.getByRole("button", { name: "Publish story" }).click();
  const dialog = page.getByRole("dialog", { name: "Check changes" });
  await expect(dialog.getByText("approved", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Relationships", { exact: true })).toHaveCount(
    0,
  );
  await dialog.screenshot({ path: testInfo.outputPath("status.png") });
  await dialog.getByRole("button", { name: "Publish story" }).click();
  await expect(page).toHaveURL(
    new RegExp(`/artifacts/${path}\\?.*rev=${revision}`),
  );
  await expect(
    page.getByRole("button", { name: "Edit story", exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Back to Stories" }).click();
  await expectStoryFilters(page, "refund");
});

test("shows the patch when a published story has no field-level changes", async ({
  page,
}, testInfo) => {
  const path = "context/product/stories/story-receipt.md";
  const revision = "a".repeat(40);
  const artifact = {
    id: "story-receipt",
    type: "story",
    title: "Find a refund receipt",
    status: "active",
    owners: [],
    capabilities: ["product"],
    relationships: [],
    markdown:
      "## Description\n\nFind refunds in order history.\n\n## Acceptance criteria\n\nThe receipt is still available after signing back in.",
  };
  await page.route(`**${base}/artifact?*`, (route) =>
    route.fulfill({
      json: {
        artifact: {
          ...artifact,
          path,
          authoritative: true,
          properties: {},
          links: [],
          errors: [],
        },
        indexStatus: "current",
        sourceStatus: "current",
        indexedRevision: revision,
        sourceRevision: revision,
        incomingRelationships: [],
        outgoingRelationships: [],
        backlinks: [],
      },
    }),
  );
  let diff = `diff --git a/${path} b/${path}
--- a/${path}
+++ b/${path}
@@ -2 +2 @@
-title: 'Find a refund receipt'
+title: Find a refund receipt
`;
  await page.route(`**${base}/changes/preview`, (route) =>
    route.fulfill({
      json: {
        previousArtifact: artifact,
        errors: [],
        contentHash: revision,
        diff,
        markdown: artifact.markdown,
      },
    }),
  );

  await page.goto(`/product-workspace/artifacts/${path}`);
  await page.getByRole("button", { name: "Edit story", exact: true }).click();
  const publish = page.getByRole("button", { name: "Publish story" });
  await publish.click();
  const dialog = page.getByRole("dialog", { name: "Check changes" });
  await expect(dialog.getByRole("heading", { name: "Git diff" })).toBeVisible();
  await expect(
    dialog.getByText("title: 'Find a refund receipt'", { exact: true }),
  ).toBeVisible();
  await expect(dialog.getByText("Find refunds in order history.")).toBeHidden();
  await dialog.screenshot({
    path: testInfo.outputPath("story-change-diff.png"),
  });
  await dialog.getByText("Full proposed document", { exact: true }).click();
  await expect(
    dialog.getByText("Find refunds in order history."),
  ).toBeVisible();
  await dialog.getByText("Full proposed document", { exact: true }).click();
  await expect(dialog.getByText("Find refunds in order history.")).toBeHidden();

  await dialog.getByRole("button", { name: "Continue editing" }).click();
  await expect(dialog).toBeHidden();
  diff = "";
  await publish.click();
  await expect(dialog.getByText("No changes.", { exact: true })).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Publish story" }),
  ).toBeDisabled();
});

for (const entry of [
  "reload",
  "conflict notice",
  "first autosave",
  "missing receipt",
  "missing receipt without edits",
])
  test(`recovers after losing the submission response: ${entry}`, async ({
    page,
  }) => {
    let submissions = 0;
    await page.route(`**${base}/changes/preview`, (route) =>
      route.fulfill({
        json: {
          errors: [],
          contentHash: "a".repeat(64),
          diff: "+ checked proposal",
          markdown: "Checked proposal",
        },
      }),
    );
    await page.route(`**${base}/changes/submit`, async (route) => {
      submissions++;
      const { requestId, artifact, savedDraft, path } = route
        .request()
        .postDataJSON();
      if (entry.startsWith("missing receipt")) {
        await page.route(
          `**${base}/changes/submissions/${requestId}`,
          (lookup) =>
            lookup.fulfill({
              status: 404,
              json: {
                error: {
                  code: "submission_not_found",
                  message: "Not submitted",
                },
              },
            }),
        );
        await page.route(
          `**${base}/drafts/{${savedDraft.id},${draftNumber}}`,
          (update) => {
            const shared = {
              ...savedDocument,
              id: savedDraft.id,
              path,
              artifact: { ...artifact, title: "Another title" },
              existing: false,
              updatedAt: "2026-01-02T00:00:00.000Z",
            };
            if (update.request().method() === "PATCH") {
              const { expectedUpdatedAt, ...fields } = update
                .request()
                .postDataJSON();
              expect(expectedUpdatedAt).toBe(shared.updatedAt);
              shared.artifact = fields;
            }
            return update.fulfill({ json: shared });
          },
        );
        return route.abort();
      }
      if (entry === "first autosave")
        await page.route(`**${base}/drafts/${savedDraft.id}`, (route) =>
          route.fulfill({
            json: {
              ...savedDocument,
              id: savedDraft.id,
              path,
              artifact,
              existing: false,
              status: "published",
              publishedRevision: "b".repeat(40),
              updatedAt: "2026-01-02T00:00:00.000Z",
            },
          }),
        );
      await page.route(`**${base}/changes/submissions/${requestId}`, (lookup) =>
        lookup.fulfill({
          json: {
            number: 17,
            artifact,
          },
        }),
      );
      await route.abort("failed");
    });
    const story =
      entry === "conflict notice" ? await mockReceiptStory(page) : undefined;
    if (story) {
      await page.goto(`/product-workspace/drafts/${draftNumber}`);
    } else {
      await page.goto("/product-workspace/product");
      await page.locator("#start-story").click();
      await page
        .getByLabel("Title", { exact: true })
        .fill("Recover my submission");
    }
    await page.getByRole("button", { name: "Publish story" }).click();
    const confirmation = page.getByRole("dialog", { name: "Check changes" });
    await confirmation.getByRole("button", { name: "Publish story" }).click();
    await expect(
      confirmation.getByRole("button", { name: "Check submission status" }),
    ).toBeVisible();
    await confirmation
      .getByRole("button", { name: "Continue editing" })
      .click();
    if (story) {
      story.updatedAt = "2026-01-02T00:00:00.000Z";
      await page.route(`**${base}/drafts/${draftId}`, (route) =>
        route.request().method() === "PATCH"
          ? route.fulfill({
              status: 409,
              json: {
                error: { code: "draft_changed", message: "Already submitted" },
              },
            })
          : route.fulfill({ json: story }),
      );
    }
    if (entry === "missing receipt without edits") {
      await expect(page.getByLabel("Title", { exact: true })).toHaveValue(
        "Another title",
        { timeout: 12000 },
      );
      await expect(
        page.getByRole("button", {
          name: "Replace shared changes with my version",
        }),
      ).toHaveCount(0);
      return;
    }
    await page.getByLabel("Title", { exact: true }).fill("My follow-up edits");
    if (entry === "missing receipt") {
      const patch = page.waitForRequest(
        (request) => request.method() === "PATCH",
      );
      await page
        .getByRole("button", { name: "Replace shared changes with my version" })
        .click();
      expect((await patch).postDataJSON().title).toBe("My follow-up edits");
      await expect(page.getByText("Saved", { exact: true })).toBeVisible();
      expect(submissions).toBe(1);
      return;
    }
    if (entry !== "reload") {
      if (story)
        await page
          .getByRole("link", { name: "Check submission status" })
          .click();
      await page.getByRole("button", { name: "View submission" }).click();
    } else {
      await page.reload();
      await page
        .getByRole("button", { name: "Publish story", exact: true })
        .click();
      await confirmation
        .getByRole("button", { name: "Check submission status" })
        .click();
    }
    await expect(page).toHaveURL(/\/drafts\/17$/);
    expect(submissions).toBe(1);
    await page.goto("/product-workspace/product");
    const restore = page.getByRole("link", {
      name: "Restore unsaved edits: My follow-up edits",
    });
    await expect(restore).toBeVisible();
    if (entry === "first autosave") {
      await restore.click();
      await staleFirstSave(page, "c".repeat(40));
      const saved = page.waitForRequest(
        (request) =>
          request.method() === "POST" &&
          request.url().endsWith(`${base}/drafts`),
      );
      await page
        .getByRole("button", { name: "Continue editing the published story" })
        .click();
      expect((await saved).postDataJSON()).toMatchObject({
        existing: true,
        baseRevision: "b".repeat(40),
        artifact: { title: "My follow-up edits" },
      });
      expect(await resumeAutosave(page)).toMatchObject({
        baseRevision: "c".repeat(40),
        artifact: { title: "My follow-up edits" },
      });
      await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    }
  });

test("restores the AI review input and identifies edits made since the review", async ({
  page,
}) => {
  const requests: string[] = [];
  await page.route("**/api/workspaces", (route) =>
    route.fulfill({
      json: [
        {
          id: workspaceId,
          name: "Product workspace",
          slug: "product-workspace",
          roles: ["admin"],
          capabilities: ["core", "product"],
          actions: ["workspace.view", "product.use"],
          contextPublicationMode: "direct",
          aiValidationEnabled: true,
        },
      ],
    }),
  );
  await page.route(`**${base}/changes/ai-review-input`, (route) => {
    requests.push(route.request().postDataJSON().artifact.title);
    return route.fulfill({
      status: 201,
      json: { id: draftId, updatedAt: "2026-01-02T00:00:00.000Z" },
    });
  });
  await page.route(`**${base}/drafts/${draftId}/ai-review`, (route) =>
    route.fulfill({
      json: { report: null, sourcesChanged: false, session: null },
    }),
  );
  await page.goto("/product-workspace/product");
  await page.locator("#start-story").click();
  const title = page.getByLabel("Title", { exact: true });
  await title.fill("Original input");
  await page.getByRole("button", { name: "Review inputs for AI" }).click();
  const review = page.getByRole("dialog", { name: "AI story review" });
  await expect(review).toBeVisible();
  await expect(
    review.getByRole("heading", { name: "Review this story" }),
  ).toBeVisible();
  await expect(
    page.getByText(/snapshot contains an earlier version/),
  ).toHaveCount(0);
  await review.getByRole("button", { name: "Close", exact: true }).click();
  await title.fill("Updated input");
  await page.getByRole("button", { name: "View snapshot review" }).click();
  await expect(
    page.getByText(/snapshot contains an earlier version/),
  ).toBeVisible();
  await page.reload();
  await expect(title).toHaveValue("Updated input");
  await page.getByRole("button", { name: "View snapshot review" }).click();
  await expect(
    page.getByText(/snapshot contains an earlier version/),
  ).toBeVisible();
  await expect(
    review.getByRole("region", { name: "Story snapshot" }),
  ).toContainText("Original input");
  expect(requests).toEqual(["Original input"]);
});

for (const ordering of ["before", "after"])
  test(`publishing a preview preserves a path changed in another tab ${ordering} publication`, async ({
    page,
    context,
  }) => {
    const submissions: string[] = [];
    await page.route(`**${base}/changes/preview`, (route) =>
      route.fulfill({
        json: {
          errors: [],
          contentHash: "a".repeat(64),
          diff: "+ original",
          markdown: "Original",
        },
      }),
    );
    await page.route(`**${base}/changes/submit`, (route) => {
      submissions.push(route.request().postDataJSON().requestId);
      return route.fulfill({ status: 202, json: { number: 17 } });
    });
    await page.goto("/product-workspace/drafts/new");
    await page.getByLabel("Title", { exact: true }).fill("Card refunds");
    await page.getByLabel("Content (Markdown)").fill("Original");
    await page.getByRole("button", { name: "Publish document" }).click();
    const second = await context.newPage();
    await second.goto("/product-workspace/artifacts");
    await second
      .getByRole("link", { name: "Restore unsaved edits: Card refunds" })
      .click();
    await second.getByRole("button", { name: /Git metadata/ }).click();
    const newPath = "context/product/features/later.md";
    await second.route(`**${base}/changes/preview`, (route) =>
      route.fulfill({
        json: {
          errors: [],
          contentHash: "b".repeat(64),
          diff: "+ changed",
          markdown: "Original",
        },
      }),
    );
    await second.route(`**${base}/changes/submit`, (route) => {
      submissions.push(route.request().postDataJSON().requestId);
      return route.fulfill({ status: 202, json: { number: 18 } });
    });
    async function changePath() {
      await second.getByLabel("Repository path").fill(newPath);
      await second.getByRole("button", { name: "Publish document" }).click();
      await expect(
        second
          .getByRole("dialog")
          .getByRole("button", { name: "Publish document" }),
      ).toBeEnabled();
    }
    if (ordering === "before") await changePath();
    await page
      .getByRole("dialog", { name: "Check changes" })
      .getByRole("button", { name: "Publish document" })
      .click();
    await expect(page).toHaveURL(/\/drafts\/17$/);
    if (ordering === "after") await changePath();
    await page.goto("/product-workspace/artifacts");
    await page
      .getByRole("link", { name: "Restore unsaved edits: Card refunds" })
      .click();
    await page.getByRole("button", { name: /Git metadata/ }).click();
    await expect(page.getByLabel("Repository path")).toHaveValue(newPath);
    if (ordering === "before")
      await second.getByRole("button", { name: "Refresh preview" }).click();
    await second
      .getByRole("dialog", { name: "Check changes" })
      .getByRole("button", { name: "Publish document" })
      .click();
    await expect(second).toHaveURL(/\/drafts\/18\?documents=/);
    expect(new Set(submissions).size).toBe(2);
  });

test("drafts each document type without changing metadata and restores notes on undo", async ({
  page,
}, info) => {
  test.setTimeout(90000);
  const assistance = {
    runId: draftId,
    sources: [],
    revision: "a".repeat(40),
    signature: "b".repeat(64),
  };
  const notes = "Show the refunded amount.";
  let template = "";
  await page.route(`${base}/changes/draft-document`, (route) =>
    route.fulfill({
      json: {
        title: "Refund amount",
        markdown: template,
        questions: ["Which currency should appear?"],
        citations: [],
        assistance,
      },
    }),
  );
  await page.goto("/product-workspace/drafts/new");
  const type = page.getByLabel("Other document type");
  const title = page.getByLabel("Title", { exact: true });
  const editor = page.getByLabel("Content (Markdown)");
  const draft = page.getByRole("button", { name: "Draft with AI" });
  await expect(type).toBeVisible();
  const types = await type
    .locator("option")
    .evaluateAll((options) =>
      options.map((option) => option.getAttribute("value")!),
    );
  expect(types).toHaveLength(13);
  for (const value of types) {
    if (value !== types[0]) await page.goto("/product-workspace/drafts/new");
    await type.selectOption(value);
    template =
      (await editor.inputValue())
        .split("\n")
        .filter((line) => line.startsWith("## "))
        .join("\n\n") + `\n\n${notes}`;
    await title.fill("Refund notes");
    await editor.fill(notes);
    await expect(draft).toBeEnabled({ timeout: 2000 });
    const request = page.waitForRequest(`**${base}/changes/draft-document`);
    await draft.click();
    expect((await request).postDataJSON()).toMatchObject({
      type: value,
      markdown: notes,
    });
    await expect(title).toHaveValue("Refund amount");
    await expect(type).toHaveValue(value);
    await expect(editor).toHaveValue(template);
    await expect(page.getByText("Which currency should appear?")).toBeVisible();
    if (value === types[0]) {
      await editor.evaluate((e) => e.scrollIntoView({ block: "center" }));
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        await page.screenshot({ path: info.outputPath(`${colorScheme}.png`) });
      }
    }
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(title).toHaveValue("Refund notes");
    await expect(editor).toHaveValue(notes);
    await draft.click();
    await expect(title).toHaveValue("Refund amount");
    const save = page.getByRole("button", { name: "Save draft", exact: true });
    await page.getByRole("button", { name: /Git metadata/ }).click();
    await page.getByLabel("Repository path").fill("invalid");
    await expect(save).toBeDisabled();
    await page.getByLabel("Repository path").fill("");
    const saved = page.waitForRequest(
      (r) => r.method() === "POST" && r.url().endsWith("/drafts"),
    );
    await save.click();
    expect((await saved).postDataJSON()).toMatchObject({
      assistance,
      artifact: {
        type: value,
        title: "Refund amount",
        markdown: template,
        status: "proposed",
        owners: [authorHandle],
      },
    });
    await expect(page).toHaveURL(new RegExp(`/drafts/${draftNumber}$`));
  }
});

async function expectNoDocumentRecovery(page: Page) {
  await expect(
    page.getByRole("heading", { name: "Documents", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: /Restore unsaved edits/ }),
  ).toHaveCount(0);
}

async function startRefundDocument(page: Page) {
  await page.goto("/product-workspace/drafts/new");
  const title = page.getByLabel("Title", { exact: true });
  await title.fill("Card refunds");
  return title;
}

for (const scenario of [
  "reverted",
  "reverted with blocked storage",
  "kept with blocked storage",
  "reverted with failed receipt removal",
  "invalid receipt date",
])
  test(`checking submission status for a document: ${scenario}`, async ({
    page,
  }) => {
    await page.route(`**${base}/changes/preview`, (route) =>
      route.fulfill({
        json: {
          errors: [],
          contentHash: "a".repeat(64),
          diff: "+ original",
          markdown: "Original",
        },
      }),
    );
    await page.route(`**${base}/changes/submit`, (route) => route.abort());
    await page.route(`**${base}/changes/submissions/*`, (route) =>
      route.fulfill({
        status: 404,
        json: { error: { code: "submission_not_found", message: "Not found" } },
      }),
    );
    if (scenario.includes("blocked"))
      await page.addInitScript(() => {
        const write = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (key.startsWith("werkli:context-edit:"))
            throw new DOMException("Full", "QuotaExceededError");
          write.call(this, key, value);
        };
      });
    const title = await startRefundDocument(page);
    await page.getByRole("button", { name: "Publish document" }).click();
    const dialog = page.getByRole("dialog", { name: "Check changes" });
    await dialog.getByRole("button", { name: "Publish document" }).click();
    await expect(
      dialog.getByRole("button", { name: "Check submission status" }),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "Continue editing" }).click();
    await expect(
      page.getByRole("button", { name: "Save draft" }),
    ).toBeDisabled();
    if (scenario === "invalid receipt date") {
      await page.evaluate(() => {
        for (const key of Object.keys(localStorage)) {
          if (key.startsWith("werkli:context-edit:"))
            localStorage.removeItem(key);
          if (key.startsWith("werkli:submission:")) {
            const record = JSON.parse(localStorage.getItem(key)!);
            localStorage.setItem(
              key,
              JSON.stringify({ ...record, savedAt: 8640000000000001 }),
            );
          }
        }
      });
      await page.goto("/product-workspace/artifacts");
      await expect(
        page.getByRole("link", { name: "New document" }).first(),
      ).toBeVisible();
      await expect(
        page.getByRole("link", { name: /Check submission: Card refunds/ }),
      ).toHaveCount(0);
      return;
    }
    if (scenario.startsWith("reverted")) await title.clear();
    await page.goto("/product-workspace/artifacts");
    await page.getByRole("button", { name: "Discard local copy" }).click();
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    if (scenario === "reverted with failed receipt removal") {
      await page.evaluate(() => {
        const remove = Storage.prototype.removeItem;
        Storage.prototype.removeItem = function (key) {
          if (key.startsWith("werkli:submission:"))
            throw new DOMException("Blocked");
          remove.call(this, key);
        };
      });
    }
    await page
      .getByRole("link", { name: "Check submission: Card refunds" })
      .click();
    if (scenario.startsWith("kept")) {
      await expect(title).toHaveValue("Card refunds");
      for (let attempt = 0; attempt < 2; attempt++) {
        await page.getByRole("button", { name: "Publish document" }).click();
        if (attempt)
          await dialog
            .getByRole("button", { name: "Publish document" })
            .click();
        await dialog
          .getByRole("button", { name: "Check submission status" })
          .click();
        await expect(dialog.getByText(/No submission was found/)).toBeVisible();
        await dialog.getByRole("button", { name: "Continue editing" }).click();
        await expect(title).toHaveValue("Card refunds");
        await expect(
          page.getByRole("button", { name: "Save draft" }),
        ).toBeEnabled();
        await page.reload();
        await expect(title).toHaveValue("Card refunds");
        await expect(
          page.getByRole("button", { name: "Save draft" }),
        ).toBeEnabled();
      }
      return;
    }
    await expect(page.getByText("No submission was found.")).toBeVisible();
    if (scenario === "reverted with failed receipt removal") {
      await expect(
        page.getByText(/could not clear the submission status/),
      ).toBeVisible();
      await page.reload();
      await expect(page.getByText("No submission was found.")).toBeVisible();
    }
    await page.getByRole("link", { name: "All documents" }).click();
    await expect(
      page.getByRole("link", {
        name: /Check submission: Card refunds|Restore unsaved edits: Card refunds/,
      }),
    ).toHaveCount(0);
  });

test("reverting a new document clears its status and recovery entry", async ({
  page,
}) => {
  const title = await startRefundDocument(page);
  const unsaved = page.getByText("Unsaved edits", { exact: true });
  await expect(unsaved).toBeVisible();
  await title.clear();
  await expect(unsaved).toBeHidden();
  await page.goto("/product-workspace/artifacts");
  await expectNoDocumentRecovery(page);
});

test("reverting a restored new document clears its copy and reloads a blank editor", async ({
  page,
}) => {
  const title = await startRefundDocument(page);
  await page.goto("/product-workspace/artifacts");
  await page
    .getByRole("link", { name: "Restore unsaved edits: Card refunds" })
    .click();
  await expect(title).toHaveValue("Card refunds");
  await title.clear();
  await expect(page.getByText(/unsaved edits/i)).toHaveCount(0);
  await expect(page).toHaveURL(/newDocument=true/);
  await page.reload();
  await expect(title).toHaveValue("");
  await page.getByRole("link", { name: "All documents" }).click();
  await expectNoDocumentRecovery(page);
});

for (const action of [
  "reverting",
  "saving",
  "saving before editing",
  "saving without further edits",
])
  test(`${action} a document preserves newer edits in another tab`, async ({
    page,
    context,
  }) => {
    const title = await startRefundDocument(page);
    const second = await context.newPage();
    await second.goto("/product-workspace/artifacts");
    await second
      .getByRole("link", { name: "Restore unsaved edits: Card refunds" })
      .click();
    const secondTitle = second.getByLabel("Title", { exact: true });
    await expect(secondTitle).toHaveValue("Card refunds");
    if (action === "saving without further edits")
      await title.fill("Card refunds in dollars");
    else if (action !== "saving before editing")
      await secondTitle.fill("Card refunds in euros");
    if (action !== "reverting") {
      let savedId: string;
      await page.route(`**${base}/drafts`, (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        savedId = route.request().postDataJSON().requestId;
        return route.fulfill({ json: savedDocument });
      });
      await page
        .getByRole("button", { name: "Save draft", exact: true })
        .click();
      await expect(page).toHaveURL(/\/drafts\/1$/);
      await page.goto("/product-workspace/artifacts");
      if (action === "saving before editing") {
        await secondTitle.fill("Card refunds in euros");
        await page.reload();
      }
      if (action !== "saving without further edits")
        await expect(
          page.getByRole("link", {
            name: "Restore unsaved edits: Card refunds in euros",
          }),
        ).toBeVisible();
      await second.route(`**${base}/drafts`, (route) =>
        route.request().method() !== "POST"
          ? route.fallback()
          : route.request().postDataJSON().requestId === savedId
            ? route.fulfill({
                status: 409,
                json: {
                  error: {
                    code: "draft_changed",
                    message: "This save was already used.",
                  },
                },
              })
            : route.fulfill({ json: { ...savedDocument, number: 2 } }),
      );
      await second
        .getByRole("button", { name: "Save draft", exact: true })
        .click();
      const separate = second.getByRole("button", {
        name: "Save as separate draft",
      });
      await separate.scrollIntoViewIfNeeded();
      if (
        action === "saving before editing" ||
        action === "saving without further edits"
      ) {
        await second.reload();
        await expect(secondTitle).toHaveValue(
          action === "saving before editing"
            ? "Card refunds in euros"
            : "Card refunds",
        );
        await expect(separate).toBeVisible();
      }
      await second.screenshot({ path: test.info().outputPath("separate.png") });
      await separate.click();
      await expect(second).toHaveURL(/\/drafts\/2\?documents=/);
      return;
    } else {
      page.once("dialog", (dialog) => dialog.dismiss());
      await page.getByRole("button", { name: "Discard unsaved edits" }).click();
      await expect(title).toHaveValue("Card refunds");
      await title.fill("Card refunds in dollars");
      const warning = page.waitForEvent("dialog");
      page.once("dialog", (dialog) => dialog.dismiss());
      await page.getByRole("link", { name: "All documents" }).click();
      expect((await warning).message()).toContain("Leave without saving");
      await expect(title).toHaveValue("Card refunds in dollars");
      await title.clear();
    }
    await page.goto("/product-workspace/artifacts");
    await expect(
      page.getByRole("link", {
        name: "Restore unsaved edits: Card refunds in euros",
      }),
    ).toBeVisible();
  });

for (const kind of ["published", "AI-assisted"])
  test(`saves a separate ${kind} document when the first request ID was used`, async ({
    page,
  }) => {
    const { path, baseRevision, artifact } = savedDocument;
    const title = page.getByLabel("Title", { exact: true });
    if (kind === "published") {
      await page.route(`**${base}/artifact?*`, (route) =>
        route.fulfill({
          json: {
            artifact: { ...artifact, path, properties: {} },
            indexedRevision: baseRevision,
          },
        }),
      );
      await page.goto(
        `/product-workspace/changes/${draftId}?path=${path}&revision=${baseRevision}&product=true&q=refund&sort=az`,
      );
      await title.fill("Updated refund limit");
    } else {
      await page.route(`**${base}/changes/draft-document`, (route) =>
        route.fulfill({
          json: {
            title: "Updated refund limit",
            markdown: "Refunds are capped.",
            questions: [],
            citations: [],
            related: { matches: [], version: "c".repeat(64) },
            assistance: {
              runId: draftId,
              sources: [],
              revision: baseRevision,
              signature: "b".repeat(64),
            },
          },
        }),
      );
      await startRefundDocument(page);
      await page.getByRole("button", { name: "Draft with AI" }).click();
      await expect(title).toHaveValue("Updated refund limit");
    }
    const release = Promise.withResolvers<void>();
    const requests: { requestId: string; assistance?: unknown }[] = [];
    await page.route(`**${base}/drafts`, async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      requests.push(route.request().postDataJSON());
      if (kind === "published" && requests.length === 1) await release.promise;
      if (requests.length === 2)
        return route.fulfill({
          status: 503,
          json: { error: { message: "Save response lost." } },
        });
      return requests.length === 1
        ? route.fulfill({
            status: 409,
            json: {
              error: {
                code: "draft_changed",
                message: "This save was already used.",
              },
            },
          })
        : route.fulfill({ json: savedDocument });
    });
    await page.getByRole("button", { name: "Save draft", exact: true }).click();
    const restore = page.getByRole("link", {
      name: "Restore unsaved edits: Updated refund limit",
    });
    if (kind === "published") {
      await expect.poll(() => requests.length).toBe(1);
      await page.getByRole("link", { name: "All stories" }).click();
      await expectStoryFilters(page, "refund");
      const conflict = page.waitForResponse(
        (response) =>
          response.status() === 409 &&
          response.url().endsWith(`${base}/drafts`),
      );
      release.resolve();
      await conflict;
      await restore.click();
      await expect(
        page.getByRole("link", { name: "All stories" }),
      ).toHaveAttribute("href", /q=refund/);
    }
    if (kind === "AI-assisted") {
      const warning = page.getByText(/will not include the AI sources/);
      await expect(warning).toBeVisible();
      await page.route(`**${base}/changes/suggest`, (route) =>
        route.fulfill({
          json: {
            edits: [{ field: "markdown", before: "capped", after: "limited" }],
            citations: [],
            questions: [],
            assistance: {
              runId: draftId,
              sources: [],
              revision: baseRevision,
              signature: "c".repeat(64),
            },
          },
        }),
      );
      await page
        .getByRole("textbox", { name: "Follow-up" })
        .fill("Clarify the limit.");
      await page.getByRole("button", { name: "Refine", exact: true }).click();
      await expect(warning).toBeHidden();
      await page.getByRole("button", { name: "Undo refinement" }).click();
      await expect(warning).toBeVisible();
    }
    const separate = page.getByRole("button", {
      name: "Save as separate draft",
    });
    const publish = page.getByRole("button", { name: "Publish document" });
    await expect(publish).toHaveCount(0);
    await separate.click();
    await expect(page.getByText("Save response lost.")).toBeVisible();
    await page.goto("/product-workspace/artifacts");
    await restore.click();
    await expect(separate).toBeVisible();
    await expect(publish).toHaveCount(0);
    if (kind === "AI-assisted") {
      const generated = page.waitForRequest(`**${base}/changes/draft-document`);
      await page.getByRole("button", { name: "Draft with AI" }).click();
      expect((await generated).postDataJSON().requestId).toBe(
        requests[1]!.requestId,
      );
      await expect(
        page.getByText(/will not include the AI sources/),
      ).toBeHidden();
    }
    await separate.click();
    if (kind === "published")
      await expect(page).toHaveURL(/\/drafts\/1\?q=refund&sort=az/);
    else await expect(page).toHaveURL(/\/drafts\/1\?documents=/);
    expect(requests[1]!.requestId).not.toBe(requests[0]!.requestId);
    expect(requests[2]!.requestId).toBe(requests[1]!.requestId);
    if (kind === "AI-assisted") {
      expect(requests[0]!.assistance).toBeDefined();
      expect(requests[2]!.assistance).toBeDefined();
    }
    expect(requests[1]!.assistance).toBeUndefined();
  });

test("reverting after a failed write clears the last saved local copy", async ({
  page,
}) => {
  const title = await startRefundDocument(page);
  await page.evaluate(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith("werkli:context-edit:"))
        throw new DOMException("Full", "QuotaExceededError");
      write.call(this, key, value);
    };
  });
  await title.fill("Refund limit");
  await expect(page.getByText(/could not keep your edits/)).toBeVisible();
  await title.clear();
  await page.goto("/product-workspace/artifacts");
  await expectNoDocumentRecovery(page);
});

async function blockLocalStorage(page: Page) {
  await page.evaluate(() => {
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new DOMException("Storage blocked", "SecurityError");
      },
    });
  });
}

for (const blocked of [true, false])
  test(
    blocked
      ? "discarding in-memory edits works when storage never saved a copy"
      : "undoing discard keeps both the old edits and the next edit recoverable",
    async ({ page }) => {
      let latest = savedDocument;
      await page.route(`**${base}/drafts/${draftNumber}`, (route) =>
        route.fulfill({ json: latest }),
      );
      await page.goto(`/product-workspace/drafts/${draftNumber}`);
      const body = page.getByLabel("Markdown body", { exact: true });
      await expect(body).toHaveValue(savedDocument.artifact.markdown);
      if (blocked) await blockLocalStorage(page);
      await body.fill("Unsaved rule.");
      latest = {
        ...latest,
        updatedAt: "2026-01-02T00:00:00.000Z",
        artifact: { ...latest.artifact, markdown: "Updated shared rule." },
      };
      await page
        .getByRole("button", {
          name: "Discard unsaved edits and view saved draft",
        })
        .click();
      await expect(body).toHaveValue(latest.artifact.markdown);
      if (!blocked) {
        await page.getByRole("button", { name: "Undo", exact: true }).click();
        await body.fill("My next edit.");
        await page.goto("/product-workspace/artifacts");
        await expect(
          page.getByRole("link", {
            name: /Restore unsaved edits: Refund limit/,
          }),
        ).toHaveCount(2);
      }
    },
  );

test("discard keeps the story open when its saved local copy becomes inaccessible", async ({
  page,
}) => {
  await page.route(`**${base}/drafts`, (route) =>
    route.fulfill({ status: 503, json: { error: { message: "Offline" } } }),
  );
  await page.goto("/product-workspace/product");
  await page.locator("#start-story").click();
  const title = page.getByLabel("Title", { exact: true });
  await title.fill("Print receipts");
  await expect(page.getByText("Save failed", { exact: true })).toBeVisible();
  await blockLocalStorage(page);
  await page.getByRole("button", { name: "Discard changes" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Discard changes" })
    .click();
  await expect(
    page.getByText("Werkli could not remove the local copy of your edits."),
  ).toBeVisible();
  await expect(title).toHaveValue("Print receipts");
});

test("failed local discard keeps the document editor open", async ({
  page,
}) => {
  const title = await startRefundDocument(page);
  await page.evaluate(() => {
    Storage.prototype.removeItem = () => {
      throw new DOMException("Storage blocked", "SecurityError");
    };
  });
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Discard unsaved edits" }).click();
  await expect(
    page.getByText("Werkli could not remove the local copy of your edits."),
  ).toBeVisible();
  await expect(title).toHaveValue("Card refunds");
});

test("reverting a document still works when local storage is blocked", async ({
  page,
}) => {
  const title = await startRefundDocument(page);
  await blockLocalStorage(page);
  await title.clear();
  await expect(
    page.getByText("Werkli could not remove the local copy of your edits."),
  ).toBeVisible();
  await expect(title).toHaveValue("");
  await expect(page.getByText("Unsaved edits", { exact: true })).toBeHidden();
});

test("recovers a document while its custom repository path is incomplete", async ({
  page,
}) => {
  await page.goto("/product-workspace/drafts/new");
  await page.getByLabel("Title", { exact: true }).fill("Card refunds");
  const markdown = "## Refund timing\n\nRefunds take three business days.";
  const editor = page.getByLabel("Content (Markdown)");
  const previewHeading = page
    .getByRole("region", { name: "Live preview" })
    .getByRole("heading", { name: "Refund timing" });
  await editor.fill(markdown);
  await expect(previewHeading).toBeVisible();
  await page.getByRole("button", { name: /Git metadata/ }).click();
  await page.getByLabel("Repository path").fill("context/product/features/");
  await page.goto("/product-workspace/artifacts");
  await page
    .getByRole("link", { name: "Restore unsaved edits: Card refunds" })
    .click();
  await expect(editor).toHaveValue(markdown);
  await expect(previewHeading).toBeVisible();
  await page.getByRole("button", { name: /Git metadata/ }).click();
  await expect(page.getByLabel("Repository path")).toHaveValue(
    "context/product/features/",
  );
  await page
    .getByLabel("Repository path")
    .fill("context/product/features/card-refunds.md");
  await expect(
    page.getByRole("button", { name: "Save draft", exact: true }),
  ).toBeEnabled();
});

test("animates publication confirmed by a refresh but not on reopening", async ({
  page,
}) => {
  let status = "publishing";
  await page.route(`**${base}/drafts/${draftNumber}`, (route) =>
    route.fulfill({
      json: {
        id: draftId,
        number: draftNumber,
        status,
        path: "context/product/stories/refund-receipt.md",
        artifact: { type: "story", title: "Send a refund receipt" },
        publishedRevision: status === "published" ? "a".repeat(40) : null,
      },
    }),
  );
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(`/product-workspace/drafts/${draftNumber}`);
  await expect(page.getByText(/Your request is processing/)).toBeVisible();
  status = "published";
  const check = page
    .getByRole("alert")
    .filter({ hasText: "Changes published" })
    .locator("svg path");
  await expect(check).toHaveCSS("animation-name", "publication-check");
  await page.reload();
  await expect(check).toHaveCSS("animation-name", "none");
});

const savedDocument = {
  id: draftId,
  workspaceId,
  number: draftNumber,
  status: "draft",
  updatedAt: "2026-01-01T00:00:00.000Z",
  baseRevision: "a".repeat(40),
  existing: true,
  path: "context/product/requirements/refund-limit.md",
  artifact: {
    id: "refund-limit",
    type: "requirement",
    title: "Refund limit",
    status: "proposed",
    markdown: "Limit refunds to the amount paid.",
    owners: [],
    capabilities: ["product"],
    relationships: [],
  },
};

test("returning from an abandoned draft keeps the document tab and filters", async ({
  page,
}) => {
  const draft = { ...savedDocument, status: "abandoned" };
  await page.route(`**${base}/drafts*`, (route) =>
    route.fulfill({ json: { drafts: [draft] } }),
  );
  await page.route(`**${base}/drafts/1`, (route) =>
    route.fulfill({ json: draft }),
  );
  await page.goto("/product-workspace/artifacts?q=refund");
  const drafts = page.getByRole("tab", { name: /^Drafts/ });
  await drafts.click();
  await page.getByText(/Abandoned drafts/).click();
  await page.getByRole("link", { name: "Refund limit" }).click();
  await page.getByRole("link", { name: "Back to documents" }).click();
  await expect(drafts).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: /^Published/ }).click();
  await expect(
    page.getByRole("searchbox", { name: "Search documents" }),
  ).toHaveValue("refund");
});

for (const [kind, filtered] of [
  ["document", true],
  ["story", true],
  ["story", false],
] as const)
  test(`returns to the ${filtered ? "filtered" : "unfiltered"} documents after editing a published ${kind}`, async ({
    page,
  }) => {
    const source =
      kind === "story" ? await mockReceiptStory(page) : savedDocument;
    const { path, baseRevision } = source;
    const artifact = {
      ...source.artifact,
      path,
      properties: {},
      links: [],
      errors: [],
      authoritative: true,
    };
    const collection = {
      indexStatus: "current",
      sourceStatus: "current",
      indexedRevision: baseRevision,
      sourceRevision: baseRevision,
    };
    await page.route(/\/artifacts(?:\?|$)/, (route) =>
      route.request().url().includes("/api/")
        ? route.fulfill({ json: { ...collection, artifacts: [artifact] } })
        : route.fallback(),
    );
    await page.route(`**${base}/artifact?*`, (route) =>
      route.fulfill({
        json: {
          ...collection,
          artifact,
          incomingRelationships: [],
          outgoingRelationships: [],
          backlinks: [],
        },
      }),
    );
    await page.goto(
      filtered
        ? `/product-workspace/artifacts?q=${artifact.title.split(" ")[0]}&type=${artifact.type}&status=proposed`
        : "/product-workspace/artifacts",
    );
    await page
      .getByRole("link", { name: new RegExp(artifact.title) })
      .first()
      .click();
    await page.getByRole("button", { name: `Edit ${kind}` }).click();
    const title = page.getByLabel("Title", { exact: true });
    await expect(title).toHaveValue(artifact.title);
    if (!filtered) {
      await page.route(`**${base}/drafts`, (route) =>
        route.fulfill({ status: 503, json: { error: { message: "Offline" } } }),
      );
      await title.fill("Print receipts");
      await expect(
        page.getByText("Save failed", { exact: true }),
      ).toBeVisible();
      page.on("dialog", (dialog) => dialog.accept());
      await page.getByRole("link", { name: "All documents" }).click();
      await page
        .getByRole("link", { name: "Restore unsaved edits: Print receipts" })
        .click();
      await expect(title).toHaveValue("Print receipts");
    }
    await page.getByRole("link", { name: "All documents" }).click();
    await expect(
      page.getByRole("searchbox", { name: "Search documents" }),
    ).toHaveValue(filtered ? artifact.title.split(" ")[0]! : "");
    if (filtered)
      await expect(page).toHaveURL(
        new RegExp(`type=.*${artifact.type}.*status=.*proposed`),
      );
  });

test("reverting all local document edits clears the recovery entry", async ({
  page,
}) => {
  const { artifact, path, baseRevision } = savedDocument;
  await page.route(`**${base}/artifact?*`, (route) =>
    route.fulfill({
      json: {
        artifact: { ...artifact, path, properties: {} },
        indexedRevision: baseRevision,
      },
    }),
  );
  await page.goto(
    `/product-workspace/changes/${draftId}?path=${path}&revision=${baseRevision}`,
  );
  const title = page.getByLabel("Title", { exact: true });
  const body = page.getByLabel("Markdown body", { exact: true });
  const unsaved = page.getByText("Unsaved edits", { exact: true });
  await title.fill("Refund policy");
  await body.fill("Refund only settled payments.");
  await page.getByRole("link", { name: "All documents" }).click();
  await page.reload();
  const release = Promise.withResolvers<void>();
  await page.route(`**${base}/artifact?*`, async (route) => {
    await release.promise;
    await route.fallback();
  });
  await page
    .getByRole("link", { name: "Restore unsaved edits: Refund policy" })
    .click();
  await expect(body).toHaveValue("Refund only settled payments.");
  await title.fill(artifact.title);
  await expect(unsaved).toBeVisible();
  await body.fill(artifact.markdown);
  release.resolve();
  await expect(unsaved).toBeHidden();
  await page.getByRole("link", { name: "All documents" }).click();
  await expectNoDocumentRecovery(page);
});

const review = {
  head: { branch: "refunds", revision: "b".repeat(40) },
  target: { branch: "main", revision: savedDocument.baseRevision },
  pullRequest: { number: 17, url: "https://git.example.test/context/pulls/17" },
};

test("reverting an open review restores the review after reload", async ({
  page,
}) => {
  const draft = {
    ...savedDocument,
    status: "reviewing",
    review: { ...review, state: "open" },
  };
  for (const id of [draftNumber, draftId])
    await page.route(`**${base}/drafts/${id}`, (route) =>
      route.fulfill({ json: draft }),
    );
  await page.goto(`/product-workspace/drafts/${draftNumber}`);
  const edit = page.getByRole("button", { name: "Edit review" });
  await edit.click();
  const title = page.getByLabel("Title", { exact: true });
  await title.fill("Larger refund limit");
  await page.reload();
  await expect(title).toHaveValue("Larger refund limit");
  await expect(page.getByText(/restored your unsaved edits/)).toBeVisible();
  await title.fill(draft.artifact.title);
  await expect(page.getByText("Matches the version in review.")).toBeVisible();
  await page.reload();
  await expect(edit).toBeVisible();
});

for (const state of ["closed", "merged"])
  test(`a review ${state} during editing allows a separate document draft`, async ({
    page,
  }) => {
    const draft = {
      ...savedDocument,
      status: "reviewing",
      review: { ...review, state: "open" },
    };
    for (const id of [draftNumber, draftId])
      await page.route(`**${base}/drafts/${id}`, (route) =>
        route.fulfill({ json: draft }),
      );
    await page.goto(`/product-workspace/drafts/${draftNumber}`);
    await page.getByRole("button", { name: "Edit review" }).click();
    await page.getByLabel("Title", { exact: true }).fill("Higher refund limit");
    draft.review.state = state;
    if (state === "merged")
      Object.assign(draft, {
        status: "published",
        publishedRevision: "c".repeat(40),
      });
    await expect(
      page.getByText(
        state === "closed" ? /The review is closed/ : /The review was merged/,
      ),
    ).toBeVisible({
      timeout: 10000,
    });
    await page.route(`**${base}/drafts`, (route) =>
      route.fulfill({ json: savedDocument }),
    );
    const request = page.waitForRequest(
      (req) => req.method() === "POST" && req.url().endsWith("/drafts"),
    );
    await page.getByRole("button", { name: "Save as separate draft" }).click();
    const data = (await request).postDataJSON();
    expect(data.reviewUpdate).toBeUndefined();
    expect(data.baseRevision).toBe(
      state === "merged" ? "c".repeat(40) : draft.baseRevision,
    );
    expect(data.artifact.title).toBe("Higher refund limit");
  });

test("shows a closed document review without an active review label", async ({
  page,
}) => {
  await page.route(`**${base}/drafts/${draftNumber}`, (route) =>
    route.fulfill({
      json: {
        ...savedDocument,
        status: "reviewing",
        review: { ...review, state: "closed" },
      },
    }),
  );
  await page.goto(`/product-workspace/drafts/${draftNumber}`);
  await expect(page.getByText("Review closed", { exact: true })).toBeVisible();
  await expect(page.getByText("In review", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Revise changes" }).click();
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue(
    savedDocument.artifact.title,
  );
  await expect(page.getByText(/from this device/i)).toHaveCount(0);
});

test("keeps filters when another editor starts a shared story first", async ({
  page,
}) => {
  const story = await mockReceiptStory(page);
  let conflict = false;
  await page
    .context()
    .route(`**${base}/drafts/${draftNumber}`, (route) =>
      route.fulfill({ json: story }),
    );
  await page.route(`**${base}/artifact?*`, (route) =>
    route.fulfill({
      json: {
        artifact: { ...story.artifact, path: story.path, properties: {} },
        indexedRevision: story.baseRevision,
      },
    }),
  );
  await page.route(`**${base}/stories/drafts`, (route) =>
    route.fulfill({ json: { drafts: conflict ? [story] : [] } }),
  );
  await page.route(`**${base}/drafts`, (route) => {
    conflict = true;
    return route.fulfill({
      status: 409,
      json: {
        error: {
          code: "story_edit_started",
          message: "Another editor started editing.",
        },
      },
    });
  });
  await page.goto(
    `/product-workspace/changes/2ec2e12b-826b-4eb8-a51b-49912c035be3?path=${story.path}&revision=${story.baseRevision}&q=receipt&sort=az`,
  );
  await page.getByLabel("Title", { exact: true }).fill("Refund receipts");
  const link = page.getByRole("link", {
    name: "Open shared changes in a new tab",
  });
  const opened = page.waitForEvent("popup");
  await link.click();
  const shared = await opened;
  await shared.getByRole("link", { name: "All stories" }).click();
  await expectStoryFilters(shared, "receipt");
});

test("keeps story filters when opening an updated review", async ({ page }) => {
  const story = await mockReceiptStory(page);
  await page.route(`**${base}/drafts/2`, (route) =>
    route.fulfill({
      json: { ...story, number: 2, updatedReviewNumber: draftNumber },
    }),
  );
  await page.goto("/product-workspace/drafts/2?q=receipt&sort=az");
  await page.getByRole("link", { name: "Open review" }).click();
  await page.getByRole("link", { name: "All stories" }).click();
  await expectStoryFilters(page, "receipt");
});

for (const area of ["product", "artifacts"]) {
  test(`separates active ${area} reviews from submission history`, async ({
    page,
  }) => {
    const story = area === "product";
    const source = story ? await mockReceiptStory(page) : savedDocument;
    const drafts = ["published", "open", "approved", "stale", "closed"].map(
      (state, index) => ({
        ...source,
        number: index + 1,
        id: `draft-${index}`,
        artifact: {
          ...source.artifact,
          title: [
            "Order history",
            "Email receipts",
            "Refund limit",
            "Card payments",
            "Invoice export",
          ][index],
        },
        status: state === "published" ? state : "reviewing",
        review:
          state === "published"
            ? null
            : {
                ...review,
                state,
                pullRequest: {
                  number: 16 + index,
                  url: `https://git.example.test/context/pulls/${16 + index}`,
                },
              },
      }),
    );
    await page.route(`**${base}${story ? "/stories" : ""}/drafts*`, (route) =>
      route.fulfill({ json: { drafts } }),
    );
    await page.goto(`/product-workspace/${area}?tab=reviews`);
    await expect(
      page.getByRole("link", { name: "Email receipts" }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Pull request #17" }),
    ).toHaveAttribute("href", review.pullRequest.url);
    await expect(page.getByText("Approved, waiting for merge")).toBeVisible();
    await expect(
      page
        .getByRole("region", { name: "Needs attention" })
        .getByText("Card payments"),
    ).toBeVisible();
    const history = page.getByText("Submission history");
    await expect(page.getByText("Order history")).toBeHidden();
    await history.click();
    await expect(page.getByText("Order history")).toBeVisible();
    await expect(page.getByText("Invoice export")).toBeVisible();
    await history.click();
    await expect(page.getByText("Invoice export")).toBeHidden();
  });
}

test("returns to the filtered review list after editing a story review", async ({
  page,
}) => {
  const story = await mockReceiptStory(page);
  const draft = {
    ...story,
    status: "reviewing",
    review: { ...review, state: "open" },
  };
  await page.route(`**${base}/stories/drafts`, (route) =>
    route.fulfill({ json: { drafts: [draft] } }),
  );
  for (const id of [draftNumber, draftId])
    await page.route(`**${base}/drafts/${id}`, (route) =>
      route.fulfill({ json: draft }),
    );
  await page.goto("/product-workspace/product?tab=reviews&q=receipt&sort=az");
  await page.getByRole("link", { name: "Receipts", exact: true }).click();
  await page.getByRole("button", { name: "Edit review" }).click();
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue(
    "Receipts",
  );
  await expect(page.getByText(/from this device/i)).toHaveCount(0);
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "All stories" }).click();
  await expect(page.getByRole("tab", { name: "In review" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.getByRole("tab", { name: /^Stories/ }).click();
  await expectStoryFilters(page, "receipt");
});

test("shows the requester and consulted revision on a saved document", async ({
  page,
}, info) => {
  const source = "context/product/features/refunds.md";
  await page.route(`**${base}/drafts/${draftNumber}`, (route) =>
    route.fulfill({
      json: {
        ...savedDocument,
        savedBy: "Alex Editor",
        assistance: {
          requester: "Alex Editor",
          runId: draftId,
          revision: savedDocument.baseRevision,
          sources: [source],
        },
      },
    }),
  );
  await page.goto(`/product-workspace/drafts/${draftNumber}`);
  await expect(page.getByText(/Last saved by Alex Editor at /)).toBeVisible();
  await expect(
    page.getByText(`base ${savedDocument.baseRevision}`, { exact: true }),
  ).toBeVisible();
  const body = page.getByLabel("Markdown body", { exact: true });
  await expect(page.getByText("Draft saved", { exact: true })).toBeVisible();
  await body.fill("Refunds cannot exceed the amount paid.");
  await expect(page.getByText("Unsaved edits", { exact: true })).toBeVisible();
  await body.fill(savedDocument.artifact.markdown);
  await expect(page.getByText("Draft saved", { exact: true })).toBeVisible();
  await page.getByText("AI draft requested by Alex Editor").click();
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await page.screenshot({ path: info.outputPath(`${colorScheme}.png`) });
  }
  await expect(page.getByText(source)).toBeVisible();
  await expect(
    page.getByText(`Context revision: ${savedDocument.baseRevision}`),
  ).toBeVisible();
  await page.getByText("AI draft requested by Alex Editor").click();
  await expect(page.getByText(source)).toBeHidden();
});

async function mockReceiptStory(page: Page) {
  const story = {
    ...savedDocument,
    path: "context/product/stories/receipts.md",
    artifact: {
      ...savedDocument.artifact,
      id: "receipts",
      type: "story",
      title: "Receipts",
      markdown:
        "## Description\nSend receipts.\n\n## Acceptance criteria\nShow tax.",
    },
  };
  await page.route(`**${base}/drafts/${draftNumber}`, (route) =>
    route.fulfill({ json: story }),
  );
  return story;
}

test("keeps typing during a save, retries failures and discards only the saved version", async ({
  page,
}) => {
  const story = await mockReceiptStory(page);
  const release = Promise.withResolvers<void>();
  const writes: string[] = [];
  await page.route(`**${base}/drafts/${draftId}`, async (route) => {
    const { expectedUpdatedAt, ...artifact } = route.request().postDataJSON();
    expect(expectedUpdatedAt).toBe(story.updatedAt);
    writes.push(artifact.title);
    if (writes.length === 1) await release.promise;
    if (writes.length === 2)
      return route.fulfill({
        status: 503,
        json: { error: { message: "Offline" } },
      });
    story.updatedAt = new Date(Date.parse(story.updatedAt) + 1).toISOString();
    story.artifact = artifact;
    return route.fulfill({ json: story });
  });
  await page.route(`**${base}/drafts/${draftId}/abandon`, (route) => {
    expect(route.request().headers()["if-match"]).toBe(`"${story.updatedAt}"`);
    story.status = "abandoned";
    return route.fulfill({ json: story });
  });
  await page.goto(`/product-workspace/drafts/${draftNumber}`);
  const title = page.getByLabel("Title", { exact: true });
  await title.fill("Print receipts");
  await expect.poll(() => writes).toEqual(["Print receipts"]);
  await title.fill("Print itemized receipts");
  release.resolve();
  await expect(page.getByText("Save failed", { exact: true })).toBeVisible();
  await expect(title).toBeFocused();
  await expect(title).toHaveValue("Print itemized receipts");
  await page.getByRole("button", { name: "Discard changes" }).click();
  await expect(page.getByRole("alertdialog")).toContainText(
    "but not your unsaved edits",
  );
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  expect(writes).toEqual([
    "Print receipts",
    "Print itemized receipts",
    "Print itemized receipts",
  ]);
  await page.getByRole("button", { name: "Discard changes" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Discard changes" })
    .click();
  await expect(
    page.getByRole("button", { name: "Restore changes" }),
  ).toBeVisible();
});

test("keeps a title and description reverted while the first update response is lost", async ({
  page,
}) => {
  const story = await mockReceiptStory(page);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(`**${base}/drafts/${draftId}`, async (route) => {
    const { expectedUpdatedAt, ...artifact } = route.request().postDataJSON();
    expect(expectedUpdatedAt).toBe(story.updatedAt);
    story.artifact = artifact;
    if (expectedUpdatedAt === savedDocument.updatedAt) {
      started.resolve();
      await release.promise;
      story.updatedAt = "2026-01-02T00:00:00.000Z";
      return route.abort();
    }
    story.updatedAt = "2026-01-03T00:00:00.000Z";
    return route.fulfill({ json: story });
  });
  await page.goto(`/product-workspace/drafts/${draftNumber}`);
  const title = page.getByLabel("Title", { exact: true });
  const description = page.getByLabel("Description", { exact: true });
  await description.fill("Send printed receipts.");
  await title.fill("Print receipts");
  await started.promise;
  await title.fill("Receipts");
  await description.fill("Send receipts.");
  release.resolve();
  await page
    .getByRole("button", { name: "Use my edits as the resolution" })
    .click();
  await expect.poll(() => story.updatedAt).toBe("2026-01-03T00:00:00.000Z");
  expect(story.artifact.title).toBe("Receipts");
  expect(story.artifact.markdown).toContain("Send receipts.");
});

test("resolving a concurrent edit keeps a newer title when only the description remains unsaved", async ({
  page,
}) => {
  const story = await mockReceiptStory(page);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(`**${base}/drafts/${draftId}`, async (route) => {
    const { expectedUpdatedAt, ...artifact } = route.request().postDataJSON();
    if (expectedUpdatedAt === savedDocument.updatedAt) {
      started.resolve();
      await release.promise;
      story.artifact = artifact;
      story.updatedAt = "2026-01-02T00:00:00.000Z";
    } else if (expectedUpdatedAt === "2026-01-02T00:00:00.000Z") {
      story.updatedAt = "2026-01-03T00:00:00.000Z";
      story.artifact.title = "Email receipts";
      story.artifact.markdown = story.artifact.markdown.replace(
        "Show tax.",
        "Show currency.",
      );
      return route.fulfill({
        status: 409,
        json: {
          error: {
            code: "draft_changed",
            message: "Another editor saved changes.",
          },
        },
      });
    } else {
      expect(expectedUpdatedAt).toBe("2026-01-03T00:00:00.000Z");
      story.artifact = artifact;
      story.updatedAt = "2026-01-04T00:00:00.000Z";
    }
    return route.fulfill({ json: story });
  });
  await page.goto(`/product-workspace/drafts/${draftNumber}`);
  await page.getByLabel("Title", { exact: true }).fill("Print receipts");
  await started.promise;
  await page
    .getByLabel("Description", { exact: true })
    .fill("Include the tax rate.");
  release.resolve();
  await page
    .getByRole("button", { name: "Use my edits as the resolution" })
    .click();
  await expect.poll(() => story.updatedAt).toBe("2026-01-04T00:00:00.000Z");
  expect(story.artifact.title).toBe("Email receipts");
  expect(story.artifact.markdown).toContain("Include the tax rate.");
  expect(story.artifact.markdown).toContain("Show currency.");
});

test("lists the workspace default repository once and preserves an existing pin until cleared", async ({
  page,
}) => {
  const primaryId = "2ec2e12b-826b-4eb8-a51b-49912c035be3";
  const secondaryId = "2ec2e12b-826b-4eb8-a51b-49912c035be4";
  const draft = {
    ...savedDocument,
    path: "context/product/stories/refund-receipt.md",
    artifact: {
      ...savedDocument.artifact,
      id: "story-refund-receipt",
      type: "story",
      title: "Send a refund receipt",
      markdown:
        "## Description\nSend a receipt.\n\n## Acceptance criteria\nThe receipt shows the refund.\n",
      targetRepositoryId: primaryId,
    },
  };
  await page.route(`**${base}/repositories`, (route) =>
    route.fulfill({
      json: [
        {
          id: primaryId,
          kind: "primary_application",
          provider: { fullName: "shop/web" },
        },
        {
          id: secondaryId,
          kind: "application",
          provider: { fullName: "shop/api" },
        },
      ],
    }),
  );
  for (const id of [draftId, draftNumber])
    await page.route(`**${base}/drafts/${id}`, (route) => {
      if (route.request().method() === "PATCH") {
        draft.artifact = {
          ...draft.artifact,
          ...route.request().postDataJSON(),
        };
        draft.updatedAt = new Date(
          Date.parse(draft.updatedAt) + 1000,
        ).toISOString();
      }
      return route.fulfill({ json: draft });
    });

  await page.goto(`/product-workspace/drafts/${draftNumber}`);
  const target = page.getByLabel("Target repository");
  await expect(target.locator("option")).toHaveText([
    "shop/web, workspace default",
    "shop/api",
  ]);
  await expect(target).toHaveValue(primaryId);
  await page
    .getByLabel("Title", { exact: true })
    .fill("Email a refund receipt");
  const save = async () => {
    const response = await page.waitForResponse(
      (res) =>
        res.request().method() === "PATCH" &&
        res.url().endsWith(`/drafts/${draftId}`),
    );
    expect(response.ok()).toBe(true);
    await expect(
      page.getByRole("main").getByText("Saved", { exact: true }),
    ).toBeVisible();
    return response.request().postDataJSON().targetRepositoryId;
  };
  expect(await save()).toBe(primaryId);

  await page.getByRole("button", { name: "Follow workspace default" }).click();
  await expect(target).toHaveValue("");
  await target.selectOption(secondaryId);
  await expect(target).toHaveValue(secondaryId);
  await target.selectOption("");
  expect(await save()).toBeNull();
});

test("shows the receipt when a recovered shared draft was already submitted", async ({
  page,
}) => {
  for (const id of [draftId, draftNumber])
    await page.route(`**${base}/drafts/${id}`, (route) =>
      route.fulfill({ json: savedDocument }),
    );
  await page.goto(`/product-workspace/drafts/${draftNumber}`);
  await page
    .locator('textarea[name="markdown"]')
    .fill("Submitted refund rule.");
  await page.goto("/product-workspace/artifacts");
  await page.route(`**${base}/drafts/${draftId}`, (route) =>
    route.fulfill({
      json: { ...savedDocument, updatedAt: "2026-01-02T00:00:00.000Z" },
    }),
  );
  await page.route(`**${base}/changes/submissions/*`, (route) =>
    route.fulfill({ json: { number: 17, artifact: savedDocument.artifact } }),
  );
  await page
    .getByRole("link", { name: /Restore unsaved edits: Refund limit/ })
    .click();
  await page.getByRole("button", { name: "View submission" }).click();
  await expect(page).toHaveURL(/\/drafts\/17\?documents=/);
});

async function leaveUnsavedDocument(
  page: Page,
  latest: () => typeof savedDocument,
) {
  await page.route(`**${base}/changes/submissions/*`, (route) =>
    route.fulfill({
      status: 404,
      json: {
        error: {
          code: "submission_not_found",
          message: "No submission was found.",
        },
      },
    }),
  );
  for (const id of [draftId, draftNumber])
    await page.route(`**${base}/drafts/${id}`, (route) =>
      route.fulfill({ json: latest() }),
    );
  await page.goto(`/product-workspace/drafts/${draftNumber}`);
  const markdown = page.locator('textarea[name="markdown"]');
  await markdown.fill("My unsaved refund rule.");
  await page.goto("/product-workspace/artifacts");
  return markdown;
}

test("a failed submission marker write prevents publication but failed cleanup preserves success", async ({
  page,
}) => {
  await startRefundDocument(page);
  await page.route(`**${base}/changes/preview`, (route) =>
    route.fulfill({
      json: {
        errors: [],
        contentHash: "a".repeat(64),
        diff: "+ rule",
        markdown: "Rule",
      },
    }),
  );
  let submissions = 0;
  await page.route(`**${base}/changes/submit`, (route) => {
    submissions++;
    return route.fulfill({
      status: 202,
      json: { ...savedDocument, number: 17 },
    });
  });
  await page.evaluate(() => {
    const write = Storage.prototype.setItem;
    const remove = Storage.prototype.removeItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith("werkli:submitting:")) {
        Storage.prototype.setItem = write;
        throw new DOMException("Full", "QuotaExceededError");
      }
      write.call(this, key, value);
    };
    Storage.prototype.removeItem = function (key) {
      if (key.startsWith("werkli:submitting:"))
        throw new DOMException("Blocked");
      remove.call(this, key);
    };
  });
  await page.getByRole("button", { name: "Publish document" }).click();
  const publish = page
    .getByRole("dialog")
    .getByRole("button", { name: "Publish document" });
  await publish.click();
  await expect(
    page.getByText(/Your changes have not been submitted/),
  ).toBeVisible();
  expect(submissions).toBe(0);
  await publish.click();
  await expect(page).toHaveURL(/\/drafts\/17(?:\?|$)/);
  expect(submissions).toBe(1);
});

for (const scenario of [
  "reloading",
  "saving later edits",
  "checking in another tab",
  "checking without Web Locks",
  "closing the status dialog",
  "checking after the submitting tab closes",
])
  test(`a saved document waits for submission status before ${scenario}`, async ({
    page,
  }) => {
    await page.route(`**${base}/drafts/${draftNumber}`, (route) =>
      route.fulfill({ json: savedDocument }),
    );
    await page.route(`**${base}/changes/preview`, (route) =>
      route.fulfill({
        json: {
          errors: [],
          contentHash: "a".repeat(64),
          diff: "+ rule",
          markdown: "Rule",
        },
      }),
    );
    const release = Promise.withResolvers<void>();
    await page.route(`**${base}/changes/submit`, async (route) => {
      if (scenario.startsWith("checking")) await release.promise;
      await route.abort();
    });
    await page.context().route(`**${base}/changes/submissions/*`, (route) =>
      route.fulfill({
        status: 404,
        json: { error: { code: "submission_not_found", message: "Not found" } },
      }),
    );
    await page.goto(`/product-workspace/drafts/${draftNumber}`);
    const body = page.getByLabel("Markdown body", { exact: true });
    if (scenario === "saving later edits") await body.fill("First rule.");
    await page.getByRole("button", { name: "Publish document" }).click();
    const dialog = page.getByRole("dialog", { name: "Check changes" });
    await dialog.getByRole("button", { name: "Publish document" }).click();
    if (scenario.startsWith("checking")) {
      const other = await page.context().newPage();
      if (
        scenario === "checking without Web Locks" ||
        scenario === "checking after the submitting tab closes"
      )
        await other.addInitScript(() =>
          Object.defineProperty(navigator, "locks", { value: undefined }),
        );
      await other.goto("/product-workspace/artifacts");
      await other.getByRole("button", { name: "Discard local copy" }).click();
      await expect(other.getByText(/Submission in progress/)).toBeVisible();
      for (const id of [draftNumber, draftId])
        await other.route(`**${base}/drafts/${id}`, (route) =>
          route.fulfill({ json: savedDocument }),
        );
      await other.goto(page.url());
      if (scenario === "checking after the submitting tab closes") {
        await page.close();
        await other
          .getByRole("link", { name: "Check submission status" })
          .click();
        await expect(other.getByText(/Submission in progress/)).toBeVisible();
        await other.route(`**${base}/changes/submissions/*`, (route) =>
          route.fulfill({ json: { number: 17 } }),
        );
        release.resolve();
        await other
          .getByRole("button", { name: "Check submission status" })
          .click();
        await other.getByRole("button", { name: "View submission" }).click();
        await expect(other).toHaveURL(/\/drafts\/17(?:\?|$)/);
        return;
      }
      await other
        .getByRole("link", { name: "Check submission status" })
        .click();
      if (scenario === "checking without Web Locks") {
        await expect(other.getByText(/Submission in progress/)).toBeVisible();
        release.resolve();
        await expect(
          dialog.getByRole("button", { name: "Check submission status" }),
        ).toBeVisible();
        await other
          .getByRole("button", { name: "Check submission status" })
          .click();
      } else
        await expect
          .poll(() =>
            other.evaluate(async () =>
              (await navigator.locks.query()).pending?.some((lock) =>
                lock.name?.startsWith("werkli:submission:"),
              ),
            ),
          )
          .toBe(true);
      release.resolve();
      await expect(
        other.getByRole("link", { name: "Open saved draft" }),
      ).toBeVisible();
      return;
    }
    await expect(
      dialog.getByRole("button", { name: "Check submission status" }),
    ).toBeVisible();
    if (scenario === "closing the status dialog") {
      await page.route(`**${base}/changes/submissions/*`, async (route) => {
        await release.promise;
        await route.fulfill({
          json: { number: 17, artifact: savedDocument.artifact },
        });
      });
      await dialog
        .getByRole("button", { name: "Check submission status" })
        .click();
      await dialog.getByRole("button", { name: "Continue editing" }).click();
      await expect(dialog).toHaveCount(0);
      release.resolve();
      await expect(page).toHaveURL(/\/drafts\/17(?:\?|$)/);
      return;
    }
    await dialog.getByRole("button", { name: "Continue editing" }).click();
    if (scenario === "reloading") {
      await page.route(`**${base}/drafts/${draftId}`, (route) =>
        route.fulfill({ json: savedDocument }),
      );
      await page.reload();
      await page.getByRole("link", { name: "Check submission status" }).click();
      await page.getByRole("link", { name: "Open saved draft" }).click();
      await expect(body).toHaveValue(savedDocument.artifact.markdown);
      await expect(page.getByRole("button", { name: "Abandon" })).toBeEnabled();
      return;
    }
    await body.fill("Later rule.");
    const save = page.getByRole("button", { name: "Save draft" });
    await expect(save).toBeDisabled();
    await expect(dialog).toBeHidden();
    const reopened = await page.context().newPage();
    await reopened.route(`**${base}/drafts/${draftNumber}`, (route) =>
      route.fulfill({ json: savedDocument }),
    );
    await reopened.goto(page.url());
    await expect(
      reopened.getByRole("button", { name: "Save draft" }),
    ).toBeDisabled();
    await expect(
      reopened.getByRole("button", { name: "Abandon" }),
    ).toBeDisabled();
    await expect(
      reopened.getByRole("link", { name: "Check submission status" }),
    ).toBeVisible();
    await reopened.close();
    await page.getByRole("button", { name: "Check submission status" }).click();
    await dialog
      .getByRole("button", { name: "Check submission status" })
      .click();
    await expect(dialog.getByText(/No submission was found/)).toBeVisible();
    await dialog.getByRole("button", { name: "Continue editing" }).click();
    await expect(save).toBeEnabled();
    await expect(body).toHaveValue("Later rule.");
  });

test("a saved document warns before leaving edits that another tab prevented storing", async ({
  page,
  context,
}) => {
  let latest = savedDocument;
  for (const id of [draftId, draftNumber])
    await context.route(`**${base}/drafts/${id}`, (route) =>
      route.fulfill({ json: latest }),
    );
  await page.goto(`/product-workspace/drafts/${draftNumber}`);
  const body = page.getByLabel("Markdown body", { exact: true });
  await body.fill("First rule.");
  const second = await context.newPage();
  await second.goto("/product-workspace/artifacts");
  await second
    .getByRole("link", { name: /Restore unsaved edits: Refund limit/ })
    .click();
  await second.locator('textarea[name="markdown"]').fill("Another rule.");
  await body.fill("Only in this tab.");
  await page.locator("#draft-type").selectOption("story");
  const warning = page.waitForEvent("dialog");
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.getByRole("link", { name: "All documents" }).click();
  expect((await warning).message()).toContain("Leave without saving");
  await expect(body).toHaveValue("Only in this tab.");
  await page.locator("#draft-type").selectOption("feature");
  await page.getByLabel("Title", { exact: true }).fill("My local rule");
  latest = {
    ...savedDocument,
    updatedAt: "2026-01-02T00:00:00.000Z",
    artifact: { ...savedDocument.artifact, markdown: "Updated shared rule." },
  };
  const discard = page.getByRole("button", {
    name: "Discard unsaved edits and view saved draft",
  });
  await expect(discard).toBeVisible({ timeout: 10000 });
  await discard.click();
  await expect(body).toHaveValue(latest.artifact.markdown);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await page.getByRole("link", { name: "All documents" }).click();
  await expect(page).toHaveURL(/\/artifacts/);
  await expect(
    page.getByRole("link", { name: /Restore unsaved edits: My local rule/ }),
  ).toBeVisible();
  await page
    .getByRole("link", { name: /Restore unsaved edits: Refund limit/ })
    .click();
  await expect(page.locator('textarea[name="markdown"]')).toHaveValue(
    "Another rule.",
  );
});

test("restoring an edit already saved by the server offers the shared draft", async ({
  page,
}) => {
  let latest = savedDocument;
  await leaveUnsavedDocument(page, () => latest);
  latest = {
    ...latest,
    updatedAt: "2026-01-02T00:00:00.000Z",
    artifact: { ...latest.artifact, markdown: "My unsaved refund rule." },
  };
  await page
    .getByRole("link", { name: /Restore unsaved edits: Refund limit/ })
    .click();
  await expect(page.getByText("Matches the saved draft.")).toBeVisible();
  await page.getByRole("link", { name: "Open saved draft" }).click();
  await expect(page.getByLabel("Markdown body", { exact: true })).toHaveValue(
    latest.artifact.markdown,
  );
  await page.goto("/product-workspace/artifacts");
  await expectNoDocumentRecovery(page);
});

test("a later shared save does not recreate reverted document edits", async ({
  page,
}) => {
  let latest = savedDocument;
  const body = await leaveUnsavedDocument(page, () => latest);
  await page
    .getByRole("link", { name: /Restore unsaved edits: Refund limit/ })
    .click();
  await expect(page.getByText(/restored your unsaved edits/)).toBeVisible();
  await body.fill(savedDocument.artifact.markdown);
  await expect(page.getByText("Matches the saved draft.")).toBeVisible();
  latest = {
    ...savedDocument,
    updatedAt: "2026-01-02T00:00:00.000Z",
    artifact: { ...savedDocument.artifact, markdown: "Another author's rule." },
  };
  await expect(body).toHaveValue(latest.artifact.markdown, { timeout: 10000 });
  await expect(page.getByText("Unsaved edits", { exact: true })).toBeHidden();
  await expect(
    page.getByRole("button", { name: "Continue as a separate proposal" }),
  ).toBeHidden();
  await page.getByRole("link", { name: "All documents" }).click();
  await expectNoDocumentRecovery(page);
});

test("compares restored edits with a competing save and saves a separate proposal", async ({
  page,
}, testInfo) => {
  let latest = savedDocument;
  const writes: string[] = [];
  page.on("request", (request) => {
    if (["PATCH", "POST"].includes(request.method()))
      writes.push(new URL(request.url()).pathname);
  });
  const markdown = await leaveUnsavedDocument(page, () => latest);
  latest = {
    ...savedDocument,
    updatedAt: "2026-01-02T00:00:00.000Z",
    artifact: { ...savedDocument.artifact, markdown: "Another author's rule." },
  };
  await page
    .getByRole("link", { name: /Restore unsaved edits: Refund limit/ })
    .click();
  const comparison = page.getByRole("region", { name: "Compare shared draft" });
  await expect(comparison).toContainText(latest.artifact.markdown);
  await expect(comparison).toContainText("My unsaved refund rule.");
  await expect(page.getByRole("button", { name: "Save draft" })).toBeDisabled();
  await page.emulateMedia({
    colorScheme: testInfo.project.name === "desktop" ? "dark" : "light",
  });
  await comparison.screenshot({
    path: testInfo.outputPath("competing-save.png"),
  });
  if (testInfo.project.name === "narrow") {
    const other = await page.context().newPage();
    await other.goto("/product-workspace/artifacts");
    await other.evaluate(() => {
      for (const key of Object.keys(localStorage))
        if (key.startsWith("werkli:context-edit:"))
          localStorage.removeItem(key);
    });
    await other.close();
  }
  await comparison
    .getByRole("button", { name: "Continue as a separate proposal" })
    .click();
  await expect(comparison).toBeHidden();
  await page.reload();
  await expect(markdown).toHaveValue("My unsaved refund rule.");
  const [request] = await Promise.all([
    page.waitForRequest(
      (req) => req.method() === "POST" && req.url().endsWith(`${base}/drafts`),
    ),
    page.getByRole("button", { name: "Save draft" }).click(),
  ]);
  expect(request.postDataJSON()).toMatchObject({
    existing: true,
    baseRevision: savedDocument.baseRevision,
    path: savedDocument.path,
    artifact: { markdown: "My unsaved refund rule." },
  });
  expect(request.postDataJSON().requestId).not.toBe(draftId);
  expect(writes).toEqual([`${base}/drafts`]);
});

for (const entry of [
  "new document",
  "blocked recovery",
  "published document",
  "publish resolved document",
  "shared review draft",
  "shared story",
  "local story",
] as const)
  test(`conflict resolution keeps the resolved edit: ${entry}`, async ({
    page,
  }) => {
    let newBase = "b".repeat(40);
    const oldTarget = { draftId: workspaceId, head: "c".repeat(40) };
    const newTarget = { ...oldTarget, head: "d".repeat(40) };
    await page.route(`**${base}/drafts/${oldTarget.draftId}`, (route) =>
      route.fulfill({
        json: {
          ...savedDocument,
          id: oldTarget.draftId,
          status: "reviewing",
          review: {
            ...review,
            state: "open",
            head: { ...review.head, revision: newTarget.head },
          },
        },
      }),
    );
    for (const id of [draftId, draftNumber])
      await page.route(`**${base}/drafts/${id}`, (route) =>
        route.fulfill({ json: { ...savedDocument, reviewUpdate: oldTarget } }),
      );
    await page.route(`**${base}/changes/preview`, (route) => {
      const input = route.request().postDataJSON();
      if (input.baseRevision !== newBase)
        return route.fulfill({
          status: 409,
          json: {
            error: {
              code:
                entry === "shared review draft"
                  ? "review_changed"
                  : "stale_base",
              message: "Compare the latest version.",
            },
          },
        });
      return route.fulfill({
        json: {
          errors: [],
          contentHash: "a".repeat(64),
          diff: "+ resolved change",
          markdown: input.artifact.markdown,
        },
      });
    });
    await page.route(`**${base}/changes/rebase`, (route) => {
      const { artifact, existing } = route.request().postDataJSON();
      return route.fulfill({
        json: {
          existing,
          artifact,
          baseRevision: newBase,
          ...(entry === "shared review draft" && { reviewUpdate: newTarget }),
          conflicts: [
            {
              field: "title",
              base: "Old title",
              draft: artifact.title,
              current: "Resolved title",
            },
          ],
        },
      });
    });
    if (entry === "shared story") {
      const story = await mockReceiptStory(page);
      await page.route(`**${base}/drafts/${draftId}`, (route) => {
        if (route.request().method() === "PATCH") {
          const { rebase, expectedUpdatedAt, ...artifact } = route
            .request()
            .postDataJSON();
          expect(expectedUpdatedAt).toBe(story.updatedAt);
          if (rebase) {
            expect(rebase).toEqual({ existing: true, baseRevision: newBase });
            story.baseRevision = rebase.baseRevision;
          }
          story.artifact = artifact;
          story.updatedAt = new Date(
            Date.parse(story.updatedAt) + 1,
          ).toISOString();
        }
        return route.fulfill({ json: story });
      });
      await page.goto(`/product-workspace/drafts/${draftNumber}`);
    } else if (entry === "published document") {
      const { path, baseRevision, artifact } = savedDocument;
      await page.route(`**${base}/artifact?*`, (route) => {
        const revision = new URL(route.request().url()).searchParams.get(
          "revision",
        );
        return route.fulfill({
          json: {
            artifact: {
              ...artifact,
              path,
              properties: {},
              title: revision === newBase ? "Resolved title" : artifact.title,
            },
            indexedRevision: revision,
          },
        });
      });
      await page.goto(
        `/product-workspace/changes/${draftId}?path=${path}&revision=${baseRevision}`,
      );
    } else if (entry === "local story") {
      await page.goto("/product-workspace/product");
      await page.locator("#start-story").click();
    } else
      await page.goto(
        `/product-workspace/drafts/${entry === "shared review draft" ? draftNumber : "new"}`,
      );
    const title = page.getByLabel("Title", { exact: true });
    await title.fill("My proposed title");
    const label =
      entry === "shared review draft"
        ? "Update review"
        : entry === "local story" || entry === "shared story"
          ? "Publish story"
          : "Publish document";
    const dialog = page.getByRole("dialog", { name: "Check changes" });
    async function compareLatest() {
      await page.getByRole("button", { name: label, exact: true }).click();
      await dialog
        .getByRole("button", { name: "Compare latest version" })
        .click();
      await dialog.getByRole("radio", { name: /Current source/ }).check();
      await dialog
        .getByRole("button", { name: "Check updated change" })
        .click();
      await expect(
        dialog.getByText("Resolved title", { exact: true }),
      ).toBeVisible();
    }
    await compareLatest();
    if (entry === "blocked recovery") {
      await blockLocalStorage(page);
      await dialog.getByRole("button", { name: "Continue editing" }).click();
      const discard = dialog.getByRole("button", {
        name: "Discard resolution",
      });
      await expect(discard).toBeVisible();
      await page.screenshot({ path: test.info().outputPath("resolution.png") });
      await discard.click();
      await expect(dialog).toBeHidden();
      await expect(title).toHaveValue("My proposed title");
      return;
    }
    if (entry === "publish resolved document") {
      await page.route(`**${base}/changes/submit`, (route) =>
        route.fulfill({ status: 202, json: { number: 17 } }),
      );
      await dialog.getByRole("button", { name: label }).click();
      await expect(page).toHaveURL(/\/drafts\/17$/);
      await page.goto("/product-workspace/artifacts");
      await expectNoDocumentRecovery(page);
      return;
    }
    await dialog.getByRole("button", { name: "Continue editing" }).click();
    await expect(title).toHaveValue("Resolved title");
    await expect(page.getByText(/restored .*edits/i)).toHaveCount(0);
    if (entry === "published document") {
      await expect(page.getByText(/Save a draft to share/)).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`revision=${newBase}`));
      await page.reload();
      await expect(title).toHaveValue("Resolved title");
      await page.getByRole("link", { name: "All documents" }).click();
      await expectNoDocumentRecovery(page);
      return;
    }
    if (entry === "shared story") {
      await expect(page.getByText("Saved", { exact: true })).toBeVisible();
      await title.fill("Edit after first rebase");
      await expect(page.getByText("Saved", { exact: true })).toBeVisible();
      newBase = "e".repeat(40);
      await compareLatest();
      await dialog.getByRole("button", { name: "Continue editing" }).click();
      await expect(title).toHaveValue("Resolved title");
      await expect(page.getByText("Saved", { exact: true })).toBeVisible();
      await page.reload();
      await expect(title).toHaveValue("Resolved title");
      return;
    }
    if (entry === "shared review draft") {
      await title.fill(savedDocument.artifact.title);
      await page.reload();
      await expect(title).toHaveValue(savedDocument.artifact.title);
      await expect(page.getByText(/restored your unsaved edits/)).toBeVisible();
    }
    await title.fill("Edited after resolution");
    await page.reload();
    await expect(title).toHaveValue("Edited after resolution");
    const [preview] = await Promise.all([
      page.waitForRequest(`**${base}/changes/preview`),
      page.getByRole("button", { name: label, exact: true }).click(),
    ]);
    expect(preview.postDataJSON()).toMatchObject({
      baseRevision: newBase,
      artifact: { title: "Edited after resolution" },
      ...(entry === "shared review draft" && {
        reviewUpdate: newTarget,
        savedDraft: { id: draftId, updatedAt: savedDocument.updatedAt },
      }),
    });
  });

for (const [failure, message] of [
  [
    "stale_base",
    "Git rejected the update. The context branch still matches your draft.",
  ],
  [
    "publication_conflict",
    "Git could not create or verify the draft branch. The context branch still matches your draft.",
  ],
  [
    "repository_unavailable",
    "The repository was unavailable during publication. The context branch still matches your draft. Try publishing again.",
  ],
  ["moved", "Copy your unsaved edits before rebasing the saved draft."],
  ["edited", "Copy your unsaved edits before loading the latest saved draft."],
] as const)
  test(`branch check preserves unsaved edits: ${failure}`, async ({
    page,
  }, testInfo) => {
    let status = "publishing";
    let issue = "branch_unavailable";
    let updatedAt = "2026-01-01T00:00:00.000Z";
    let savedMarkdown = "Limit refunds to the amount paid.";
    const draft = () => ({
      id: draftId,
      workspaceId,
      number: draftNumber,
      status,
      updatedAt,
      publicationError: status === "draft" ? issue : undefined,
      baseRevision: "a".repeat(40),
      path: "context/product/requirements/refund-limit.md",
      artifact: {
        id: "refund-limit",
        title: "Refund limit",
        type: "requirement",
        status: "proposed",
        markdown: savedMarkdown,
        owners: [],
        capabilities: ["product"],
        relationships: [],
      },
    });
    await page.route(`**${base}/drafts/${draftNumber}`, (route) =>
      route.fulfill({ json: draft() }),
    );
    await page.route(`**${base}/drafts/${draftId}/check-source`, (route) => {
      issue = "checking_branch";
      return route.fulfill({ status: 202, json: draft() });
    });
    await page.emulateMedia({
      colorScheme: testInfo.project.name === "desktop" ? "dark" : "light",
    });
    await page.goto(`/product-workspace/drafts/${draftNumber}`);
    await expect(page.getByText("Publication queued")).toBeVisible();
    status = "draft";
    const markdown = page.locator('textarea[name="markdown"]');
    if (failure === "edited") {
      await markdown.fill("Temporary edit");
      await markdown.fill(savedMarkdown);
      savedMarkdown = "First remote update";
      updatedAt = "2026-01-01T01:00:00.000Z";
      await expect(markdown).toHaveValue(savedMarkdown);
      await page.getByLabel("Capabilities").fill("core, delivery");
    }
    await markdown.fill("Unsaved edit.");
    if (failure === "stale_base")
      await page.getByRole("button", { name: "Retry branch check" }).click();
    else issue = "checking_branch";
    await expect(
      page
        .getByRole("status")
        .filter({ hasText: "Checking the context branch" }),
    ).toBeVisible();
    if (failure === "edited") {
      updatedAt = "2026-01-02T00:00:00.000Z";
      savedMarkdown = "Another contributor's saved edit.";
    } else issue = failure;
    if (failure === "moved") status = "stale";
    await expect(page.getByText(message)).toBeVisible();
    await expect(markdown).toHaveValue("Unsaved edit.");
    await expect(
      page.getByRole("button", { name: "Rebase draft" }),
    ).toHaveCount(0);
    if (failure === "moved" || failure === "edited") {
      const recovery = page.getByLabel("Unsaved draft fields");
      await expect(recovery).toHaveValue(/Unsaved edit\./);
      if (failure === "edited") {
        await expect(recovery).toHaveValue(/capabilities:\ncore, delivery/);
        await page
          .getByRole("alert")
          .filter({ has: recovery })
          .screenshot({
            path: testInfo.outputPath("unsaved-draft-fields.png"),
          });
        await recovery.press("ControlOrMeta+a");
        await recovery.press("ControlOrMeta+c");
      }
      await page
        .getByRole("button", {
          name: "Discard unsaved edits and view saved draft",
        })
        .click();
      if (failure === "edited") {
        await expect(markdown).toHaveValue(savedMarkdown);
        await markdown.press("ControlOrMeta+a");
        await markdown.press("ControlOrMeta+v");
        await expect(markdown).toHaveValue(/capabilities:\ncore, delivery/);
      } else
        await expect(
          page.getByRole("button", { name: "Rebase draft" }),
        ).toBeVisible();
    }
    if (failure === "stale_base")
      await page.screenshot({
        path: testInfo.outputPath("publication-failure.png"),
      });
  });

for (const [status, notice] of [
  ["published", "Changes published"],
  ["abandoned", "Changes discarded"],
] as const)
  test(`story editor refreshes clean fields and preserves dirty fields when remotely ${status}`, async ({
    page,
  }) => {
    const story = {
      id: draftId,
      workspaceId,
      number: draftNumber,
      status: "draft",
      publicationError: "checking_branch",
      updatedAt: "2026-01-01T00:00:00Z",
      baseRevision: "a".repeat(40),
      publishedRevision: "b".repeat(40),
      path: "context/product/stories/refund-receipt.md",
      artifact: {
        id: "refund-receipt",
        type: "story",
        title: "Refund receipt",
        status: "proposed",
        markdown:
          "## Description\nSend the receipt.\n\n## Acceptance criteria\nShow the amount.",
        owners: [],
        capabilities: ["product"],
        relationships: [],
      },
    };
    await page.route(`**${base}/drafts/${draftNumber}`, (route) =>
      route.fulfill({ json: story }),
    );
    await page.goto(`/product-workspace/drafts/${draftNumber}`);
    const title = page.getByLabel("Title", { exact: true });
    await expect(title).toHaveValue("Refund receipt");
    const description = page.getByLabel("Description", { exact: true });
    await description.fill("Temporary edit");
    await page.getByRole("button", { name: "Edit full Markdown" }).click();
    await page.getByRole("button", { name: "Return to story fields" }).click();
    await description.fill("Send the receipt.");
    story.artifact.title = "Updated by another contributor";
    story.updatedAt = "2026-01-02T00:00:00Z";
    await expect(title).toHaveValue(story.artifact.title);
    await title.fill("My unsaved title");
    await description.fill("## Keep this invalid section");
    story.status = status;
    const discard = page.getByRole("button", {
      name: "Discard unsaved edits and view saved draft",
    });
    await expect(discard).toBeVisible();
    await expect(title).toHaveValue("My unsaved title");
    const recovery = page.getByLabel("Unsaved draft fields");
    await expect(recovery).toHaveValue(/title:\nMy unsaved title/);
    await expect(recovery).toHaveValue(
      /description:\n## Keep this invalid section/,
    );
    await discard.click();
    await expect(page.getByText(notice, { exact: true })).toBeVisible();
    await expect(title).toHaveCount(0);
  });

test("saves a requirement impact draft when the browser lacks crypto.randomUUID", async ({
  page,
}) => {
  const path = "context/product/requirements/refunds.md";
  const before = { path, revision: "a".repeat(40), text: "Limit each refund." };
  const after = {
    path,
    revision: "b".repeat(40),
    text: "Limit cumulative refunds.",
  };
  const latest = {
    path,
    revision: "c".repeat(40),
    text: "Limit refunds per invoice.",
  };
  await page.route(`**${base}/artifact?*`, (route) =>
    route.fulfill({
      json: {
        artifact: {
          id: "refunds",
          type: "requirement",
          path,
          title: "Refund limit",
          status: "active",
          authoritative: true,
          owners: ["author@example.com"],
          properties: {},
          markdown: after.text,
          links: [],
        },
        indexedRevision: after.revision,
        indexStatus: "current",
        sourceStatus: "current",
        backlinks: [],
        incomingRelationships: [],
        outgoingRelationships: [],
      },
    }),
  );
  await page.route(`**${base}/requirements/refunds/revisions`, (route) =>
    route.fulfill({ json: [before.revision, after.revision, latest.revision] }),
  );
  await page.route(`**${base}/requirements/refunds/impact`, (route) => {
    const selected =
      route.request().postDataJSON().after === latest.revision ? latest : after;
    return route.fulfill({
      json: {
        contextConnectionId: workspaceId,
        before,
        after: selected,
        change: {
          explanation: "The limit now applies cumulatively.",
          beforeExcerpt: before.text,
          afterExcerpt: selected.text,
        },
        features: [],
        relatedArtifacts: [],
        deletedArtifacts: [],
        notes: [],
      },
    });
  });

  const save = page.getByRole("button", {
    name: "Save impact report as draft",
  });
  for (const selected of [after, latest]) {
    await page.goto(`/product-workspace/artifacts/${path}`);
    await page.getByLabel("Before revision").selectOption(before.revision);
    await page.getByLabel("After revision").selectOption(selected.revision);
    await page
      .getByRole("button", { name: "Compare requirement revisions" })
      .click();
    const [response] = await Promise.all([
      page.waitForResponse(`**${base}/impact-reports/drafts`),
      save.click(),
    ]);
    const body = response.request().postDataJSON();
    expect(body.target).toBe("refunds");
    for (const version of [before, selected]) {
      expect(body.markdown).toContain(version.text);
      expect(body.markdown).toContain(version.revision);
    }
    await expect(page).toHaveURL(new RegExp(`/drafts/${draftNumber}$`));
  }
});
