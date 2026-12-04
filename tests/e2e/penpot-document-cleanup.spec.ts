import {
  mkdir,
  readFile,
  writeFile,
  utimes,
  chmod,
  stat,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { selectComboboxOption } from "./combobox";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";

test("stored design evidence survives an orphan deletion failure and retry", async ({
  page,
}) => {
  const database = process.env.OBJECT_CLEANUP_DATABASE;
  const workspace = process.env.OBJECT_CLEANUP_WORKSPACE;
  const root = process.env.CONCORD_ARTIFACT_DIR!;
  test.skip(
    !root || !workspace || !database || database !== process.env.DATABASE_URL,
    "Requires a disposable PostgreSQL database and a non-root worker sharing the artifact directory",
  );
  test.setTimeout(210_000);
  const requireWorker = createRequire(
    `${process.cwd()}/apps/worker/package.json`,
  );
  const { PgBoss } = requireWorker("pg-boss");
  const { Pool } = createRequire(
    `${process.cwd()}/packages/database/package.json`,
  )("pg");
  const db = new Pool({ connectionString: database });
  const boss = new PgBoss({
    connectionString: database,
    schedule: false,
    supervise: false,
    migrate: false,
  });
  const board = process.env.PI_TASK_BOARD!;
  const keyFor = (digest: string) =>
    `penpot/${workspace}/${process.env.STORY_DESIGN_SOURCE}/${digest}.json`;
  const hash = (bytes: string | Uint8Array) =>
    createHash("sha256").update(bytes).digest("hex");
  const document = JSON.stringify({
    data: {
      pagesIndex: {
        page: {
          objects: {
            [board]: { type: "frame", name: "Retained refund confirmation" },
          },
        },
      },
    },
  });
  const retained = keyFor(hash(document));
  const orphanDocument = JSON.stringify({ name: "Unpublished confirmation" });
  const orphan = keyFor(hash(orphanDocument));
  const directory = dirname(join(root, orphan));
  const read = (key: string) => readFile(join(root, key));
  await mkdir(directory, { recursive: true });
  const originalMode = (await stat(directory)).mode & 0o7777;
  try {
    await boss.start();
    for (const [key, bytes] of [
      [retained, document],
      [orphan, orphanDocument],
    ]) {
      await writeFile(join(root, key), bytes);
      await utimes(join(root, key), 0, 0);
    }
    const snapshot = process.env.PI_TASK_SNAPSHOT!;
    await db.query(
      "update penpot_snapshots set document_key=$1,document_checksum=$2,document_bytes=$3 where id=$4",
      [retained, hash(document), Buffer.byteLength(document), snapshot],
    );
    await page.goto("/login");
    await page.getByLabel("Email").fill(process.env.FEATURE_REVIEW_EMAIL!);
    await page
      .getByLabel("Password")
      .fill(process.env.FEATURE_REVIEW_PASSWORD!);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Account menu" }),
    ).toBeVisible();
    await page.goto(`/workspaces/${workspace}/sessions`);
    await page
      .getByLabel("Task reference")
      .fill(`retention-${crypto.randomUUID()}`);
    await page
      .getByLabel("Instruction", { exact: true })
      .fill(
        "Record one limitation of assessing behavior from symbols alone. Return one high-uncertainty finding with an empty evidenceReferences list.",
      );
    await page
      .getByRole("checkbox", { name: "delivery", exact: true })
      .uncheck();
    await selectComboboxOption(page.getByLabel("Agent profile"), {
      label: /Local review.*Workspace bot.*local\/gemma-4-e4b-it/,
    });
    const created = page.waitForResponse(
      (r) =>
        r.url().endsWith("/analysis-sessions") &&
        r.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Start analysis" }).click();
    const { session } = await (await created).json();
    await expect(
      page.getByRole("status", { name: "Analysis status" }),
    ).toContainText("Completed", { timeout: 120_000 });
    const checkpoint = async () =>
      (
        await db.query(
          "select checkpoint from pi_durable_operations where analysis_session_id=$1",
          [session.id],
        )
      ).rows[0].checkpoint;
    const before = await checkpoint();
    const penpot = JSON.parse(before.request.instruction.split("\n\n").at(-1))
      .connectorEvidence.penpot;
    expect(penpot.snapshots).toContainEqual(
      expect.objectContaining({ snapshotId: snapshot, boardIds: [board] }),
    );
    expect(penpot.summary).toContain("Retained refund confirmation");
    await chmod(directory, originalMode & ~0o222);
    const job = await boss.send("penpot-document-cleanup", {});
    const state = async () =>
      (
        await db.query(
          "select state,retry_count from pgboss.job where id=$1 and name='penpot-document-cleanup'",
          [job],
        )
      ).rows[0];
    await expect
      .poll(state, { timeout: 25_000 })
      .toMatchObject({ state: "retry" });
    expect(hash(await read(orphan))).toBe(hash(orphanDocument));
    expect(hash(await read(retained))).toBe(hash(document));
    await chmod(directory, originalMode);
    await expect
      .poll(state, { timeout: 45_000 })
      .toMatchObject({ state: "completed", retry_count: 1 });
    await expect(read(orphan)).rejects.toMatchObject({ code: "ENOENT" });
    const {
      rows: [pin],
    } = await db.query(
      "select document_key,document_checksum,document_bytes from penpot_snapshots where id=$1",
      [snapshot],
    );
    const bytes = await read(pin.document_key);
    expect(bytes.length).toBe(Number(pin.document_bytes));
    expect(hash(bytes)).toBe(pin.document_checksum);
    expect(await checkpoint()).toEqual(before);
    await page.reload();
    await expect(
      page.getByRole("status", { name: "Analysis status" }),
    ).toContainText("Completed");
    console.info("Stored document retention", {
      session: session.id,
      snapshot,
      job,
      retries: 1,
      checksum: pin.document_checksum,
    });
  } finally {
    await chmod(directory, originalMode);
    await boss.stop();
    await db.end();
  }
});
