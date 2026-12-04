import { expect, test } from "@playwright/test";
import { selectComboboxOption } from "./combobox";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer, request as forward } from "node:http";
import { createRequire } from "node:module";

for (const unsafe of [false, true])
  test(
    unsafe
      ? "an administrator restarts an unconfirmed dispatch as a new session"
      : "a replacement worker finishes the same checkpoint without another provider submission",
    async ({ page }) => {
      const workspace = process.env.PI_RECOVERY_WORKSPACE;
      const database = process.env.PI_RECOVERY_DISPOSABLE_DATABASE;
      test.skip(
        !workspace || !database || database !== process.env.DATABASE_URL,
        "Requires a dedicated database, an application without a worker, and a real provider behind the fixture listener",
      );
      test.skip(
        unsafe && !process.env.PI_RESTART_ADMIN,
        "Requires an administrator with workspace access",
      );
      test.setTimeout(360_000);
      const { Pool } = createRequire(
        `${process.cwd()}/packages/database/package.json`,
      )("pg");
      const db = new Pool({ connectionString: database });
      const barrier = await db.connect();
      let submissions = 0;
      let withheld = false;
      // Block event persistence after dispatch, not journal writes or queue
      // heartbeats. The provider response and all checkpoint transitions are real.
      const gateway = createServer(async (req, res) => {
        if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
          res.writeHead(404).end();
          return;
        }
        submissions++;
        if (!unsafe && submissions === 1) {
          await barrier.query("begin");
          await barrier.query(
            "lock table analysis_session_events in share mode",
          );
        }
        const upstream = forward(
          {
            hostname: "127.0.0.1",
            port: Number(process.env.PI_RECOVERY_MODEL_PORT),
            method: "POST",
            path: req.url,
            headers: {
              "content-type": "application/json",
              authorization: req.headers.authorization!,
            },
          },
          (response) => {
            if (unsafe && submissions === 1) {
              withheld = true;
              response.resume();
              return;
            }
            res.writeHead(response.statusCode!, response.headers);
            response.pipe(res);
          },
        );
        upstream.on("error", () => res.destroy());
        req.pipe(upstream);
      });
      await new Promise<void>((resolve, reject) =>
        gateway
          .once("error", reject)
          .listen(
            Number(process.env.PI_RECOVERY_PROXY_PORT),
            "127.0.0.1",
            resolve,
          ),
      );
      const start = () =>
        spawn(process.execPath, ["apps/worker/dist/worker.js"], {
          stdio: "inherit",
        });
      let worker = start();
      try {
        await page.goto("/login");
        await page
          .getByLabel("Email")
          .fill(
            unsafe
              ? process.env.PI_RESTART_ADMIN!
              : process.env.FEATURE_REVIEW_EMAIL!,
          );
        await page
          .getByLabel("Password")
          .fill(process.env.FEATURE_REVIEW_PASSWORD!);
        await page
          .getByRole("button", { name: "Sign in", exact: true })
          .click();
        await expect(
          page.getByRole("button", { name: "Account menu" }),
        ).toBeVisible();
        await page.goto(`/workspaces/${workspace}/sessions`);
        const task = `resume-${crypto.randomUUID()}`;
        await page.getByLabel("Task reference").fill(task);
        await page
          .getByLabel("Instruction", { exact: true })
          .fill(
            "Record one limitation of assessing runtime behavior from symbols alone. Return exactly one high-uncertainty finding with an empty evidenceReferences list. Do not cite a file or revision.",
          );
        await selectComboboxOption(page.getByLabel("Agent profile"), {
          label: /Local review.*Workspace bot.*local\/gemma-4-e4b-it/,
        });
        await page
          .getByRole("checkbox", { name: "delivery", exact: true })
          .uncheck();
        const created = page.waitForResponse(
          (r) =>
            r.url().endsWith("/analysis-sessions") &&
            r.request().method() === "POST",
        );
        await page.getByRole("button", { name: "Start analysis" }).click();
        const { session } = await (await created).json();
        const checkpoint = async () =>
          (
            await db.query(
              "select operation_id, checkpoint from pi_durable_operations where analysis_session_id=$1",
              [session.id],
            )
          ).rows;
        if (unsafe)
          await expect.poll(() => withheld, { timeout: 160_000 }).toBe(true);
        await expect
          .poll(checkpoint, { timeout: 160_000 })
          .toMatchObject([
            { checkpoint: { phase: unsafe ? "running" : "completed" } },
          ]);
        const original = await checkpoint();
        const turn = original[0].checkpoint;
        const serialized = turn.request.instruction.split("\n\n").at(-1);
        expect(createHash("sha256").update(serialized).digest("hex")).toBe(
          turn.request.inputHash,
        );
        expect(JSON.parse(serialized)).toMatchObject({
          task: { id: task },
          sources: {
            code: { revision: process.env.IMPACT_CODE },
            context: { revision: process.env.IMPACT_AFTER },
          },
        });
        const url = `/api/workspaces/${workspace}/analysis-sessions/${session.id}`;
        const detail = async () => await (await page.request.get(url)).json();
        expect(await detail()).toMatchObject({
          session: { status: "running" },
          findings: [],
        });
        expect(submissions).toBe(1);
        const stopped = once(worker, "exit");
        worker.kill("SIGKILL");
        expect((await stopped)[1]).toBe("SIGKILL");
        await barrier.query("rollback");
        worker = start();
        if (unsafe) {
          await expect.poll(detail, { timeout: 150_000 }).toMatchObject({
            session: {
              status: "failed",
              error: {
                code: "pi_durable_dispatch_unconfirmed",
                retryable: false,
              },
            },
          });
          const failed = await detail();
          const abandoned = await checkpoint();
          expect(submissions).toBe(1);
          await page.reload();
          const restart = page.waitForResponse(
            (r) =>
              r.url().endsWith(`${url}/restart`) &&
              r.request().method() === "POST",
          );
          await page
            .getByRole("button", {
              name: "Start new session from recorded inputs",
            })
            .click();
          const response = await restart;
          expect(response.status()).toBe(202);
          const { session: next } = await response.json();
          expect(next.id).not.toBe(session.id);
          expect(next.sources).toEqual(failed.session.sources);
          await expect(page).toHaveURL(new RegExp(`/sessions/${next.id}$`));
          await expect(
            page.getByRole("status", { name: "Analysis status" }),
          ).toContainText("Completed", { timeout: 120_000 });
          const replay = await page.request.post(`${url}/restart`, {
            data: {},
            headers: { origin: new URL(page.url()).origin },
          });
          expect(await replay.json()).toMatchObject({
            session: { id: next.id },
          });
          const {
            rows: [fresh],
          } = await db.query(
            "select operation_id, checkpoint from pi_durable_operations where analysis_session_id=$1",
            [next.id],
          );
          expect(fresh.operation_id).not.toBe(original[0].operation_id);
          expect(fresh.checkpoint).toMatchObject({
            phase: "completed",
            request: {
              sessionId: next.id,
              operationId: fresh.operation_id,
              inputHash: turn.request.inputHash,
              instruction: turn.request.instruction,
            },
          });
          expect(await detail()).toEqual(failed);
          expect(await checkpoint()).toEqual(abandoned);
          expect(submissions).toBe(2);
          console.info("Restarted unconfirmed dispatch", {
            failed: session.id,
            replacement: next.id,
            inputHash: turn.request.inputHash,
            submissions,
          });
          return;
        }
        await expect
          .poll(detail, { timeout: 150_000 })
          .toMatchObject({ session: { status: "completed", attemptCount: 1 } });
        await page.reload();
        await expect(
          page.getByRole("status", { name: "Analysis status" }),
        ).toContainText("Completed");
        expect(await checkpoint()).toEqual(original);
        const result = await detail();
        expect(result.findings.length).toBeGreaterThan(0);
        expect(
          result.events.filter(
            (event: { type: string; status?: string }) =>
              event.type === "lifecycle" && event.status === "completed",
          ),
        ).toHaveLength(1);
        expect(submissions).toBe(1);
        const {
          rows: [job],
        } = await db.query(
          "select j.retry_count from pgboss.job j join analysis_session_attempts a on a.job_id=j.id::text where a.analysis_session_id=$1 and j.name='analysis-session'",
          [session.id],
        );
        expect(job.retry_count).toBe(1);
        console.info("Recovered analysis", {
          session: session.id,
          operation: original[0].operation_id,
          inputHash: turn.request.inputHash,
          submissions,
          redeliveries: job.retry_count,
          findings: result.findings.length,
        });
      } finally {
        if (worker.exitCode === null && worker.signalCode === null) {
          const stopped = once(worker, "exit");
          worker.kill("SIGKILL");
          await stopped;
        }
        await barrier.query("rollback");
        barrier.release();
        gateway.closeAllConnections();
        await new Promise<void>((resolve) => gateway.close(() => resolve()));
        await db.end();
      }
    },
  );
