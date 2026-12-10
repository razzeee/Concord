import { expect, test, type APIRequestContext } from "@playwright/test";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer, request as forwardRequest } from "node:http";

const contextPath = "context/product/features/payments.md";
const applicationPath = "src/acceptance.ts";

test("workspace overview reconnects and applies a missed setup event", async ({
  browser,
  baseURL,
}) => {
  const databaseUrl = process.env.TEST_DATABASE_URL;
  if (!databaseUrl)
    throw new Error("Run this suite through scripts/acceptance.sh");
  const origin = new URL(baseURL!);
  const requireWorkspacePackage = createRequire(
    `${process.cwd()}/apps/api/package.json`,
  );
  const { createDatabase, sessionEvents } = (await import(
    requireWorkspacePackage.resolve("@concord/database")
  )) as typeof import("../../packages/database/src/index.js");
  const { db, pool } = createDatabase(databaseUrl);
  let streamPath: string;
  let initialId: number;
  let cursor: string | undefined;
  const replayedIds: number[] = [];
  let releaseReplay!: () => void;
  const replayAllowed = new Promise<void>((resolve) => {
    releaseReplay = resolve;
  });
  const proxy = createServer(async (incoming, outgoing) => {
    const stream = incoming.url === streamPath;
    const lastEventId = incoming.headers["last-event-id"];
    if (stream && typeof lastEventId === "string") {
      cursor = lastEventId;
      await replayAllowed;
    }
    const upstream = forwardRequest(
      new URL(incoming.url!, origin),
      {
        method: incoming.method,
        headers: { ...incoming.headers, host: origin.host },
      },
      (response) => {
        outgoing.writeHead(response.statusCode!, response.headers);
        response.on("error", () => outgoing.destroy());
        if (!stream) {
          response.pipe(outgoing);
          return;
        }
        let pending = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          pending += chunk;
          let end: number;
          while ((end = pending.indexOf("\n\n")) !== -1) {
            const event = pending.slice(0, end + 2);
            pending = pending.slice(end + 2);
            outgoing.write(event);
            const id = /^id: (\d+)\n/.exec(event)?.[1];
            if (lastEventId && id) replayedIds.push(Number(id));
            if (!lastEventId && id === String(initialId)) {
              outgoing.end();
              upstream.destroy();
              return;
            }
          }
        });
      },
    );
    upstream.on("error", () => outgoing.destroy());
    outgoing.on("close", () => upstream.destroy());
    incoming.pipe(upstream);
  });
  const context = await browser.newContext({ baseURL: origin.href });
  try {
    await post(context.request, origin.origin, "/api/auth/login", {
      email: process.env.BOOTSTRAP_EMAIL,
      password: process.env.BOOTSTRAP_PASSWORD,
    });
    const workspace = await post(
      context.request,
      origin.origin,
      "/api/workspaces",
      {
        name: "Workspace event replay",
        slug: `workspace-replay-${crypto.randomUUID()}`,
        capabilities: ["core"],
      },
    );
    await expect
      .poll(
        async () => {
          const activity = await context.request.get(
            `/api/workspaces/${workspace.id}/activity`,
          );
          if (!activity.ok()) return false;
          return (await activity.json()).some(
            (event: { action: string }) => event.action === "workspace.ready",
          );
        },
        { timeout: 90_000 },
      )
      .toBe(true);
    const [initial] = await db
      .insert(sessionEvents)
      .values({
        workspaceId: workspace.id,
        type: "workspace.provisioning_retry_requested",
        payload: {},
      })
      .returning({ id: sessionEvents.id });
    initialId = initial!.id;
    streamPath = `/api/workspaces/${workspace.id}/events`;
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    const address = proxy.address();
    if (!address || typeof address === "string")
      throw new Error("SSE proxy unavailable");
    const page = await context.newPage();
    const proxied = new URL(origin);
    proxied.port = String(address.port);
    await page.goto(new URL(`/${workspace.slug}`, proxied).href);
    await expect.poll(() => cursor).toBe(String(initialId));
    const retry = page.getByRole("button", { name: "Retry setup" });
    await expect(retry).toHaveCount(0);
    const [missed] = await db
      .insert(sessionEvents)
      .values({
        workspaceId: workspace.id,
        type: "workspace.provisioning_failed",
        payload: {},
      })
      .returning({ id: sessionEvents.id });
    releaseReplay();
    await expect(retry).toBeVisible();
    expect(replayedIds).toContain(missed!.id);
    expect(replayedIds.every((id) => id > initialId)).toBe(true);
  } finally {
    releaseReplay();
    try {
      await context.close();
    } finally {
      proxy.closeAllConnections();
      await new Promise<void>((resolve) => proxy.close(() => resolve()));
      await pool.end();
    }
  }
});

async function post(
  request: APIRequestContext,
  origin: string,
  url: string,
  data: object,
) {
  const response = await request.post(url, { headers: { origin }, data });
  expect(response.ok(), `${url} returned ${response.status()}`).toBe(true);
  return response.status() === 204 ? undefined : response.json();
}

test("a second workspace member reviews a real parked command in Workbench", async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  const requester = process.env.BOOTSTRAP_EMAIL;
  const reviewerEmail = process.env.MEMBER_EMAIL;
  const password = process.env.BOOTSTRAP_PASSWORD;
  if (!requester || !reviewerEmail || !password || requester === reviewerEmail)
    throw new Error("Run this suite through scripts/acceptance.sh");
  const headers = { origin: baseURL! };
  const reviewer = await browser.newContext({
    baseURL,
    viewport: page.viewportSize()!,
  });
  let detailUrl: string | undefined;
  try {
    for (const [client, email, password] of [
      [page.request, requester, password],
      [reviewer.request, reviewerEmail, password],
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
    const membership = await post(page.request, baseURL!, "/api/workspaces", {
      name: "Command approval qualification",
      slug: `approval-${testInfo.project.name}-${crypto.randomUUID()}`,
      capabilities: ["core", "product", "delivery"],
    });
    const workspace = `/api/workspaces/${membership.id}`;
    await post(page.request, baseURL!, `${workspace}/members`, {
      email: reviewerEmail,
      roles: ["engineer"],
    });
    await expect
      .poll(
        async () =>
          (await (await page.request.get(`${workspace}/code`)).json())
            .indexStatus,
        { timeout: 90000 },
      )
      .toBe("current");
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

test("a reviewer opens Chromium evidence from a confirmed story check", async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  const {
    BOOTSTRAP_EMAIL,
    MEMBER_EMAIL,
    BOOTSTRAP_PASSWORD,
    FORGEJO_TEST_URL,
    FORGEJO_TEST_TOKEN,
  } = process.env;
  if (
    !BOOTSTRAP_EMAIL ||
    !MEMBER_EMAIL ||
    BOOTSTRAP_EMAIL === MEMBER_EMAIL ||
    !BOOTSTRAP_PASSWORD ||
    !FORGEJO_TEST_URL ||
    !FORGEJO_TEST_TOKEN ||
    !baseURL
  )
    throw new Error("Run this suite through scripts/acceptance.sh");
  const reviewer = await browser.newContext({
    baseURL,
    viewport: page.viewportSize()!,
  });
  try {
    for (const [client, email] of [
      [page.request, BOOTSTRAP_EMAIL],
      [reviewer.request, MEMBER_EMAIL],
    ] as const)
      await post(client, baseURL, "/api/auth/login", {
        email,
        password: BOOTSTRAP_PASSWORD,
      });
    const workspace = await post(page.request, baseURL, "/api/workspaces", {
      name: "Story browser evidence",
      slug: `browser-check-${testInfo.project.name}-${crypto.randomUUID()}`,
      capabilities: ["core", "product", "delivery"],
    });
    const root = `/api/workspaces/${workspace.id}`;
    await post(page.request, baseURL, `${root}/members`, {
      email: MEMBER_EMAIL,
      roles: ["viewer"],
    });
    const repositories = async () =>
      (await (await page.request.get(`${root}/repositories`)).json()) as Array<{
        kind: string;
        url: string;
        revision: string;
        status: string;
      }>;
    await expect
      .poll(
        async () =>
          (await repositories()).filter((repo) => repo.status === "current")
            .length,
        { timeout: 90000 },
      )
      .toBe(2);
    const storyPath = "context/product/stories/submit-draft.md";
    const checks = `${root}/stories/submit-draft/browser-checks`;
    const files = [
      ["context", [[storyPath, "tests/fixtures/browser-check-story.md"]]],
      [
        "primary_application",
        [
          "draft-preview.html",
          "draft-preview.mjs",
          "concord-draft-preview.json",
        ].map((file) => [file, `tests/isolation/${file}`] as const),
      ],
    ] as const;
    const pins = new Map<string, string>();
    for (const [kind, entries] of files) {
      const repo = (await repositories()).find((repo) => repo.kind === kind)!;
      const remote = new URL(repo.url).pathname.replace(/\.git$/, "");
      for (const [path, fixture] of entries) {
        if (path === "concord-draft-preview.json") {
          await post(
            page.request,
            baseURL,
            `${root}/repositories/${kind}/synchronize`,
            {},
          );
          await expect
            .poll(
              async () => {
                const response = await page.request.get(checks);
                if (!response.ok()) return null;
                const history = await response.json();
                return history.storyCurrent
                  ? [
                      history.storyRevision,
                      history.application?.revision,
                      history.previewDefaults,
                    ]
                  : null;
              },
              { timeout: 120000 },
            )
            .toEqual([pins.get("context"), pins.get(kind), null]);
          const history = await (await page.request.get(checks)).json();
          const blocked = await post(page.request, baseURL, checks, {
            confirmationId: crypto.randomUUID(),
            expectedActorId: (
              await (await page.request.get("/api/session")).json()
            ).user.id,
            storyRevision: history.storyRevision,
            application: history.application,
            criterion: history.criteria[0],
            action: "Submit a named draft and reload.",
            expected: "The submitted draft is listed after reload.",
            width: 390,
            height: 844,
          });
          expect(blocked).toMatchObject({
            outcome: "Blocked",
            observation:
              "This application revision has no indexed concord-draft-preview.json.",
            hasScreenshot: false,
          });
          const requirePackage = createRequire(
            `${process.cwd()}/apps/api/package.json`,
          );
          const { createDatabase } = (await import(
            requirePackage.resolve("@concord/database")
          )) as typeof import("../../packages/database/src/index.js");
          const { pool } = createDatabase(process.env.TEST_DATABASE_URL!);
          try {
            const commands = await pool.query(
              "SELECT id FROM command_requests WHERE workspace_id = $1 AND id = $2",
              [workspace.id, blocked.id],
            );
            expect(commands.rows).toHaveLength(0);
          } finally {
            await pool.end();
          }
        }
        const response = await page.request.post(
          new URL(`/api/v1/repos${remote}/contents/${path}`, FORGEJO_TEST_URL)
            .href,
          {
            headers: { authorization: `token ${FORGEJO_TEST_TOKEN}` },
            data: {
              message: `Add ${path}`,
              content: (await readFile(fixture)).toString("base64"),
            },
          },
        );
        expect(response.ok(), `Create ${path}: HTTP ${response.status()}`).toBe(
          true,
        );
        pins.set(kind, (await response.json()).commit.sha);
      }
      await post(
        page.request,
        baseURL,
        `${root}/repositories/${kind}/synchronize`,
        {},
      );
    }
    await expect
      .poll(
        async () => {
          const response = await page.request.get(checks);
          if (!response.ok()) return null;
          const history = await response.json();
          return history.storyCurrent && history.previewDefaults
            ? [
                history.storyRevision,
                history.application?.revision,
                history.attempts.length,
              ]
            : null;
        },
        { timeout: 120000 },
      )
      .toEqual([pins.get("context"), pins.get("primary_application"), 1]);
    const storyUrl = `/${workspace.slug}/artifacts/${storyPath}`;
    await page.goto(storyUrl);
    const card = page.getByLabel("Browser checks", { exact: true });
    await card
      .getByLabel("Acceptance criterion")
      .selectOption({ label: "- The submitted draft is listed after reload." });
    await card.getByRole("button", { name: "Confirm browser check" }).click();
    await expect(
      card.getByRole("heading", {
        name: "Passed The submitted draft is listed after reload.",
      }),
    ).toBeVisible({ timeout: 300000 });

    const history = await (await reviewer.request.get(checks)).json();
    expect(history.attempts).toEqual([
      expect.objectContaining({
        outcome: "Passed",
        hasScreenshot: true,
        storyRevision: pins.get("context"),
        application: expect.objectContaining({
          revision: pins.get("primary_application"),
        }),
        width: 390,
        height: 844,
      }),
      expect.objectContaining({ outcome: "Blocked", hasScreenshot: false }),
    ]);
    const reviewPage = await reviewer.newPage();
    await reviewPage.goto(storyUrl);
    const reviewed = reviewPage.getByLabel("Browser checks", { exact: true });
    const image = reviewed.getByRole("link", { name: "Open screenshot" });
    await expect(image).toHaveAttribute(
      "href",
      `${checks}/${history.attempts[0].id}/screenshot`,
    );
    await expect(
      reviewed.getByRole("button", { name: "Retry check" }),
    ).toHaveCount(0);
    await image.click();
    await expect(reviewPage.locator("img")).toHaveJSProperty(
      "naturalWidth",
      390,
    );
    await expect(reviewPage.locator("img")).toHaveJSProperty(
      "naturalHeight",
      844,
    );
  } finally {
    await reviewer.close();
  }
});

for (const outcome of ["approve", "deny", "cancel"] as const) {
  const cancel = outcome === "cancel";
  test(
    cancel
      ? "cancellation fences a signed delivery already in transit"
      : outcome === "deny"
        ? "reviewer denial resumes analysis with durable evidence from both pins"
        : "reviewer approval executes pinned Forgejo sources and retains the receipt",
    async ({ page, browser, baseURL }, testInfo) => {
      const origin = new URL(baseURL!).origin;
      const requesterEmail = process.env.BOOTSTRAP_EMAIL;
      const reviewerEmail = process.env.MEMBER_EMAIL;
      const password = process.env.BOOTSTRAP_PASSWORD;
      const forgejo = process.env.FORGEJO_INTERNAL_URL;
      const forgejoHost = process.env.FORGEJO_TEST_URL;
      const forgejoToken = process.env.FORGEJO_TEST_TOKEN;
      const transport = process.env.COMMAND_PROXY_URL;
      const token = process.env.ACCEPTANCE_PROXY_TOKEN;
      if (
        !requesterEmail ||
        !reviewerEmail ||
        requesterEmail === reviewerEmail ||
        !password ||
        !forgejo ||
        !forgejoHost ||
        !forgejoToken ||
        !transport ||
        !token
      )
        throw new Error(
          "Run this suite through scripts/acceptance.sh with the disposable Compose stack",
        );

      await page.goto("/login");
      await page.getByLabel("Email").fill(requesterEmail);
      await page.getByLabel("Password").fill(password);
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(
        page.getByRole("heading", { name: "Workspaces", exact: true }),
      ).toBeVisible();
      const workspace = await post(page.request, origin, "/api/workspaces", {
        name: `Command acceptance (${testInfo.project.name})`,
        slug: `command-${testInfo.project.name}-${outcome}-${crypto.randomUUID()}`,
        capabilities: ["core", "product", "delivery"],
      });
      const workspaceUrl = `/api/workspaces/${workspace.id}`;
      await post(page.request, origin, `${workspaceUrl}/members`, {
        email: reviewerEmail,
        roles: ["engineer"],
      });
      await page.goto(`/${workspace.slug}`);
      await expect(
        page.getByRole("heading", { name: workspace.name, exact: true }),
      ).toBeVisible();
      await expect
        .poll(
          async () => {
            const response = await page.request.get(
              `${workspaceUrl}/repositories`,
            );
            if (!response.ok()) return false;
            const repositories = await response.json();
            return (
              Array.isArray(repositories) &&
              repositories.length === 2 &&
              repositories.every(
                (repository) =>
                  repository.status === "current" &&
                  repository.revision &&
                  new URL(repository.url).origin === new URL(forgejo).origin,
              )
            );
          },
          { timeout: 90_000 },
        )
        .toBe(true);
      if (outcome === "deny") {
        const repositories = await (
          await page.request.get(`${workspaceUrl}/repositories`)
        ).json();
        for (const [kind, path, content] of [
          [
            "context",
            contextPath,
            await readFile(`tests/fixtures/context-repository/${contextPath}`),
          ],
          [
            "primary_application",
            applicationPath,
            Buffer.from("export const acceptance = true;\n"),
          ],
        ] as const) {
          const repository = repositories.find(
            (repo: { kind: string }) => repo.kind === kind,
          );
          const remote = new URL(repository.url);
          const response = await page.request.post(
            new URL(
              `/api/v1/repos${remote.pathname.replace(/\.git$/, "")}/contents/${path}`,
              forgejoHost,
            ).href,
            {
              headers: { authorization: `token ${forgejoToken}` },
              data: {
                content: content.toString("base64"),
                message: `Seed ${kind} evidence`,
              },
            },
          );
          expect(response.ok()).toBe(true);
          const { commit } = await response.json();
          await post(
            page.request,
            origin,
            `${workspaceUrl}/repositories/${kind}/synchronize`,
            {},
          );
          await expect
            .poll(
              async () => {
                const current = await (
                  await page.request.get(`${workspaceUrl}/repositories`)
                ).json();
                return current.find(
                  (repo: { kind: string }) => repo.kind === kind,
                )?.revision;
              },
              { timeout: 90_000 },
            )
            .toBe(commit.sha);
        }
      }
      for (const collection of ["artifacts", "code"]) {
        await expect
          .poll(
            async () => {
              const response = await page.request.get(
                `${workspaceUrl}/${collection}`,
              );
              if (response.ok()) return (await response.json()).indexStatus;
            },
            { timeout: 90_000 },
          )
          .toBe("current");
      }
      const { session } = await post(
        page.request,
        origin,
        `${workspaceUrl}/analysis-sessions`,
        {
          origin: { kind: "task", taskId: "command-acceptance" },
          instruction: "Execute the fixed command on the managed Forgejo pins",
          capabilities: ["core", "product"],
        },
      );
      const detailUrl = `${workspaceUrl}/analysis-sessions/${session.id}`;
      const read = async (request = page.request) =>
        (await request.get(detailUrl)).json();
      await expect
        .poll(async () => (await read()).session.status, { timeout: 30_000 })
        .toBe("waiting_for_approval");
      const before = await read();
      const [command] = before.commands;
      expect(
        command.request.sources.map(
          (pin: { availability: string }) => pin.availability,
        ),
      ).toEqual(["available", "available"]);
      const reviewer = await browser.newContext({
        baseURL: origin,
        viewport: page.viewportSize()!,
      });
      const headers = { "x-acceptance-token": token };
      const control = async (action: string, data?: object) => {
        const url = `${transport}/_control/${action}`;
        const response = data
          ? await page.request.post(url, { headers, data })
          : await page.request.get(url, { headers });
        expect(response.ok()).toBe(true);
        return response.json();
      };
      try {
        await post(reviewer.request, origin, "/api/auth/login", {
          email: reviewerEmail,
          password,
        });
        const reviewerPage = await reviewer.newPage();
        await reviewerPage.goto(`/${workspace.slug}`);
        await expect(
          reviewerPage.getByRole("heading", {
            name: workspace.name,
            exact: true,
          }),
        ).toBeVisible();
        if (cancel) await control("arm", { commandId: command.id });
        const action = outcome === "deny" ? "deny" : "approve";
        await post(
          reviewer.request,
          origin,
          `${detailUrl}/commands/${command.id}/${action}`,
          { expectedDigest: command.digest },
        );
        if (cancel) {
          await expect
            .poll(async () => (await control("state")).held?.commandId, {
              timeout: 30_000,
            })
            .toBe(command.id);
          const { held } = await control("state");
          await post(page.request, origin, `${detailUrl}/cancel`, {});
          await expect
            .poll(async () => (await control("state")).cancellations, {
              timeout: 30_000,
            })
            .toContainEqual({
              operationId: held.operationId,
              signed: true,
              status: 200,
            });
          await control("release", {});
          await expect
            .poll(async () => (await control("state")).released, {
              timeout: 30_000,
            })
            .toMatchObject({
              ...held,
              status: 200,
              version: "command-not-started-v1",
              reason: "cancelled",
            });
          await expect
            .poll(async () => (await read()).commands[0].execution.state, {
              timeout: 30_000,
            })
            .toBe("cancelled");
          expect((await read()).commands[0].execution.result).toBeNull();
        } else if (outcome === "deny") {
          await expect
            .poll(async () => (await read()).session.status, {
              timeout: 30_000,
            })
            .toBe("completed");
          const detail = await read();
          expect(detail.commands[0].review.outcome).toBe("denied");
          expect(detail.events).toContainEqual(
            expect.objectContaining({
              message: "Command outcome: review_denied.",
            }),
          );
          expect(detail.findings).toContainEqual(
            expect.objectContaining({
              evidenceCoverage: expect.objectContaining({ level: "complete" }),
              uncertainty: "low",
              evidenceReferences: expect.arrayContaining([
                {
                  source: "context",
                  revision: command.request.sources.find(
                    (pin: { kind: string }) => pin.kind === "context",
                  ).revision,
                  reference: contextPath,
                },
                {
                  source: "code",
                  revision: command.request.sources.find(
                    (pin: { kind: string }) => pin.kind === "code",
                  ).revision,
                  reference: expect.stringMatching(
                    /^src\/acceptance\.ts(?::|$)/,
                  ),
                },
              ]),
            }),
          );
          expect((await read(reviewer.request)).events).toEqual(detail.events);
        } else {
          await expect
            .poll(async () => (await read()).session.status, {
              timeout: 650_000,
            })
            .toBe("completed");
          const detail = await read(reviewer.request);
          const receipt = detail.commands[0],
            result = receipt.execution.result;
          expect(receipt.digest).toBe(before.commands[0].digest);
          expect(receipt.review.outcome).toBe("approved");
          expect(receipt.review.reviewerUserId).not.toBe(
            receipt.requestedByUserId,
          );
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
            const artifact =
              name === "diff" ? result.diff : result[name].artifact;
            const downloaded = await reviewer.request.get(
              `${detailUrl}/commands/${receipt.id}/artifacts/${name}`,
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
          expect((await read()).commands[0].execution.result).toEqual(result);
        }
        for (const view of [page, reviewerPage]) {
          expect(
            await view.evaluate(
              () => document.documentElement.scrollWidth <= window.innerWidth,
            ),
          ).toBe(true);
        }
      } finally {
        if (cancel)
          await control("release", {}).finally(() => reviewer.close());
        else await reviewer.close();
      }
    },
  );
}
