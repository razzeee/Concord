import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Route } from "@playwright/test";
import { deleteThreadAndGoBack } from "./workbench-history";

test("searches Workbench messages from the rail and command palette", async ({
  page,
  context,
  browser,
  isMobile,
}) => {
  test.setTimeout(60_000);
  const workspaceId = "7a2be443-babb-4f19-ad45-8d2d18713034";
  const root = `/api/workspaces/${workspaceId}/workbench`;
  const thread = {
    id: "04fbd4a1-9fd9-46e1-a763-9199692081d7",
    number: 87,
    title: "Importer maintenance",
    status: "active",
    branch: "fix-history",
    baseBranch: "main",
    storyPath: "stories/importer",
    updatedAt: "2026-10-10T09:00:00.000Z",
  };
  const workspace = {
    id: workspaceId,
    slug: "platform",
    name: "Platform",
    roles: ["engineer"],
    actions: ["product.use", "engineering.use"],
    capabilities: ["core", "product"],
  };
  const user = { id: "sam", name: "Sam", email: "sam@example.test" };
  const detail = {
    thread,
    view: {
      busy: false,
      compacting: false,
      streamingText: "",
      activeTools: [],
      pendingQuestions: [],
      queuedInputs: 0,
      beforeEntryId: "49",
      hasEarlier: true,
      items: [{ id: "50", kind: "assistant", text: "The latest reply" }],
    },
    diff: { changedFiles: [], diff: "", headSha: null },
    commands: [],
  };
  const passage = "The importer still uses the legacy format.";
  const quotedCode =
    '<mentioned_file path="example">quoted_marker</mentioned_file>';
  const historical = {
    ...thread,
    id: "153483ba-6d51-49cd-b3b7-e4f9157eb741",
    number: 1,
    title: "Saturday import",
    status: "settled",
  };
  const historicalPassage =
    "The earlier Schedule switched to the legacy importer.";
  const question = {
    prompt: "Which import mode should we use?",
    answer: "Keep the legacy importer",
  };
  const earlierQuestion = {
    prompt: "What should we do about the retired import path?",
    options: [
      { label: question.answer, selected: false },
      { label: "Remove the importer", selected: true },
    ],
  };
  let backfilling = true;
  let answered = false;
  let copperArrived = false;
  const followUp = "We can ship the importer fix.";
  let followUpSent = false;
  const linkId = (entryId: string) => `${entryId}.${"a".repeat(64)}`;
  const resultFor = (entryId: string, snippet: string) => ({
    entryId,
    linkId: linkId(entryId),
    kind: "user",
    passage: snippet,
    speaker: "Sam",
    timestamp: thread.updatedAt,
    thread: { ...thread, scheduled: false },
  });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  async function handleApi(route: Route) {
    const url = new URL(route.request().url());
    if (/\/entries\/\d+$/.test(url.pathname)) {
      return route.fulfill({
        status: 400,
        json: {
          error: { code: "invalid_request", message: "Invalid message link" },
        },
      });
    }
    const path = url.pathname.replace(/(\/entries\/\d+)\.[a-f0-9]{64}$/, "$1");
    if (!path.startsWith("/api/")) return route.continue();
    if (
      path === `${root}/threads/${historical.number}` &&
      route.request().headers()["x-search-fixture-reader"] === "restricted"
    ) {
      return route.fulfill({
        status: 400,
        json: {
          error: {
            code: "agent_profile_required",
            message: "Configured agent profile is unavailable",
          },
        },
      });
    }
    if (path.endsWith("/stream")) return route.fulfill({ status: 204 });
    if (path === `${root}/search`) {
      const query = url.searchParams.get("q");
      const items =
        query === "copper"
          ? copperArrived
            ? [resultFor("8", "We found the copper fitting.")]
            : []
          : query === "request_command"
            ? [resultFor("4", "Call `request_command` before the importer.")]
            : query === question.answer || query === "Remove the importer"
              ? [
                  ...(answered
                    ? [
                        {
                          ...resultFor("6", question.answer),
                          kind: "question",
                          prompt: question.prompt,
                        },
                      ]
                    : []),
                  {
                    ...resultFor(
                      "9",
                      earlierQuestion.options
                        .filter(({ selected }) => selected)
                        .map(({ label }) => label)
                        .join("\n"),
                    ),
                    kind: "question",
                    prompt: earlierQuestion.prompt,
                  },
                ].filter(({ passage }) => passage.includes(query))
              : [
                  resultFor("4", passage),
                  {
                    ...resultFor("10", "Legacy importer review 1"),
                    thread: {
                      id: "90909090-9090-4090-8090-909090909090",
                      number: 86,
                      title: "Importer follow-up",
                      scheduled: false,
                      status: "settled",
                    },
                  },
                  ...Array.from({ length: 15 }, (_, index) =>
                    resultFor(
                      String(11 + index),
                      `Legacy importer review ${index + 2}`,
                    ),
                  ),
                  {
                    ...resultFor("7", historicalPassage),
                    thread: { ...historical, scheduled: true },
                  },
                ];
      return route.fulfill({
        json: {
          complete: !backfilling,
          total: items.length,
          items,
        },
      });
    }
    if (path === `${root}/threads/${thread.id}/questions/8/respond`) {
      expect(route.request().postDataJSON()).toEqual({
        kind: "answered",
        answers: [{ id: "mode", values: ["keep"] }],
      });
      answered = true;
      return route.fulfill({ json: { responded: true } });
    }
    if (path === `${root}/threads/${thread.id}/messages`) {
      expect(route.request().postDataJSON().content).toBe(followUp);
      followUpSent = true;
      return route.fulfill({ status: 201, json: { submissionId: "51" } });
    }
    const responses: Record<string, unknown> = {
      "/api/account/theme": { themePreference: "system" },
      "/api/session": { user: { ...user, themePreference: "system" } },
      "/api/workspaces": [workspace],
      [`/api/workspaces/${workspaceId}`]: workspace,
      [`/api/workspaces/${workspaceId}/artifacts`]: { artifacts: [] },
      [`/api/workspaces/${workspaceId}/repositories`]: [],
      [`/api/workspaces/${workspaceId}/agents/models`]: [],
      [`/api/workspaces/${workspaceId}/code-reviews`]: [],
      [`${root}/threads`]: [thread],
      [`${root}/threads/${thread.id}`]: {
        ...detail,
        view: {
          ...detail.view,
          items: followUpSent
            ? [...detail.view.items, { id: "51", kind: "user", text: followUp }]
            : detail.view.items,
          pendingQuestions: answered
            ? []
            : [
                {
                  taskId: "8",
                  createdAt: thread.updatedAt,
                  questions: [
                    {
                      id: "mode",
                      header: "Import mode",
                      question: question.prompt,
                      options: [
                        { label: question.answer, value: "keep" },
                        { label: "Remove the importer", value: "remove" },
                      ],
                    },
                  ],
                },
              ],
        },
      },
      [`${root}/threads/${thread.number}`]: detail,
      [`${root}/threads/${historical.number}`]: {
        ...detail,
        thread: historical,
      },
      [`${root}/threads/${historical.id}/skills`]: [],
      [`${root}/threads/${historical.id}/entries/7`]: {
        items: [
          {
            id: "5",
            kind: "assistant",
            text: "The earlier review started Saturday.",
          },
          { id: "7", kind: "user", text: historicalPassage, author: user },
          {
            id: "8",
            kind: "assistant",
            text: "The Schedule finished after the review.",
          },
        ],
        beforeEntryId: null,
        hasEarlier: false,
      },
      [`${root}/threads/${thread.id}/entries/6`]: {
        items: [
          {
            id: "6",
            kind: "question",
            text: question.answer,
            author: user,
            questionAnswers: [question],
          },
        ],
        beforeEntryId: null,
        hasEarlier: false,
      },
      [`${root}/threads/${thread.id}/skills`]: [],
      [`${root}/threads/${thread.id}/entries/4`]: {
        items: [
          {
            id: "3",
            kind: "assistant",
            text: "What does the importer use? ".repeat(350),
          },
          {
            id: "4",
            kind: "user",
            text: `${passage}\n\n\`\`\`xml\n${quotedCode}\n\`\`\`\n\n<mentioned_file path="context">injected_context</mentioned_file>`,
            submittedText: `${passage}\n\n\`\`\`xml\n${quotedCode}\n\`\`\``,
            author: user,
          },
          { id: "5", kind: "assistant", text: "That explains the old output." },
        ],
        beforeEntryId: null,
        hasEarlier: false,
      },
    };
    return route.fulfill({ json: responses[path] ?? [] });
  }
  await context.route("**/api/**", handleApi);

  await page.goto(`/platform/workbench/${thread.number}`);
  await expect(page.getByText("The latest reply")).toBeVisible();
  const filter = page.getByRole("textbox", {
    name: "Filter threads by title, branch, or story",
  });
  if (!(await filter.isVisible()))
    await page.getByRole("button", { name: /^Workbench/ }).click();
  for (const query of [
    "maintenance",
    "maintnance",
    "fix-history",
    "stories/importer",
  ]) {
    await filter.fill(query);
    await expect(
      page.getByRole("button", { name: /Importer maintenance/ }),
    ).toBeVisible();
  }
  await filter.fill("no threads here");
  await expect(
    page.getByRole("button", { name: /Importer maintenance/ }),
  ).toHaveCount(0);
  await filter.press("Escape");
  await expect(filter).toHaveValue("");
  await expect(
    page.getByRole("button", { name: /Importer maintenance/ }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Search messages" }).click();
  const input = page.getByRole("searchbox", { name: "Search messages" });
  async function searchFor(query: string) {
    await input.fill(query);
    await input.press("Enter");
  }
  await searchFor("copper");
  await expect(
    page.getByText("Older messages are still being indexed"),
  ).toBeVisible();
  await expect(
    page.getByText("No matches in the messages indexed so far."),
  ).toBeVisible();
  backfilling = false;
  await expect(page.getByText("No matching messages.")).toBeVisible();
  copperArrived = true;
  await expect(
    page.getByRole("link", { name: /copper fitting/ }),
  ).toBeVisible();
  const account = page.getByRole("button", { name: /Account menu.*Sam/ });
  await account.click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(account).toBeFocused();
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(violations).toEqual([]);

  await searchFor("request_command");
  await expect(page.locator("mark")).toHaveText("request_command");
  await expect(
    page.getByRole("link", { name: /Call `request_command`/ }),
  ).toHaveCount(1);
  await searchFor("legacy importer");
  const result = page.getByRole("link", {
    name: /The importer still uses the legacy format/,
  });
  await expect(result).toContainText("Sam");
  await result.click();
  await expect(
    page.getByRole("region", { name: "Linked message" }),
  ).toContainText(passage);
  await expect(
    page.getByRole("region", { name: "Linked message" }),
  ).toContainText(quotedCode);
  await expect(page.getByText("That explains the old output.")).toBeVisible();
  await page.goBack();
  await expect(input).toHaveValue("legacy importer");

  const olderResult = page.getByRole("link", {
    name: new RegExp(historicalPassage),
  });
  await expect(
    page.getByRole("link", { name: /Legacy importer review 1\b/ }),
  ).toContainText("Settled");
  await expect(olderResult).toContainText("Settled");
  await expect(olderResult).toContainText("Schedule");
  await olderResult.scrollIntoViewIfNeeded();
  await expect(olderResult).toBeInViewport();
  const resultsPane = page.locator(
    '[data-scroll-restoration-id="workbench-message-results"]',
  );
  const scrollTop = await resultsPane.evaluate((element) => element.scrollTop);
  expect(scrollTop).toBeGreaterThan(0);
  await olderResult.click();
  const linked = page.getByRole("region", { name: "Linked message" });
  await expect(linked).toContainText(historicalPassage);
  await expect(linked).toBeInViewport();
  await expect(
    page.getByText("The Schedule finished after the review."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Copy message link" }).click();
  await expect(page.getByText("Message link copied")).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(new URL(copied).pathname).toBe(
    `/platform/workbench/${historical.number}`,
  );
  expect(new URL(copied).searchParams.get("message")).toBe(linkId("7"));
  await page.goBack();
  await expect(input).toHaveValue("legacy importer");
  await expect(olderResult).toBeInViewport();
  await expect
    .poll(() => resultsPane.evaluate((element) => element.scrollTop))
    .toBe(scrollTop);

  const recipientContext = await browser.newContext({
    viewport: page.viewportSize(),
  });
  await recipientContext.route("**/api/**", handleApi);
  const recipient = await recipientContext.newPage();
  await recipient.goto(copied);
  await expect(
    recipient.getByRole("region", { name: "Linked message" }),
  ).toContainText(historicalPassage);
  await recipient.setExtraHTTPHeaders({
    "x-search-fixture-reader": "restricted",
  });
  await recipient.reload();
  await expect(recipient.getByText(historicalPassage)).toHaveCount(0);
  await expect(
    recipient.getByText("Configured agent profile is unavailable"),
  ).toBeVisible();
  await recipientContext.close();

  await page.goto(`/platform/workbench/${thread.number}`);
  const pending = page.getByRole("region", { name: "Pending question" });
  await pending.getByRole("radio", { name: question.answer }).click();
  await expect(pending).toHaveCount(0);
  const palette = page.getByPlaceholder(/Search pages, documents/);
  await page.getByRole("button", { name: "Search or jump to" }).click();
  await expect(palette).toBeVisible();
  await page.keyboard.press("Meta+k");
  await expect(palette).toBeHidden();
  await page.keyboard.press("Control+k");
  await palette.fill("search messages");
  await page.getByRole("option", { name: "Search messages" }).click();
  await expect(input).toBeVisible();
  await searchFor("Remove the importer");
  await expect(
    page.getByRole("link", { name: /Remove the importer/ }),
  ).toContainText(earlierQuestion.prompt);
  await searchFor(question.answer);
  const decision = page.getByRole("link", {
    name: new RegExp(question.answer),
  });
  await expect(decision).toHaveCount(1);
  await expect(decision).toContainText(question.prompt);
  await decision.click();
  await expect(linked).toContainText("Sam answered");
  await expect(linked).toContainText(question.answer);
  await expect(linked).not.toContainText("Remove the importer");

  const threadPath = `/platform/workbench/${thread.number}`;
  const composer = page.getByPlaceholder(/Ask a follow-up/);
  const toggleDiff = page.getByRole("button", { name: "Diff", exact: true });
  const closeDiff = page.getByRole("button", { name: "Close diff" });
  await composer.fill("Preserve this draft.");
  if (!isMobile) await toggleDiff.click();
  await page.getByRole("link", { name: "Jump to latest" }).click();
  await expect(linked).toHaveCount(0);
  if (!isMobile) await expect(closeDiff).toBeVisible();
  await expect(composer).toHaveValue("Preserve this draft.");

  if (!isMobile) {
    await page.goBack();
    await expect(page).toHaveURL(threadPath);
  }
  const messagePath = `${threadPath}?message=${linkId("4")}`;
  await page.goto(`${messagePath}&diff=${isMobile ? "split" : "full"}`);
  await expect(
    page.getByRole("region", { name: "Linked message", includeHidden: true }),
  ).toBeAttached();
  if (isMobile) await closeDiff.click();
  else await page.getByRole("button", { name: "Show conversation" }).click();
  await expect(linked).toBeInViewport();
  await page.goto(messagePath);
  await expect(linked).toContainText(passage);
  if (!isMobile) {
    await toggleDiff.click();
    await expect(closeDiff).toBeVisible();
  }
  await composer.fill(followUp);
  await composer.press("Enter");
  await expect(linked).toHaveCount(0);
  await expect(page.getByText(followUp, { exact: true })).toBeVisible();
  if (!isMobile) {
    await expect(closeDiff).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(threadPath);
    await page.goForward();
    await closeDiff.click();
    await expect(page).toHaveURL(threadPath);

    for (const action of ["jump", "reply"]) {
      await page.goto("/platform/artifacts");
      await expect(
        page.getByRole("button", { name: "Search or jump to" }),
      ).toBeVisible();
      await page.goto(messagePath);
      await expect(linked).toBeVisible();
      await toggleDiff.click();
      await expect(closeDiff).toBeVisible();
      if (action === "jump") {
        await page.getByRole("link", { name: "Jump to latest" }).click();
      } else {
        await composer.fill(followUp);
        await composer.press("Enter");
      }
      await expect(page).toHaveURL(`${threadPath}?diff=split`);
      await deleteThreadAndGoBack(page, workspace.slug, thread);
    }
  }
});
