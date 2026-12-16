import { checkModelPicker, models } from "./model-picker";
import { expect, test } from "@playwright/test";
import { issueStream } from "./issue-stream";

for (const colorScheme of ["light", "dark"] as const) {
  test(`Workbench composer keeps attachments and typed skills in ${colorScheme}`, async ({
    page,
  }, info) => {
    const workspaceId = crypto.randomUUID();
    const root = `/api/workspaces/${workspaceId}/workbench/threads`;
    const thread = {
      id: crypto.randomUUID(),
      number: 1,
      title: "Reconcile refund deadlines across checkout and customer emails",
      status: "active",
      branch: "fix/refund-confirmation",
      baseBranch: "main",
      permissionMode: "supervised",
      updatedAt: new Date().toISOString(),
    };
    const detail = {
      thread,
      commands: [],
      view: {
        busy: false,
        items: [
          {
            id: "release-plan",
            kind: "assistant",
            text: "Check the payment gateway before release.\n\n".repeat(30),
          },
          { id: "question", kind: "user", text: "Which dates disagree?" },
          {
            id: "answer",
            kind: "assistant",
            text: "The refund window is 30 days in the requirement and 60 days at checkout. Which should customers see?",
          },
        ],
        activeTools: [],
        streamingText: "",
        queuedInputs: 0,
        pendingQuestions: [],
      },
      diff: { changedFiles: [], diff: "" },
    };
    const responses: Record<string, unknown> = {
      "/api/session": {
        user: { id: "sam", name: "Sam", themePreference: "system" },
      },
      "/api/workspaces": [
        {
          id: workspaceId,
          slug: "billing",
          name: "Billing",
          roles: ["engineer"],
          actions: ["workspace.view", "engineering.use"],
          capabilities: ["core"],
        },
      ],
      [root]: [
        thread,
        {
          ...thread,
          id: crypto.randomUUID(),
          number: 2,
          title: "Check retries",
        },
      ],
      [`${root}/1`]: detail,
      [`${root}/${thread.id}`]: detail,
      [`/api/workspaces/${workspaceId}/agents/models`]: [
        {
          agentId: "test-agent",
          name: "Test provider",
          provider: "openai",
          defaultModel: "gpt-6.2-sol-us",
          models,
        },
      ],
      [`${root}/${thread.id}/skills`]: [
        {
          id: "invoice-review",
          name: "Invoice review",
          description: "Check invoice references.",
          source: "workspace",
          path: null,
        },
      ],
    };
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await issueStream(page, "/stream");
    await page.route(/^https?:\/\/[^/]+\/api\//, async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/stream")) return route.fulfill({ status: 204 });
      if (path.endsWith("/messages"))
        return route.fulfill({
          status: 202,
          json: { submissionId: "summary", mode: "follow-up" },
        });
      return route.fulfill({ json: responses[path] ?? [] });
    });
    await page.goto("/billing/workbench/1");

    const composer = page.getByPlaceholder(/Ask a follow-up/);
    const attach = page.getByRole("button", { name: "Attach files" });
    await expect(composer).toBeVisible();
    await expect(attach).toBeVisible();
    await expect(attach).toBeInViewport({ ratio: 1 });
    if (info.project.name === "narrow") {
      const original = page.viewportSize()!;
      const model = page.getByRole("button", {
        name: "Model: gpt-6.2-sol-us",
      });
      await expect(model).toBeVisible();
      await composer.fill(
        "Use the published policy.\nUpdate the checkout copy.",
      );
      for (const height of [740, 480]) {
        await page.setViewportSize({ width: 375, height });
        await expect(page.getByText("Which dates disagree?")).toBeInViewport({
          ratio: 1,
        });
        await expect(page.getByText(/The refund window/)).toBeInViewport({
          ratio: 1,
        });
        await expect(
          page.getByRole("button", { name: "Send message" }),
        ).toBeInViewport({ ratio: 1 });
      }
      const permissions = page.getByRole("button", {
        name: "Permissions: Supervised",
      });
      expect(
        await model.evaluate((el) => el.getBoundingClientRect().right),
      ).toBeLessThanOrEqual(
        await permissions.evaluate((el) => el.getBoundingClientRect().left),
      );
      const details = page.getByRole("button", { name: "Thread details" });
      const branch = page.locator("header").getByText(thread.branch);
      await details.press("Enter");
      await expect(branch).toBeVisible();
      await details.press("Space");
      await expect(branch).toBeHidden();
      await expect(page.getByText("Which dates disagree?")).toBeInViewport({
        ratio: 1,
      });
      await composer.fill("Check retries\n".repeat(36));
      const send = page.getByRole("button", { name: "Send message" });
      for (const height of [480, 740]) {
        await page.setViewportSize({ width: 375, height });
        for (const expanded of [true, false]) {
          if (height === 480) await details.click();
          else await details.press("Enter");
          await expect(details).toHaveAttribute(
            "aria-expanded",
            String(expanded),
          );
          await expect(page.getByText(/The refund window/)).toBeInViewport({
            ratio: 1,
          });
          await composer.focus();
          for (const control of [model, permissions, attach, send]) {
            await page.keyboard.press("Tab");
            await expect(control).toBeFocused();
            await expect(control).toBeInViewport({ ratio: 1 });
            const box = (await control.boundingBox())!;
            expect(box.y + box.height + 4).toBeLessThanOrEqual(height);
          }
          await expect(details).toBeInViewport({ ratio: 1 });
        }
      }
      await page.setViewportSize(original);
      await composer.fill("");
    }
    const suggestions = page.getByRole("button", { name: "Suggested prompts" });
    await suggestions.press("Enter");
    await expect(
      page.getByRole("menuitem", { name: "Run tests and fix any failures" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(suggestions).toBeFocused();
    await composer.fill("Check retries\n".repeat(36));
    await expect(
      page.getByRole("button", { name: "Send message" }),
    ).toBeInViewport({ ratio: 1 });
    await expect(
      page.locator('[data-slot="message-scroller-viewport"]'),
    ).toBeInViewport();
    for (const prefix of ["$", "@"]) {
      await composer.fill(`${prefix}unknown`);
      await expect(page.getByRole("listbox")).toBeVisible();
      await composer.press("Tab");
      await expect(composer).not.toBeFocused();
      await expect(page.getByRole("listbox")).toBeHidden();
    }
    await composer.fill("$invoice");
    await composer.press("Shift+Tab");
    await expect(composer).not.toBeFocused();
    await expect(page.getByRole("listbox")).toBeHidden();
    await composer.fill("$invoice");
    await expect(
      page.getByRole("option", { name: /invoice-review/ }),
    ).toBeVisible();
    await composer.press("Tab");
    await expect(composer).toHaveValue("$invoice-review ");
    await composer.clear();

    await expect(
      page.getByRole("button", { name: "Tools", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Add context from another thread" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Insert skill" }),
    ).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("composer.png") });

    await suggestions.press("Enter");
    await page.keyboard.press("End");
    const summary = "Summarize what changed so far";
    await expect(page.getByRole("menuitem", { name: summary })).toBeFocused();
    const [submission] = await Promise.all([
      page.waitForRequest(`${root}/${thread.id}/messages`),
      page.keyboard.press("Enter"),
    ]);
    expect(submission.postDataJSON()).toMatchObject({
      content: summary,
      mode: "follow-up",
    });

    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      attach.click(),
    ]);
    expect(chooser.isMultiple()).toBe(true);
    if (info.project.name === "narrow")
      await page.setViewportSize({ width: 375, height: 480 });
    await checkModelPicker(page);
  });
}
