import { expect, test } from "@playwright/test";
import { createHash } from "node:crypto";
import { createServer, request as forwardRequest } from "node:http";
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

// A separate mandatory acceptance selection. The unavailable-runtime UI suite
// retains its original fixtures and expectations; neither suite mocks this flow.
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
  const url = `/workspaces/${workspace.id}/sessions/${session.id}`;
  const detailUrl = `/api/workspaces/${workspace.id}/analysis-sessions/${session.id}`;
  await page.goto(url);
  await expect(
    page.getByRole("status", { name: "Analysis status" }),
  ).toContainText("Waiting for approval", { timeout: 30000 });
  await expect(
    page.getByRole("button", { name: "Approve command" }),
  ).toHaveCount(0);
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
    const reviewPage = await reviewerContext.newPage();
    expect(
      (
        await reviewerContext.request.post("/api/auth/login", {
          headers: { origin },
          data: { email: reviewer, password: reviewerPassword },
        })
      ).ok(),
    ).toBe(true);
    await reviewPage.goto(url);
    await expect(
      reviewPage.getByRole("button", { name: "Approve command" }),
    ).toBeVisible();
    await reviewPage
      .getByLabel("Review note (optional)")
      .fill("Approve the exact immutable Forgejo pins and fixed limits");
    const approval = reviewPage.waitForResponse((response) =>
      response.url().endsWith(`/commands/${before.commands[0].id}/approve`),
    );
    await reviewPage.getByRole("button", { name: "Approve command" }).click();
    expect((await approval).ok()).toBe(true);
    await expect(
      page.getByRole("status", { name: "Analysis status" }),
    ).toContainText("Completed", { timeout: 650000 });
    await reviewPage.reload();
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
    const card = reviewPage.locator('[aria-label="Command receipt"]');
    await expect(
      card.getByText(/Exit code: 0;.*cleanup: completed/),
    ).toBeVisible();
    await card.getByText("Changed files (1)", { exact: true }).click();
    await expect(
      card.getByText("added: concord-analysis.txt", { exact: true }),
    ).toBeVisible();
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
    await page.reload();
    await expect(
      page.getByRole("status", { name: "Analysis status" }),
    ).toContainText("Completed");
    const reloaded = await (await page.request.get(detailUrl)).json();
    expect(reloaded.commands[0].execution.result).toEqual(result);
    expect(
      new Set(reloaded.events.map((event: { id: number }) => event.id)).size,
    ).toBe(reloaded.events.length);
    expect(
      await reviewPage.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  } finally {
    await reviewerContext.close();
  }
});

test("browser cancellation traverses signed runner HTTP and replays missed SSE events with Last-Event-ID", async ({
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
    url = `/workspaces/${workspace.id}/sessions/${session.id}`,
    detailUrl = `/api/workspaces/${workspace.id}/analysis-sessions/${session.id}`;
  await page.goto(url);
  await expect(
    page.getByRole("status", { name: "Analysis status" }),
  ).toContainText("Waiting for approval", { timeout: 30000 });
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
  const target = new URL(origin);
  if (target.protocol !== "http:")
    throw new Error(
      "The acceptance SSE transport requires its private HTTP deployment",
    );
  let releaseReplay = () => {},
    cutId: string | undefined,
    replayCursor: string | undefined;
  const replayAllowed = new Promise<void>((resolve) => {
    releaseReplay = resolve;
  });
  const replayIds: number[] = [];
  const proxy = createServer(async (incoming, outgoing) => {
    const stream = incoming.url === `${detailUrl}/events`;
    const cursor = incoming.headers["last-event-id"];
    if (stream && typeof cursor === "string") {
      replayCursor = cursor;
      await replayAllowed;
    }
    // Hold snapshot refetches too: the interrupted event invalidates React Query.
    // Otherwise that refetch could deliver the cancellation before SSE resumes.
    if (incoming.url === detailUrl && cutId) await replayAllowed;
    const upstream = forwardRequest(
      new URL(incoming.url!, target),
      {
        method: incoming.method,
        headers: {
          ...incoming.headers,
          host: target.host,
          ...(incoming.headers.origin ? { origin: target.origin } : {}),
        },
      },
      (response) => {
        outgoing.writeHead(response.statusCode!, response.headers);
        response.on("error", () => outgoing.destroy());
        if (!stream) {
          response.pipe(outgoing);
          return;
        }
        let buffered = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          buffered += chunk;
          for (
            let end = buffered.indexOf("\n\n");
            end !== -1;
            end = buffered.indexOf("\n\n")
          ) {
            const packet = buffered.slice(0, end + 2);
            buffered = buffered.slice(end + 2);
            const id = /^id: *(\d+)$/m.exec(packet)?.[1];
            outgoing.write(packet);
            if (id && !cutId) {
              cutId = id;
              outgoing.end();
              upstream.destroy();
              return;
            }
            if (id && cursor) replayIds.push(Number(id));
          }
        });
      },
    );
    upstream.on("error", () => outgoing.destroy());
    outgoing.on("close", () => upstream.destroy());
    incoming.pipe(upstream);
  });
  try {
    const review = await context.newPage();
    expect(
      (
        await context.request.post("/api/auth/login", {
          headers: { origin },
          data: { email: reviewer, password: reviewerPassword },
        })
      ).ok(),
    ).toBe(true);
    await review.goto(url);
    await review.getByRole("button", { name: "Approve command" }).click();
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
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    const address = proxy.address();
    if (!address || typeof address === "string")
      throw new Error("SSE proxy unavailable");
    const proxied = new URL(origin);
    proxied.port = String(address.port);
    await review.goto(new URL(url, proxied).href);
    await expect.poll(() => replayCursor, { timeout: 15000 }).toBeTruthy();
    expect(replayCursor).toBe(cutId);
    const before = await (await page.request.get(detailUrl)).json();
    expect(before.session.status).toBe("running");
    const previous = new Set(
      before.events.map((event: { id: number }) => event.id),
    );
    await page.getByRole("button", { name: "Cancel analysis" }).click();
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
    const missed = final.events.filter(
      (event: { id: number }) => !previous.has(event.id),
    );
    expect(missed.length).toBeGreaterThan(0);
    await expect(
      review.getByRole("status", { name: "Analysis status" }),
    ).not.toContainText("Cancelled");
    releaseReplay();
    await expect(
      review.getByRole("status", { name: "Analysis status" }),
    ).toContainText("Cancelled", { timeout: 15000 });
    await expect
      .poll(
        () =>
          missed.every((event: { id: number }) => replayIds.includes(event.id)),
        { timeout: 15000 },
      )
      .toBe(true);
    expect(
      replayIds.every((id, index) => index === 0 || id > replayIds[index - 1]!),
    ).toBe(true);
    const codes = review.locator(
      "section[aria-labelledby='replay-heading'] code",
    );
    await expect(codes).toHaveCount(final.events.length);
    expect(
      (await codes.allTextContents()).map((value) =>
        Number(/event (\d+)/.exec(value)![1]),
      ),
    ).toEqual(final.events.map((event: { id: number }) => event.id));
    await review.reload();
    await expect(codes).toHaveCount(final.events.length);
    expect(
      await review.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  } finally {
    releaseReplay();
    await page.request
      .post(`${transport}/_control/release`, { headers: controlHeaders })
      .catch(() => {});
    await context.close();
    proxy.closeAllConnections();
    await new Promise<void>((resolve) => proxy.close(() => resolve()));
  }
});
