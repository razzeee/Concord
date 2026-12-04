import { expect, test } from "@playwright/test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { createRequire } from "node:module";

test("an administrator cancels another member's queued and running sessions with recorded reasons", async ({
  page,
  request,
  baseURL,
}) => {
  const workspace = process.env.OPERATOR_CANCEL_WORKSPACE;
  const database = process.env.OPERATOR_CANCEL_DATABASE;
  test.skip(
    !workspace || !database || database !== process.env.DATABASE_URL,
    "Requires a disposable workspace without a worker and a profile pointing at the fixture listener",
  );
  test.setTimeout(100_000);
  const { Pool } = createRequire(
    `${process.cwd()}/packages/database/package.json`,
  )("pg");
  const db = new Pool({ connectionString: database });
  const headers = { origin: new URL(baseURL!).origin };
  const root = `/api/workspaces/${workspace}/analysis-sessions`;
  const password = process.env.FEATURE_REVIEW_PASSWORD!;
  const requester = await request.post("/api/auth/login", {
    headers,
    data: { email: process.env.DIAGNOSTICS_OWNER, password },
  });
  expect(requester.ok()).toBe(true);
  await page.goto("/login");
  await page.getByLabel("Email").fill(process.env.FEATURE_REVIEW_EMAIL!);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Account menu" }),
  ).toBeVisible();
  const { user } = await (await page.request.get("/api/session")).json();
  expect(user.isAdministrator).toBe(true);
  let submissions = 0;
  // Keep the provider pending until cancellation; no generated findings are needed.
  const listener = createServer((req) => {
    if (req.method === "POST" && req.url === "/v1/chat/completions")
      submissions++;
  });
  await new Promise<void>((resolve, reject) =>
    listener
      .once("error", reject)
      .listen(Number(process.env.OPERATOR_CANCEL_PORT), "127.0.0.1", resolve),
  );
  let worker: ReturnType<typeof spawn> | undefined;
  try {
    for (const state of ["Queued", "Running"]) {
      const started = await request.post(root, {
        headers,
        data: {
          origin: {
            kind: "task",
            taskId: `cancel-${state}-${crypto.randomUUID()}`,
          },
          instruction: "Inspect the refund implementation",
          capabilities: ["core", "product"],
        },
      });
      expect(started.status()).toBe(202);
      const { session } = await started.json();
      expect(session.requestedByUserId).not.toBe(user.id);
      await page.goto(`/workspaces/${workspace}/sessions/${session.id}`);
      const status = page.getByRole("status", { name: "Analysis status" });
      await expect(status).toContainText(state, { timeout: 30_000 });
      if (state === "Running")
        await expect.poll(() => submissions, { timeout: 20_000 }).toBe(1);
      const reason = `${state} analysis superseded by the corrected refund requirement.`;
      await page.getByLabel("Cancellation reason (optional)").fill(reason);
      await page.getByRole("button", { name: "Cancel analysis" }).click();
      await expect(status).toContainText("Cancelled", { timeout: 30_000 });
      await page.reload();
      await page.getByRole("tab", { name: /Activity/ }).click();
      await page.getByText("Inspect job attempts", { exact: true }).click();
      const panel = page.getByRole("region", { name: "Job diagnostics" });
      await expect(panel).toContainText(`Reason: ${reason}`);
      await expect(panel).toContainText("Attempt 1: cancelled");
      const { audit } = await (
        await page.request.get(`${root}/${session.id}/diagnostics`)
      ).json();
      expect(
        audit.filter((event: { reason: string }) => event.reason === reason),
      ).toEqual([
        expect.objectContaining({
          actorId: user.id,
          action:
            state === "Queued"
              ? "analysis_session.cancelled"
              : "analysis_session.cancellation_requested",
        }),
      ]);
      if (state === "Queued") {
        worker = spawn(process.execPath, ["apps/worker/dist/worker.js"], {
          stdio: "inherit",
        });
        await expect
          .poll(
            async () =>
              (await db.query("select to_regclass('pgboss.job') as relation"))
                .rows[0].relation,
            { timeout: 20_000 },
          )
          .toBe("pgboss.job");
      }
      await expect
        .poll(
          async () =>
            (
              await db.query(
                "select state from pgboss.job where name='analysis-session' and data->>'analysisSessionId'=$1",
                [session.id],
              )
            ).rows,
          { timeout: 30_000 },
        )
        .toEqual([{ state: "completed" }]);
      expect(submissions).toBe(state === "Queued" ? 0 : 1);
      const checkpoints = (
        await db.query(
          "select checkpoint->>'phase' as phase from pi_durable_operations where analysis_session_id=$1",
          [session.id],
        )
      ).rows;
      expect(checkpoints).toEqual(
        state === "Queued" ? [] : [{ phase: "cancelled" }],
      );
    }
  } finally {
    listener.closeAllConnections();
    await new Promise<void>((resolve) => listener.close(() => resolve()));
    if (worker && worker.exitCode === null && worker.signalCode === null) {
      const stopped = once(worker, "exit");
      worker.kill("SIGTERM");
      await stopped;
    }
    await db.end();
  }
});
