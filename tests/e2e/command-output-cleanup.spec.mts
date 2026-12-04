import { mkdir, readFile, writeFile, utimes } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { createRequire } from "node:module";
import { createHash, randomUUID } from "node:crypto";

for (const stream of ["stdout", "stderr"] as const)
  test(`expired ${stream} cleanup preserves the retained session download`, async ({
    page,
  }) => {
    const workspaceId = process.env.OUTPUT_CLEANUP_WORKSPACE;
    const url = process.env.OUTPUT_CLEANUP_DATABASE;
    const root = process.env.CONCORD_ARTIFACT_DIR!;
    test.skip(
      !root || !workspaceId || !url || url !== process.env.DATABASE_URL,
      "Requires a disposable worker, database and artifact directory",
    );
    test.setTimeout(90_000);
    const req = createRequire(`${process.cwd()}/apps/worker/package.json`);
    const d = await import(req.resolve("@concord/database"));
    const { commandLimits, commandObjectPrefix } = await import(
      req.resolve("@concord/contracts")
    );
    const { recordCommandRequest } = await import(
      req.resolve("@concord/commands")
    );
    const { prepareCommandExecution, finishCommandExecution } = await import(
      req.resolve("@concord/commands/execution")
    );
    const { PgBoss } = req("pg-boss");
    const database = d.createDatabase(url);
    const boss = new PgBoss({
      connectionString: url,
      migrate: false,
      supervise: false,
      schedule: false,
    });
    const hash = (bytes: Buffer | string) =>
      createHash("sha256").update(bytes).digest("hex");
    try {
      await boss.start();
      await page.goto("/login");
      await page.getByLabel("Email").fill(process.env.FEATURE_REVIEW_EMAIL!);
      await page
        .getByLabel("Password")
        .fill(process.env.FEATURE_REVIEW_PASSWORD!);
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await expect(
        page.getByRole("button", { name: "Account menu" }),
      ).toBeVisible();
      const { user } = await (await page.request.get("/api/session")).json();
      const [session] = await database.db
        .insert(d.analysisSessions)
        .values({
          workspaceId,
          requestedByUserId: user.id,
          operationId: randomUUID(),
          origin: { kind: "task", taskId: "output-retention" },
          instruction: "Inspect retained output",
          capabilities: ["core"],
          status: "running",
          attemptCount: 1,
          executionProvenance: {
            agent: "concord-analysis-agent",
            adapter: "deterministic-fake",
            model: "deterministic-v1",
            provider: "concord",
          },
        })
        .returning();
      const [attempt] = await database.db
        .insert(d.analysisSessionAttempts)
        .values({
          workspaceId,
          analysisSessionId: session.id,
          attemptNumber: 1,
          operationId: randomUUID(),
          status: "running",
        })
        .returning();
      const sources = ["context", "code"].map((kind) => ({
        kind,
        availability: "unavailable",
        connectionId: null,
        sourceGeneration: null,
        snapshotId: null,
        revision: null,
      }));
      await database.db.insert(d.analysisSessionSources).values(
        sources.map(({ kind }) => ({
          kind,
          workspaceId,
          analysisSessionId: session.id,
          availability: "unavailable",
          unavailableReason: "not configured",
        })),
      );
      const command = await recordCommandRequest(
        database.db,
        {
          version: "command-request-v1",
          workspaceId,
          analysisSessionId: session.id,
          attemptId: attempt.id,
          commandRequestId: randomUUID(),
          generation: 1,
          command: {
            executable: "git",
            arguments: ["ls-files"],
            workingDirectory: ".",
          },
          sources,
          network: "none",
          secrets: [],
          limits: commandLimits,
          resultContractVersion: "command-result-v1",
        },
        randomUUID(),
      );
      const {
        rows: [dispatch],
      } = await database.pool.query(
        "select payload from job_outbox where queue='command-execute' and payload->>'commandId'=$1",
        [command.id],
      );
      const body = await prepareCommandExecution(database.db, dispatch.payload);
      const key = `${body.objectPrefix}/${stream}`;
      const orphan = `${commandObjectPrefix(workspaceId, session.id, command.id, randomUUID())}/${stream}`;
      const bytes = Buffer.from(
        stream === "stdout"
          ? "src/refund.ts\0tests/refund.test.ts\n"
          : "Unable to collect the remaining command output.\n",
      );
      const cleanup = async () => {
        const job = await boss.send("command-output-cleanup", {});
        await expect
          .poll(
            async () =>
              (
                await database.pool.query(
                  "select state from pgboss.job where name='command-output-cleanup' and id=$1",
                  [job],
                )
              ).rows[0]?.state,
            { timeout: 30_000 },
          )
          .toBe("completed");
        return job;
      };
      for (const object of [key, orphan]) {
        const file = join(root, object);
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, bytes);
        await utimes(file, 0, 0);
      }
      const at = new Date().toISOString();
      const artifact = {
        bucket: "local",
        key,
        bytes: bytes.length,
        checksum: hash(bytes),
        mediaType: "application/octet-stream",
      };
      if (stream === "stderr") {
        const { rows } = await database.pool.query(
          "select state,result from command_executions where id=$1",
          [body.executionId],
        );
        expect(rows).toEqual([{ state: "running", result: null }]);
        await cleanup();
        await expect(readFile(join(root, orphan))).rejects.toMatchObject({
          code: "ENOENT",
        });
        expect(await readFile(join(root, key))).toEqual(bytes);
      }
      // A partial terminal receipt makes the collected stream downloadable.
      expect(
        await finishCommandExecution(database.db, dispatch.payload, {
          version: "command-result-v1",
          executionOperationId: body.executionOperationId,
          commandDigest: command.digest,
          verificationDigest: hash(
            `command-verification-v1\n${body.policyDecisionId}\n${body.executionOperationId}\n${hash(JSON.stringify(body))}`,
          ),
          state: "failed",
          reason: "collection_failed",
          exitCode: null,
          signal: null,
          limits: commandLimits,
          runtime: {
            kind: "rootless-podman",
            imageDigest: `sha256:${"a".repeat(64)}`,
          },
          stdout: {
            head: "",
            tail: "",
            omittedBytes: 0,
            artifact: stream === "stdout" ? artifact : null,
          },
          stderr: {
            head: "",
            tail: "",
            omittedBytes: 0,
            artifact: stream === "stderr" ? artifact : null,
          },
          diff: null,
          changedFiles: { complete: false, files: [] },
          cleanup: "completed",
          sourceCleanup: "completed",
          startedAt: at,
          completedAt: at,
        }),
      ).toBe(true);
      const job = await cleanup();
      await expect(readFile(join(root, orphan))).rejects.toMatchObject({
        code: "ENOENT",
      });
      await page.goto(`/workspaces/${workspaceId}/sessions/${session.id}`);
      const link = page.getByRole("link", {
        name: `Download complete ${stream}`,
      });
      await expect(link).toBeVisible();
      const recorded = (
        await (
          await page.request.get(
            `/api/workspaces/${workspaceId}/analysis-sessions/${session.id}`,
          )
        ).json()
      ).commands[0].execution.result[stream].artifact;
      const download = await page.request.get(
        (await link.getAttribute("href"))!,
      );
      expect(download.status()).toBe(200);
      const actual = await download.body();
      expect(actual).toEqual(bytes);
      expect(recorded).toMatchObject({
        key,
        checksum: hash(actual),
        bytes: actual.length,
      });
      console.info(`Retained ${stream}`, {
        session: session.id,
        job,
        checksum: recorded.checksum,
        bytes: actual.length,
      });
    } finally {
      await database.pool.end();
      await boss.stop();
    }
  });
