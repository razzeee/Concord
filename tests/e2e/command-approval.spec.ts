import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { createServer, request as forwardRequest } from "node:http";

test.skip(
  !process.env.COMMAND_UI_TEST,
  "Requires the command-analysis worker and two configured test accounts; does not qualify runtime isolation",
);

for (const action of ["approve", "deny"] as const)
  test(`command ${action} survives reload with reviewer separation`, async ({
    page,
    baseURL,
  }) => {
    const origin = baseURL!,
      password = process.env.BOOTSTRAP_PASSWORD ?? "acceptance-password";
    const requester =
      process.env.BOOTSTRAP_EMAIL ?? "command-requester@example.com";
    const reviewer =
      process.env.COMMAND_REVIEWER_EMAIL ?? "command-reviewer@example.com";
    expect(
      (
        await page.request.post("/api/auth/login", {
          headers: { origin },
          data: { email: requester, password },
        })
      ).ok(),
    ).toBe(true);
    const created = await page.request.post("/api/workspaces", {
      headers: { origin },
      data: {
        name: "Command approval",
        slug: `commands-${crypto.randomUUID()}`,
        capabilities: ["core"],
      },
    });
    expect(created.ok()).toBe(true);
    const workspace = await created.json();
    expect(
      (
        await page.request.post(`/api/workspaces/${workspace.id}/members`, {
          headers: { origin },
          data: { email: reviewer, role: "engineer" },
        })
      ).ok(),
    ).toBe(true);
    const started = await page.request.post(
      `/api/workspaces/${workspace.id}/analysis-sessions`,
      {
        headers: { origin },
        data: {
          origin: {
            kind: "task",
            taskId: "A-long-task-reference-for-narrow-layout-verification",
          },
          instruction: "Analyze the immutable command outcome",
          capabilities: ["core"],
        },
      },
    );
    expect(started.ok()).toBe(true);
    const { session } = await started.json();
    await page.goto(`/workspaces/${workspace.id}/sessions/${session.id}`);
    await expect(
      page.getByRole("status", { name: "Analysis status" }),
    ).toContainText("Waiting for approval", { timeout: 15_000 });
    await expect(
      page.getByRole("button", { name: "Approve command" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Cancel analysis" }),
    ).toBeVisible();
    expect(
      (
        await page.request.post("/api/auth/login", {
          headers: { origin },
          data: { email: reviewer, password },
        })
      ).ok(),
    ).toBe(true);
    await page.reload();
    await expect(
      page.getByRole("button", { name: "Approve command" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Cancel analysis" }),
    ).toHaveCount(0);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await page
      .getByLabel("Review note (optional)")
      .fill("Reviewed exact command and fixed limits");
    const displayedDigest = await page
      .getByText("Digest", { exact: true })
      .locator("+ dd")
      .innerText();
    const submission = page.waitForRequest(
      (request) =>
        request.url().endsWith(`/${action}`) && request.method() === "POST",
    );
    await page
      .getByRole("button", {
        name: action === "approve" ? "Approve command" : "Deny command",
      })
      .click();
    expect((await submission).postDataJSON()).toMatchObject({
      expectedDigest: displayedDigest,
    });
    await expect(
      page.getByRole("button", { name: "Approve command" }),
    ).toHaveCount(0);
    if (action === "deny") {
      await expect(
        page.getByRole("status", { name: "Analysis status" }),
      ).toContainText("Completed", { timeout: 15_000 });
      await page.reload();
      await expect(
        page.getByText("review denied", { exact: true }),
      ).toBeVisible();
      await page.getByRole("tab", { name: /^Activity/ }).click();
      await expect(
        page.getByText("Command outcome: review_denied.", { exact: true }),
      ).toBeVisible();
    } else {
      await expect(
        page.getByText(
          "Execution is queued. It cannot start until the runner reports verified isolation capabilities.",
        ),
      ).toBeVisible();
      expect(
        (
          await page.request.post("/api/auth/login", {
            headers: { origin },
            data: { email: requester, password },
          })
        ).ok(),
      ).toBe(true);
      await page.reload();
      await page.getByRole("button", { name: "Cancel analysis" }).click();
      await expect(
        page.getByRole("status", { name: "Analysis status" }),
      ).toContainText("Cancelled");
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  });

async function waitingCommand(
  page: Page,
  owner: APIRequestContext,
  origin: string,
) {
  const password = process.env.BOOTSTRAP_PASSWORD ?? "acceptance-password";
  const requester =
    process.env.BOOTSTRAP_EMAIL ?? "command-requester@example.com";
  const reviewer =
    process.env.COMMAND_REVIEWER_EMAIL ?? "command-reviewer@example.com";
  expect(
    (
      await owner.post("/api/auth/login", {
        headers: { origin },
        data: { email: requester, password },
      })
    ).ok(),
  ).toBe(true);
  const created = await owner.post("/api/workspaces", {
    headers: { origin },
    data: {
      name: "Command boundaries",
      slug: `command-boundaries-${crypto.randomUUID()}`,
      capabilities: ["core"],
    },
  });
  expect(created.ok()).toBe(true);
  const workspace = await created.json();
  expect(
    (
      await owner.post(`/api/workspaces/${workspace.id}/members`, {
        headers: { origin },
        data: { email: reviewer, role: "engineer" },
      })
    ).ok(),
  ).toBe(true);
  const started = await owner.post(
    `/api/workspaces/${workspace.id}/analysis-sessions`,
    {
      headers: { origin },
      data: {
        origin: { kind: "task", taskId: "command-boundary-check" },
        instruction: "Check durable review boundaries",
        capabilities: ["core"],
      },
    },
  );
  expect(started.ok()).toBe(true);
  const { session } = await started.json();
  const detailUrl = `/api/workspaces/${workspace.id}/analysis-sessions/${session.id}`;
  await expect
    .poll(
      async () => (await (await owner.get(detailUrl)).json()).session.status,
      { timeout: 15_000 },
    )
    .toBe("waiting_for_approval");
  const detail = await (await owner.get(detailUrl)).json();
  expect(
    (
      await page.request.post("/api/auth/login", {
        headers: { origin },
        data: { email: reviewer, password },
      })
    ).ok(),
  ).toBe(true);
  return {
    workspaceId: workspace.id as string,
    sessionId: session.id as string,
    commandId: detail.commands[0].id as string,
    digest: detail.commands[0].digest as string,
    events: detail.events as { id: number; sequence: number; type: string }[],
    detailUrl,
    pageUrl: `/workspaces/${workspace.id}/sessions/${session.id}`,
    reviewer,
  };
}

test("a stale browser review is rejected after source movement and refreshes without authority", async ({
  page,
  request,
  baseURL,
}) => {
  const fixture = await waitingCommand(page, request, baseURL!);
  // Keep the old review visible so the POST, not a prior SSE refresh, must reject it.
  await page.route(`**${fixture.detailUrl}/events`, (route) => route.abort());
  await page.goto(fixture.pageUrl);
  await expect(
    page.getByRole("button", { name: "Approve command" }),
  ).toBeVisible();
  const changed = await request.put(
    `/api/workspaces/${fixture.workspaceId}/repositories/context`,
    {
      headers: { origin: baseURL! },
      data: { url: "https://git.example/stale-context.git", ref: "main" },
    },
  );
  expect(changed.ok()).toBe(true);
  await expect
    .poll(
      async () =>
        (await (await request.get(fixture.detailUrl)).json()).session.stale,
    )
    .toBe(true);
  const response = page.waitForResponse((response) =>
    response.url().endsWith(`/commands/${fixture.commandId}/approve`),
  );
  await page.getByRole("button", { name: "Approve command" }).click();
  const rejected = await response;
  expect(rejected.status()).toBe(409);
  expect(await rejected.json()).toMatchObject({
    error: { code: "command_stale" },
  });
  await expect(
    page.getByRole("button", { name: "Approve command" }),
  ).toHaveCount(0);
  await expect(
    page.getByText("Pinned inputs are stale", { exact: true }),
  ).toBeVisible();
  const detail = await (await request.get(fixture.detailUrl)).json();
  expect(detail.commands[0].review).toBeNull();
  expect(detail.commands[0].execution).toBeNull();
});

test("cross-workspace session and review URLs never reveal or approve another workspace's command", async ({
  page,
  request,
  baseURL,
}) => {
  const fixture = await waitingCommand(page, request, baseURL!);
  const other = await (
    await request.post("/api/workspaces", {
      headers: { origin: baseURL! },
      data: {
        name: "Other commands",
        slug: `other-commands-${crypto.randomUUID()}`,
        capabilities: ["core"],
      },
    })
  ).json();
  const forged = `/api/workspaces/${other.id}/analysis-sessions/${fixture.sessionId}`;
  expect((await page.request.get(forged)).status()).toBe(404);
  expect(
    (
      await request.post(`/api/workspaces/${other.id}/members`, {
        headers: { origin: baseURL! },
        data: { email: fixture.reviewer, role: "engineer" },
      })
    ).ok(),
  ).toBe(true);
  const response = page.waitForResponse((response) =>
    response.url().endsWith(forged),
  );
  await page.goto(`/workspaces/${other.id}/sessions/${fixture.sessionId}`);
  expect((await response).status()).toBe(404);
  await expect(
    page.getByRole("button", { name: "Approve command" }),
  ).toHaveCount(0);
  await expect(page.getByText(fixture.digest, { exact: true })).toHaveCount(0);
  const review = await page.request.post(
    `${forged}/commands/${fixture.commandId}/approve`,
    { headers: { origin: baseURL! }, data: {} },
  );
  expect(review.status()).toBe(404);
  expect(
    (await (await request.get(fixture.detailUrl)).json()).commands[0],
  ).toMatchObject({
    status: "waiting_for_approval",
    review: null,
    execution: null,
  });
});

test("SSE reconnect sends Last-Event-ID and replays missed command outcomes once in durable order", async ({
  page,
  request,
  baseURL,
}) => {
  test.setTimeout(45_000);
  const fixture = await waitingCommand(page, request, baseURL!);
  const target = new URL(baseURL!);
  if (target.protocol !== "http:")
    throw new Error(
      "The command reconnect fixture requires the local HTTP test deployment",
    );
  let replayCursor: string | undefined,
    releaseReplay = () => {};
  const replayAllowed = new Promise<void>((resolve) => {
    releaseReplay = resolve;
  });
  // A real HTTP proxy closes the first stream after one complete API event.
  // Native EventSource reconnects over TCP; no event body or cursor is invented.
  const proxy = createServer(async (incoming, outgoing) => {
    const eventStream = incoming.url === `${fixture.detailUrl}/events`;
    const cursor = incoming.headers["last-event-id"];
    if (eventStream && typeof cursor === "string") {
      replayCursor = cursor;
      await replayAllowed;
    }
    const headers = {
      ...incoming.headers,
      host: target.host,
      ...(incoming.headers.origin ? { origin: target.origin } : {}),
    };
    const upstream = forwardRequest(
      new URL(incoming.url!, target),
      { method: incoming.method, headers },
      (response) => {
        response.on("error", () => {
          if (!outgoing.writableEnded) outgoing.destroy();
        });
        outgoing.writeHead(response.statusCode!, response.headers);
        if (eventStream && !cursor) {
          let buffered = "";
          response.setEncoding("utf8");
          response.on("data", (chunk: string) => {
            buffered += chunk;
            const end = buffered.indexOf("\n\n");
            if (end !== -1) {
              outgoing.end(buffered.slice(0, end + 2));
              upstream.destroy();
            }
          });
        } else response.pipe(outgoing);
      },
    );
    upstream.on("error", () => {
      if (!outgoing.writableEnded) outgoing.destroy();
    });
    outgoing.on("close", () => upstream.destroy());
    incoming.pipe(upstream);
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const address = proxy.address();
  if (!address || typeof address === "string")
    throw new Error("Reconnect proxy did not bind");
  const proxyUrl = new URL(baseURL!);
  proxyUrl.port = String(address.port);
  try {
    await page.goto(new URL(fixture.pageUrl, proxyUrl).href);
    await expect(
      page.getByRole("button", { name: "Deny command" }),
    ).toBeVisible();
    await expect
      .poll(() => replayCursor, { timeout: 15_000 })
      .toBe(String(fixture.events[0]!.id));
    // Mutate through an independent client while reconnect is held at the proxy.
    expect(
      (
        await request.post("/api/auth/login", {
          headers: { origin: baseURL! },
          data: {
            email: fixture.reviewer,
            password: process.env.BOOTSTRAP_PASSWORD ?? "acceptance-password",
          },
        })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await request.post(
          `${fixture.detailUrl}/commands/${fixture.commandId}/deny`,
          { headers: { origin: baseURL! }, data: {} },
        )
      ).ok(),
    ).toBe(true);
    await expect
      .poll(
        async () =>
          (await (await request.get(fixture.detailUrl)).json()).session.status,
        { timeout: 15_000 },
      )
      .toBe("completed");
    await expect(
      page.getByRole("status", { name: "Analysis status" }),
    ).toContainText("Waiting for approval");
    releaseReplay();
    await expect(
      page.getByRole("status", { name: "Analysis status" }),
    ).toContainText("Completed", { timeout: 15_000 });
    const expected = (await (await request.get(fixture.detailUrl)).json())
      .events as { id: number; sequence: number }[];
    const codes = page.locator(
      "section[aria-labelledby='replay-heading'] code",
    );
    await expect(codes).toHaveCount(expected.length);
    expect(
      (await codes.allTextContents()).map((code) =>
        Number(/event (\d+)/.exec(code)![1]),
      ),
    ).toEqual(expected.map((event) => event.id));
    await expect(
      page.getByText("Command outcome: review_denied.", { exact: true }),
    ).toHaveCount(1);
    await page.reload();
    await expect(codes).toHaveCount(expected.length);
  } finally {
    releaseReplay();
    proxy.closeAllConnections();
    await new Promise<void>((resolve) => proxy.close(() => resolve()));
  }
});
