import { expect, test } from "@playwright/test";
import { issueStream } from "./issue-stream";

test("preview a finding and refresh after the source changes", async ({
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
    applicationConnectionId: crypto.randomUUID(),
    updatedAt: new Date().toISOString(),
  };
  const source = {
    ...thread,
    id: crypto.randomUUID(),
    number: 2,
    title: "Review checkout retries",
  };
  const linkId = `7.${"a".repeat(64)}`;
  const text = "Reuse the payment reference when a request times out.";
  const summary = `Excerpts from thread #2:\n\nFinding by Jo:\n${text}\n/billing/workbench/2?message=${linkId}`;
  let stale = true;
  await page.route(/^https?:\/\/[^/]+\/api\//, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/stream")) return route.fulfill({ status: 204 });
    if (path === `${root}/${thread.id}/imports`) {
      const body = route.request().postDataJSON();
      expect(body.sourceThreadId).toBe(source.id);
      if (body.digest && stale) {
        stale = false;
        return route.fulfill({
          status: 409,
          json: {
            error: {
              code: "stale_import",
              message: "The selection changed. Preview it again.",
            },
          },
        });
      }
      if (body.digest) expect(body.messages).toEqual([linkId]);
      return route.fulfill({
        json: {
          items: [{ speaker: "Jo", linkId, text, finding: true }],
          summary: body.messages.length ? summary : "",
          digest: "b".repeat(64),
          imported: Boolean(body.digest),
        },
      });
    }
    const detail = {
      thread,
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
    const data: Record<string, unknown> = {
      "/api/session": {
        user: { id: "sam", name: "Sam", themePreference: "system" },
      },
      "/api/workspaces": [
        {
          id: workspaceId,
          slug: "billing",
          name: "Billing",
          roles: ["engineer"],
          actions: ["engineering.use", "delivery.use"],
          capabilities: ["core", "delivery"],
        },
      ],
      [root]: [thread, source],
      [`${root}/1`]: detail,
      [`${root}/${thread.id}`]: detail,
    };
    return route.fulfill({ json: data[path] ?? [] });
  });
  const sendUpdate = await issueStream(page, "/stream");
  await page.goto("/billing/workbench/1");
  await expect(page.getByRole("button", { name: "PR stack" })).toBeVisible();
  const importMessages = page.getByRole("button", {
    name: "Import messages",
    exact: true,
  });
  await sendUpdate("thread_updated");
  await expect(importMessages).toHaveCount(1);
  await importMessages.click();
  await page.getByLabel("Source thread").selectOption(source.id);
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("checkbox")).toBeVisible();
  await page.screenshot({ path: info.outputPath("selection.png") });
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    await dialog.getByRole("checkbox", { name: /Jo/ }).press("Space");
    await dialog.getByRole("button", { name: "Preview summary" }).click();
    await expect(
      dialog.getByRole("link", { name: "Open source message" }),
    ).toHaveAttribute("href", `/billing/workbench/2?message=${linkId}`);
    await page.screenshot({ path: info.outputPath(`import-${scheme}.png`) });
    await dialog.getByRole("button", { name: "Import summary" }).click();
    if (scheme === "light") {
      await expect(dialog.getByRole("alert")).toContainText(
        "selection changed",
      );
      await dialog.getByRole("button", { name: "Reload messages" }).click();
    }
  }
  await expect(dialog).toHaveCount(0);
});
