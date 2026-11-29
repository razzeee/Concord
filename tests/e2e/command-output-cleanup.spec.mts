import { expect, test } from "@playwright/test";
import { createRequire } from "node:module";
import { createHash, randomUUID } from "node:crypto";
import { createServer, request as forward } from "node:http";

for (const stream of ["stdout", "stderr"] as const) test(`expired ${stream} cleanup preserves the retained session download`, async ({ page }) => {
  const workspaceId = process.env.OUTPUT_CLEANUP_WORKSPACE;
  const url = process.env.OUTPUT_CLEANUP_DATABASE;
  const backend = process.env.OUTPUT_CLEANUP_MINIO;
  test.skip(!workspaceId || !backend || !url || url !== process.env.DATABASE_URL, "Requires a disposable worker, database and MinIO bucket");
  test.setTimeout(90_000);
  const req = createRequire(`${process.cwd()}/apps/worker/package.json`);
  const d = await import(req.resolve("@concord/database"));
  const { commandLimits, commandObjectPrefix } = await import(req.resolve("@concord/contracts"));
  const { recordCommandRequest } = await import(req.resolve("@concord/commands"));
  const { prepareCommandExecution, finishCommandExecution } = await import(req.resolve("@concord/commands/execution"));
  const { PgBoss } = req("pg-boss");
  const { S3Client, CreateBucketCommand, PutObjectCommand, GetObjectCommand } = req("@aws-sdk/client-s3");
  const store = new S3Client({ endpoint: backend, region: "us-east-1", forcePathStyle: true, credentials: {
    accessKeyId: process.env.S3_ACCESS_KEY_ID, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
  } });
  const bucket = process.env.S3_COMMAND_BUCKET!;
  const database = d.createDatabase(url);
  const boss = new PgBoss({ connectionString: url, migrate: false, supervise: false, schedule: false });
  const aged = new Set<string>();
  const listed = new Set<string>();
  const deletions: string[] = [];
  const proxy = createServer((request, reply) => {
    const path = new URL(request.url!, backend);
    if (request.method === "DELETE") deletions.push(path.pathname);
    const upstream = forward(path, { headers: request.headers, method: request.method }, async response => {
      if (path.searchParams.has("list-type") && response.statusCode === 200) {
        const chunks = [];
        for await (const chunk of response) chunks.push(chunk);
        const xml = Buffer.concat(chunks).toString().replace(/<Contents>[\s\S]*?<\/Contents>/g, entry => {
          const key = /<Key>(.*?)<\/Key>/.exec(entry)?.[1];
          if (!key || !aged.has(key)) return entry;
          listed.add(key);
          return entry.replace(/<LastModified>.*?<\/LastModified>/, "<LastModified>2000-01-01T00:00:00.000Z</LastModified>");
        });
        reply.writeHead(200, { "content-type": "application/xml" }).end(xml);
      } else {
        reply.writeHead(response.statusCode!, response.headers);
        response.pipe(reply);
      }
    });
    upstream.on("error", () => reply.destroy());
    request.pipe(upstream);
  });
  const hash = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
  try {
    await new Promise<void>((resolve, reject) => proxy.once("error", reject).listen(Number(new URL(process.env.S3_ENDPOINT!).port), "127.0.0.1", resolve));
    await boss.start();
    try { await store.send(new CreateBucketCommand({ Bucket: bucket })); }
    catch (error) { if (!(error instanceof Error && error.name === "BucketAlreadyOwnedByYou")) throw error; }
    await page.goto("/login");
    await page.getByLabel("Email").fill(process.env.FEATURE_REVIEW_EMAIL!);
    await page.getByLabel("Password").fill(process.env.FEATURE_REVIEW_PASSWORD!);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("button", { name: "Account menu" })).toBeVisible();
    const { user } = await (await page.request.get("/api/session")).json();
    const [session] = await database.db.insert(d.analysisSessions).values({ workspaceId, requestedByUserId: user.id, operationId: randomUUID(),
      origin: { kind: "task", taskId: "output-retention" }, instruction: "Inspect retained output", capabilities: ["core"], status: "running", attemptCount: 1,
      executionProvenance: { agent: "concord-analysis-agent", adapter: "deterministic-fake", model: "deterministic-v1", provider: "concord" } }).returning();
    const [attempt] = await database.db.insert(d.analysisSessionAttempts).values({ workspaceId, analysisSessionId: session.id, attemptNumber: 1, operationId: randomUUID(), status: "running" }).returning();
    const sources = ["context", "code"].map(kind => ({ kind, availability: "unavailable", connectionId: null, sourceGeneration: null, snapshotId: null, revision: null }));
    await database.db.insert(d.analysisSessionSources).values(sources.map(({ kind }) => ({ kind, workspaceId, analysisSessionId: session.id, availability: "unavailable", unavailableReason: "not configured" })));
    const command = await recordCommandRequest(database.db, { version: "command-request-v1", workspaceId, analysisSessionId: session.id, attemptId: attempt.id,
      commandRequestId: randomUUID(), generation: 1, command: { executable: "git", arguments: ["ls-files"], workingDirectory: "." }, sources,
      network: "none", secrets: [], limits: commandLimits, resultContractVersion: "command-result-v1" }, randomUUID());
    const { rows: [dispatch] } = await database.pool.query("select payload from job_outbox where queue='command-execute' and payload->>'commandId'=$1", [command.id]);
    const body = await prepareCommandExecution(database.db, dispatch.payload);
    const key = `${body.objectPrefix}/${stream}`;
    const orphan = `${commandObjectPrefix(workspaceId, session.id, command.id, randomUUID())}/${stream}`;
    const bytes = Buffer.from(stream === "stdout" ? "src/refund.ts\0tests/refund.test.ts\n" : "Unable to collect the remaining command output.\n");
    const cleanup = async () => {
      const job = await boss.send("command-output-cleanup", {});
      await expect.poll(async () => (await database.pool.query("select state from pgboss.job where name='command-output-cleanup' and id=$1", [job])).rows[0]?.state,
        { timeout: 30_000 }).toBe("completed");
      return job;
    };
    for (const object of [key, orphan]) {
      await store.send(new PutObjectCommand({ Bucket: bucket, Key: object, Body: bytes }));
      aged.add(object);
    }
    const at = new Date().toISOString();
    const artifact = { bucket, key, bytes: bytes.length, checksum: hash(bytes), mediaType: "application/octet-stream" };
    if (stream === "stderr") {
      const { rows } = await database.pool.query("select state,result from command_executions where id=$1", [body.executionId]);
      expect(rows).toEqual([{ state: "running", result: null }]);
      await cleanup();
      expect(listed).toEqual(aged);
      expect(deletions).toEqual([`/${bucket}/${orphan}`]);
      const pending = await store.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      expect(Buffer.from(await pending.Body.transformToByteArray())).toEqual(bytes);
      listed.clear();
    }
    // A partial terminal receipt makes the collected stream downloadable.
    expect(await finishCommandExecution(database.db, dispatch.payload, { version: "command-result-v1", executionOperationId: body.executionOperationId,
      commandDigest: command.digest, verificationDigest: hash(`command-verification-v1\n${body.policyDecisionId}\n${body.executionOperationId}\n${hash(JSON.stringify(body))}`),
      state: "failed", reason: "collection_failed", exitCode: null, signal: null, limits: commandLimits, runtime: { kind: "rootless-podman", imageDigest: `sha256:${"a".repeat(64)}` },
      stdout: { head: "", tail: "", omittedBytes: 0, artifact: stream === "stdout" ? artifact : null },
      stderr: { head: "", tail: "", omittedBytes: 0, artifact: stream === "stderr" ? artifact : null }, diff: null,
      changedFiles: { complete: false, files: [] }, cleanup: "completed", sourceCleanup: "completed", startedAt: at, completedAt: at })).toBe(true);
    const job = await cleanup();
    expect(listed).toEqual(stream === "stderr" ? new Set([key]) : aged);
    expect(deletions).toEqual([`/${bucket}/${orphan}`]);
    await expect(store.send(new GetObjectCommand({ Bucket: bucket, Key: orphan }))).rejects.toMatchObject({ $metadata: { httpStatusCode: 404 } });
    await page.goto(`/workspaces/${workspaceId}/sessions/${session.id}`);
    const link = page.getByRole("link", { name: `Download complete ${stream}` });
    await expect(link).toBeVisible();
    const recorded = (await (await page.request.get(`/api/workspaces/${workspaceId}/analysis-sessions/${session.id}`)).json()).commands[0].execution.result[stream].artifact;
    const download = await page.request.get((await link.getAttribute("href"))!);
    expect(download.status()).toBe(200);
    const actual = await download.body();
    expect(actual).toEqual(bytes);
    expect(recorded).toMatchObject({ key, checksum: hash(actual), bytes: actual.length });
    console.info(`Retained ${stream}`, { session: session.id, job, checksum: recorded.checksum, bytes: actual.length });
  } finally {
    proxy.closeAllConnections();
    await new Promise<void>(resolve => proxy.close(() => resolve()));
    await database.pool.end();
    await boss.stop();
    store.destroy();
  }
});
