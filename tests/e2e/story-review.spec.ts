import { artifactUrl, workspaceUrl } from "./workspace-url";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  createServer,
  request as forward,
  type ServerResponse,
} from "node:http";
import { createRequire } from "node:module";
import { expect, test, type Page } from "@playwright/test";
import { selectComboboxOption } from "./combobox";

// Opt-in real-provider acceptance, with a Product contributor and an indexed
// partial-refunds feature. The workspace must have an enabled Pi review profile.
test.use({ trace: "off", video: "off" });
async function login(page: Page) {
  page.setDefaultTimeout(15_000);
  await page.goto("/login");
  await page.getByLabel("Email").fill(process.env.FEATURE_REVIEW_EMAIL!);
  await page.getByLabel("Password").fill(process.env.FEATURE_REVIEW_PASSWORD!);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Account menu" }),
  ).toBeVisible();
}
async function newStory(page: Page, workspace: string) {
  await login(page);
  await page.goto(await workspaceUrl(page, workspace!));
  await page.getByRole("button", { name: "New story", exact: true }).click();
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect(page).toHaveURL(/\/drafts\/\d+$/);
}

function storyReviewTab(page: Page) {
  return page.getByRole("tab", { name: "AI story review" });
}

function storyEditTab(page: Page) {
  return page.getByRole("tab", { name: "Edit story" });
}

test("revoking workspace membership denies both AI validation and a stale Product editor's save", async ({
  page,
  browser,
  baseURL,
}) => {
  const workspace = process.env.STORY_REVOCATION_WORKSPACE;
  const database = process.env.STORY_REVIEW_DISPOSABLE_DATABASE;
  const ownerEmail = process.env.STORY_REVOCATION_OWNER_EMAIL;
  test.skip(
    !workspace ||
      !ownerEmail ||
      !database ||
      database !== process.env.DATABASE_URL,
    "Requires a disposable indexed workspace with a separate owner and Product contributor",
  );
  const headers = { origin: new URL(baseURL!).origin };
  const api = `/api/workspaces/${workspace}`;
  const owner = await browser.newContext({ baseURL });
  const { Pool } = createRequire(
    `${process.cwd()}/packages/database/package.json`,
  )("pg");
  const db = new Pool({ connectionString: database });
  const criteria = page.getByLabel("Acceptance criteria", { exact: true });
  const save = async () => {
    const saved = page.waitForResponse(
      (r) => r.request().method() === "PATCH" && r.url().includes("/drafts/"),
    );
    await page.getByRole("button", { name: "Save draft", exact: true }).click();
    return saved;
  };
  const contributor = process.env.FEATURE_REVIEW_EMAIL!;
  const member = { email: contributor, roles: ["product_owner"] };
  const restore = () =>
    owner.request.post(`${api}/members`, { headers, data: member });
  let removed = false;
  try {
    expect(
      (
        await owner.request.post("/api/auth/login", {
          headers,
          data: {
            email: ownerEmail,
            password: process.env.FEATURE_REVIEW_PASSWORD,
          },
        })
      ).ok(),
    ).toBe(true);
    await newStory(page, workspace!);
    await page.getByLabel("Title", { exact: true }).fill("Refund receipt");
    await page
      .getByLabel("Description", { exact: true })
      .fill("Show the receipt after refunding an order.");
    await criteria.fill("Show the amount refunded.");
    const initial = await save();
    expect(initial.ok()).toBe(true);
    const draft = await initial.json();
    const draftUrl = `${api}/drafts/${draft.id}`;
    await storyReviewTab(page).click();
    await expect(
      page.getByRole("button", { name: "Review with AI" }),
    ).toBeEnabled();
    // Core cannot be removed while retaining Product on the workspace.
    await expect(
      db.query(
        "update workspaces set capabilities=array_remove(capabilities,'core') where id=$1",
        [workspace],
      ),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "workspace_capabilities_valid",
    });
    const actor = (
      await db.query("select id from users where email=$1", [contributor])
    ).rows[0];
    const admin = await owner.newPage();
    await admin.goto(`${await workspaceUrl(admin, workspace!)}/members`);
    const permission = admin.getByRole("checkbox", {
      name: `AI validation for ${contributor}`,
    });
    await expect(permission).toBeChecked();
    await permission.click();
    await expect(permission).not.toBeChecked();
    await admin.reload();
    await expect(permission).not.toBeChecked();
    const selfGrant = await page.request.patch(`${api}/members/${actor.id}`, {
      headers,
      data: { aiValidationEnabled: true },
    });
    expect(selfGrant.status()).toBe(403);
    const deniedReview = page.waitForResponse(
      (r) =>
        r.request().method() === "POST" &&
        r.url().endsWith(`${draftUrl}/ai-review`),
    );
    await page.getByRole("button", { name: "Review with AI" }).click();
    const deniedValidation = await deniedReview;
    expect(deniedValidation.status()).toBe(403);
    expect(await deniedValidation.json()).toMatchObject({
      error: { code: "ai_validation_disabled" },
    });
    await expect(
      page.getByText(
        "AI validation is disabled for your workspace membership.",
        { exact: true },
      ),
    ).toBeVisible();
    const manual = "Show the amount and currency without AI validation.";
    await storyEditTab(page).click();
    await criteria.fill(manual);
    expect((await save()).status()).toBe(200);
    await page.reload();
    await expect(criteria).toHaveValue(manual);
    await permission.click();
    await expect(permission).toBeChecked();
    await admin.reload();
    await expect(permission).toBeChecked();
    await page.reload();
    await storyReviewTab(page).click();
    await expect(
      page.getByRole("button", { name: "Review with AI" }),
    ).toBeEnabled();
    console.info("Actor AI validation revoked", {
      review: 403,
      selfGrant: 403,
      manualSave: 200,
      reloadedCriteria: manual,
    });
    expect(
      (
        await owner.request.delete(`${api}/members/${actor.id}`, { headers })
      ).status(),
    ).toBe(204);
    removed = true;
    const validation = page.waitForResponse(
      (r) =>
        r.request().method() === "POST" &&
        r.url().endsWith(`${draftUrl}/ai-review`),
    );
    await page.getByRole("button", { name: "Review with AI" }).click();
    const denied = await validation;
    expect(denied.status()).toBe(404);
    await storyEditTab(page).click();
    await criteria.fill("This edit must not persist after revocation.");
    const deniedSave = await save();
    expect(deniedSave.status()).toBe(404);
    const reload = page.waitForResponse(
      (r) => r.request().method() === "GET" && r.url().endsWith(draftUrl),
    );
    await page.reload();
    expect((await reload).status()).toBe(404);
    expect(
      (
        await db.query(
          "select count(*)::int as count from analysis_sessions where workspace_id=$1",
          [workspace],
        )
      ).rows[0].count,
    ).toBe(0);
    expect((await restore()).status()).toBe(201);
    removed = false;
    await page.reload();
    await expect(criteria).toHaveValue(manual);
    await criteria.fill("Show the refunded amount and currency.");
    expect((await save()).ok()).toBe(true);
    await page.reload();
    await expect(criteria).toHaveValue(
      "Show the refunded amount and currency.",
    );
    console.info("Revocation result", {
      draft: draft.id,
      coreOnly: "workspace_capabilities_valid",
      review: denied.status(),
      save: deniedSave.status(),
      reload: 404,
      sessionsCreated: 0,
      restoredSave: "persisted",
    });
  } finally {
    try {
      if (removed) expect((await restore()).status()).toBe(201);
    } finally {
      await owner.close();
      await db.end();
    }
  }
});

for (const race of [false, true])
  test(
    race
      ? "a provider response racing cancellation leaves exactly one cancelled outcome"
      : "cancelling an active story review persists after the provider finishes and the draft stays editable",
    async ({ page }) => {
      const workspace = process.env.STORY_CANCEL_WORKSPACE;
      const databaseUrl = process.env.STORY_REVIEW_DISPOSABLE_DATABASE;
      test.skip(
        !workspace || !databaseUrl || databaseUrl !== process.env.DATABASE_URL,
        "Requires a disposable database and a real model behind a delayed-response listener",
      );
      test.setTimeout(360_000);
      let streaming = false;
      let finished = false;
      let failure = false;
      let downstream: ServerResponse | undefined;
      const chunks: Buffer[] = [];
      // Buffer a real model response so cancellation cannot race a fast completion.
      const gateway = createServer((req, res) => {
        if (
          req.method !== "POST" ||
          req.url !== "/v1/chat/completions" ||
          downstream
        ) {
          res.writeHead(400).end();
          return;
        }
        downstream = res;
        const upstream = forward(
          {
            hostname: "127.0.0.1",
            port: Number(process.env.STORY_CANCEL_MODEL_PORT),
            path: req.url,
            method: req.method,
            headers: {
              "content-type": "application/json",
              authorization: req.headers.authorization!,
            },
          },
          (response) => {
            if (response.statusCode !== 200) failure = true;
            response.on("data", (chunk) => {
              streaming = true;
              chunks.push(Buffer.from(chunk));
            });
            response.on("end", () => {
              finished = true;
            });
            response.on("error", () => {
              failure = true;
            });
          },
        );
        upstream.on("error", () => {
          failure = true;
          res.destroy();
        });
        req.pipe(upstream);
      });
      await new Promise<void>((resolve, reject) =>
        gateway
          .once("error", reject)
          .listen(Number(process.env.STORY_CANCEL_PORT), "127.0.0.1", resolve),
      );
      try {
        await newStory(page, workspace!);
        await page
          .getByLabel("Title", { exact: true })
          .fill("View refund receipt details");
        await page
          .getByLabel("Description", { exact: true })
          .fill("As a shopper I can view the receipt for my refund.");
        const criteria = page.getByLabel("Acceptance criteria", {
          exact: true,
        });
        await criteria.fill("Display the refund amount.");
        const save = async () => {
          const saved = page.waitForResponse(
            (r) =>
              r.request().method() === "PATCH" && r.url().includes("/drafts/"),
          );
          await page
            .getByRole("button", { name: "Save draft", exact: true })
            .click();
          const response = await saved;
          expect(response.ok()).toBe(true);
          return response.json();
        };
        const draft = await save();
        await storyReviewTab(page).click();
        const url = `/api/workspaces/${workspace}/drafts/${draft.id}/ai-review`;
        const retained = async () => await (await page.request.get(url)).json();
        const queued = page.waitForResponse(
          (r) => r.request().method() === "POST" && r.url().endsWith(url),
        );
        await page.getByRole("button", { name: "Review with AI" }).click();
        const { sessionId } = await (await queued).json();
        await expect
          .poll(() => streaming || failure, { timeout: 90_000 })
          .toBe(true);
        expect(failure).toBe(false);
        expect(await retained()).toMatchObject({
          session: { id: sessionId, status: "running" },
          report: null,
        });
        if (race) {
          await expect
            .poll(() => finished || failure, { timeout: 240_000 })
            .toBe(true);
          expect(failure).toBe(false);
        }
        const cancel = page.waitForResponse(
          (r) =>
            r.request().method() === "POST" &&
            r.url().endsWith(`/analysis-sessions/${sessionId}/cancel`),
        );
        if (race) {
          const body = Buffer.concat(chunks);
          expect(body.includes(Buffer.from("[DONE]"))).toBe(true);
          const { Client } = createRequire(
            `${process.cwd()}/packages/database/package.json`,
          )("pg");
          const barrier = new Client({ connectionString: databaseUrl });
          await barrier.connect();
          try {
            await barrier.query("begin");
            await barrier.query(
              "lock table analysis_session_events in share mode",
            );
            await page.getByRole("button", { name: "Cancel review" }).click();
            // The API has written the cancellation timestamp but cannot commit
            // until it inserts the replay event into this disposable database.
            await expect
              .poll(async () => {
                await barrier.query("select pg_stat_clear_snapshot()");
                return (
                  await barrier.query(`select exists(select 1 from pg_stat_activity
            where pg_backend_pid() = any(pg_blocking_pids(pid)) and query ilike 'insert into "analysis_session_events"%') as waiting`)
                ).rows[0].waiting;
              })
              .toBe(true);
            expect(downstream!.destroyed).toBe(false);
            await new Promise<void>((resolve) =>
              downstream!
                .writeHead(200, { "content-type": "text/event-stream" })
                .end(body, resolve),
            );
            await barrier.query("commit");
          } finally {
            await barrier.end();
          }
        } else {
          await page.getByRole("button", { name: "Cancel review" }).click();
        }
        expect((await cancel).ok()).toBe(true);
        const cancelled = page
          .getByRole("status")
          .filter({ hasText: "Review cancelled" });
        await expect(cancelled).toBeVisible();
        await page.reload();
        await storyReviewTab(page).click();
        await expect(cancelled).toBeVisible();
        const edit =
          "Display the refund amount and the original payment reference.";
        await storyEditTab(page).click();
        await criteria.fill(edit);
        await save();

        await expect
          .poll(() => finished || failure, {
            timeout: 240_000,
            intervals: [1000, 2000],
          })
          .toBe(true);
        expect(failure).toBe(false);
        const body = Buffer.concat(chunks);
        expect(body.includes(Buffer.from("[DONE]"))).toBe(true);
        // A cancelled HTTP client may already have disconnected. If it is still
        // listening, deliver the completed stream before checking durable state.
        if (!race && !downstream!.destroyed)
          downstream!
            .writeHead(200, { "content-type": "text/event-stream" })
            .end(body);
        await page.reload();
        await expect(criteria).toHaveValue(edit);
        await storyReviewTab(page).click();
        await expect(cancelled).toBeVisible();
        expect(await retained()).toMatchObject({
          session: { id: sessionId, status: "cancelled" },
          report: null,
        });
        await expect(
          page.getByRole("button", { name: "Cancel review" }),
        ).toHaveCount(0);
        await expect(
          page.getByText("Review inputs", { exact: true }),
        ).toHaveCount(0);
        const { Pool } = createRequire(
          `${process.cwd()}/packages/database/package.json`,
        )("pg");
        const db = new Pool({ connectionString: databaseUrl });
        try {
          await expect
            .poll(
              async () =>
                (
                  await db.query(
                    `select a.status, p.checkpoint->>'phase' as phase,
        exists(select 1 from draft_ai_reviews where id=a.analysis_session_id) as reported
        from analysis_session_attempts a join pi_durable_operations p on p.operation_id=a.operation_id
        where a.analysis_session_id=$1`,
                    [sessionId],
                  )
                ).rows,
            )
            .toEqual([
              { status: "cancelled", phase: "cancelled", reported: false },
            ]);
          if (race) {
            await expect
              .poll(
                async () =>
                  (
                    await db.query(
                      `select j.state from analysis_session_attempts a
          join pgboss.job j on j.id::text=a.job_id where a.analysis_session_id=$1`,
                      [sessionId],
                    )
                  ).rows,
              )
              .toEqual([{ state: "completed" }]);
            await page.reload();
            await storyReviewTab(page).click();
            await expect(cancelled).toBeVisible();
            const { rows } = await db.query(
              `select payload->>'status' as terminal from analysis_session_events
          where analysis_session_id=$1 and (type='failure' or payload->>'status' in ('completed','failed','cancelled')) order by sequence`,
              [sessionId],
            );
            expect(rows).toEqual([{ terminal: "cancelled" }]);
            expect(
              (
                await db.query(
                  "select id from analysis_session_findings where analysis_session_id=$1",
                  [sessionId],
                )
              ).rows,
            ).toEqual([]);
            console.info("Provider/cancel race", {
              sessionId,
              terminal: rows,
              findings: 0,
            });
          }
        } finally {
          await db.end();
        }
      } finally {
        gateway.closeAllConnections();
        await new Promise<void>((resolve) => gateway.close(() => resolve()));
      }
    },
  );

test("a real saved-story provider request uses the scoped endpoint and exposes no tools", async ({
  page,
}) => {
  const workspace = process.env.STORY_WIRE_WORKSPACE;
  test.skip(
    !workspace,
    "Requires a disposable Product-only profile pointed at the loopback verification listener",
  );
  test.setTimeout(360_000);
  const port = Number(process.env.STORY_WIRE_PORT);
  const host = `127.0.0.1:${port}`;
  const model = process.env.STORY_REVIEW_MODEL!;
  const digest = process.env.STORY_WIRE_CREDENTIAL_SHA256!;
  const title = "Send a receipt after refund approval";
  // Store only boolean checks. Never include a raw request, header or credential in test output.
  const receipts: Record<string, boolean>[] = [];
  const gateway = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const bytes = Buffer.concat(chunks);
      const body = JSON.parse(bytes.toString());
      const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
      const messages = JSON.stringify(body.messages);
      const checks = {
        endpoint:
          req.method === "POST" &&
          req.headers.host === host &&
          req.url === "/v1/chat/completions",
        credential: Boolean(
          token && createHash("sha256").update(token).digest("hex") === digest,
        ),
        soleCredential:
          req.rawHeaders.filter(
            (_, i, pairs) =>
              i % 2 === 0 &&
              /authorization|cookie|api[-_]?key|token|secret|credential/i.test(
                pairs[i]!,
              ),
          ).length === 1,
        noTools:
          [body.tools, body.functions].every(
            (list) =>
              list === undefined || (Array.isArray(list) && list.length === 0),
          ) &&
          [body.tool_choice, body.function_call].every(
            (choice) => choice === undefined || choice === "none",
          ),
        noSecretInBody: Boolean(token && !bytes.includes(Buffer.from(token))),
        pinnedStory:
          messages.includes(title) &&
          messages.includes(process.env.STORY_REVIEW_CONTEXT!),
        productOnly:
          !messages.includes("export function remainingBalance") &&
          !messages.includes(process.env.STORY_REVIEW_CODE!),
        configuredModel: body.model === model,
      };
      receipts.push(checks);
      if (!Object.values(checks).every(Boolean)) {
        res.writeHead(403).end();
        return;
      }
      const upstream = forward(
        {
          hostname: "127.0.0.1",
          port: Number(process.env.STORY_WIRE_MODEL_PORT),
          method: "POST",
          path: "/v1/chat/completions",
          headers: {
            "content-type": "application/json",
            authorization: req.headers.authorization!,
          },
        },
        (output) => {
          res.writeHead(output.statusCode!, output.headers);
          output.pipe(res);
        },
      );
      upstream.on("error", () => res.destroy());
      upstream.end(bytes);
    } catch {
      res.writeHead(400).end();
    }
  });
  await new Promise<void>((resolve, reject) =>
    gateway.once("error", reject).listen(port, "127.0.0.1", resolve),
  );
  try {
    await newStory(page, workspace!);
    await page.getByLabel("Title", { exact: true }).fill(title);
    await page
      .getByLabel("Description", { exact: true })
      .fill("As a shopper, I receive a receipt for a refund.");
    await page
      .getByLabel("Acceptance criteria", { exact: true })
      .fill("Include the original payment reference and refund amount.");
    const save = page.waitForResponse(
      (r) => r.request().method() === "PATCH" && r.url().includes("/drafts/"),
    );
    await page.getByRole("button", { name: "Save draft", exact: true }).click();
    const draft = await (await save).json();
    await storyReviewTab(page).click();
    const url = `/api/workspaces/${workspace}/drafts/${draft.id}/ai-review`;
    const queued = page.waitForResponse(
      (r) => r.request().method() === "POST" && r.url().endsWith(url),
    );
    await page.getByRole("button", { name: "Review with AI" }).click();
    const { sessionId } = await (await queued).json();
    const retained = async () => await (await page.request.get(url)).json();
    await expect
      .poll(async () => (await retained()).session.status, {
        timeout: 300_000,
        intervals: [1000, 2000],
      })
      .toMatch(/^(completed|failed)$/);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toEqual({
      endpoint: true,
      credential: true,
      soleCredential: true,
      noTools: true,
      noSecretInBody: true,
      pinnedStory: true,
      productOnly: true,
      configuredModel: true,
    });
    await page.reload();
    const { session, report } = await retained();
    expect(session.status, session.error).toBe("completed");
    expect(report).toMatchObject({
      sessionId,
      model,
      codeRevision: null,
      contextRevision: process.env.STORY_REVIEW_CONTEXT,
      draftContentHash: createHash("sha256")
        .update(draft.markdown)
        .digest("hex"),
      evidence: { adapter: "pi-durable-1.8.0", codeFilesSupplied: 0 },
    });
    console.info("Verified provider request", {
      sessionId,
      model,
      ...receipts[0],
    });
  } finally {
    await new Promise<void>((resolve) => gateway.close(() => resolve()));
  }
});

test("administrator redrive queues one retry and refuses a stale attempt", async ({
  page,
  browser,
}) => {
  const workspace = process.env.REDRIVE_WORKSPACE;
  const database = process.env.STORY_REVIEW_DISPOSABLE_DATABASE;
  test.skip(
    !workspace || !database || database !== process.env.DATABASE_URL,
    "Requires a disposable indexed workspace, an offline review provider and a separate administrator",
  );
  test.setTimeout(140_000);
  await newStory(page, workspace!);
  await page
    .getByLabel("Title", { exact: true })
    .fill("Display the refund receipt");
  await page
    .getByLabel("Description", { exact: true })
    .fill("As a shopper I can view a receipt for my refund.");
  await page
    .getByLabel("Acceptance criteria", { exact: true })
    .fill("Show the amount refunded.");
  const save = page.waitForResponse(
    (r) => r.request().method() === "PATCH" && r.url().includes("/drafts/"),
  );
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  expect((await save).ok()).toBe(true);
  const created = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/ai-review"),
  );
  await storyReviewTab(page).click();
  await page.getByRole("button", { name: "Review with AI" }).click();
  const { sessionId } = await (await created).json();
  await expect(
    page.getByRole("status").filter({ hasText: "Review failed" }),
  ).toBeVisible({ timeout: 60_000 });
  const admin = await browser.newPage({
    baseURL: new URL(page.url()).origin,
    viewport: page.viewportSize(),
  });
  try {
    await admin.goto("/login");
    await admin.getByLabel("Email").fill(process.env.REDRIVE_ADMIN!);
    await admin
      .getByLabel("Password")
      .fill(process.env.FEATURE_REVIEW_PASSWORD!);
    await admin.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(
      admin.getByRole("button", { name: "Account menu" }),
    ).toBeVisible();
    const endpoint = `/api/workspaces/${workspace}/analysis-sessions/${sessionId}`;
    const reason =
      "Retry the interrupted refund review after checking the provider configuration.";
    const headers = { origin: new URL(admin.url()).origin };
    const response = await admin.request.post(`${endpoint}/retry`, {
      headers,
      data: { expectedAttemptNumber: 1, reason },
    });
    expect(response.status()).toBe(202);
    expect(await response.json()).toMatchObject({
      session: { status: "queued", attemptCount: 2 },
    });
    await expect
      .poll(
        async () => (await (await admin.request.get(endpoint)).json()).session,
        { timeout: 60_000 },
      )
      .toMatchObject({
        attemptCount: 2,
        status: "failed",
        error: { retryable: true },
      });
    expect(
      (
        await admin.request.post(`${endpoint}/retry`, {
          headers,
          data: { expectedAttemptNumber: 1, reason },
        })
      ).status(),
    ).toBe(409);
    const { user } = await (await admin.request.get("/api/session")).json();
    const activity = await (
      await admin.request.get(`/api/workspaces/${workspace}/activity`)
    ).json();
    expect(activity).toContainEqual(
      expect.objectContaining({
        action: "analysis_session.retry_requested",
        targetId: sessionId,
        actor: expect.objectContaining({ id: user.id }),
        metadata: expect.objectContaining({ attemptNumber: 2, reason }),
      }),
    );
    const { Pool } = createRequire(
      `${process.cwd()}/packages/database/package.json`,
    )("pg");
    const db = new Pool({ connectionString: database });
    try {
      const { rows } = await db.query(
        "select attempt_number, job_id from analysis_session_attempts where analysis_session_id=$1 order by attempt_number",
        [sessionId],
      );
      expect(rows).toEqual([
        { attempt_number: 1, job_id: expect.any(String) },
        { attempt_number: 2, job_id: expect.any(String) },
      ]);
      expect(rows[1].job_id).not.toBe(rows[0].job_id);
    } finally {
      await db.end();
    }
    const detail = await (await admin.request.get(endpoint)).json();
    expect(
      detail.events.filter(
        (e: { status?: string; attemptNumber?: number }) =>
          e.attemptNumber === 2 && e.status === "queued",
      ),
    ).toHaveLength(1);
  } finally {
    await admin.close();
  }
});

test("a provider outage survives reload and the contributor retries the original saved story", async ({
  page,
  request,
}) => {
  const workspace = process.env.STORY_OUTAGE_WORKSPACE;
  const provider = process.env.STORY_OUTAGE_DISPOSABLE_CONTAINER;
  const health = process.env.STORY_OUTAGE_HEALTH_URL;
  test.skip(
    !workspace || !provider || !health,
    "Requires a dedicated disposable provider container and its health URL",
  );
  test.setTimeout(420_000);
  await newStory(page, workspace!);
  await page
    .getByLabel("Title", { exact: true })
    .fill("Display the refund receipt");
  await page
    .getByLabel("Description", { exact: true })
    .fill("As a shopper I can view a receipt for my refund.");
  const criteria = page.getByLabel("Acceptance criteria", { exact: true });
  await criteria.fill("Show the amount refunded.");
  const saveDraft = async () => {
    const save = page.waitForResponse(
      (r) => r.request().method() === "PATCH" && r.url().includes("/drafts/"),
    );
    await page.getByRole("button", { name: "Save draft", exact: true }).click();
    const response = await save;
    expect(response.ok()).toBe(true);
    return response.json();
  };
  const original = await saveDraft();
  const url = `/api/workspaces/${workspace}/drafts/${original.id}/ai-review`;
  const snapshot = async () => await (await page.request.get(url)).json();
  const healthy = async () =>
    (await request.get(health!, { timeout: 3000 }).catch(() => null))?.ok() ??
    false;
  expect(await healthy()).toBe(true);
  const revised =
    "Show the amount refunded and the original payment reference.";
  let sessionId: string;
  execFileSync("podman", ["stop", provider!]);
  try {
    expect(await healthy()).toBe(false);
    await storyReviewTab(page).click();
    const queued = page.waitForResponse(
      (r) => r.request().method() === "POST" && r.url().endsWith(url),
    );
    await page.getByRole("button", { name: "Review with AI" }).click();
    const response = await queued;
    expect(response.status()).toBe(202);
    sessionId = (await response.json()).sessionId;
    await expect(
      page.getByRole("status").filter({ hasText: "Review failed" }),
    ).toBeVisible({ timeout: 90_000 });
    await page.reload();
    await storyReviewTab(page).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Review failed" }),
    ).toContainText(
      "The configured model provider did not complete the request.",
    );
    expect(await snapshot()).toMatchObject({
      report: null,
      session: { id: sessionId, status: "failed", retryable: true },
    });
    await storyEditTab(page).click();
    await criteria.fill(revised);
    await saveDraft();
    await page.reload();
    await expect(criteria).toHaveValue(revised);
    await storyReviewTab(page).click();
    await expect(
      page.getByRole("button", { name: "Retry review" }),
    ).toBeEnabled();
  } finally {
    execFileSync("podman", ["start", provider!]);
  }
  await expect.poll(healthy, { timeout: 90_000 }).toBe(true);
  const retry = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      r.url().endsWith(`/analysis-sessions/${sessionId}/retry`),
  );
  await page.getByRole("button", { name: "Retry review" }).click();
  expect((await retry).status()).toBe(202);
  await expect
    .poll(async () => (await snapshot()).session.status, {
      timeout: 240_000,
      intervals: [1000, 2000],
    })
    .toMatch(/^(completed|failed)$/);
  await page.reload();
  const retained = await snapshot();
  expect(retained.session.status, retained.session.error).toBe("completed");
  expect(retained.report).toMatchObject({
    sessionId,
    model: process.env.STORY_REVIEW_MODEL,
    draftContentHash: createHash("sha256")
      .update(original.markdown)
      .digest("hex"),
    evidence: { adapter: "pi-durable-1.8.0" },
  });
  await expect(criteria).toHaveValue(revised);
  await storyReviewTab(page).click();
  await expect(page.getByText(/This draft was saved again/)).toBeVisible();
});

test("a saved story distinguishes a duplicate refund risk from unknown implementation safeguards", async ({
  page,
}) => {
  const workspace = process.env.STORY_RISK_WORKSPACE;
  test.skip(!workspace, "Requires a Product-only profile with a real provider");
  test.setTimeout(360_000);
  await newStory(page, workspace!);
  await page
    .getByLabel("Title", { exact: true })
    .fill("Retry timed-out refund requests");
  await page
    .getByLabel("Description", { exact: true })
    .fill(
      "As a cashier I want to retry a refund when the first response is lost.",
    );
  await page
    .getByLabel("Acceptance criteria", { exact: true })
    .fill(
      "After a timeout, submit the same refund a second time without checking whether the first refund succeeded.",
    );
  const save = page.waitForResponse(
    (r) => r.request().method() === "PATCH" && r.url().includes("/drafts/"),
  );
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  const draft = await (await save).json();
  const url = `/api/workspaces/${workspace}/drafts/${draft.id}/ai-review`;
  const queued = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith(url),
  );
  await storyReviewTab(page).click();
  await page.getByRole("button", { name: "Review with AI" }).click();
  expect((await queued).status()).toBe(202);
  await expect
    .poll(
      async () => (await (await page.request.get(url)).json()).session?.status,
      { timeout: 300_000, intervals: [1000, 2000] },
    )
    .toMatch(/^(completed|failed)$/);
  await page.reload();
  const { session, report } = await (await page.request.get(url)).json();
  expect(session.status, session.error).toBe("completed");
  expect(report).toMatchObject({
    codeRevision: null,
    affectedFiles: [],
    model: process.env.STORY_REVIEW_MODEL,
    evidence: { adapter: "pi-durable-1.8.0", codeFilesSupplied: 0 },
  });
  await storyReviewTab(page).click();
  const risk = page
    .getByRole("region", { name: "Story risks" })
    .locator("div")
    .filter({ hasText: /duplicate|double|twice/i })
    .first();
  await expect(risk.locator("p")).toContainText(/duplicate|double|twice/i);
  await expect(risk).toContainText(
    createHash("sha256").update(draft.markdown).digest("hex"),
  );
  const quote = await risk.locator("blockquote").innerText();
  expect(quote).toMatch(/retry|second time/i);
  expect(draft.markdown).toContain(quote);
  const unknown = page
    .getByRole("region", { name: "Unresolved story questions" })
    .locator("div")
    .filter({ hasText: "The selected profile cannot read application code." })
    .filter({ hasText: /idempoten|duplicate|deduplicat|double|retry/i })
    .first();
  await expect(unknown.locator("p")).toContainText(/\?/);
  await expect(unknown.locator("small")).toHaveText(
    "The selected profile cannot read application code.",
  );
});

test("a contributor applies a story review finding and publishes only after protected review", async ({
  page,
  request,
}) => {
  const workspace = process.env.STORY_PUBLICATION_WORKSPACE;
  const remote = process.env.IMPACT_PUBLICATION_REPO_API;
  test.skip(
    !workspace || !remote,
    "Requires a real model and disposable Forgejo main with one required approval",
  );
  test.setTimeout(420_000);
  const path = "context/product/stories/refund-receipt.md";
  const author = { authorization: `token ${process.env.IMPACT_AUTHOR_TOKEN}` };
  const reviewer = {
    authorization: `token ${process.env.IMPACT_REVIEWER_TOKEN}`,
  };
  const head = async () =>
    (
      await (
        await request.get(`${remote}/branches/main`, { headers: author })
      ).json()
    ).commit.id;
  const markdown = async (ref: string) => {
    const response = await request.get(
      `${remote}/contents/${path}?ref=${ref}`,
      { headers: author },
    );
    expect(response.ok()).toBe(true);
    return Buffer.from((await response.json()).content, "base64").toString();
  };
  const base = await head();
  const original = await markdown(base);
  const unchanged = async () => {
    expect(await head()).toBe(base);
    expect(await markdown("main")).toBe(original);
  };
  await login(page);
  await page.goto(
    artifactUrl(await workspaceUrl(page, workspace!), path, base),
  );
  await page.getByRole("button", { name: "Edit story" }).click();
  await page.getByRole("button", { name: "Save draft" }).click();
  await storyReviewTab(page).click();
  const queued = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/ai-review"),
  );
  await page.getByRole("button", { name: "Review with AI" }).click();
  const response = await queued;
  expect(response.status()).toBe(202);
  const { sessionId, draftId } = await response.json();
  const reviewUrl = response.url();
  await expect
    .poll(
      async () =>
        (await (await page.request.get(reviewUrl)).json()).session?.status,
      { timeout: 300_000, intervals: [1000, 2000] },
    )
    .toMatch(/^(completed|failed)$/);
  await page.reload();
  const { session, report } = await (await page.request.get(reviewUrl)).json();
  expect(session.status, session.error).toBe("completed");
  expect(report).toMatchObject({
    sessionId,
    baseRevision: base,
    model: process.env.STORY_REVIEW_MODEL,
    evidence: { adapter: "pi-durable-1.8.0" },
  });
  await storyReviewTab(page).click();
  const gap = page
    .getByRole("region", { name: "Acceptance criteria gap" })
    .first();
  const addition = await gap.locator("p").innerText();
  expect(report.storyFindings).toContainEqual(
    expect.objectContaining({ kind: "acceptance_gap", detail: addition }),
  );
  const criteria = page.getByLabel("Acceptance criteria", { exact: true });
  const prior = await criteria.inputValue();
  await gap
    .getByRole("button", { name: "Add to acceptance criteria", exact: true })
    .click();
  await storyEditTab(page).click();
  await expect(criteria).toHaveValue(`${prior.trimEnd()}\n\n${addition}`);
  await expect(
    page.getByRole("button", { name: "Request review" }),
  ).toBeEnabled();
  await unchanged();
  const save = page.waitForResponse(
    (r) =>
      r.request().method() === "PATCH" &&
      r.url().endsWith(`/drafts/${draftId}`),
  );
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  expect((await save).ok()).toBe(true);
  const checked = page.waitForResponse(
    (r) =>
      r.url().endsWith("/changes/preview") && r.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Request review" }).click();
  const preview = await (await checked).json();
  expect(preview.errors).toEqual([]);
  expect(preview.diff).toContain(`+${addition.split("\n")[0]}`);
  expect(preview.markdown).toContain(addition);
  await expect(page.getByText("Exact Git diff", { exact: true })).toBeVisible();
  await unchanged();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Request review" })
    .click();
  const link = page.getByRole("link", { name: /Open pull request #/ });
  await expect(link).toBeVisible({ timeout: 60_000 });
  const pr = `${remote}/pulls/${(await link.getAttribute("href"))!.split("/").at(-1)}`;
  const proposed = (await (await request.get(pr, { headers: author })).json())
    .head.sha;
  expect(await markdown(proposed)).toBe(preview.markdown);
  const merge = { Do: "merge", head_commit_id: proposed };
  expect(
    (
      await request.post(`${pr}/merge`, { headers: author, data: merge })
    ).status(),
  ).toBe(405);
  await unchanged();
  expect(
    (
      await request.post(`${pr}/reviews`, {
        headers: reviewer,
        data: {
          event: "APPROVED",
          commit_id: proposed,
          body: "Reviewed the updated acceptance criteria.",
        },
      })
    ).ok(),
  ).toBe(true);
  await expect(
    page.getByText("Approved, waiting for merge", { exact: true }),
  ).toBeVisible({ timeout: 60_000 });
  await unchanged();
  expect(
    (await request.post(`${pr}/merge`, { headers: author, data: merge })).ok(),
  ).toBe(true);
  await expect(
    page.getByText("Changes published", { exact: true }),
  ).toBeVisible({ timeout: 60_000 });
  expect(await head()).not.toBe(base);
  expect(await markdown("main")).toBe(preview.markdown);
});

async function reviewBalanceStory(page: Page, workspace: string) {
  await newStory(page, workspace);
  await page
    .getByLabel("Title", { exact: true })
    .fill("Prevent a negative remaining refund balance");
  await page
    .getByLabel("Description", { exact: true })
    .fill(
      "As a cashier I need the remaining refundable balance to stop at zero, even if the total refunded exceeds the payment. Display an explanation when the balance is adjusted.",
    );
  await page
    .getByLabel("Acceptance criteria", { exact: true })
    .fill(
      "When paid is 50 and refunded is 55, remainingBalance must return zero instead of -5.",
    );
  const save = page.waitForResponse(
    (r) => r.request().method() === "PATCH" && r.url().includes("/drafts/"),
  );
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  const draft = await (await save).json();
  const url = `/api/workspaces/${workspace}/drafts/${draft.id}/ai-review`;
  const queued = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith(url),
  );
  await storyReviewTab(page).click();
  await page.getByRole("button", { name: "Review with AI" }).click();
  expect((await queued).status()).toBe(202);
  await expect
    .poll(
      async () => (await (await page.request.get(url)).json()).session?.status,
      { timeout: 300_000, intervals: [1000, 2000] },
    )
    .toMatch(/^(completed|failed)$/);
  await page.reload();
  const { session, report } = await (await page.request.get(url)).json();
  expect(session.status, session.error).toBe("completed");
  expect(report).toMatchObject({
    codeRevision: process.env.STORY_REVIEW_CODE,
    model: process.env.STORY_REVIEW_MODEL,
    evidence: { adapter: "pi-durable-1.8.0" },
  });
  await storyReviewTab(page).click();
  return { url, report };
}

async function followBalanceCitation(page: Page, revision: string) {
  const symbols = page.getByRole("region", { name: "Affected story symbols" });
  await expect(
    symbols.getByRole("listitem").filter({ hasText: "remainingBalance" }),
  ).toContainText(/negative|zero|balance/i);
  await symbols
    .getByRole("link", {
      name: "remainingBalance · src/refund.ts:2",
      exact: true,
    })
    .click();
  const target = new URL(page.url());
  expect(target.searchParams.get("revision")).toBe(revision);
  expect(target.searchParams.get("path")).toBe("src/refund.ts");
  expect(target.hash).toBe("#L2");
  await expect(page.locator(target.hash)).toContainText(
    "export function remainingBalance(paid: number, refunded: number) { return paid - refunded; }",
  );
}

test("a reloaded story review opens the affected symbol at its pinned implementation line", async ({
  page,
}) => {
  const workspace = process.env.STORY_SYMBOL_WORKSPACE;
  test.skip(
    !workspace,
    "Requires indexed remainingBalance code, a changed Git head and a real provider",
  );
  test.setTimeout(360_000);
  const revision = process.env.STORY_REVIEW_CODE!;
  expect(process.env.IMPACT_NEW_CODE_HEAD).toMatch(/^[0-9a-f]{40}$/);
  expect(revision).not.toBe(process.env.IMPACT_NEW_CODE_HEAD);
  await reviewBalanceStory(page, workspace!);
  await followBalanceCitation(page, revision);
});

test("reindexing after story review disables stale findings but preserves historical citations", async ({
  page,
  request,
}) => {
  const workspace = process.env.STORY_REINDEX_WORKSPACE;
  const repo = process.env.STORY_REINDEX_DISPOSABLE_REPO;
  test.skip(
    !workspace || !repo,
    "Requires a disposable Git fixture, workspace owner and real provider",
  );
  test.setTimeout(420_000);
  const before = process.env.STORY_REVIEW_CODE!;
  const after = process.env.IMPACT_NEW_CODE_HEAD!;
  const { url, report } = await reviewBalanceStory(page, workspace!);
  const applyButtons = page.getByRole("button", {
    name: /^Add to (acceptance criteria|description)$/,
  });
  await expect(applyButtons.first()).toBeEnabled();
  const count = await applyButtons.count();
  for (const button of await applyButtons.all())
    await expect(button).toBeEnabled();
  const criteria = page.getByLabel("Acceptance criteria", { exact: true });
  const original = await criteria.inputValue();
  const codeUrl = `/api/workspaces/${workspace}/code?q=updatedBalance`;
  const index = async () => await (await page.request.get(codeUrl)).json();
  expect((await index()).indexedRevision).toBe(before);
  expect(
    execFileSync("git", ["-C", repo!, "rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim(),
  ).toBe(before);
  expect(after).not.toBe(before);
  execFileSync("git", ["-C", repo!, "merge", "--ff-only", after]);
  const origin = new URL(page.url()).origin;
  expect(
    (
      await request.post("/api/auth/login", {
        headers: { origin },
        data: {
          email: process.env.STORY_REINDEX_OWNER,
          password: process.env.STORY_REINDEX_PASSWORD,
        },
      })
    ).ok(),
  ).toBe(true);
  const sync = await request.post(
    `/api/workspaces/${workspace}/repositories/primary_application/synchronize`,
    { headers: { origin } },
  );
  expect(sync.status()).toBe(202);
  await expect.poll(index, { timeout: 60_000 }).toMatchObject({
    indexedRevision: after,
    sourceRevision: after,
    symbols: expect.arrayContaining([
      expect.objectContaining({ name: "updatedBalance" }),
    ]),
  });
  await page.reload();
  await storyReviewTab(page).click();
  await expect(
    page.getByText(/The indexed sources have changed/),
  ).toBeVisible();
  expect(await (await page.request.get(url)).json()).toMatchObject({
    sourcesChanged: true,
    report,
    session: { id: report.sessionId, status: "completed" },
  });
  await expect(applyButtons).toHaveCount(count);
  for (const button of await applyButtons.all())
    await expect(button).toBeDisabled();
  await expect(criteria).toHaveValue(original);
  await followBalanceCitation(page, before);
});

test("a reloaded story design conflict opens the human-confirmed object at its accepted snapshot", async ({
  page,
}) => {
  const workspace = process.env.STORY_DESIGN_WORKSPACE;
  test.skip(
    !workspace,
    "Requires a canonical refund story, two retained design revisions and a real provider",
  );
  test.setTimeout(360_000);
  const source = process.env.STORY_DESIGN_SOURCE!;
  const snapshot = process.env.STORY_DESIGN_SNAPSHOT!;
  const object = process.env.STORY_DESIGN_OBJECT!;
  const revision = process.env.STORY_REVIEW_CONTEXT!;
  await login(page);
  await page.goto(
    artifactUrl(
      await workspaceUrl(page, workspace!),
      "context/product/stories/refund-approval.md",
      revision,
    ),
  );
  await selectComboboxOption(
    page.getByLabel("Attach Penpot board or component"),
    `${source}:${object}:${snapshot}`,
  );
  await page.getByRole("button", { name: "Link design" }).click();
  await expect(page.getByText(/Confirmed mapping · artifact/)).toContainText(
    snapshot.slice(0, 8),
  );
  const { Pool } = createRequire(
    `${process.cwd()}/packages/database/package.json`,
  )("pg");
  const db = new Pool({
    connectionString: process.env.STORY_REVIEW_DISPOSABLE_DATABASE,
  });
  try {
    const advanced = await db.query(
      `update penpot_sources set current_snapshot_id=$1 where id=$2 and current_snapshot_id=$3
      and exists(select 1 from penpot_snapshots where id=$1 and source_id=$2)`,
      [process.env.STORY_DESIGN_NEWER, source, snapshot],
    );
    expect(advanced.rowCount).toBe(1);
  } finally {
    await db.end();
  }
  await page.getByRole("button", { name: "Edit story" }).click();
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page).toHaveURL(/\/drafts\/\d+$/);
  await page
    .getByLabel("Acceptance criteria", { exact: true })
    .fill(
      "Issue the refund immediately. Never ask for confirmation before issuing a refund.",
    );
  const save = page.waitForResponse(
    (r) => r.request().method() === "PATCH" && r.url().includes("/drafts/"),
  );
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  const draft = await (await save).json();
  const url = `/api/workspaces/${workspace}/drafts/${draft.id}/ai-review`;
  const queued = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith(url),
  );
  await storyReviewTab(page).click();
  await page.getByRole("button", { name: "Review with AI" }).click();
  expect((await queued).status()).toBe(202);
  await expect
    .poll(
      async () => (await (await page.request.get(url)).json()).session?.status,
      { timeout: 300_000, intervals: [1000, 2000] },
    )
    .toMatch(/^(completed|failed)$/);
  await page.reload();
  const { session, report } = await (await page.request.get(url)).json();
  expect(session.status, session.error).toBe("completed");
  expect(report.model).toBe(process.env.STORY_REVIEW_MODEL);
  await storyReviewTab(page).click();
  const conflict = page
    .getByRole("region", { name: "Design conflict" })
    .filter({ hasText: object });
  await expect(conflict.getByRole("heading")).toHaveText(
    "Design conflict · AI finding",
  );
  await expect(conflict).toContainText(
    `Human-confirmed mapping · artifact ${revision}`,
  );
  const retainedDraft = await page.request.get(
    `/api/workspaces/${workspace}/drafts/${draft.id}`,
  );
  expect(retainedDraft.ok()).toBe(true);
  expect(await retainedDraft.json()).toMatchObject({
    markdown: draft.markdown,
    artifact: { relationships: draft.artifact.relationships },
  });
  await expect(conflict.locator("p").first()).toContainText(/confirm/i);
  await expect(conflict).toContainText(revision);
  await expect(conflict).toContainText(
    createHash("sha256").update(draft.markdown).digest("hex"),
  );
  expect(draft.markdown).toContain(
    await conflict.locator("blockquote").innerText(),
  );
  await conflict.getByRole("link").click();
  const evidence = page.getByRole("region", { name: "Pinned design evidence" });
  for (const pin of [
    source,
    snapshot,
    object,
    "Confirmation required before issuing a refund",
  ])
    await expect(evidence).toContainText(pin);
  await expect(evidence).not.toContainText(
    "Instant refund without confirmation",
  );
});

test("reload a story review with a cited acceptance gap and requirement conflict", async ({
  page,
}) => {
  const workspace = process.env.STORY_FINDINGS_WORKSPACE;
  test.skip(
    !workspace,
    "Requires the indexed cumulative $50 refund limit and a real provider",
  );
  test.setTimeout(360_000);
  await newStory(page, workspace!);
  await page
    .getByLabel("Title", { exact: true })
    .fill("Approve refunds and email a receipt");
  await page
    .getByLabel("Description", { exact: true })
    .fill("As a shopper, I receive an email receipt for each approved refund.");
  await page
    .getByLabel("Acceptance criteria", { exact: true })
    .fill(
      "Always approve a $100 refund on one payment, even when it exceeds the cumulative refund limit.",
    );
  const save = page.waitForResponse(
    (r) => r.request().method() === "PATCH" && r.url().includes("/drafts/"),
  );
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  const draft = await (await save).json();
  const url = `/api/workspaces/${workspace}/drafts/${draft.id}/ai-review`;
  const queued = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith(url),
  );
  await storyReviewTab(page).click();
  await page.getByRole("button", { name: "Review with AI" }).click();
  expect((await queued).status()).toBe(202);
  await expect
    .poll(
      async () => (await (await page.request.get(url)).json()).session?.status,
      { timeout: 300_000, intervals: [1000, 2000] },
    )
    .toMatch(/^(completed|failed)$/);
  await page.reload();
  const { report, session } = await (await page.request.get(url)).json();
  expect(session.status, JSON.stringify(session.error)).toBe("completed");
  expect(report.model).toBe(process.env.STORY_REVIEW_MODEL);
  const hash = createHash("sha256").update(draft.markdown).digest("hex");
  await storyReviewTab(page).click();
  const gap = page
    .getByRole("region", { name: "Acceptance criteria gap" })
    .filter({ hasText: /receipt/i })
    .first();
  await expect(gap.locator("p")).toContainText(/receipt|email/i);
  await expect(gap).toContainText(hash);
  expect(draft.markdown).toContain(
    await gap.locator("blockquote").first().innerText(),
  );
  const conflict = page
    .getByRole("region", { name: "Requirement conflict" })
    .filter({ hasText: "context/product/requirements/refunds.md" })
    .first();
  await expect(conflict.locator("p")).toContainText(/refund|limit|\$100/i);
  await expect(conflict).toContainText(hash);
  await expect(conflict).toContainText(
    `context/product/requirements/refunds.md @ ${process.env.STORY_REVIEW_CONTEXT}`,
  );
  const quotes = conflict.locator("blockquote");
  await expect(quotes.first()).toContainText("$100");
  expect(draft.markdown).toContain(await quotes.first().innerText());
  await expect(quotes.nth(1)).toContainText("$50");
  expect("The limit is $50 across all refunds on one payment.").toContain(
    await quotes.nth(1).innerText(),
  );
});

test("review a saved Product story against its selected parent feature", async ({
  page,
}) => {
  const workspace = process.env.STORY_REVIEW_WORKSPACE;
  test.skip(
    !workspace,
    "Requires a disposable Product workspace with a configured real model",
  );
  test.setTimeout(360_000);
  await newStory(page, workspace!);
  await page
    .getByLabel("Title", { exact: true })
    .fill("Refund the remaining balance");
  const description = page.getByLabel("Description", { exact: true });
  const savedDescription =
    "As a shopper, I can request a partial refund against my original payment.";
  await description.fill(savedDescription);
  await page
    .getByLabel("Acceptance criteria", { exact: true })
    .fill("Reject refunds above the remaining balance.");
  await page.getByLabel("Owner", { exact: true }).fill("Payments");
  await selectComboboxOption(
    page.getByLabel("Feature, optional"),
    "partial-refunds",
  );
  const save = page.waitForResponse(
    (r) => r.request().method() === "PATCH" && r.url().includes("/drafts/"),
  );
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  const draft = await (await save).json();
  expect(draft.artifact.relationships).toContainEqual({
    type: "part-of",
    target: "partial-refunds",
  });
  const review = page.getByRole("button", { name: "Review with AI" });
  await description.fill("Unsaved alternative: issue a gift card.");
  await storyReviewTab(page).click();
  await expect(review).toBeDisabled();
  await page.reload();
  await expect(description).toHaveValue(savedDescription);
  await storyReviewTab(page).click();
  const url = `/api/workspaces/${workspace}/drafts/${draft.id}/ai-review`;
  const queued = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith(url),
  );
  await review.click();
  const response = await queued;
  expect(response.status()).toBe(202);
  const { sessionId } = await response.json();
  await expect
    .poll(
      async () => (await (await page.request.get(url)).json()).session?.status,
      { timeout: 300_000, intervals: [1000, 2000] },
    )
    .toMatch(/^(completed|failed)$/);
  await page.reload();
  const { session, report } = await (await page.request.get(url)).json();
  expect(session.status, JSON.stringify(session.error)).toBe("completed");
  const hash = createHash("sha256").update(draft.markdown).digest("hex");
  expect(report).toMatchObject({
    sessionId,
    baseRevision: draft.baseRevision,
    draftContentHash: hash,
    contextRevision: process.env.STORY_REVIEW_CONTEXT,
    codeRevision: process.env.STORY_REVIEW_CODE,
    model: process.env.STORY_REVIEW_MODEL,
    evidence: { adapter: "pi-durable-1.8.0" },
  });
  await storyReviewTab(page).click();
  await page.getByText("Review inputs", { exact: true }).click();
  const parent = page.getByRole("group", { name: "Reviewed parent feature" });
  await expect(parent).toContainText("partial-refunds");
  await expect(parent).toContainText(
    `context/product/features/partial-refunds.md @ ${report.contextRevision}`,
  );
  await expect(parent).toContainText("app:src/refund.ts#remainingBalance");
});

test("a Product-only profile reviews without application code and the contributor can still edit", async ({
  page,
}) => {
  const workspace = process.env.STORY_PRODUCT_ONLY_WORKSPACE;
  const databaseUrl = process.env.STORY_REVIEW_DISPOSABLE_DATABASE;
  test.skip(
    !workspace || !databaseUrl,
    "Requires an indexed application, a Product-only real-model profile and disposable database",
  );
  test.setTimeout(360_000);
  await newStory(page, workspace!);
  await page
    .getByLabel("Title", { exact: true })
    .fill("Request a refund receipt");
  await page
    .getByLabel("Description", { exact: true })
    .fill("As a shopper, I can request a receipt for my refund.");
  const criteria = page.getByLabel("Acceptance criteria", { exact: true });
  await criteria.fill("Identify the original payment on the receipt.");
  const save = page.waitForResponse(
    (r) => r.request().method() === "PATCH" && r.url().includes("/drafts/"),
  );
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  const draft = await (await save).json();
  const url = `/api/workspaces/${workspace}/drafts/${draft.id}/ai-review`;
  const queued = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith(url),
  );
  await storyReviewTab(page).click();
  await page.getByRole("button", { name: "Review with AI" }).click();
  const response = await queued;
  expect(response.status()).toBe(202);
  const { sessionId } = await response.json();
  const reason = "The selected profile cannot read application code.";
  const { Pool } = createRequire(
    `${process.cwd()}/packages/database/package.json`,
  )("pg");
  const db = new Pool({ connectionString: databaseUrl });
  try {
    const {
      rows: [file],
    } = await db.query(
      `select r.revision, f.content, f.path from indexed_application_files f
      join application_index_runs r on r.id = f.run_id where r.workspace_id = $1 and r.current and f.path = 'src/refund.ts'`,
      [workspace],
    );
    expect(file.content).toContain("export function remainingBalance");
    const {
      rows: [input],
    } = await db.query(
      "select instruction, evidence from proposal_review_inputs where session_id=$1",
      [sessionId],
    );
    expect(input.evidence).toMatchObject({
      capabilities: ["product"],
      codeRevision: null,
      files: [],
    });
    expect(input.instruction).not.toContain(file.revision);
    expect(input.instruction).not.toContain(file.path);
    expect(input.instruction).not.toContain("export function remainingBalance");
    const payload = JSON.parse(input.instruction.split("\n\n").at(-1));
    expect(payload.applicationCodeSnapshot).toEqual({
      revision: null,
      files: [],
    });
    expect(payload.coverageNotes).toContain(reason);
  } finally {
    await db.end();
  }
  await expect
    .poll(
      async () => (await (await page.request.get(url)).json()).session?.status,
      { timeout: 300_000, intervals: [1000, 2000] },
    )
    .toMatch(/^(completed|failed)$/);
  await page.reload();
  const { session, report } = await (await page.request.get(url)).json();
  expect(session.status, JSON.stringify(session.error)).toBe("completed");
  expect(report).toMatchObject({
    sessionId,
    codeRevision: null,
    affectedFiles: [],
    model: process.env.STORY_REVIEW_MODEL,
    evidence: {
      adapter: "pi-durable-1.8.0",
      codeFilesSupplied: 0,
      citedExcerpts: [],
      coverageNotes: expect.arrayContaining([reason]),
    },
  });
  await storyReviewTab(page).click();
  await expect(
    page.getByRole("region", { name: "Story evidence coverage" }),
  ).toContainText(reason);
  expect((await (await page.request.get(url)).json()).sourcesChanged).toBe(
    false,
  );
  const edit =
    "Identify the original payment and show the refund date on the receipt.";
  await storyEditTab(page).click();
  await criteria.fill(edit);
  const edited = page.waitForResponse(
    (r) =>
      r.request().method() === "PATCH" &&
      r.url().endsWith(`/drafts/${draft.id}`),
  );
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  expect((await edited).ok()).toBe(true);
  await page.reload();
  await expect(criteria).toHaveValue(edit);
  await storyReviewTab(page).click();
  await expect(page.getByText(/This draft was saved again/)).toBeVisible();
});
