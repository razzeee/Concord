import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

test.skip(
  !process.env.COMMAND_UI_TEST,
  "Requires the command-analysis worker and two configured test accounts; does not qualify runtime isolation",
);

for (const action of ["approve", "deny"] as const)
  test(`command ${action} requires the reviewed digest and cannot be reused`, async ({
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
          data: { email: reviewer, roles: ["engineer"] },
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
    const detailUrl = `/api/workspaces/${workspace.id}/analysis-sessions/${session.id}`;
    const read = async () => await (await page.request.get(detailUrl)).json();
    await expect
      .poll(async () => (await read()).session.status, { timeout: 15_000 })
      .toBe("waiting_for_approval");
    const [command] = (await read()).commands;
    const endpoint = `${detailUrl}/commands/${command.id}/${action}`;
    const data = {
      expectedDigest: command.digest,
      note: "Reviewed exact command and fixed limits",
    };
    expect(
      (
        await page.request.post("/api/auth/login", {
          headers: { origin },
          data: { email: reviewer, password },
        })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await page.request.post(endpoint, {
          headers: { origin },
          data: { ...data, expectedDigest: "0".repeat(64) },
        })
      ).status(),
    ).toBe(409);
    expect(
      (await page.request.post(endpoint, { headers: { origin }, data })).ok(),
    ).toBe(true);
    expect(
      (
        await page.request.post(endpoint, { headers: { origin }, data })
      ).status(),
    ).toBe(409);
    const reviewed = (await read()).commands[0];
    expect(reviewed.review.reviewerUserId).not.toBe(reviewed.requestedByUserId);
    if (action === "deny") {
      await expect
        .poll(async () => (await read()).session.status, { timeout: 15_000 })
        .toBe("completed");
      expect((await read()).events).toContainEqual(
        expect.objectContaining({ message: "Command outcome: review_denied." }),
      );
    } else {
      expect((await read()).commands[0].status).toBe("execution_queued");
      expect(
        (
          await page.request.post("/api/auth/login", {
            headers: { origin },
            data: { email: requester, password },
          })
        ).ok(),
      ).toBe(true);
      expect(
        (
          await page.request.post(`${detailUrl}/cancel`, {
            headers: { origin },
            data: {},
          })
        ).ok(),
      ).toBe(true);
      await expect
        .poll(async () => (await read()).session.status, { timeout: 15_000 })
        .toBe("cancelled");
    }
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
        data: { email: reviewer, roles: ["engineer"] },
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
    detailUrl,
    reviewer,
  };
}

test("a stale review is rejected after source movement", async ({
  page,
  request,
  baseURL,
}) => {
  const fixture = await waitingCommand(page, request, baseURL!);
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
  const rejected = await page.request.post(
    `${fixture.detailUrl}/commands/${fixture.commandId}/approve`,
    { headers: { origin: baseURL! }, data: { expectedDigest: fixture.digest } },
  );
  expect(rejected.status()).toBe(409);
  expect(await rejected.json()).toMatchObject({
    error: { code: "command_stale" },
  });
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
        data: { email: fixture.reviewer, roles: ["engineer"] },
      })
    ).ok(),
  ).toBe(true);
  const review = await page.request.post(
    `${forged}/commands/${fixture.commandId}/approve`,
    { headers: { origin: baseURL! }, data: { expectedDigest: fixture.digest } },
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
