import { expect, test } from "@playwright/test";
import { join } from "node:path";
import { issueStream } from "./issue-stream";

for (const theme of ["light", "dark"] as const)
  test(`open a thread from global search, read streaming Markdown and switch its diff layout in ${theme} mode`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: theme });
    const workspaceId = "7a2be443-babb-4f19-ad45-8d2d18713034";
    const thread = {
      id: "04fbd4a1-9fd9-46e1-a763-9199692081d7",
      number: 1,
      title: "Review tax rounding",
      status: "active",
      branch: "rounding",
      baseBranch: "main",
      updatedAt: new Date().toISOString(),
    };
    const patch =
      "diff --git a/round.cpp b/round.cpp\n--- a/round.cpp\n+++ b/round.cpp\n@@ -1 +1 @@\n-const int amount = 1;\n+const int amount = 2;\n" +
      "diff --git a/tax.el b/tax.el\n--- a/tax.el\n+++ b/tax.el\n@@ -1 +1 @@\n-(defvar tax 1)\n+(defvar tax 2)\n";
    let waiting = true;
    const fixture = await page.context().newPage();
    await fixture.setViewportSize({ width: 1280, height: 720 });
    await fixture.route("http://preview.test/", (route) =>
      route.fulfill({
        path: join(process.cwd(), "tests/isolation/draft-preview.html"),
      }),
    );
    await fixture.route("http://preview.test/drafts", (route) =>
      route.fulfill({
        json: { contributor: "Disposable contributor", drafts: [] },
      }),
    );
    await fixture.goto("http://preview.test/");
    await expect(fixture.getByText("Disposable contributor")).toBeVisible();
    await fixture.evaluate(() => {
      document.documentElement.style.colorScheme = "light dark";
      document
        .querySelector("form")!
        .insertAdjacentHTML(
          "beforeend",
          `<select aria-label="Visibility"><option>Public</option><option>Private</option></select>`,
        );
      document.querySelector("form")!.onsubmit = (event) => {
        event.preventDefault();
        const button = document.createElement("button");
        button.textContent = `Edit ${document.querySelector("input")!.value}`;
        document.body.append(button);
      };
    });
    const renderFrame = async () => ({
      viewport: fixture.viewportSize()!,
      theme: await fixture.evaluate(() =>
        matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
      ),
      snapshot: await fixture.locator("body").ariaSnapshot({ mode: "ai" }),
      screenshot: (await fixture.screenshot({ scale: "css" })).toString(
        "base64",
      ),
      snapshotId: crypto.randomUUID(),
    });
    await fixture.emulateMedia({ colorScheme: "light" });
    let latest = await renderFrame();
    let recording: (typeof latest)[] | undefined;
    await page.exposeFunction("previewStep", async (body: string) => {
      const step = JSON.parse(body);
      if (step.action === "appearance") {
        await fixture.setViewportSize(step.viewport);
        await fixture.emulateMedia({ colorScheme: step.theme });
      } else if (step.action === "wait") {
        if (
          !(await fixture
            .getByRole(step.role, { name: step.name, exact: true })
            .isVisible())
        )
          return { ...latest, error: "timeout" };
      } else if (step.action !== "reload") {
        expect(step.snapshotId).toBe(latest.snapshotId);
        const control = fixture.locator(`aria-ref=${step.ref}`);
        if (step.action === "click") await control.click();
        if (step.action === "type") await control.fill(step.value);
        if (step.action === "select")
          await control.selectOption({ label: step.value });
      }
      latest = await renderFrame();
      recording?.push(latest);
      return latest;
    });
    await page.addInitScript(
      ({ id, initial }) => {
        const request = window.fetch;
        let capture = "a";
        let update: (next: typeof initial) => void;
        window.fetch = async (input, init) => {
          if (String(input).endsWith(`/threads/${id}/preview/step`)) {
            update(
              await (
                window as Window & {
                  previewStep: (body: string) => Promise<typeof initial>;
                }
              ).previewStep(String(init?.body)),
            );
            return new Response(null, { status: 204 });
          }
          if (!String(input).endsWith(`/threads/${id}/preview`))
            return request(input, init);
          const frame = {
            id,
            title: "Contributor drafts",
            revision: (capture === "a" ? "c" : "d").repeat(40),
            capture: capture.repeat(64),
            expiresAt: new Date(Date.now() + 300000).toISOString(),
            remaining: 60,
            ...initial,
          };
          capture = "b";
          return new Response(
            new ReadableStream({
              start(controller) {
                const send = () =>
                  controller.enqueue(
                    new TextEncoder().encode(JSON.stringify(frame) + "\n"),
                  );
                send();
                update = (next) => {
                  Object.assign(frame, { error: undefined }, next);
                  frame.remaining--;
                  send();
                };
                const close = () => controller.close();
                init?.signal?.addEventListener("abort", close, { once: true });
                window.addEventListener(
                  "revision-changed",
                  () => {
                    init?.signal?.removeEventListener("abort", close);
                    close();
                  },
                  { once: true },
                );
              },
            }),
            { headers: { "content-type": "application/x-ndjson" } },
          );
        };
      },
      { id: thread.id, initial: latest },
    );
    const send = await issueStream(page, "/stream");
    const shared: { kind: string; frames: (typeof latest)[] }[] = [];
    let hasLink = true;
    let diffPreferences = {
      layout: "unified",
      ignoreWhitespace: false,
      minimizeComments: false,
      compact: false,
      wrap: false,
    };
    await page.route("/api/**", async (route) => {
      if (
        new URL(route.request().url()).pathname ===
        "/api/account/diff-preferences"
      ) {
        if (route.request().method() === "PATCH")
          diffPreferences = {
            ...diffPreferences,
            ...route.request().postDataJSON(),
          };
        return route.fulfill({ json: diffPreferences });
      }
      const path = new URL(route.request().url()).pathname.replace(
        /\/workbench\/threads\/1$/,
        `/workbench/threads/${thread.id}`,
      );
      if (
        path ===
          `/api/workspaces/${workspaceId}/workbench/threads/${thread.id}/waits/${workspaceId}/cancel` &&
        route.request().method() === "POST"
      ) {
        waiting = false;
        return route.fulfill({ json: { cancelled: theme === "dark" } });
      }
      if (path.endsWith("/preview/evidence")) {
        if (route.request().method() === "POST") {
          const { action } = route.request().postDataJSON();
          if (action === "start") recording = [latest];
          if (action === "finish" && recording)
            shared.push({ kind: "recording", frames: recording });
          if (action === "discard" || action === "finish")
            recording = undefined;
          if (action === "screenshot")
            shared.push({ kind: action, frames: [latest] });
          return route.fulfill({ status: 204 });
        }
        return route.fulfill({
          json: shared.map(({ kind, frames }, index) => ({
            kind,
            id: index ? workspaceId : thread.id,
            author: "Sam",
            createdAt: thread.updatedAt,
            capture: (index ? "b" : "a").repeat(64),
            revision: (index ? "d" : "c").repeat(40),
            viewport: frames[0]!.viewport,
            theme: frames[0]!.theme,
          })),
        });
      }
      if (path.includes("/preview/evidence/"))
        return route.fulfill({
          json: shared[path.endsWith(thread.id) ? 0 : 1]!.frames.map(
            ({ screenshot, viewport, theme }, index) => ({
              screenshot,
              offsetMs: index * 300,
              viewport,
              theme,
            }),
          ),
        });
      const responses: Record<string, unknown> = {
        "/api/account/theme": { themePreference: "system" },
        "/api/session": {
          user: {
            name: "Designer",
            email: "designer@example.com",
            themePreference: "system",
          },
        },
        "/api/workspaces": [
          {
            id: workspaceId,
            name: "Billing",
            slug: "billing",
            roles: ["designer"],
            actions: ["product.use", "delivery.use", "engineering.use"],
            capabilities: ["core", "product", "delivery"],
          },
        ],
        [`/api/workspaces/${workspaceId}/forge-issues`]: {
          issues: hasLink
            ? [
                {
                  repository: "billing/web",
                  number: 42,
                  url: "https://forge.test/billing/web/issues/42",
                },
              ]
            : [],
        },
        [`/api/workspaces/${workspaceId}/artifacts`]: {
          artifacts: [],
          indexStatus: "current",
          sourceStatus: "current",
        },
        [`/api/workspaces/${workspaceId}/repositories`]: [],
        [`/api/workspaces/${workspaceId}/drafts`]: { drafts: [] },
        [`/api/workspaces/${workspaceId}/penpot/sources`]: { sources: [] },
        [`/api/workspaces/${workspaceId}/agents/models`]: [],
        [`/api/workspaces/${workspaceId}/code-reviews`]: [],
        [`/api/workspaces/${workspaceId}/schedules`]: { schedules: [] },
        [`/api/workspaces/${workspaceId}/agents`]: [],
        [`/api/workspaces/${workspaceId}/pull-requests`]: {
          pullRequests: [],
        },
        [`/api/workspaces/${workspaceId}/analysis-sessions`]: {
          sessions: [],
        },
        [`/api/workspaces/${workspaceId}/workbench/threads`]: [
          thread,
          ...Array.from({ length: 30 }, (_, index) => ({
            ...thread,
            id: `thread-${index}`,
            number: index + 10,
            title: `Invoice ${index}`,
            updatedAt: new Date(
              Date.parse(thread.updatedAt) - (index + 1) * 1000,
            ).toISOString(),
          })),
        ],
        [`/api/workspaces/${workspaceId}/workbench/threads/${thread.id}`]: {
          thread,
          activeWaits: waiting
            ? [
                {
                  id: workspaceId,
                  childNumber: 2,
                  deliveryStatus: theme === "dark" ? "retrying" : undefined,
                  actorId: workspaceId,
                  deadline: new Date(Date.now() + 60000).toISOString(),
                },
                {
                  id: thread.id,
                  label: "checks on billing/web PR #8",
                  actorId: workspaceId,
                  deliveryStatus: "failed",
                  deadline: new Date().toISOString(),
                },
              ]
            : [],
          view: {
            busy: true,
            items: [],
            activeTools: [],
            pendingQuestions: [],
            queuedInputs: 0,
            streamingText:
              "| Item | Count |\n| --- | --- |\n| Cart | 2 |\n\n```ts\nconst tax = 42;",
          },
          diff: {
            changedFiles: [
              { status: "M", path: "round.cpp" },
              { status: "M", path: "tax.el" },
            ],
            diff: patch,
          },
        },
      };
      if (path.endsWith("/stream")) return route.fulfill({ status: 204 });
      await route.fulfill({ json: responses[path] ?? [] });
    });
    await page.goto("/billing/artifacts");
    await page.getByRole("button", { name: "Search or jump to" }).click();
    await page
      .getByRole("dialog")
      .getByRole("combobox")
      .fill("Review tax rounding");
    await expect(
      page.getByRole("option", { name: thread.title }),
    ).toBeVisible();
    await page.getByRole("option", { name: thread.title }).click();
    const linked = page.getByRole("link", { name: "billing/web issue #42" });
    await expect(linked).toHaveAttribute(
      "href",
      "https://forge.test/billing/web/issues/42",
    );
    await expect(linked).toBeVisible();
    hasLink = false;
    await send("thread_updated");
    await expect(linked).toHaveCount(0);
    hasLink = true;
    await send("open");
    await expect(linked).toBeVisible();
    const child = page.getByRole("link", { name: "thread #2" });
    await expect(child).toHaveAttribute("href", "/billing/workbench/2");
    if (theme === "dark")
      await expect(page.getByText(/will retry until/)).toBeVisible();
    await expect(
      page.getByText(
        "Notification for checks on billing/web PR #8 failed. Start a new wait.",
      ),
    ).toBeVisible();
    await page.getByRole("button", { name: "Cancel wait" }).click();
    await expect(child).toHaveCount(0);
    if (theme === "light") {
      const notice = page.getByText(
        "The wait changed before you could cancel it.",
      );
      await expect(notice).toBeVisible();
      await page.getByRole("button", { name: "Dismiss", exact: true }).click();
      await expect(notice).toHaveCount(0);
    }
    await expect(page).toHaveURL(/\/billing\/workbench\/1$/);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const evidence = page.getByRole("button", { name: "Exploratory evidence" });
    await expect(evidence).toHaveCount(0);
    const threadActions = page.getByRole("button", { name: "Thread actions" });
    await threadActions.click();
    await page.getByRole("menuitem", { name: "Evidence" }).click();
    const history = page.getByRole("dialog", { name: "Exploratory evidence" });
    await expect(history).toContainText("No one has shared a screenshot");
    await history.getByRole("button", { name: "Close", exact: true }).click();
    await expect(threadActions).toBeFocused();
    const preview = page.getByRole("button", { name: "Open preview" });
    await preview.click();
    const dialog = page.getByRole("dialog", { name: "Exploratory preview" });
    await expect(
      dialog.getByRole("img", { name: "Contributor drafts" }),
    ).toBeVisible();
    await expect(dialog).toContainText("aaaaaaaaaaaa");
    await expect(dialog).toContainText("cccccccccccc");
    await expect(dialog).toContainText("Expires");
    await dialog.getByRole("button", { name: "Share screenshot" }).click();
    await expect(dialog).toContainText("Screenshot shared");
    await dialog.getByRole("button", { name: "Reload" }).click();
    await expect(dialog).toContainText("59 steps left");
    const snapshot = dialog.getByLabel("Accessibility snapshot");
    await expect(snapshot).toContainText('textbox "Draft name"');
    const action = dialog.getByRole("combobox", { name: "Action" });
    const control = dialog.getByRole("combobox", { name: "Control" });
    const run = dialog.getByRole("button", { name: "Run step" });
    await action.selectOption("Type");
    await control.selectOption({ label: 'textbox "Draft name"' });
    await dialog.getByLabel("Text to type").fill("Release");
    await run.click();
    await expect(snapshot).toContainText("Release");
    await action.selectOption("Select");
    await control.selectOption({ label: 'combobox "Visibility"' });
    await dialog.getByLabel("Option label").fill("Private");
    await run.click();
    await expect(snapshot).toContainText('option "Private" [selected]');
    await dialog.getByLabel("Viewport").selectOption("narrow");
    await expect(dialog.getByRole("img")).toHaveJSProperty(
      "naturalHeight",
      844,
    );
    await dialog.getByLabel("Preview theme").selectOption("dark");
    await expect(dialog.getByLabel("Preview theme")).toHaveValue("dark");
    await expect(snapshot).toContainText("Release");
    await action.selectOption("Click");
    await control.selectOption({ label: 'button "Submit draft"' });
    await run.click();
    await expect(snapshot).toContainText("Edit Release");
    await action.selectOption("Wait");
    await dialog.getByLabel("Accessible name").fill("Missing");
    await run.click();
    await expect(dialog.getByRole("alert")).toContainText("Timed out");
    await dialog.getByLabel("Accessible name").fill("Edit Release");
    await run.click();
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    await dialog.getByLabel("Viewport").selectOption("desktop");
    await dialog.getByLabel("Preview theme").selectOption("light");
    await expect(dialog.getByLabel("Preview theme")).toHaveValue("light");
    await expect(dialog).toContainText("50 steps left");
    await expect(snapshot).toContainText("Edit Release");
    await expect(dialog).toContainText("aaaaaaaaaaaa");
    await page.evaluate(() =>
      window.dispatchEvent(new Event("revision-changed")),
    );
    await expect(dialog).toContainText("Preview closed");
    await expect(dialog.getByRole("img")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Open new preview" }).click();
    await expect(dialog).toContainText("bbbbbbbbbbbb");
    await dialog.getByRole("button", { name: "Record steps" }).click();
    await dialog.getByRole("button", { name: "Discard" }).click();
    await dialog.getByRole("button", { name: "Record steps" }).click();
    await dialog.getByLabel("Viewport").selectOption("narrow");
    await expect(dialog.getByLabel("Viewport")).toHaveValue("narrow");
    await dialog.getByLabel("Preview theme").selectOption("dark");
    await expect(dialog.getByLabel("Preview theme")).toHaveValue("dark");
    await dialog.getByRole("button", { name: "Share recording" }).click();
    await expect(dialog).toContainText("Recording shared");
    await dialog.getByRole("button", { name: "Close preview" }).click();
    await fixture.close();
    await expect(dialog).toHaveCount(0);
    await evidence.click();
    await expect(history).toContainText("Screenshot by Sam");
    await expect(history).toContainText("cccccccccccc");
    await expect(history).toContainText("dddddddddddd");
    await history.getByRole("button", { name: /Recording by Sam/ }).click();
    await expect(history.getByRole("img")).toBeVisible();
    await history.getByRole("button", { name: "Play", exact: true }).click();
    await expect(history).toContainText("Step 3 of 3");
    await expect(history).toContainText("390 × 844, dark");
    await history.getByRole("button", { name: "Close", exact: true }).click();
    await expect(page.getByRole("cell", { name: "Cart" })).toBeVisible();
    await expect(
      page.locator('[data-slot="code-block-content"]'),
    ).toContainText("const tax");
    await expect(
      page
        .locator('[data-slot="code-block"]')
        .getByRole("button", { name: "Copy", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Diff (2)" }).click();
    await expect(page.locator("diffs-container")).toHaveCount(2);
    await expect(page).toHaveURL(/diff=split/);
    const changes = page.getByRole("region", { name: "Changes (2)" });
    const resize = page.getByRole("separator", { name: "Resize diff panel" });
    const toggle = page.getByRole("button", { name: "Diff (2)" });
    const width = () => changes.evaluate((el) => el.clientWidth);
    const workspaceWidth = await page
      .getByRole("main")
      .evaluate((el) => el.clientWidth);
    if (page.viewportSize()!.width >= 1280) {
      const initial = await width();
      await resize.press("ArrowRight");
      await expect.poll(width).toBeLessThan(initial);
      await resize.press("ArrowLeft");
      await expect.poll(width).toBe(initial);
      await resize.hover();
      const box = (await resize.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + 100);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 100, box.y + 100, {
        steps: 10,
      });
      await page.mouse.up();
      await expect.poll(width).toBe(initial - 100);
      await expect
        .poll(() =>
          page.evaluate(() => localStorage.getItem("concord.diffSheetWidth")),
        )
        .toBe(String(initial - 100));
      await resize.press("Escape");
      await expect(changes).toBeHidden();
      await expect(toggle).toBeFocused();
      await toggle.click();
      await expect.poll(width).toBe(initial - 100);
      await changes.getByRole("button", { name: "Expand diff" }).click();
      await expect(page).toHaveURL(/diff=full/);
      await page.reload();
      await expect.poll(width).toBeGreaterThan(workspaceWidth * 0.98);
      await expect(toggle).toBeHidden();
      await changes.getByRole("button", { name: "Show conversation" }).click();
      await expect(toggle).toBeVisible();
      await toggle.click();
      await expect(resize).toBeHidden();
      const lastThread = page.getByText("Invoice 29", { exact: true });
      await lastThread.scrollIntoViewIfNeeded();
      await expect(lastThread).toBeInViewport();
      await toggle.click();
      await expect(lastThread).toBeHidden();
      await toggle.click();
      await expect(lastThread).toBeInViewport();
      await toggle.click();
      await expect.poll(width).toBe(initial - 100);
    } else {
      await expect(resize).toHaveCount(0);
      await expect.poll(width).toBeGreaterThan(workspaceWidth * 0.98);
    }
    for (const [index, keyword] of ["const", "defvar"].entries()) {
      const tokens = page
        .locator("diffs-container")
        .nth(index)
        .locator("span[style]");
      await expect(
        tokens.filter({ hasText: new RegExp(`^${keyword}$`) }).first(),
      ).toBeVisible();
    }
    await page
      .getByRole("button", { name: /round\.cpp/ })
      .first()
      .click();
    await expect(page.locator("diffs-container")).toHaveCount(1);
    const settings = page.getByRole("button", { name: "Diff settings" });
    const layout = page.locator("diffs-container pre[data-diff-type]");
    await settings.click();
    await page
      .getByRole("menuitemradio", { name: "Split", exact: true })
      .click();
    await expect(layout).toHaveAttribute("data-diff-type", "split");
    await expect(page.locator("diffs-container")).toContainText(
      "const int amount",
    );
    await page
      .getByRole("menuitemradio", { name: "Unified", exact: true })
      .click();
    await expect(layout).toHaveAttribute("data-diff-type", "single");
    await page.keyboard.press("Escape");
    await changes.getByRole("button", { name: "Close diff" }).click();
    await expect(toggle).toBeFocused();
    await expect(page).not.toHaveURL(/diff=/);
    await expect(changes).toBeHidden();
    if (page.viewportSize()!.width >= 1280) {
      await page.goto("/billing/artifacts");
      await expect(
        page.getByRole("button", { name: "Search or jump to" }),
      ).toBeVisible();
      await page.goto("/billing/workbench/1");
      await toggle.click();
      await expect(changes).toBeVisible();
      await page.route("**/workbench/threads*", (route) =>
        route.fulfill({ json: [] }),
      );
      await page.route(`**/threads/${thread.id}`, (route) =>
        route.request().method() === "DELETE"
          ? route.fulfill({ status: 204 })
          : route.fallback(),
      );
      await page.getByRole("button", { name: "Thread actions" }).click();
      await page.getByRole("menuitem", { name: "Delete thread" }).click();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "Delete thread" })
        .click();
      await expect(page).toHaveURL("/billing/workbench");
      await page.goBack();
      await expect(page).toHaveURL(/\/billing\/artifacts(?:\?|$)/);
    }
  });

test("workbench rail groups finished threads in Settled and reopens threads", async ({
  page,
}) => {
  const workspaceId = "7a2be443-babb-4f19-ad45-8d2d18713034";
  const now = new Date().toISOString();
  const storyRevision = "a".repeat(40);
  let currentRevision = "b".repeat(40);
  const activeThread = {
    id: "11111111-1111-4111-8111-111111111111",
    number: 1,
    title: "Implement: Show rubix cube",
    status: "active",
    branch: "concord/impl-show-rubix",
    baseBranch: "main",
    storyArtifactId: "story-cube",
    storyPath: "context/product/stories/cube.md",
    updatedAt: now,
  };
  const mergedThread = {
    id: "22222222-2222-4222-8222-222222222222",
    number: 2,
    title: "Implement: Show rubix cube",
    status: "merged",
    branch: "concord/impl-show-rubix-v1",
    baseBranch: "main",
    storyArtifactId: "story-cube",
    storyPath: "context/product/stories/cube.md",
    storyRevision,
    pullRequestNumber: 1,
    pullRequestUrl: "https://forge.example/team/app/pulls/1",
    applicationConnectionId: "55555555-5555-4555-8555-555555555555",
    applicationSourceGeneration: 1,
    updatedAt: now,
  };
  const settledThread = {
    ...activeThread,
    id: "99999999-9999-4999-8999-999999999999",
    number: 3,
    status: "settled",
    branch: "concord/earlier-cube",
  };
  const threads = [activeThread, mergedThread, settledThread];
  const pendingCmd = {
    id: "33333333-3333-4333-8333-333333333333",
    status: "waiting_for_approval",
    origin: { kind: "task", taskId: "workbench:cmd-1" },
    instruction: "Workbench command: node --test",
    executionProvenance: { model: "gpt-6.2" },
    updatedAt: now,
  };
  const completedAnalysis = {
    id: "44444444-4444-4444-8444-444444444444",
    status: "completed",
    origin: { kind: "artifact", artifactId: "story-cube" },
    instruction: "Validate feasibility of cube story",
    sources: [
      { kind: "context", availability: "available", revision: "b".repeat(40) },
    ],
    executionProvenance: { model: "gpt-6.2" },
    updatedAt: now,
  };

  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    async (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname.replace(
        /\/workbench\/threads\/([123])$/,
        (_, number) => `/workbench/threads/${threads[Number(number) - 1].id}`,
      );
      if (
        path.endsWith("/analysis-sessions") &&
        route.request().method() === "POST"
      ) {
        return route.fulfill({
          status: 409,
          json: {
            error: {
              code: "story_revision_changed",
              message:
                "Context changed. Reopen the current story before validating it.",
            },
          },
        });
      }
      const thread = threads.find(
        ({ id }) =>
          path === `/api/workspaces/${workspaceId}/workbench/threads/${id}`,
      );
      if (thread && route.request().method() === "PATCH") {
        const { status } = route.request().postDataJSON();
        expect(["settled", "active"]).toContain(status);
        thread.status = status;
        return route.fulfill({ json: thread });
      }
      if (thread) {
        return route.fulfill({
          json: {
            thread,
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
      const responses: Record<string, unknown> = {
        "/api/account/theme": { themePreference: "system" },
        "/api/session": {
          user: {
            name: "Engineer",
            email: "eng@example.com",
            themePreference: "system",
          },
        },
        "/api/workspaces": [
          {
            id: workspaceId,
            name: "Rubix",
            slug: "rubix",
            roles: ["engineer"],
            actions: ["engineering.use", "delivery.use", "product.use"],
            capabilities: ["core", "product", "delivery"],
          },
        ],
        [`/api/workspaces/${workspaceId}/artifacts`]: {
          indexedRevision: currentRevision,
          artifacts: [
            {
              id: "story-cube",
              path: "context/product/stories/cube.md",
              title: "Show rubix cube",
              type: "story",
              status: "approved",
              authoritative: true,
              owners: [],
              errors: [],
              relationships: [],
            },
          ],
        },
        [`/api/workspaces/${workspaceId}/artifact`]: {
          artifact: {
            id: "story-cube",
            path: "context/product/stories/cube.md",
            type: "story",
            title:
              url.searchParams.get("revision") === storyRevision
                ? "Original cube story"
                : "Current cube story",
            authoritative: true,
            owners: [],
            capabilities: [],
            properties: {},
            markdown: "# Cube",
            links: [],
            relationships: [],
          },
          historical: url.searchParams.get("revision") === storyRevision,
          indexedRevision: url.searchParams.get("revision") ?? currentRevision,
          sourceRevision: currentRevision,
          sourceStatus: "current",
          indexStatus: "current",
          backlinks: [],
          incomingRelationships: [],
          outgoingRelationships: [],
        },
        [`/api/workspaces/${workspaceId}/workbench/threads`]:
          currentRevision === "b".repeat(40) ? threads : [],
        [`/api/workspaces/${workspaceId}/analysis-sessions`]: {
          sessions: [pendingCmd, completedAnalysis],
        },
        [`/api/workspaces/${workspaceId}/agents/models`]: [
          {
            agentId: "engineer",
            name: "Engineer",
            provider: "local",
            defaultModel: "fixture",
            models: [{ id: "fixture", name: "Fixture" }],
            allowedCapabilities: ["core", "product", "delivery"],
          },
        ],
        [`/api/workspaces/${workspaceId}/analysis-sessions/${completedAnalysis.id}`]:
          {
            session: completedAnalysis,
            findings: [],
            events: [],
          },
        [`/api/workspaces/${workspaceId}/pull-requests/1/diff`]: {
          changedFiles: [],
          diff: "",
        },
        [`/api/workspaces/${workspaceId}/pull-requests`]: {
          provider: "forgejo",
          repositoryFullName: "team/app",
          connectionId: mergedThread.applicationConnectionId,
          sourceGeneration: mergedThread.applicationSourceGeneration,
          delivery: { unavailable: false },
          pullRequests: [
            ...(currentRevision === "d".repeat(40) &&
            url.searchParams.get("storyPath") === activeThread.storyPath &&
            url.searchParams.get("storyRevision") === currentRevision
              ? [6, 7].map((number) => ({
                  number,
                  title: `Cube implementation ${number}`,
                  state: "open",
                  headRef: `cube-${number}`,
                  baseRef: "main",
                  body: "",
                  url: `https://forge.example/team/app/pulls/${number}`,
                  storyPath: activeThread.storyPath,
                  storyRevision: currentRevision,
                }))
              : []),
            {
              number: 1,
              title: "Show rubix cube",
              state: "merged",
              headRef: mergedThread.branch,
              baseRef: mergedThread.baseBranch,
              body: "",
              url: mergedThread.pullRequestUrl,
              workbenchThreadId: mergedThread.id,
              workbenchThreadNumber: mergedThread.number,
              storyPath: mergedThread.storyPath,
              storyRevision,
            },
          ],
        },
      };
      if (path.endsWith("/stream")) return route.fulfill({ status: 204 });
      await route.fulfill({ json: responses[path] ?? [] });
    },
  );

  await page.goto(`/rubix/workbench?thread=${mergedThread.id}`);
  await expect(page).toHaveURL(/\/rubix\/workbench\/1$/);
  const rail = page.getByRole("complementary", { name: "Stories and threads" });
  await expect(rail).toBeVisible();
  const configureAgents = rail.getByRole("link", { name: "Configure agents" });
  await configureAgents.press("Enter");
  await expect(page).toHaveURL(/\/rubix\/agents$/);
  await page.goBack();
  await expect(configureAgents).toBeVisible();
  const railToggle = rail.getByRole("button", { name: /^Workbench/ });
  if (await railToggle.isVisible()) await railToggle.click();
  await expect(rail.getByRole("button", { name: /Working/ })).toHaveCount(0);
  await expect(rail.getByRole("button", { name: /Settled/ })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(rail.getByText("show-rubix")).toBeVisible();
  await expect(rail.getByText("show-rubix-v1")).toBeHidden();
  await expect(rail.getByText(/node --test/)).toHaveCount(0);

  const actions = page.getByRole("button", { name: "Thread actions" });
  const composer = page.getByPlaceholder(/Ask a follow-up/);
  const settledGroup = rail.getByRole("button", { name: /^Settled/ });
  await expect(rail.getByRole("button", { name: /^Archived/ })).toHaveCount(0);
  await expect(settledGroup).toHaveAccessibleName("Settled 2");
  await expect(composer).toBeVisible();
  await actions.click();
  await expect(
    page.getByRole("menuitem", { name: "Archive thread" }),
  ).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Mark as settled" }).click();
  await expect(
    page.getByText("Thread settled.", { exact: true }),
  ).toBeVisible();
  await expect(composer).toBeHidden();
  await expect(settledGroup).toHaveAccessibleName("Settled 3");
  await expect(settledGroup).toHaveAttribute("aria-expanded", "true");

  await actions.press("Enter");
  await expect(
    page.getByRole("menuitem", { name: "Rename thread" }),
  ).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(
    page.getByRole("menuitem", { name: "Reopen thread" }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    page.getByText("Thread reopened.", { exact: true }),
  ).toBeVisible();
  await expect(composer).toBeVisible();
  await expect(settledGroup).toHaveAccessibleName("Settled 2");

  await rail.getByText("earlier-cube", { exact: true }).click();
  await expect(page).toHaveURL(/\/rubix\/workbench\/3$/);
  await expect(
    page.locator("header").getByText("Settled", { exact: true }),
  ).toBeVisible();
  await expect(composer).toBeHidden();
  await page.getByRole("button", { name: "Reopen", exact: true }).click();
  await expect(composer).toBeVisible();
  if (await railToggle.isVisible()) await railToggle.click();
  await expect(settledGroup).toHaveAccessibleName("Settled 1");
  if ((await settledGroup.getAttribute("aria-expanded")) === "false") {
    await settledGroup.click();
  }

  await expect(rail.getByText("show-rubix-v1")).toBeVisible();
  await expect(
    rail.getByText("Validate feasibility of cube story"),
  ).toHaveCount(0);
  await expect(rail.getByText(/node --test/)).toHaveCount(0);
  await rail.getByText("show-rubix-v1", { exact: true }).click();
  await actions.click();
  await expect(
    page.getByRole("menuitem", { name: "Reopen thread" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Reopen", exact: true }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  const pinnedStory = page.getByRole("link", { name: "Story at aaaaaaa" });
  await expect(pinnedStory).toHaveAttribute(
    "href",
    new RegExp(`rev=${storyRevision}`),
  );
  await pinnedStory.press("Enter");
  await page.getByRole("link", { name: "Back to thread #2" }).press("Enter");
  await expect(page).toHaveURL(/workbench\/2$/);
  await page.getByRole("link", { name: "View in Delivery" }).press("Enter");
  await expect(page).toHaveURL(/delivery\?pr=1/);
  await expect(pinnedStory).toHaveAttribute(
    "href",
    new RegExp(`rev=${storyRevision}`),
  );
  await expect(
    page.getByRole("link", { name: "Workbench thread", exact: true }),
  ).toHaveAttribute("href", "/rubix/workbench/2");
  await pinnedStory.click();
  await expect(
    page.getByRole("heading", { name: "Original cube story" }),
  ).toBeVisible();
  await expect(
    page
      .locator("header")
      .getByText("Pull requests: 1 merged", { exact: true }),
  ).toBeVisible();
  const validation = page.getByRole("link", { name: "Story validation" });
  await expect(validation).toHaveCount(0);
  await page.getByRole("link", { name: "Back to PR #1" }).press("Enter");
  await expect(page.locator("#delivery-pr-1")).toBeVisible();
  await expect(page).toHaveURL(
    /connectionId=55555555-5555-4555-8555-555555555555/,
  );
  await pinnedStory.press("Enter");
  await page.getByRole("link", { name: "Open current story" }).click();
  await expect(
    page.getByRole("heading", { name: "Current cube story" }),
  ).toBeVisible();
  await expect(page.getByText("Pull requests: 1 merged")).toHaveCount(0);
  await expect(validation).toBeVisible();
  await expect(page.getByRole("link", { name: "Back to PR #1" })).toBeVisible();
  await validation.press("Enter");
  await expect(validation).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("link", { name: "Back to PR #1" })).toBeVisible();
  await page.goBack();
  await expect(validation).not.toHaveAttribute("aria-current", "page");
  await page.goBack();
  await expect(
    page.getByRole("heading", { name: "Original cube story" }),
  ).toBeVisible();
  await expect(validation).toHaveCount(0);
  await page.goto("/rubix/product?status=approved&sort=za");
  await page.getByRole("link", { name: "Resume thread" }).press("Enter");
  await page.getByRole("link", { name: "Published story" }).press("Enter");
  await page.getByRole("link", { name: "Back to Stories" }).press("Enter");
  await expect(page).toHaveURL(/product\?status=approved&sort=za$/);
  currentRevision = "c".repeat(40);
  await page.goto(`/rubix/artifacts/${activeThread.storyPath}`);
  await validation.click();
  const validationRequest = page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      request.url().endsWith("/analysis-sessions"),
  );
  await page.getByRole("button", { name: "Validate with AI" }).click();
  expect((await validationRequest).postDataJSON()).toMatchObject({
    origin: { kind: "artifact", artifactId: "story-cube" },
    expectedContextRevision: currentRevision,
  });
  await expect(
    page.getByText(
      "Context changed. Reopen the current story before validating it.",
    ),
  ).toBeVisible();
  await expect(
    page.getByText("No validation has run for this revision."),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Continue in worktree" }),
  ).toHaveCount(0);
  await expect(
    page.getByText("Published", { exact: true }).first(),
  ).toBeVisible();
  await expect(page.getByText("Validated", { exact: true })).toHaveCount(0);
  currentRevision = "d".repeat(40);
  await page.goto("/rubix/product");
  await expect(
    page.getByRole("link", { name: "PR #6", exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Open story", exact: true }).click();
  for (const number of [6, 7]) {
    await expect(
      page.getByRole("link", {
        name: `PR #${number}: Cube implementation ${number}`,
      }),
    ).toBeVisible();
  }
});

test("workbench docks command approvals above the composer and collapses queued and expired commands", async ({
  page,
}) => {
  const workspaceId = "7a2be443-babb-4f19-ad45-8d2d18713034";
  const userId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const sessionId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const now = Date.now();
  const futureExpiry = new Date(now + 15 * 60_000).toISOString();
  const pastExpiry = new Date(now - 15 * 60_000).toISOString();
  const createdAt = new Date(now - 60_000).toISOString();
  const thread = {
    id: "11111111-1111-4111-8111-111111111111",
    number: 1,
    title: "Implement: Move cube color selection into settings menu",
    status: "active",
    branch: "concord/impl-move-cube-color",
    baseBranch: "main",
    updatedAt: createdAt,
  };

  function makeReceipt(
    id: string,
    executable: string,
    args: string[],
    status: string,
    expiresAt: string | null,
  ) {
    return {
      id,
      requestedByUserId: userId,
      generation: 1,
      digest: "a".repeat(64),
      status,
      createdAt,
      completedAt: null,
      request: {
        version: "command-request-v1",
        workspaceId,
        analysisSessionId: sessionId,
        attemptId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        commandRequestId: id,
        generation: 1,
        command: { executable, arguments: args, workingDirectory: "." },
        sources: [],
        network: "none",
        secrets: [],
        limits: {
          wallTimeMs: 60000,
          cpuMs: 60000,
          memoryBytes: 536870912,
          outputBytes: 65536,
          workspaceBytes: 536870912,
          maxProcesses: 32,
        },
        resultContractVersion: "command-result-v1",
      },
      decision: {
        id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        policy: {
          outcome: "approval_required",
          ruleId: "sandboxed-command",
          policyVersion: "v1",
          reason: "Requires approval",
        },
        limits: {
          wallTimeMs: 60000,
          cpuMs: 60000,
          memoryBytes: 536870912,
          outputBytes: 65536,
          workspaceBytes: 536870912,
          maxProcesses: 32,
        },
        expiresAt,
      },
      review: null,
      execution: null,
      audit: [],
    };
  }

  let commands = [
    makeReceipt(
      "10000000-0000-4000-8000-000000000001",
      "node",
      ["--test"],
      "waiting_for_approval",
      futureExpiry,
    ),
    makeReceipt(
      "10000000-0000-4000-8000-000000000002",
      "node",
      ["--test", "test/cube.test.mjs"],
      "execution_queued",
      null,
    ),
    makeReceipt(
      "10000000-0000-4000-8000-000000000003",
      "git",
      ["diff", "--check"],
      "execution_queued",
      null,
    ),
    makeReceipt(
      "10000000-0000-4000-8000-000000000004",
      "node",
      ["--check", "src/main.mjs"],
      "review_expired",
      pastExpiry,
    ),
    makeReceipt(
      "10000000-0000-4000-8000-000000000005",
      "pnpm",
      ["test"],
      "failed",
      null,
    ),
    makeReceipt(
      "10000000-0000-4000-8000-000000000006",
      "pnpm",
      ["test"],
      "completed",
      null,
    ),
  ];
  let approvedCommandId: string | null = null;

  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    async (route) => {
      const path = new URL(route.request().url()).pathname.replace(
        /\/workbench\/threads\/1$/,
        `/workbench/threads/${thread.id}`,
      );
      if (path.endsWith("/stream")) return route.fulfill({ status: 204 });
      if (path.endsWith("/approve") && route.request().method() === "POST") {
        approvedCommandId = commands[0]!.id;
        commands = commands.map((cmd, idx) =>
          idx === 0 ? { ...cmd, status: "execution_queued" } : cmd,
        );
        return route.fulfill({
          json: {
            review: {
              id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
              commandId: approvedCommandId,
              policyDecisionId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
              commandDigest: "a".repeat(64),
              reviewerUserId: userId,
              outcome: "approved",
              note: "",
              decidedAt: new Date().toISOString(),
            },
          },
        });
      }
      const responses: Record<string, unknown> = {
        "/api/account/theme": { themePreference: "system" },
        "/api/session": {
          user: {
            id: userId,
            name: "Engineer",
            email: "eng@example.com",
            themePreference: "system",
          },
        },
        "/api/workspaces": [
          {
            id: workspaceId,
            name: "Rubix",
            slug: "rubix",
            roles: ["engineer"],
            actions: ["engineering.use"],
            capabilities: ["core", "product", "delivery"],
          },
        ],
        [`/api/workspaces/${workspaceId}/artifacts`]: { artifacts: [] },
        [`/api/workspaces/${workspaceId}/workbench/threads`]: [thread],
        [`/api/workspaces/${workspaceId}/analysis-sessions`]: { sessions: [] },
        [`/api/workspaces/${workspaceId}/workbench/threads/${thread.id}`]: {
          thread,
          view: {
            busy: false,
            items: [
              ...["failed", "completed", "policy_denied"].flatMap(
                (status, idx) => [
                  {
                    id: `call-${idx}`,
                    kind: "tool_call",
                    toolName: "request_command",
                    toolCallId: `test-${idx}`,
                    text: JSON.stringify({
                      executable: "pnpm",
                      arguments: [idx === 2 ? "publish" : "test"],
                    }),
                  },
                  {
                    id: `result-${idx}`,
                    kind: "tool_result",
                    toolName: "request_command",
                    toolCallId: `test-${idx}`,
                    isError: status !== "completed",
                    text: `commandId: cmd-${idx}\nstatus: ${status}${idx === 0 ? "\nexitCode: 1\n\nstdout:\nExpected blue, received red" : ""}`,
                  },
                ],
              ),
              {
                id: "m-1",
                kind: "assistant",
                text: "I updated the cube color settings. Tests passed on retry.",
              },
            ],
            activeTools: [],
            pendingQuestions: [],
            queuedInputs: 0,
          },
          diff: { changedFiles: [], diff: "" },
          commands,
        },
      };
      await route.fulfill({ json: responses[path] ?? [] });
    },
  );

  await page.goto("/rubix/workbench/1");

  const dock = page.locator('[data-slot="composer-command-dock"]');
  const approvalBanner = dock.locator('[data-slot="composer-approval-banner"]');
  const commandsStrip = dock.locator('[data-slot="composer-commands-strip"]');
  const composer = page.getByPlaceholder(
    "Resolve this approval request to continue",
  );

  await expect(approvalBanner).toBeVisible();
  await expect(approvalBanner).toContainText("Command approval");
  await expect(
    approvalBanner.locator('[data-approval-detail="complete"]'),
  ).toHaveText("node --test");

  // Dock sits at the bottom directly above the composer, below the conversation transcript.
  const transcriptBox = await page
    .getByText("I updated the cube color settings")
    .boundingBox();
  const approvalBox = await approvalBanner.boundingBox();
  const composerBox = await composer.boundingBox();
  expect(transcriptBox).not.toBeNull();
  expect(approvalBox).not.toBeNull();
  expect(composerBox).not.toBeNull();
  expect(approvalBox!.y).toBeGreaterThan(transcriptBox!.y);
  expect(approvalBox!.y).toBeLessThan(composerBox!.y);

  const stripToggle = commandsStrip.getByRole("button", {
    name: "5 commands · 2 queued",
  });
  await expect(stripToggle).toHaveAttribute("aria-expanded", "false");
  await expect(commandsStrip.getByText("git diff --check")).toHaveCount(0);

  await stripToggle.click();
  await expect(stripToggle).toHaveAttribute("aria-expanded", "true");
  await expect(commandsStrip.getByText("git diff --check")).toBeVisible();
  await expect(
    commandsStrip.getByText("pnpm test", { exact: true }),
  ).toHaveCount(2);
  await expect(
    commandsStrip.getByText("Failed", { exact: true }),
  ).toBeVisible();

  const trace = page.getByRole("button", {
    name: "Requested 3 commands 2 failed",
  });
  await expect(trace).toHaveAttribute("aria-expanded", "false");
  await trace.click();
  await expect(trace.locator('[data-status="error"]')).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /pnpm publish · Policy denied/ }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: /pnpm test · Exited with code 1/ })
    .click();
  await expect(
    page.getByText("Expected blue, received red", { exact: false }),
  ).toBeVisible();
  await trace.click();

  await approvalBanner.getByRole("button", { name: "Details" }).click();
  await expect(page.getByRole("dialog")).toContainText("Isolated command");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // Approving inline submits the decision and collapses the approval banner.
  await approvalBanner.getByRole("button", { name: "Approve" }).click();
  await expect
    .poll(() => approvedCommandId)
    .toBe("10000000-0000-4000-8000-000000000001");
  await expect(approvalBanner).toHaveCount(0);
  await expect(
    commandsStrip.getByRole("button", { name: "6 commands · 3 queued" }),
  ).toBeVisible();
});
