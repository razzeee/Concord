import { expect, test } from "@playwright/test";

function replyWithParagraphs(paragraphs: number) {
  return Array.from(
    { length: paragraphs },
    (_, index) => `Streaming paragraph ${index + 1}.`,
  ).join("\n\n");
}

test("pages and refreshes Workbench history without mixing live updates across threads", async ({
  page,
}) => {
  const workspaceId = "7a2be443-babb-4f19-ad45-8d2d18713034";
  const thread = {
    id: "04fbd4a1-9fd9-46e1-a763-9199692081d7",
    number: 1,
    title: "Long debugging thread",
    status: "active",
    branch: "fix-paging",
    baseBranch: "main",
    updatedAt: new Date().toISOString(),
  };
  const root = `/api/workspaces/${workspaceId}/workbench/threads`;
  const secondThread = {
    ...thread,
    id: "04fbd4a1-9fd9-46e1-a763-9199692081d8",
    number: 2,
    title: "Another debugging thread",
  };
  const requestedCursors: string[] = [];
  const firstDetail = Promise.withResolvers<void>();
  let secondThreadRequests = 0;
  const refreshedPage = Promise.withResolvers<void>();
  const refreshRequested = Promise.withResolvers<void>();
  let completedText = "";

  await page.addInitScript(() => {
    const NativeEventSource = window.EventSource;
    window.EventSource = class extends NativeEventSource {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        this.addEventListener("error", (event) =>
          event.stopImmediatePropagation(),
        );
        window.addEventListener("fixture-stream-update", (event) =>
          this.dispatchEvent(
            new MessageEvent("update", {
              data: (event as CustomEvent).detail,
            }),
          ),
        );
      }

      override removeEventListener(
        ...args: Parameters<EventSource["removeEventListener"]>
      ) {
        if (args[0] === "thread_updated") {
          this.dispatchEvent(new MessageEvent("thread_updated"));
        }
        if (args[0] === "stream_error") {
          this.dispatchEvent(
            new MessageEvent("stream_error", {
              data: JSON.stringify({
                message: "Old thread stream failed",
                recoverable: false,
              }),
            }),
          );
        }
        super.removeEventListener(...args);
      }
    };
  });

  await page.route(/^https?:\/\/[^/]+\/api\//, async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === `${root}/${thread.id}`) await firstDetail.promise;
    if (path === `${root}/${secondThread.id}`) secondThreadRequests += 1;
    if (path.endsWith("/stream")) {
      return route.fulfill({ status: 204 });
    }
    if (path === `${root}/${secondThread.id}/entries`) {
      return route.fulfill({
        json: {
          items: [
            { id: "1", kind: "user", text: "Second thread earlier entry" },
          ],
          beforeEntryId: null,
          hasEarlier: false,
        },
      });
    }
    if (path === `${root}/${thread.id}/entries`) {
      const before = url.searchParams.get("before") ?? "";
      requestedCursors.push(before);
      if (before === "50") {
        const refreshing = requestedCursors.length > 1;
        if (refreshing) {
          refreshRequested.resolve();
          await refreshedPage.promise;
        }
        return route.fulfill({
          json: {
            items: [
              { id: "49", kind: "user", text: "Page 1 user question" },
              {
                id: "50",
                kind: "assistant",
                text: refreshing
                  ? "Refreshed earlier reply"
                  : "Page 1 assistant reply",
              },
              { id: "51", kind: "user", text: "Latest user question" },
            ],
            beforeEntryId: "48",
            hasEarlier: true,
          },
        });
      }
      if (before === "48") {
        return route.fulfill({
          json: {
            items: [
              { id: "1", kind: "user", text: "Origin prompt from start" },
              { id: "2", kind: "assistant", text: "Origin assistant answer" },
            ],
            beforeEntryId: null,
            hasEarlier: false,
          },
        });
      }
      return route.fulfill({
        json: { items: [], beforeEntryId: null, hasEarlier: false },
      });
    }

    const responses: Record<string, unknown> = {
      "/api/account/theme": { themePreference: "system" },
      "/api/session": {
        user: {
          id: "engineer",
          name: "Engineer",
          email: "engineer@example.com",
          themePreference: "system",
        },
      },
      "/api/workspaces": [
        {
          id: workspaceId,
          slug: "platform",
          name: "Platform",
          roles: ["engineer"],
          actions: ["product.use", "engineering.use"],
          capabilities: ["core", "product", "delivery"],
        },
      ],
      [`/api/workspaces/${workspaceId}`]: {
        id: workspaceId,
        slug: "platform",
        name: "Platform",
        roles: ["engineer"],
        actions: ["product.use", "engineering.use"],
        capabilities: ["core", "product", "delivery"],
      },
      [`/api/workspaces/${workspaceId}/artifacts`]: { artifacts: [] },
      [`/api/workspaces/${workspaceId}/repositories`]: [],
      [`/api/workspaces/${workspaceId}/agents/models`]: [],
      [`/api/workspaces/${workspaceId}/code-reviews`]: [],
      [`${root}/${thread.id}/skills`]: [],
      [root]: [thread, secondThread],
      [`${root}/${secondThread.id}`]: {
        thread: secondThread,
        view: {
          busy: false,
          compacting: false,
          streamingText: "",
          activeTools: [],
          pendingQuestions: [],
          queuedInputs: 0,
          beforeEntryId: "2",
          hasEarlier: true,
          items: [{ id: "2", kind: "assistant", text: "Second thread reply" }],
        },
        diff: { changedFiles: [], diff: "", headSha: null },
        commands: [],
      },
      [`${root}/${thread.id}`]: {
        thread,
        view: {
          busy: !completedText,
          compacting: false,
          streamingText: completedText ? "" : replyWithParagraphs(40),
          activeTools: [],
          pendingQuestions: [],
          queuedInputs: 0,
          beforeEntryId: "50",
          hasEarlier: true,
          items: [
            { id: "51", kind: "user", text: "Latest user question" },
            { id: "52", kind: "assistant", text: "Latest assistant reply" },
            { id: "live-prompt", kind: "user", text: "Another question" },
            ...(completedText
              ? [{ id: "53", kind: "assistant", text: completedText }]
              : []),
          ],
        },
        diff: { changedFiles: [], diff: "", headSha: null },
        commands: [],
      },
    };
    await route.fulfill({ json: responses[path] ?? { sessions: [] } });
  });

  await page.goto(`/platform/workbench/${thread.number}`);

  const diff = page.getByRole("button", { name: "Diff", exact: true });
  const actionTop = () =>
    diff.evaluate((button) => button.getBoundingClientRect().top);
  await expect(diff).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const pendingTop = await actionTop();
  firstDetail.resolve();
  await expect(page.getByText("Latest assistant reply")).toBeVisible();
  expect(Math.abs((await actionTop()) - pendingTop)).toBeLessThan(4);
  const loadEarlier = page.getByRole("button", { name: "Load earlier" });
  await expect(loadEarlier).toBeVisible();

  const viewport = page.locator('[data-slot="message-scroller-viewport"]');
  const streamReply = async (paragraphs: number, complete = false) => {
    const text = replyWithParagraphs(paragraphs);
    if (complete) completedText = text;
    await page.evaluate(
      ({ text, complete }) => {
        window.dispatchEvent(
          new CustomEvent("fixture-stream-update", {
            detail: JSON.stringify({
              busy: !complete,
              compacting: false,
              streamingText: complete ? "" : text,
              activeTools: [],
              pendingQuestions: [],
              queuedInputs: 0,
              beforeEntryId: "50",
              hasEarlier: true,
              items: [
                { id: "51", kind: "user", text: "Latest user question" },
                { id: "52", kind: "assistant", text: "Latest assistant reply" },
                { id: "live-prompt", kind: "user", text: "Another question" },
                ...(complete ? [{ id: "53", kind: "assistant", text }] : []),
              ],
            }),
          }),
        );
      },
      { text, complete },
    );
    await expect(
      page.getByText(`Streaming paragraph ${paragraphs}.`, { exact: true }),
    ).toBeAttached();
  };
  const distanceFromLatest = () =>
    viewport.evaluate(
      (element) =>
        element.scrollHeight - element.clientHeight - element.scrollTop,
    );

  await expect(page.getByText("Streaming paragraph 40.")).toBeAttached();
  await expect.poll(distanceFromLatest).toBeLessThanOrEqual(2);
  await streamReply(60);
  await expect.poll(distanceFromLatest).toBeLessThanOrEqual(2);
  await expect
    .poll(() => viewport.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  await viewport.press("Home");
  await expect
    .poll(() => viewport.evaluate((element) => element.scrollTop))
    .toBe(0);
  const scrollToEnd = page.getByRole("button", { name: "Scroll to end" });
  await expect(scrollToEnd).toHaveAttribute("data-active", "true");
  await streamReply(65);
  expect(await viewport.evaluate((element) => element.scrollTop)).toBe(0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await scrollToEnd.press("Enter");
  expect(await distanceFromLatest()).toBeLessThanOrEqual(2);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await viewport.press("Home");
  await expect.poll(() => viewport.evaluate((el) => el.scrollTop)).toBe(0);
  await scrollToEnd.click();
  await expect.poll(distanceFromLatest).toBeLessThanOrEqual(2);

  const lowestScroll = await viewport.evaluateHandle((element) => {
    const position = { minimum: element.scrollTop };
    element.addEventListener("scroll", () => {
      position.minimum = Math.min(position.minimum, element.scrollTop);
    });
    return position;
  });
  const beforeCompletion = await lowestScroll.evaluate(
    (position) => position.minimum,
  );
  await streamReply(66, true);
  await expect.poll(distanceFromLatest).toBeLessThanOrEqual(2);
  expect(
    await lowestScroll.evaluate((position) => position.minimum),
  ).toBeGreaterThanOrEqual(beforeCompletion - 2);
  await lowestScroll.dispose();

  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent("fixture-stream-update", {
        detail: JSON.stringify({
          busy: true,
          compacting: false,
          streamingText: "",
          activeTools: [],
          pendingQuestions: [],
          queuedInputs: 0,
          beforeEntryId: "52",
          hasEarlier: true,
          items: [
            {
              id: "live-prompt",
              kind: "user",
              text: "See https://example.com/details",
            },
            { id: "53", kind: "assistant", text: "Updated reply" },
          ],
        }),
      }),
    );
  });
  await expect(page.getByText("Updated reply")).toBeVisible();
  await expect(page.getByText("Streaming paragraph 66.")).toHaveCount(0);
  await expect(page.getByText("Another question")).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "https://example.com/details" }),
  ).toHaveAttribute("href", "https://example.com/details");
  await expect(page.getByText("Latest user question")).toBeVisible();
  await loadEarlier.click();
  await expect(page.getByText("Page 1 assistant reply")).toBeVisible();
  await expect(page.getByText("Latest user question")).toHaveCount(1);
  await expect(loadEarlier).toBeVisible();

  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent("fixture-stream-update", {
        detail: JSON.stringify({
          busy: true,
          compacting: false,
          streamingText: "",
          activeTools: [],
          pendingQuestions: [],
          queuedInputs: 0,
          beforeEntryId: "50",
          hasEarlier: true,
          items: [
            { id: "51", kind: "user", text: "Latest user question" },
            { id: "52", kind: "assistant", text: "Latest assistant reply" },
            { id: "54", kind: "assistant", text: "Live streamed follow-up" },
          ],
        }),
      }),
    );
  });
  await expect(page.getByText("Live streamed follow-up")).toBeVisible();
  await expect(page.getByText("Page 1 assistant reply")).toBeVisible();
  await expect(page.getByText("Latest user question")).toHaveCount(1);

  await loadEarlier.click();
  await expect(page.getByText("Origin prompt from start")).toBeVisible();
  await expect(loadEarlier).toHaveCount(0);
  expect(requestedCursors).toEqual(["50", "48"]);
  const rail = page.getByRole("complementary", { name: "Stories and threads" });
  const railToggle = rail.getByRole("button", { name: /^Workbench/ });
  if (await railToggle.isVisible()) await railToggle.click();
  await rail.getByText(secondThread.title, { exact: true }).click();
  await expect(page.getByText("Second thread reply")).toBeVisible();
  await expect(page.getByText("Origin prompt from start")).toHaveCount(0);
  await expect(page.getByText("Old thread stream failed")).toHaveCount(0);
  expect(secondThreadRequests).toBe(1);

  await loadEarlier.click();
  await expect(page.getByText("Second thread earlier entry")).toBeVisible();
  if (await railToggle.isVisible()) await railToggle.click();
  await rail.getByText(thread.title, { exact: true }).click();
  await expect(page.getByText("Latest assistant reply")).toBeVisible();
  await page.clock.setFixedTime(new Date(Date.now() + 11_000));
  await loadEarlier.click();
  try {
    await refreshRequested.promise;
    await expect(page.getByText("Page 1 assistant reply")).toHaveCount(0);
  } finally {
    refreshedPage.resolve();
  }
  await expect(page.getByText("Refreshed earlier reply")).toBeVisible();
});
