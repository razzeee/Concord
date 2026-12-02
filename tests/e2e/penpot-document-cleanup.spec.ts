import { expect, test } from "@playwright/test";
import { selectComboboxOption } from "./combobox.js";
import { createHash } from "node:crypto";
import { createServer, request as forward } from "node:http";
import { createRequire } from "node:module";

test("stored design evidence survives an orphan deletion failure and retry", async ({ page }) => {
  const database = process.env.OBJECT_CLEANUP_DATABASE;
  const workspace = process.env.OBJECT_CLEANUP_WORKSPACE;
  const backend = process.env.OBJECT_CLEANUP_MINIO;
  test.skip(!workspace || !backend || !database || database !== process.env.DATABASE_URL, "Requires disposable MinIO, PostgreSQL, and a worker configured to use the fixture listener");
  test.setTimeout(210_000);
  const requireWorker = createRequire(`${process.cwd()}/apps/worker/package.json`);
  const { PgBoss } = requireWorker("pg-boss");
  const { Pool } = createRequire(`${process.cwd()}/packages/database/package.json`)("pg");
  const { S3Client, PutObjectCommand, GetObjectCommand, CreateBucketCommand } = requireWorker("@aws-sdk/client-s3");
  const db = new Pool({ connectionString: database });
  const boss = new PgBoss({ connectionString: database, schedule: false, supervise: false, migrate: false });
  const store = new S3Client({ endpoint: backend, forcePathStyle: true, region: "us-east-1", credentials: {
    accessKeyId: process.env.S3_ACCESS_KEY_ID, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
  } });
  const bucket = process.env.S3_BUCKET!;
  const board = process.env.PI_TASK_BOARD!;
  const keyFor = (digest: string) => `penpot/${workspace}/${process.env.STORY_DESIGN_SOURCE}/${digest}.json`;
  const hash = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  const document = JSON.stringify({ data: { pagesIndex: { page: { objects: { [board]: { type: "frame", name: "Retained refund confirmation" } } } } } });
  const retained = keyFor(hash(document));
  const orphanDocument = JSON.stringify({ name: "Unpublished confirmation" });
  const orphan = keyFor(hash(orphanDocument));
  const deletes: string[] = [];
  // MinIO owns the bytes. Age only these two listing entries and refuse the
  // first orphan DELETE before forwarding it to the disposable bucket.
  const proxy = createServer((req, res) => {
    const path = new URL(req.url!, backend);
    if (req.method === "DELETE") {
      deletes.push(path.pathname);
      if (path.pathname === `/${bucket}/${orphan}` && deletes.length === 1) {
        res.writeHead(403, { "content-type": "application/xml" }).end("<Error><Code>AccessDenied</Code></Error>");
        return;
      }
    }
    const upstream = forward(path, { headers: req.headers, method: req.method }, async response => {
      if (path.searchParams.has("list-type") && response.statusCode === 200) {
        const chunks = [];
        for await (const chunk of response) chunks.push(chunk);
        const body = Buffer.concat(chunks).toString().replace(/<Contents>[\s\S]*?<\/Contents>/g, entry =>
          [orphan, retained].some(key => entry.includes(`<Key>${key}</Key>`))
            ? entry.replace(/<LastModified>.*?<\/LastModified>/, "<LastModified>2000-01-01T00:00:00.000Z</LastModified>") : entry);
        res.writeHead(200, { "content-type": "application/xml" }).end(body);
      } else {
        res.writeHead(response.statusCode!, response.headers);
        response.pipe(res);
      }
    });
    upstream.on("error", () => res.destroy());
    req.pipe(upstream);
  });
  await new Promise<void>((resolve, reject) => proxy.once("error", reject).listen(Number(new URL(process.env.S3_ENDPOINT!).port), "127.0.0.1", resolve));
  const read = async (key: string) => (await store.send(new GetObjectCommand({ Bucket: bucket, Key: key }))).Body.transformToByteArray();
  try {
    await boss.start();
    await store.send(new CreateBucketCommand({ Bucket: bucket }));
    for (const [key, bytes] of [[retained, document], [orphan, orphanDocument]])
      await store.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: bytes }));
    const snapshot = process.env.PI_TASK_SNAPSHOT!;
    await db.query("update penpot_snapshots set document_key=$1,document_checksum=$2,document_bytes=$3 where id=$4",
      [retained, hash(document), Buffer.byteLength(document), snapshot]);
    await page.goto("/login");
    await page.getByLabel("Email").fill(process.env.FEATURE_REVIEW_EMAIL!);
    await page.getByLabel("Password").fill(process.env.FEATURE_REVIEW_PASSWORD!);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("button", { name: "Account menu" })).toBeVisible();
    await page.goto(`/workspaces/${workspace}/sessions`);
    await page.getByLabel("Task reference").fill(`retention-${crypto.randomUUID()}`);
    await page.getByLabel("Instruction", { exact: true }).fill("Record one limitation of assessing behavior from symbols alone. Return one high-uncertainty finding with an empty evidenceReferences list.");
    await page.getByRole("checkbox", { name: "delivery", exact: true }).uncheck();
    await selectComboboxOption(page.getByLabel("Agent profile"), { label: /Local review.*Workspace bot.*local\/gemma-4-e4b-it/ });
    const created = page.waitForResponse(r => r.url().endsWith("/analysis-sessions") && r.request().method() === "POST");
    await page.getByRole("button", { name: "Start analysis" }).click();
    const { session } = await (await created).json();
    await expect(page.getByRole("status", { name: "Analysis status" })).toContainText("Completed", { timeout: 120_000 });
    const checkpoint = async () => (await db.query("select checkpoint from pi_durable_operations where analysis_session_id=$1", [session.id])).rows[0].checkpoint;
    const before = await checkpoint();
    const penpot = JSON.parse(before.request.instruction.split("\n\n").at(-1)).connectorEvidence.penpot;
    expect(penpot.snapshots).toContainEqual(expect.objectContaining({ snapshotId: snapshot, boardIds: [board] }));
    expect(penpot.summary).toContain("Retained refund confirmation");
    const job = await boss.send("penpot-document-cleanup", {});
    const state = async () => (await db.query("select state,retry_count from pgboss.job where id=$1 and name='penpot-document-cleanup'", [job])).rows[0];
    await expect.poll(state, { timeout: 25_000 }).toMatchObject({ state: "retry" });
    expect(hash(await read(orphan))).toBe(hash(orphanDocument));
    expect(hash(await read(retained))).toBe(hash(document));
    await expect.poll(state, { timeout: 45_000 }).toMatchObject({ state: "completed", retry_count: 1 });
    expect(deletes).toEqual([`/${bucket}/${orphan}`, `/${bucket}/${orphan}`]);
    await expect(read(orphan)).rejects.toMatchObject({ $metadata: { httpStatusCode: 404 } });
    const { rows: [pin] } = await db.query("select document_key,document_checksum,document_bytes from penpot_snapshots where id=$1", [snapshot]);
    const bytes = await read(pin.document_key);
    expect(bytes.length).toBe(Number(pin.document_bytes));
    expect(hash(bytes)).toBe(pin.document_checksum);
    expect(await checkpoint()).toEqual(before);
    await page.reload();
    await expect(page.getByRole("status", { name: "Analysis status" })).toContainText("Completed");
    console.info("Stored document retention", { session: session.id, snapshot, job, retries: 1, checksum: pin.document_checksum });
  } finally {
    proxy.closeAllConnections();
    await new Promise<void>(resolve => proxy.close(() => resolve()));
    await boss.stop();
    await db.end();
    store.destroy();
  }
});
