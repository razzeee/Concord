import { expect, test } from "@playwright/test";
import { createRequire } from "node:module";

for (const persistent of [false, true])
  test(
    persistent
      ? "cleanup exhausts its retries without another dispatch or loss of session evidence"
      : "cleanup retries an expired orphan and preserves a retained session's dispatch and evidence",
    async ({ page }) => {
      const workspace = process.env.CLEANUP_WORKSPACE;
      const database = process.env.CLEANUP_DISPOSABLE_DATABASE;
      test.skip(
        !workspace || !database || database !== process.env.DATABASE_URL,
        "Requires a dedicated database, an administrator, indexed sources and an offline provider",
      );
      test.setTimeout(170_000);
      await page.goto("/login");
      await page.getByLabel("Email").fill(process.env.FEATURE_REVIEW_EMAIL!);
      await page
        .getByLabel("Password")
        .fill(process.env.FEATURE_REVIEW_PASSWORD!);
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await expect(
        page.getByRole("button", { name: "Account menu" }),
      ).toBeVisible();
      const root = `/api/workspaces/${workspace}/analysis-sessions`;
      const headers = { origin: new URL(page.url()).origin };
      async function failedSession() {
        const response = await page.request.post(root, {
          headers,
          data: {
            origin: { kind: "task", taskId: crypto.randomUUID() },
            instruction: "Inspect the pinned refund implementation.",
            capabilities: ["core", "product"],
          },
        });
        expect(response.status()).toBe(202);
        const { session } = await response.json();
        await expect
          .poll(
            async () =>
              (await (await page.request.get(`${root}/${session.id}`)).json())
                .session.status,
            { timeout: 60_000 },
          )
          .toBe("failed");
        return session.id as string;
      }
      const [retained, expired] = await Promise.all([
        failedSession(),
        failedSession(),
      ]);
      const evidence = async () =>
        await (await page.request.get(`${root}/${retained}`)).json();
      const diagnostics = async () =>
        await (
          await page.request.get(`${root}/${retained}/diagnostics`)
        ).json();
      const before = await evidence();
      const receipt = await diagnostics();
      const { Pool } = createRequire(
        `${process.cwd()}/packages/database/package.json`,
      )("pg");
      const { PgBoss } = createRequire(
        `${process.cwd()}/apps/worker/package.json`,
      )("pg-boss");
      const db = new Pool({ connectionString: database });
      const boss = new PgBoss({
        connectionString: database,
        supervise: false,
        schedule: false,
        migrate: false,
      });
      const rows = async () =>
        (
          await db.query(
            `select * from job_outbox where queue='analysis-session'
    and payload->>'analysisSessionId' in ($1,$2) order by id`,
            [retained, expired],
          )
        ).rows;
      await boss.start();
      try {
        await db.query(
          `update job_outbox set dispatched_at=now()-interval '31 days', created_at=now()-interval '32 days'
      where queue='analysis-session' and payload->>'analysisSessionId' in ($1,$2)`,
          [retained, expired],
        );
        await db.query(
          "delete from analysis_sessions where id=$1 and workspace_id=$2",
          [expired, workspace],
        );
        const aged = await rows();
        expect(aged).toHaveLength(2);
        const orphan = aged.find(
          (r: { payload: { analysisSessionId: string } }) =>
            r.payload.analysisSessionId === expired,
        );
        expect(orphan.id).toMatch(/^[a-f0-9-]{36}$/);
        const fault = `cleanup_${crypto.randomUUID().replaceAll("-", "")}`;
        // The sequence advances even when the injected exception rolls back the delete.
        await db.query(`create sequence ${fault};
      create function ${fault}() returns trigger language plpgsql as $$begin
        perform nextval('${fault}');
        if ${persistent} or currval('${fault}')=1 then raise exception 'injected dispatch cleanup failure'; end if;
        return old; end$$;
      create trigger ${fault} before delete on job_outbox for each row when (old.id='${orphan.id}') execute function ${fault}()`);
        try {
          const probe = crypto.randomUUID();
          const job = await boss.send("analysis-dispatch-cleanup", { probe });
          const state = async () =>
            (
              await db.query(
                "select state, retry_limit, retry_count, retry_delay, completed_on from pgboss.job where name='analysis-dispatch-cleanup' and id=$1",
                [job],
              )
            ).rows[0];
          await expect
            .poll(state, { timeout: 20_000 })
            .toMatchObject({ state: "retry" });
          expect(
            (await db.query(`select last_value, is_called from ${fault}`))
              .rows[0],
          ).toEqual({ last_value: "1", is_called: true });
          expect(await rows()).toEqual(aged);
          if (persistent) {
            await expect.poll(state, { timeout: 60_000 }).toMatchObject({
              state: "failed",
              retry_limit: 2,
              retry_count: 2,
              completed_on: expect.any(Date),
            });
            const terminal = await state();
            // Leave the worker and the fault active beyond another retry delay and
            // polling cycle. Count attempted deletes independently of queue state.
            await expect
              .poll(
                async () =>
                  (
                    await db.query(
                      "select clock_timestamp() > completed_on + (retry_delay + 5) * interval '1 second' as elapsed from pgboss.job where name='analysis-dispatch-cleanup' and id=$1",
                      [job],
                    )
                  ).rows[0].elapsed,
                { timeout: 35_000 },
              )
              .toBe(true);
            expect(await state()).toEqual(terminal);
            expect(
              (await db.query(`select last_value from ${fault}`)).rows[0]
                .last_value,
            ).toBe("3");
            expect(
              (
                await db.query(
                  "select id from pgboss.job where name='analysis-dispatch-cleanup' and data->>'probe'=$1",
                  [probe],
                )
              ).rows,
            ).toEqual([{ id: job }]);
            expect(await rows()).toEqual(aged);
            console.info("Exhausted cleanup", {
              job,
              retained,
              attempts: 3,
              ...terminal,
            });
          } else {
            await expect
              .poll(state, { timeout: 45_000 })
              .toMatchObject({ state: "completed", retry_count: 1 });
            expect(await rows()).toEqual(
              aged.filter((r: { id: string }) => r.id !== orphan.id),
            );
            console.info("Dispatch cleanup", {
              job,
              retained,
              removed: orphan.id,
              retries: 1,
            });
          }
          expect(await evidence()).toEqual(before);
          expect(await diagnostics()).toEqual(receipt);
          await page.goto(`/workspaces/${workspace}/sessions/${retained}`);
          await page.getByRole("tab", { name: /Activity/ }).click();
          await page.getByText("Inspect job attempts", { exact: true }).click();
          await expect(
            page.getByRole("region", { name: "Job diagnostics" }),
          ).toContainText(receipt.attempts[0].checkpoint.requestHash);
          await page.getByRole("tab", { name: /Pinned inputs/ }).click();
          for (const revision of [
            process.env.IMPACT_AFTER!,
            process.env.IMPACT_CODE!,
          ])
            await expect(
              page.getByText(revision, { exact: true }),
            ).toBeVisible();
        } finally {
          await db.query(
            `drop trigger ${fault} on job_outbox; drop function ${fault}(); drop sequence ${fault}`,
          );
        }
      } finally {
        await boss.stop();
        await db.end();
      }
    },
  );
