import { expect, test } from "@playwright/test";
import { issueStream } from "./issue-stream";

test("participants share the PR order and see stale guides", async ({
  page,
  browser,
}, info) => {
  const peer = await browser.newPage({
    viewport: page.viewportSize(),
    colorScheme: "dark",
    reducedMotion: "reduce",
  });
  const workspaceId = crypto.randomUUID();
  const root = `/api/workspaces/${workspaceId}/workbench/threads`;
  const thread = {
    id: crypto.randomUUID(),
    number: 1,
    title: "Review checkout",
    status: "active",
    branch: "checkout",
    baseBranch: "main",
    applicationConnectionId: crypto.randomUUID(),
    applicationSourceGeneration: 1,
    pullRequestNumber: 8,
    pullRequestUrl: "https://forge.test/billing/checkout/pulls/8",
    updatedAt: new Date().toISOString(),
  };
  let version = 0;
  let numbers = [8];
  let stale = false;
  let guided = false;
  let unavailable: string | null = null;
  const pullRequestsUrl = "https://forge.test/billing/checkout/pulls";
  const participants = [page, peer];
  const streams = await Promise.all(
    participants.map((p) => issueStream(p, "/stream")),
  );
  const update = () =>
    Promise.all(streams.map((send) => send("thread_updated")));
  for (const p of participants) {
    const user = {
      id: crypto.randomUUID(),
      name: p === page ? "Alex" : "Jo",
      themePreference: "system",
    };
    await p.route(/^https?:\/\/[^/]+\/api\//, async (route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      if (path === `${root}/${thread.id}/pr-stack`) {
        if (req.method() === "POST") {
          const edit = req.postDataJSON();
          expect(edit.version).toBe(version);
          if (edit.numbers) numbers = edit.numbers;
          else {
            expect(edit.guideNumber).toBe(8);
            guided = true;
            stale = false;
          }
          version++;
        }
        await route.fulfill({
          json: {
            repository: "billing/checkout",
            pullRequestsUrl,
            unavailable,
            version,
            items: numbers.map((number) => ({
              number,
              title:
                number === 8
                  ? "Validate checkout permissions"
                  : "Add receipt export",
              url: `${pullRequestsUrl}/${number}`,
              unavailable: null,
              stale: number === 8 && stale,
              needsRecheck:
                number === 8 && guided
                  ? [{ id: "f", title: "Missing account check" }]
                  : [],
              guide:
                number === 8 && guided
                  ? {
                      base: "d05ef00d",
                      head: "a710bd07",
                      files: [
                        {
                          path: "src/checkout.ts",
                          changes: 32,
                          reason: "Open finding",
                        },
                      ],
                    }
                  : null,
            })),
          },
        });
        if (req.method() === "POST") await update();
        return;
      }
      const detail = {
        thread,
        linkedPullRequests: numbers.map((number) => ({
          number,
          url: `${pullRequestsUrl}/${number}`,
        })),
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
        "/api/account/theme": { themePreference: "system" },
        "/api/session": { user },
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
        [root]: [thread],
        [`/api/workspaces/${workspaceId}/pull-requests`]: { pullRequests: [] },
        [`${root}/1`]: detail,
        [`${root}/${thread.id}`]: detail,
      };
      await route.fulfill({ json: responses[path] ?? [] });
    });
    await p.goto("/billing/workbench/1");
    await expect(
      p.getByRole("link", { name: "PR #8", exact: true }),
    ).toHaveAttribute("href", thread.pullRequestUrl);
    await expect(p.getByRole("button", { name: /linked PRs/ })).toHaveCount(0);
  }
  const threadActions = page.getByRole("button", { name: "Thread actions" });
  await threadActions.click();
  await page.getByRole("menuitem", { name: "Linked pull requests" }).click();
  await page.getByLabel("PR number").fill("9");
  await page.getByLabel("PR number").press("Enter");
  await peer.getByRole("button", { name: "2 linked PRs" }).click();
  await expect(
    peer.getByRole("dialog", { name: "Linked pull requests" }),
  ).toBeVisible();
  await peer.getByRole("button", { name: "Move PR #9 up" }).click();
  await expect(
    page.getByRole("dialog").getByRole("link").first(),
  ).toContainText("#9");
  const first = peer.getByRole("dialog").getByRole("link").first();
  const handle = page.getByRole("button", {
    name: "Reorder PR #9",
    exact: true,
  });
  await handle.dragTo(
    page.getByRole("button", { name: "Reorder PR #8", exact: true }),
    {
      steps: 20,
    },
  );
  await expect(first).toContainText("#8");
  const keyboardHandle = peer.getByRole("button", {
    name: "Reorder PR #9",
    exact: true,
  });
  await keyboardHandle.press("Space");
  await expect(keyboardHandle).toHaveAttribute("aria-pressed", "true");
  await peer.keyboard.press("ArrowUp");
  await expect(first).toContainText("#9");
  await peer.keyboard.press("Space");
  await expect(
    page.getByRole("dialog").getByRole("link").first(),
  ).toContainText("#9");
  await page.getByRole("button", { name: "Request guide for PR #8" }).click();
  await expect(peer.getByText("src/checkout.ts")).toBeVisible();
  stale = true;
  await update();
  for (const p of participants) {
    await expect(p.getByText("Stale guide")).toBeVisible();
    await expect(p.getByText(/Missing account check/)).toBeVisible();
    await p.screenshot({
      path: info.outputPath(p === page ? "stack.png" : "stack-dark.png"),
    });
  }
  await peer.getByRole("button", { name: "Refresh guide for PR #8" }).click();
  await expect(page.getByText("Stale guide")).toHaveCount(0);
  await page.getByRole("button", { name: "Unlink PR #9" }).click();
  await expect(peer.getByRole("dialog").getByRole("link")).toHaveCount(1);
  unavailable = "Pull requests are disabled for this repository.";
  await update();
  await expect(peer.getByText(unavailable)).toBeVisible();
  await expect(
    peer.getByRole("link", { name: "Open on forge" }),
  ).toHaveAttribute("href", pullRequestsUrl);
  await expect(
    peer.getByRole("button", { name: "Refresh guide for PR #8" }),
  ).toBeDisabled();
  unavailable = null;
  await update();
  await expect(
    peer.getByRole("button", { name: "Refresh guide for PR #8" }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(threadActions).toBeFocused();
  await peer.getByRole("button", { name: "Close", exact: true }).click();
  await expect(
    peer.getByRole("link", { name: "PR #8", exact: true }),
  ).toBeVisible();
  await expect(peer.getByRole("button", { name: "2 linked PRs" })).toHaveCount(
    0,
  );
  await peer.close();
});
