import { expect, test } from "@playwright/test";
import { selectComboboxOption } from "./combobox";

test("an administrator inspects a failed job and its retained session evidence", async ({
  page,
  request,
}) => {
  const workspace = process.env.DIAGNOSTICS_WORKSPACE;
  test.skip(
    !workspace,
    "Requires an administrator, a non-administrator owner, pinned repositories and an offline analysis provider",
  );
  test.setTimeout(180_000);
  const password = process.env.FEATURE_REVIEW_PASSWORD!;
  await page.goto("/login");
  await page.getByLabel("Email").fill(process.env.FEATURE_REVIEW_EMAIL!);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Account menu" }),
  ).toBeVisible();
  await page.goto(`/workspaces/${workspace}/sessions`);
  const task = `inspect-failure-${crypto.randomUUID()}`;
  await page.getByLabel("Task reference").fill(task);
  await page
    .getByLabel("Instruction", { exact: true })
    .fill("Inspect the indexed refund requirements.");
  await selectComboboxOption(page.getByLabel("Agent profile"), {
    label: /Local review.*Workspace bot.*local\/gemma-4-e4b-it/,
  });
  await page.getByRole("checkbox", { name: "delivery", exact: true }).uncheck();
  await page.getByRole("button", { name: "Start analysis" }).click();
  await expect(
    page.getByRole("status", { name: "Analysis status" }),
  ).toContainText("Failed", { timeout: 120_000 });
  await page.goto(`/workspaces/${workspace}/sessions`);
  await page.getByRole("link").filter({ hasText: task }).click();
  const id = new URL(page.url()).pathname.split("/").at(-1);
  await page.getByRole("tab", { name: /Activity/ }).click();
  await expect(
    page.getByText("Pi Durable is reviewing the saved inputs.", {
      exact: true,
    }),
  ).toBeVisible();
  const endpoint = `/api/workspaces/${workspace}/analysis-sessions/${id}/diagnostics`;
  const reading = page.waitForResponse((r) => r.url().endsWith(endpoint));
  await page.getByText("Inspect job attempts", { exact: true }).click();
  const response = await reading;
  expect(response.ok()).toBe(true);
  const { attempts, audit } = await response.json();
  expect(attempts).toHaveLength(1);
  const [attempt] = attempts;
  expect(attempt).toMatchObject({
    attemptNumber: 1,
    status: "failed",
    errorCode: "pi_durable_model_failed",
    jobId: expect.stringMatching(/^[a-f0-9-]{36}$/),
    checkpoint: {
      phase: "failed",
      version: expect.any(Number),
      requestHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    },
  });
  const diagnostics = page.getByRole("region", { name: "Job diagnostics" });
  for (const value of [
    attempt.jobId,
    attempt.operationId,
    attempt.errorCode,
    attempt.checkpoint.requestHash,
    "analysis_session.created",
    "analysis_session.failed",
  ])
    await expect(diagnostics).toContainText(value);
  expect(
    audit.filter(
      (event: { action: string }) => event.action === "analysis_session.failed",
    ),
  ).toHaveLength(1);
  await page.getByRole("tab", { name: /Pinned inputs/ }).click();
  await expect(
    page.getByText(process.env.IMPACT_AFTER!, { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(process.env.IMPACT_CODE!, { exact: true }),
  ).toBeVisible();
  const headers = { origin: new URL(page.url()).origin };
  expect(
    (
      await request.post("/api/auth/login", {
        headers,
        data: { email: process.env.DIAGNOSTICS_OWNER, password },
      })
    ).ok(),
  ).toBe(true);
  expect((await request.get(endpoint)).status()).toBe(403);
  console.info("Failed session inspection", {
    id,
    job: attempt.jobId,
    checkpoint: attempt.checkpoint,
    error: attempt.errorCode,
  });
});
