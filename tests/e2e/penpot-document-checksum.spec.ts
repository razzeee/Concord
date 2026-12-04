import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { selectComboboxOption } from "./combobox";
import { createHash } from "node:crypto";
import { createServer, request as forward } from "node:http";
import { createRequire } from "node:module";

test("a same-length Penpot document replacement is excluded from the next provider request", async ({
  page,
}) => {
  const workspace = process.env.CHECKSUM_WORKSPACE;
  const database = process.env.CHECKSUM_DISPOSABLE_DATABASE;
  const root = process.env.CONCORD_ARTIFACT_DIR!;
  test.skip(
    !root || !workspace || !database || database !== process.env.DATABASE_URL,
    "Requires a disposable artifact directory, a pinned board and a real model behind the fixture listener",
  );
  test.setTimeout(320_000);
  const { Pool } = createRequire(
    `${process.cwd()}/packages/database/package.json`,
  )("pg");
  const db = new Pool({ connectionString: database });
  const snapshot = process.env.PI_TASK_SNAPSHOT!;
  const board = process.env.PI_TASK_BOARD!;
  const frame = (name: string) =>
    Buffer.from(
      JSON.stringify({
        data: {
          pagesIndex: {
            page: { objects: { [board]: { type: "frame", name } } },
          },
        },
      }),
    );
  const hash = (bytes: Uint8Array) =>
    createHash("sha256").update(bytes).digest("hex");
  const validName = `Verified-${crypto.randomUUID()}`;
  const changedName = `Replaced-${crypto.randomUUID()}`;
  const valid = frame(validName);
  const changed = frame(changedName);
  const key = `penpot/${workspace}/${process.env.STORY_DESIGN_SOURCE}/${hash(valid)}.json`;
  const prompts: string[] = [];
  const gateway = createServer(async (req, res) => {
    if (req.url !== "/v1/chat/completions" || req.method !== "POST") {
      res.writeHead(404).end();
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    prompts.push(JSON.stringify(JSON.parse(body.toString()).messages));
    const upstream = forward(
      new URL(req.url, process.env.CHECKSUM_MODEL_ORIGIN!),
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: req.headers.authorization!,
        },
      },
      (reply) => {
        res.writeHead(reply.statusCode!, reply.headers);
        reply.pipe(res);
      },
    );
    upstream.on("error", () => res.destroy());
    upstream.end(body);
  });
  const checkpoint = async (sessionId: string) =>
    (
      await db.query(
        "select checkpoint from pi_durable_operations where workspace_id=$1 and analysis_session_id=$2",
        [workspace, sessionId],
      )
    ).rows[0].checkpoint;
  async function analyze() {
    await page.goto(`/workspaces/${workspace}/sessions`);
    await page
      .getByLabel("Task reference")
      .fill(`checksum-${crypto.randomUUID()}`);
    await page
      .getByLabel("Instruction", { exact: true })
      .fill(
        "Record one limitation of assessing runtime behavior from symbols alone. Return one high-uncertainty finding with an empty evidenceReferences list.",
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
    await expect(
      page.getByRole("status", { name: "Analysis status" }),
    ).toContainText("Completed", { timeout: 120_000 });
    return session.id as string;
  }
  try {
    await new Promise<void>((resolve, reject) =>
      gateway
        .once("error", reject)
        .listen(Number(process.env.CHECKSUM_PROXY_PORT), "127.0.0.1", resolve),
    );
    const file = join(root, key);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, valid);
    const pin = await db.query(
      "update penpot_snapshots set document_key=$1,document_bytes=$2,document_checksum=$3 where id=$4 returning id",
      [key, valid.length, hash(valid), snapshot],
    );
    expect(pin.rowCount).toBe(1);
    await page.goto("/login");
    await page.getByLabel("Email").fill(process.env.FEATURE_REVIEW_EMAIL!);
    await page
      .getByLabel("Password")
      .fill(process.env.FEATURE_REVIEW_PASSWORD!);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Account menu" }),
    ).toBeVisible();
    const first = await analyze();
    const original = await checkpoint(first);
    expect(prompts.length).toBeGreaterThan(0);
    for (const input of prompts) expect(input).toContain(validName);
    const baselineRequests = prompts.length;
    expect(original.request.instruction).toContain(validName);
    await writeFile(file, changed);
    const stored = await readFile(file);
    expect(stored.length).toBe(valid.length);
    expect(hash(stored)).toBe(hash(changed));
    expect(hash(stored)).not.toBe(hash(valid));
    const second = await analyze();
    const next = await checkpoint(second);
    const gap = `Only indexed object metadata is available for Penpot snapshot ${snapshot}.`;
    expect(prompts.length).toBeGreaterThan(baselineRequests);
    for (const input of [
      ...prompts.slice(baselineRequests),
      next.request.instruction,
    ]) {
      expect(input).toContain(gap);
      expect(input).toContain(board);
      expect(input).not.toContain(validName);
      expect(input).not.toContain(changedName);
    }
    expect(await checkpoint(first)).toEqual(original);
    console.info("Same-length replacement", {
      first,
      second,
      snapshot,
      bytes: stored.length,
      expected: hash(valid),
      observed: hash(stored),
    });
  } finally {
    await db.end();
    gateway.closeAllConnections();
    await new Promise<void>((resolve) => gateway.close(() => resolve()));
  }
});
