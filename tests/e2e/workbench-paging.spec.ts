import { expect, test } from "@playwright/test";

test("pages earlier Workbench transcript entries and deduplicates live SSE updates", async ({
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
  const requestedCursors: string[] = [];

  await page.addInitScript(() => {
    const NativeEventSource = window.EventSource;
    window.EventSource = class extends NativeEventSource {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        window.addEventListener("fixture-stream-update", (event) =>
          this.dispatchEvent(
            new MessageEvent("update", {
              data: (event as CustomEvent).detail,
            }),
          ),
        );
      }
    };
  });

  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path.endsWith("/stream")) {
      return route.fulfill({ status: 204 });
    }
    if (path === `${root}/${thread.id}/entries`) {
      const before = url.searchParams.get("before") ?? "";
      requestedCursors.push(before);
      if (before === "50") {
        return route.fulfill({
          json: {
            items: [
              { id: "49", kind: "user", text: "Page 1 user question" },
              { id: "50", kind: "assistant", text: "Page 1 assistant reply" },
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
      [root]: [thread],
      [`${root}/${thread.id}`]: {
        thread,
        view: {
          busy: false,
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
          ],
        },
        diff: { changedFiles: [], diff: "", headSha: null },
        commands: [],
      },
    };
    await route.fulfill({ json: responses[path] ?? { sessions: [] } });
  });

  await page.goto(`/platform/workbench/${thread.number}`);

  await expect(page.getByText("Latest assistant reply")).toBeVisible();
  const loadEarlier = page.getByRole("button", { name: "Load earlier" });
  await expect(loadEarlier).toBeVisible();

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
            { id: "53", kind: "assistant", text: "Live streamed follow-up" },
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
});
