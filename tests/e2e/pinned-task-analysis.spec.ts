import { expect, test } from "@playwright/test";
import { selectComboboxOption } from "./combobox";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";

test("task analysis sends pinned repositories, connector evidence and policy to Pi Durable", async ({
  page,
}) => {
  const workspace = process.env.PI_TASK_WORKSPACE;
  const database = process.env.PI_TASK_DISPOSABLE_DATABASE;
  test.skip(
    !workspace || !database,
    "Requires indexed refund repositories, a Penpot board and a configured Pi Durable provider",
  );
  test.setTimeout(300_000);
  await page.goto("/login");
  await page.getByLabel("Email").fill(process.env.FEATURE_REVIEW_EMAIL!);
  await page.getByLabel("Password").fill(process.env.FEATURE_REVIEW_PASSWORD!);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Account menu" }),
  ).toBeVisible();
  await page.goto(`/workspaces/${workspace}/sessions`);
  const taskId = `refund-analysis-${crypto.randomUUID()}`;
  const instruction =
    "Review the pinned refund implementation. Identify one implementation concern and cite only supplied references.";
  await page.getByLabel("Task reference").fill(taskId);
  await page.getByLabel("Instruction", { exact: true }).fill(instruction);
  await selectComboboxOption(page.getByLabel("Agent profile"), {
    label: /Local review.*Workspace bot.*local\/gemma-4-e4b-it/,
  });
  await page.getByRole("checkbox", { name: "delivery", exact: true }).uncheck();
  const created = page.waitForResponse(
    (r) =>
      r.url().endsWith("/analysis-sessions") && r.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Start analysis" }).click();
  const { session } = await (await created).json();
  await expect(
    page.getByRole("status", { name: "Analysis status" }),
  ).toContainText("Completed", { timeout: 240_000 });
  await page.reload();
  await expect(
    page.getByRole("status", { name: "Analysis status" }),
  ).toContainText("Completed");
  const { Pool } = createRequire(
    `${process.cwd()}/packages/database/package.json`,
  )("pg");
  const db = new Pool({ connectionString: database });
  try {
    const { rows } = await db.query(
      "select checkpoint from pi_durable_operations where workspace_id=$1 and analysis_session_id=$2",
      [workspace, session.id],
    );
    expect(rows).toHaveLength(1);
    const { request, output, phase } = rows[0].checkpoint;
    expect(phase).toBe("completed");
    expect(output).toMatchObject({
      providerID: "local",
      modelID: "gemma-4-e4b-it",
    });
    const serialized = request.instruction.split("\n\n").at(-1);
    expect(createHash("sha256").update(serialized).digest("hex")).toBe(
      request.inputHash,
    );
    const snapshot = JSON.parse(serialized);
    expect(snapshot).toMatchObject({
      sessionId: session.id,
      origin: { kind: "task", reference: taskId },
      task: { id: taskId, instruction },
      capabilities: ["core", "product", "design"],
      policy: {
        permissions: [{ permission: "*", pattern: "*", action: "deny" }],
      },
      sources: {
        context: {
          availability: "available",
          revision: process.env.IMPACT_AFTER,
          evidence: expect.arrayContaining([
            expect.objectContaining({
              reference: "context/product/requirements/refunds.md",
            }),
          ]),
        },
        code: {
          availability: "available",
          revision: process.env.IMPACT_CODE,
          evidence: expect.arrayContaining([
            expect.objectContaining({ summary: "function remainingBalance" }),
          ]),
        },
      },
      connectorEvidence: {
        penpot: {
          snapshots: [
            {
              snapshotId: process.env.PI_TASK_SNAPSHOT,
              revision: "1",
              boardIds: [process.env.PI_TASK_BOARD],
            },
          ],
          summary: expect.stringContaining(
            "Confirmation required before issuing a refund",
          ),
        },
      },
    });
    expect(request.permissions).toEqual(snapshot.policy.permissions);
    expect(serialized).not.toContain("Instant refund without confirmation");
    expect(serialized).not.toContain("context/delivery/");
    expect(serialized).not.toContain("refund-rollout");
  } finally {
    await db.end();
  }
});
