import { expect, test } from "@playwright/test";
import { issueStream } from "./issue-stream";

test("participants follow separate child outcomes and reopen a cancelled wait", async ({
  page,
  browser,
}, testInfo) => {
  const peer = await browser.newPage({
    viewport: page.viewportSize(),
    colorScheme: "dark",
    reducedMotion: "reduce",
  });
  const workspaceId = crypto.randomUUID();
  const owner = crypto.randomUUID();
  const root = `/api/workspaces/${workspaceId}/workbench/threads`;
  const threads = [
    "Review checkout",
    "Check tax",
    "Review discounts",
    "Check rounding",
  ].map((title, index) => ({
    id: crypto.randomUUID(),
    number: index + 1,
    title,
    status: "active",
    branch: `checkout-${index}`,
    baseBranch: "main",
    updatedAt: new Date().toISOString(),
  }));
  const parentId = threads[0]!.id;
  const story = {
    id: crypto.randomUUID(),
    title: "Checkout",
    path: "stories/checkout.md",
  };
  const threadSummaries = threads.map((thread) => ({
    ...thread,
    storyArtifactId: thread.id === parentId ? story.id : null,
    parentThreadId:
      thread.number === 2 || thread.number === 3 ? parentId : null,
  }));
  const parent = threadSummaries[0]!;
  const deadline = new Date(Date.now() + 60000).toISOString();
  const waits = threads.slice(1).map((child) => ({
    id: crypto.randomUUID(),
    childNumber: child.number,
    childTitle: child.title,
    purpose: `Verify invoice line ${child.number}`,
    actorId: owner,
    actorName: "Alex",
    deadline,
  }));
  const outcomes = new Map<number, string>();
  const lifecycle = {
    id: crypto.randomUUID(),
    label: "activity on billing/web PR #8",
    actorId: owner,
    actorName: "Alex",
    deadline,
  };
  let cancelled = false;
  let missingJournal = false;
  const participants = [page, peer];
  const streams = await Promise.all(
    participants.map((p) => issueStream(p, "/stream")),
  );
  const update = () =>
    Promise.all(streams.map((send) => send("thread_updated")));
  for (const participant of participants) {
    const user =
      participant === page
        ? { id: owner, name: "Alex" }
        : { id: crypto.randomUUID(), name: "Jo" };
    await participant.route(/^https?:\/\/[^/]+\/api\//, async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (
        path === `${root}/${parent.id}/waits/${lifecycle.id}/cancel` &&
        route.request().method() === "POST"
      ) {
        cancelled = true;
        await route.fulfill({ json: { cancelled } });
        await update();
        return;
      }
      if (
        path === `${root}/${parent.id}/waits/${waits[1]!.id}/cancel` &&
        route.request().method() === "POST"
      ) {
        outcomes.set(3, "Cancelled");
        await route.fulfill({ json: { cancelled: true } });
        await update();
        return;
      }
      const thread = threadSummaries.find(
        (t) => path === `${root}/${t.number}` || path === `${root}/${t.id}`,
      );
      const responses: Record<string, unknown> = {
        "/api/account/theme": { themePreference: "system" },
        "/api/session": {
          user: {
            ...user,
            email: `${user.name}@example.test`,
            themePreference: "system",
          },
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
        [`/api/workspaces/${workspaceId}/artifacts`]: { artifacts: [story] },
        [root]: threadSummaries,
      };
      if (thread)
        responses[path] = {
          thread,
          tasks:
            thread === parent
              ? [
                  ...threads.slice(1).map((child) => ({
                    id: child.id,
                    kind: child.number === 4 ? "Run" : "child",
                    title: child.title,
                    owner: "Alex",
                    updatedAt: child.updatedAt,
                    threadNumber: child.number,
                    state:
                      child.number === 4
                        ? "Waiting for input"
                        : outcomes.get(child.number) === "Finished"
                          ? "Completed"
                          : "Running",
                    answeredBy:
                      outcomes.get(child.number) === "Finished"
                        ? "Jo"
                        : undefined,
                  })),
                  {
                    id: lifecycle.id,
                    kind: "watch",
                    title: lifecycle.label,
                    pullRequestUrl: "https://forgejo.test/billing/web/pulls/8",
                    state: cancelled ? "Cancelled" : "Running",
                    owner: "Alex",
                    updatedAt: parent.updatedAt,
                    detail: cancelled ? "Cancelled by Jo" : undefined,
                  },
                ]
              : [],
          activeWaits:
            thread === parent
              ? [
                  {
                    ...lifecycle,
                    ...(cancelled
                      ? { outcome: "Cancelled", cancelledBy: "Jo" }
                      : {}),
                  },
                  ...waits.map((wait) => ({
                    ...wait,
                    deliveryStatus:
                      missingJournal && wait.childNumber === 4
                        ? "missing_journal"
                        : undefined,
                    outcome: outcomes.get(wait.childNumber),
                    cancelledBy:
                      outcomes.get(wait.childNumber) === "Cancelled"
                        ? "Jo"
                        : undefined,
                  })),
                ]
              : [],
          view: {
            busy: thread.number === 3,
            items: [],
            activeTools: [],
            streamingText: thread.number === 3 ? "Checking discounts" : "",
            queuedInputs: 0,
            pendingQuestions:
              thread.number === 4
                ? [
                    {
                      taskId: "1",
                      createdAt: thread.updatedAt,
                      questions: [
                        {
                          id: "round",
                          header: "Rounding",
                          question: "Which rounding rule?",
                          options: [
                            { label: "Round up" },
                            { label: "Nearest" },
                          ],
                        },
                      ],
                    },
                  ]
                : [],
          },
          diff: { changedFiles: [], diff: "" },
        };
      await route.fulfill({ json: responses[path] ?? [] });
    });
    await participant.goto("/billing/workbench/1");
    const sidebar = participant.getByRole("complementary", {
      name: "Stories and threads",
    });
    const railToggle = sidebar.getByRole("button", { name: /^Workbench/ });
    if (testInfo.project.name === "narrow") await railToggle.click();
    await expect(sidebar.getByText("Other", { exact: true })).toBeVisible();
    await expect(
      sidebar.getByRole("button", { name: /Check rounding/ }),
    ).toBeVisible();
    await expect(
      sidebar.getByRole("button", { name: /Check tax|Review discounts/ }),
    ).toHaveCount(0);
    if (testInfo.project.name === "narrow") await railToggle.click();
    const children = participant.getByRole("region", { name: "Child threads" });
    await expect(
      children.getByRole("link", { name: /Check tax/ }),
    ).toHaveAttribute("href", "/billing/workbench/2");
    await participant.screenshot({
      path: testInfo.outputPath(
        participant === page ? "child-threads.png" : "child-threads-dark.png",
      ),
    });
    const summary = participant
      .getByText("Shared tasks", { exact: false })
      .first();
    await summary.press("Enter");
    const tasks = participant.getByRole("list", { name: "Shared tasks" });
    await expect(tasks).toContainText("Waiting for input");
    await expect(tasks.getByRole("link", { name: /PR #8/ })).toHaveAttribute(
      "href",
      "https://forgejo.test/billing/web/pulls/8",
    );
    await expect(tasks.getByRole("link", { name: /Check tax/ })).toHaveCount(0);
    await participant.screenshot({
      path: testInfo.outputPath(
        participant === page ? "tasks.png" : "tasks-dark.png",
      ),
    });
    await summary.press("Space");
    await expect(tasks).toBeHidden();
    await expect(
      participant.getByRole("button", { name: "Cancel wait" }),
    ).toHaveCount(4);
    await expect(
      participant.getByText(`Waiting for ${lifecycle.label}`, { exact: false }),
    ).toBeVisible();
    for (const wait of waits) {
      const row = participant.getByRole("group", {
        name: `Wait for thread #${wait.childNumber}`,
      });
      await expect(row).toContainText(wait.childTitle);
      await expect(row).toContainText(wait.purpose);
      await expect(row).toContainText("Alex");
      await expect(row.locator("time")).toHaveAttribute("datetime", deadline);
    }
  }
  await page.screenshot({ path: testInfo.outputPath("waits.png") });
  await peer.screenshot({ path: testInfo.outputPath("waits-dark.png") });
  await peer
    .getByRole("group", { name: lifecycle.label })
    .getByRole("button", { name: "Cancel wait" })
    .click();
  for (const p of participants)
    await expect(p.getByRole("group", { name: lifecycle.label })).toContainText(
      "Cancelled by Jo",
    );
  missingJournal = true;
  await update();
  await expect(peer.getByText(/Concord retries automatically/)).toBeVisible();
  missingJournal = false;
  outcomes.set(4, "Needs input");
  await update();
  await expect(peer.getByText("Needs input", { exact: true })).toBeVisible();
  await peer
    .getByRole("group", { name: "Wait for thread #3" })
    .getByRole("button", { name: "Cancel wait" })
    .click();
  for (const p of participants)
    await expect(
      p.getByRole("group", { name: "Wait for thread #3" }),
    ).toContainText("Cancelled by Jo");
  for (const p of participants)
    await p.getByText("Shared tasks", { exact: false }).first().press("Enter");
  outcomes.set(2, "Finished");
  await update();
  for (const p of participants) {
    await expect(p.getByText("Finished", { exact: true })).toBeVisible();
    const children = p.getByRole("region", { name: "Child threads" });
    await expect(children).toContainText("Answered by Jo");
    await p.reload();
    await p.getByText("Shared tasks", { exact: false }).first().press("Enter");
    const tasks = p.getByRole("list", { name: "Shared tasks" });
    await expect(children).toContainText("Answered by Jo");
    await expect(tasks).toContainText("Cancelled by Jo");
    for (const [number, status] of outcomes) {
      const row = p.getByRole("group", { name: `Wait for thread #${number}` });
      await expect(row).toContainText(
        number === 3 ? "Cancelled by Jo" : status,
      );
      await expect(row.getByRole("link")).toHaveAttribute(
        "href",
        `/billing/workbench/${number}`,
      );
    }
    await expect(p.getByRole("button", { name: "Cancel wait" })).toHaveCount(0);
  }
  await peer
    .getByRole("region", { name: "Child threads" })
    .getByRole("link", { name: /Review discounts/ })
    .click();
  await expect(peer.getByText("Checking discounts")).toBeVisible();
  await peer.getByRole("link", { name: "Parent: Review checkout" }).click();
  await expect(
    peer.getByRole("region", { name: "Child threads" }),
  ).toBeVisible();
  await page
    .getByRole("group", { name: "Wait for thread #4" })
    .getByRole("link")
    .click();
  await expect(page.getByText("Which rounding rule?")).toBeVisible();
  await peer.close();
});
