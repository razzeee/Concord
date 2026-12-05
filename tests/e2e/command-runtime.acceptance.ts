import { expect, test } from "@playwright/test";
import { createHash } from "node:crypto";

import {
  commandAcceptanceCredentials,
  parsePilotFixture,
  readProtectedJson,
} from "../fixtures/concord-pilot.mjs";

async function retainedCase(name: string) {
  const path = process.env.CONCORD_PILOT_FIXTURE;
  if (!path)
    throw new Error(
      "Retained acceptance requires CONCORD_PILOT_FIXTURE; it never creates a disposable workspace",
    );
  const fixture = parsePilotFixture(await readProtectedJson(path));
  if (name !== "desktop" && name !== "narrow")
    throw new Error(`Retained fixture has no ${name} browser scope`);
  const scope = fixture.scopes?.browser?.[name];
  if (!scope) throw new Error(`Retained fixture has no ${name} browser scope`);
  return { fixture, scope, credentials: await commandAcceptanceCredentials() };
}

test("a second workspace member reviews a real parked command in Workbench", async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  const { scope, credentials } = await retainedCase(testInfo.project.name);
  const headers = { origin: baseURL! };
  const workspace = `/api/workspaces/${scope.workspaceId}`;
  const reviewer = await browser.newContext({
    baseURL,
    viewport: page.viewportSize()!,
  });
  let detailUrl: string | undefined;
  try {
    for (const [client, email, password] of [
      [page.request, credentials.requester, credentials.password],
      [reviewer.request, credentials.reviewer, credentials.reviewerPassword],
    ] as const) {
      expect(
        (
          await client.post("/api/auth/login", {
            headers,
            data: { email, password },
          })
        ).ok(),
      ).toBe(true);
    }
    const memberships: Array<{ id: string; slug: string }> = await (
      await page.request.get("/api/workspaces")
    ).json();
    const membership = memberships.find(({ id }) => id === scope.workspaceId);
    if (!membership)
      throw new Error("Requester cannot access the retained workspace");
    const profileInput = {
      scope: "workspace_bot",
      name: "Command approval qualification",
      provider: "openai-completions",
      model: "gpt-4o-mini",
      baseUrl: "http://command-transport:4103/workbench/v1",
    };
    const profiles = await (
      await page.request.get(`${workspace}/agents`)
    ).json();
    let profile = profiles.find(
      (candidate: Record<string, unknown>) =>
        candidate.enabled &&
        Object.entries(profileInput).every(
          ([key, value]) => candidate[key] === value,
        ),
    );
    if (!profile) {
      const createdProfile = await page.request.post(`${workspace}/agents`, {
        headers,
        data: { ...profileInput, credential: "acceptance-fixture" },
      });
      expect(createdProfile.status()).toBe(201);
      profile = await createdProfile.json();
    }
    const created = await page.request.post(`${workspace}/workbench/threads`, {
      headers,
      data: {
        permissionMode: "supervised",
        agentProfileId: profile.id,
        title: "Command approval qualification",
      },
    });
    expect(created.status()).toBe(201);
    const thread = await created.json();
    detailUrl = `${workspace}/workbench/threads/${thread.id}`;
    const message = await page.request.post(`${detailUrl}/messages`, {
      headers,
      data: {
        content:
          "Use request_command once with executable node, the single argument --version, and working directory . to report the Node version.",
      },
    });
    expect(message.status()).toBe(202);
    const url = `/${membership.slug}/workbench/${thread.number}`;
    const reviewPage = await reviewer.newPage();
    await reviewPage.goto(url);
    const approve = reviewPage.getByRole("button", {
      name: "Approve",
      exact: true,
    });
    await expect(approve).toBeVisible({ timeout: 90000 });
    const detail = await (await reviewer.request.get(detailUrl)).json();
    expect(detail.commands).toHaveLength(1);
    const [command] = detail.commands;
    expect(command.request.command).toMatchObject({
      executable: "node",
      arguments: ["--version"],
      workingDirectory: ".",
    });
    await expect(reviewPage.getByLabel("Command", { exact: true })).toHaveText(
      "node --version",
    );
    const approved = reviewPage.waitForResponse((r) =>
      r.url().endsWith(`/commands/${command.id}/approve`),
    );
    await approve.click();
    expect((await approved).ok()).toBe(true);
    await reviewPage.reload();
    await expect(approve).toHaveCount(0);
    const receipt = (await (await reviewer.request.get(detailUrl)).json())
      .commands[0];
    expect(receipt.digest).toBe(command.digest);
    expect(receipt.review.outcome).toBe("approved");
    expect(receipt.review.reviewerUserId).not.toBe(receipt.requestedByUserId);
  } finally {
    if (detailUrl) await page.request.post(`${detailUrl}/abort`, { headers });
    await reviewer.close();
  }
});

test("reviewer approval executes signed Forgejo sources and retains the complete receipt", async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  const origin = baseURL!;
  const { fixture, scope, credentials } = await retainedCase(
    testInfo.project.name,
  );
  const requester = credentials.requester;
  const reviewer = credentials.reviewer;
  const password = credentials.password;
  const reviewerPassword = credentials.reviewerPassword;
  const forgejo = process.env.FORGEJO_REPOSITORY_ORIGIN;
  if (
    !requester ||
    !reviewer ||
    !password ||
    !forgejo ||
    requester === reviewer
  )
    throw new Error(
      "Real runtime acceptance requires Forgejo, a provisioned runtime and distinct requester/reviewer accounts",
    );
  await page.goto("/login");
  await page.getByLabel("Email").fill(requester);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(
    page.getByRole("heading", { name: "Workspaces", exact: true }),
  ).toBeVisible();
  const workspace = { id: scope.workspaceId };
  expect(fixture.workspaces).toContain(workspace.id);
  const repositoriesUrl = `/api/workspaces/${workspace.id}/repositories`;
  await expect
    .poll(
      async () => {
        const response = await page.request.get(repositoriesUrl);
        const repos = await response.json();
        return (
          Array.isArray(repos) &&
          repos.length === 2 &&
          repos.every(
            (repo) =>
              repo.status === "current" &&
              repo.revision &&
              new URL(repo.url).origin === new URL(forgejo).origin,
          )
        );
      },
      { timeout: 90000 },
    )
    .toBe(true);
  for (const collection of ["code", "artifacts"])
    await expect
      .poll(
        async () => {
          const response = await page.request.get(
            `/api/workspaces/${workspace.id}/${collection}`,
          );
          return response.ok()
            ? (await response.json()).indexStatus
            : "pending";
        },
        { timeout: 90000 },
      )
      .toBe("current");
  const taskId = scope.operationId;
  const started = await page.request.post(
    `/api/workspaces/${workspace.id}/analysis-sessions`,
    {
      headers: { origin },
      data: {
        origin: { kind: "task", taskId },
        instruction:
          "Execute the approved fixed command against the managed Forgejo pins",
        capabilities: ["core"],
      },
    },
  );
  expect(started.ok()).toBe(true);
  const { session } = await started.json();
  const detailUrl = `/api/workspaces/${workspace.id}/analysis-sessions/${session.id}`;
  await expect
    .poll(
      async () =>
        (await (await page.request.get(detailUrl)).json()).commands[0]?.status,
      { timeout: 30000 },
    )
    .toBe("waiting_for_approval");
  const before = await (await page.request.get(detailUrl)).json();
  expect(
    before.commands[0].request.sources.every(
      (pin: { availability: string }) => pin.availability === "available",
    ),
  ).toBe(true);
  const reviewerContext = await browser.newContext({
    baseURL: origin,
    viewport: page.viewportSize()!,
  });
  try {
    expect(
      (
        await reviewerContext.request.post("/api/auth/login", {
          headers: { origin },
          data: { email: reviewer, password: reviewerPassword },
        })
      ).ok(),
    ).toBe(true);
    const approval = await reviewerContext.request.post(
      `${detailUrl}/commands/${before.commands[0].id}/approve`,
      {
        headers: { origin },
        data: {
          expectedDigest: before.commands[0].digest,
          note: "Approve the exact immutable Forgejo pins and fixed limits",
        },
      },
    );
    expect(approval.ok()).toBe(true);
    await expect
      .poll(
        async () =>
          (await (await page.request.get(detailUrl)).json()).commands[0]
            ?.execution?.result?.state,
        { timeout: 650000 },
      )
      .toBe("completed");
    const detail = await (await reviewerContext.request.get(detailUrl)).json();
    const receipt = detail.commands[0],
      result = receipt.execution.result;
    expect(receipt.digest).toBe(before.commands[0].digest);
    expect(receipt.review.outcome).toBe("approved");
    expect(receipt.review.reviewerUserId).not.toBe(receipt.requestedByUserId);
    expect(receipt.execution.preparation.state).toBe("prepared");
    expect(result).toMatchObject({
      state: "completed",
      reason: "process_exited",
      exitCode: 0,
      cleanup: "completed",
      sourceCleanup: "completed",
      runtime: { kind: "rootless-podman" },
    });
    expect(result.changedFiles).toEqual({
      complete: true,
      files: [{ path: "concord-analysis.txt", change: "added" }],
    });
    for (const action of [
      "command.review_approved",
      "command.started",
      "command.finished",
    ])
      expect(
        receipt.audit.filter(
          (event: { action: string }) => event.action === action,
        ),
      ).toHaveLength(1);
    for (const name of ["stdout", "stderr", "diff"] as const) {
      const artifact = name === "diff" ? result.diff : result[name].artifact;
      const downloaded = await reviewerContext.request.get(
        `/api/workspaces/${workspace.id}/analysis-sessions/${session.id}/commands/${receipt.id}/artifacts/${name}`,
      );
      expect(downloaded.ok()).toBe(true);
      const bytes = await downloaded.body();
      expect(bytes.length).toBe(artifact.bytes);
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(
        artifact.checksum,
      );
      if (name === "diff")
        expect(bytes.toString()).toContain("concord-analysis.txt");
    }
    const reloaded = await (await page.request.get(detailUrl)).json();
    expect(reloaded.commands[0].execution.result).toEqual(result);
    expect(
      new Set(reloaded.events.map((event: { id: number }) => event.id)).size,
    ).toBe(reloaded.events.length);
  } finally {
    await reviewerContext.close();
  }
});

test("cancellation traverses signed runner HTTP and retains the cancelled receipt", async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  const origin = baseURL!;
  const { fixture, scope, credentials } = await retainedCase(
    testInfo.project.name,
  );
  const requester = credentials.requester,
    reviewer = credentials.reviewer,
    password = credentials.password;
  const reviewerPassword = credentials.reviewerPassword;
  const transport = process.env.COMMAND_PROXY_URL,
    token = process.env.ACCEPTANCE_PROXY_TOKEN,
    forgejo = process.env.FORGEJO_REPOSITORY_ORIGIN;
  if (!requester || !reviewer || !password || !transport || !token || !forgejo)
    throw new Error(
      "Signed cancellation acceptance requires the real deployment and acceptance transport",
    );
  expect(
    (
      await page.request.post("/api/auth/login", {
        headers: { origin },
        data: { email: requester, password },
      })
    ).ok(),
  ).toBe(true);
  const workspace = { id: scope.workspaceId };
  expect(fixture.workspaces).toContain(workspace.id);
  await expect
    .poll(
      async () => {
        const repos = await (
          await page.request.get(`/api/workspaces/${workspace.id}/repositories`)
        ).json();
        return (
          Array.isArray(repos) &&
          repos.length === 2 &&
          repos.every(
            (repo) =>
              repo.status === "current" &&
              new URL(repo.url).origin === new URL(forgejo).origin,
          )
        );
      },
      { timeout: 90000 },
    )
    .toBe(true);
  for (const collection of ["code", "artifacts"])
    await expect
      .poll(
        async () => {
          const response = await page.request.get(
            `/api/workspaces/${workspace.id}/${collection}`,
          );
          return response.ok()
            ? (await response.json()).indexStatus
            : "pending";
        },
        { timeout: 90000 },
      )
      .toBe("current");
  const started = await page.request.post(
    `/api/workspaces/${workspace.id}/analysis-sessions`,
    {
      headers: { origin },
      data: {
        origin: { kind: "task", taskId: scope.operationId },
        instruction: "Use the unchanged deterministic command adapter",
        capabilities: ["core"],
      },
    },
  );
  expect(started.ok()).toBe(true);
  const { session } = await started.json(),
    detailUrl = `/api/workspaces/${workspace.id}/analysis-sessions/${session.id}`;
  await expect
    .poll(
      async () =>
        (await (await page.request.get(detailUrl)).json()).commands[0]?.status,
      { timeout: 30000 },
    )
    .toBe("waiting_for_approval");
  const pending = await (await page.request.get(detailUrl)).json(),
    commandId = pending.commands[0].id;
  const controlHeaders = { "x-acceptance-token": token };
  expect(
    (
      await page.request.post(`${transport}/_control/arm`, {
        headers: controlHeaders,
        data: { fixtureId: fixture.fixtureId, commandId },
      })
    ).ok(),
  ).toBe(true);
  const context = await browser.newContext({
    baseURL: origin,
    viewport: page.viewportSize()!,
  });
  try {
    expect(
      (
        await context.request.post("/api/auth/login", {
          headers: { origin },
          data: { email: reviewer, password: reviewerPassword },
        })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await context.request.post(
          `${detailUrl}/commands/${commandId}/approve`,
          {
            headers: { origin },
            data: { expectedDigest: pending.commands[0].digest },
          },
        )
      ).ok(),
    ).toBe(true);
    await expect
      .poll(
        async () =>
          (
            await (
              await page.request.get(`${transport}/_control/state`, {
                headers: controlHeaders,
              })
            ).json()
          ).held?.commandId,
        { timeout: 15000 },
      )
      .toBe(commandId);
    const held = (
      await (
        await page.request.get(`${transport}/_control/state`, {
          headers: controlHeaders,
        })
      ).json()
    ).held;
    expect(
      (
        await page.request.post(`${detailUrl}/cancel`, {
          headers: { origin },
          data: { reason: "Cancel held acceptance operation" },
        })
      ).ok(),
    ).toBe(true);
    await expect
      .poll(
        async () => {
          const state = await (
            await page.request.get(`${transport}/_control/state`, {
              headers: controlHeaders,
            })
          ).json();
          return state.cancellations.some(
            (item: { operationId: string; signed: boolean; status: number }) =>
              item.operationId === held.operationId &&
              item.signed &&
              item.status === 200,
          );
        },
        { timeout: 15000 },
      )
      .toBe(true);
    expect(
      (
        await page.request.post(`${transport}/_control/release`, {
          headers: controlHeaders,
        })
      ).ok(),
    ).toBe(true);
    await expect
      .poll(
        async () =>
          (await (await page.request.get(detailUrl)).json()).commands[0]
            .execution.state,
        { timeout: 30000 },
      )
      .toBe("cancelled");
    const final = await (await page.request.get(detailUrl)).json();
    expect(final.commands[0].status).toBe("cancelled");
    expect(final.commands[0].execution.result).toBeNull();
  } finally {
    await page.request
      .post(`${transport}/_control/release`, { headers: controlHeaders })
      .catch(() => {});
    await context.close();
  }
});
