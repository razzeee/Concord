import { expect, test } from "@playwright/test";

for (const colorScheme of ["light", "dark"] as const) {
  test(`Workbench composer keeps attachments and typed skills in ${colorScheme}`, async ({
    page,
  }, info) => {
    const workspaceId = crypto.randomUUID();
    const root = `/api/workspaces/${workspaceId}/workbench/threads`;
    const thread = {
      id: crypto.randomUUID(),
      number: 1,
      title: "Plan the checkout release",
      status: "active",
      branch: "main",
      baseBranch: "main",
      permissionMode: "supervised",
      updatedAt: new Date().toISOString(),
    };
    const detail = {
      thread,
      commands: [],
      view: {
        busy: false,
        items: [],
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
    await page.route(/^https?:\/\/[^/]+\/api\//, async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/stream")) return route.fulfill({ status: 204 });
      return route.fulfill({ json: responses[path] ?? [] });
    });
    await page.goto("/billing/workbench/1");

    const composer = page.getByPlaceholder(/Ask a follow-up/);
    const attach = page.getByRole("button", { name: "Attach files" });
    await expect(composer).toBeVisible();
    await expect(attach).toBeVisible();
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

    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      attach.click(),
    ]);
    expect(chooser.isMultiple()).toBe(true);
  });
}
