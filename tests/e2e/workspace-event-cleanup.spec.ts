import { expect, test } from "@playwright/test";
import { createRequire } from "node:module";

test("workspace event expiry preserves analysis replay and the worker's duplicate-dispatch receipt", async ({
  page,
}) => {
  const workspace = process.env.EVENT_CLEANUP_WORKSPACE;
  const database = process.env.EVENT_CLEANUP_DATABASE;
  test.skip(
    !workspace || !database || database !== process.env.DATABASE_URL,
    "Requires disposable PostgreSQL, workspace creation without provisioning and an offline task profile",
  );
  test.setTimeout(140_000);
  await page.goto("/login");
  await page.getByLabel("Email").fill(process.env.FEATURE_REVIEW_EMAIL!);
  await page.getByLabel("Password").fill(process.env.FEATURE_REVIEW_PASSWORD!);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Account menu" }),
  ).toBeVisible();
  const headers = { origin: new URL(page.url()).origin };
  const root = `/api/workspaces/${workspace}/analysis-sessions`;
  const response = await page.request.post(root, {
    headers,
    data: {
      origin: { kind: "task", taskId: crypto.randomUUID() },
      instruction: "Inspect the refund implementation.",
      capabilities: ["core", "product"],
    },
  });
  expect(response.status()).toBe(202);
  const { session } = await response.json();
  const detail = async () =>
    await (await page.request.get(`${root}/${session.id}`)).json();
  await expect
    .poll(async () => (await detail()).session.status, { timeout: 60_000 })
    .toBe("failed");
  async function createWorkspace() {
    const response = await page.request.post("/api/workspaces", {
      headers,
      data: {
        name: "Event retention",
        slug: `events-${crypto.randomUUID()}`,
        capabilities: ["core"],
      },
    });
    expect(response.status()).toBe(201);
    return (await response.json()).id;
  }
  const aged = await createWorkspace();
  const fresh = await createWorkspace();
  const { Pool } = createRequire(
    `${process.cwd()}/packages/database/package.json`,
  )("pg");
  const { PgBoss } = createRequire(`${process.cwd()}/apps/worker/package.json`)(
    "pg-boss",
  );
  const db = new Pool({ connectionString: database });
  const boss = new PgBoss({
    connectionString: database,
    migrate: false,
    schedule: false,
    supervise: false,
  });
  const events = async (id: string) =>
    (
      await db.query(
        "select * from session_events where workspace_id=$1 order by id",
        [id],
      )
    ).rows;
  const completed = async (queue: string, job: string) =>
    expect
      .poll(
        async () =>
          (
            await db.query(
              "select state from pgboss.job where name=$1 and id=$2",
              [queue, job],
            )
          ).rows[0]?.state,
        { timeout: 30_000 },
      )
      .toBe("completed");
  try {
    await boss.start();
    await expect
      .poll(() => events(aged))
      .toMatchObject([
        { type: "workspace.created", operation_key: null },
        { type: "workspace.ready", operation_key: expect.any(String) },
      ]);
    await db.query(
      "update session_events set created_at=now()-interval '31 days' where workspace_id=$1",
      [aged],
    );
    await db.query(
      "update analysis_session_events set created_at=now()-interval '31 days' where analysis_session_id=$1",
      [session.id],
    );
    const [expired, receipt] = await events(aged);
    const before = (await detail()).events;
    const progress = "Pi Durable is reviewing the saved inputs.";
    expect(before).toContainEqual(
      expect.objectContaining({ type: "progress", message: progress }),
    );
    await page.goto(`/workspaces/${workspace}/sessions/${session.id}`);
    await page.getByRole("tab", { name: /Activity/ }).click();
    await expect(page.getByText(progress, { exact: true })).toBeVisible();
    const cleanup = await boss.send("workspace-event-cleanup", {});
    await completed("workspace-event-cleanup", cleanup);
    expect(await events(aged)).toEqual([receipt]);
    expect(await events(fresh)).toContainEqual(
      expect.objectContaining({
        type: "workspace.created",
        operation_key: null,
      }),
    );
    const {
      rows: [dispatch],
    } = await db.query(
      "select payload from job_outbox where id=$1 and queue='workspace-created'",
      [receipt.payload.operationId],
    );
    const duplicate = await boss.send("workspace-created", dispatch.payload);
    await completed("workspace-created", duplicate);
    expect(await events(aged)).toEqual([receipt]);
    expect(
      (
        await db.query(
          "select request_id from audit_events where workspace_id=$1 and action='workspace.ready'",
          [aged],
        )
      ).rows,
    ).toEqual([{ request_id: receipt.payload.jobId }]);
    expect((await detail()).events).toEqual(before);
    await page.reload();
    await page.getByRole("tab", { name: /Activity/ }).click();
    await expect(page.getByText(progress, { exact: true })).toBeVisible();
    console.info("Event retention", {
      expired: expired.id,
      protected: receipt.id,
      cleanup,
      duplicate,
      replayed: before.length,
      session: session.id,
    });
  } finally {
    await boss.stop();
    await db.end();
  }
});
