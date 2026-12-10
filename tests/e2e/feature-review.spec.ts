import { workspaceUrl } from "./workspace-url";
import { selectComboboxOption } from "./combobox";
import { expect, test, type Page } from "@playwright/test";
import { createServer } from "node:http";

test.use({ trace: "off", video: "off" });

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(process.env.FEATURE_REVIEW_EMAIL!);
  await page.getByLabel("Password").fill(process.env.FEATURE_REVIEW_PASSWORD!);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Account menu" }),
  ).toBeVisible();
}

const id = "refund";
const path = `context/product/features/${id}.md`;
const requirement = "context/product/requirements/refund.md";
const file = "src/refund.ts";

async function createProposal(page: Page, workspace: string) {
  await page.goto(`${await workspaceUrl(page, workspace!)}/drafts/new`);
  await page.getByRole("button", { name: /Git metadata/ }).click();
  for (const [label, value] of Object.entries({
    "Repository path": path,
    "Stable ID": id,
    Title: "Partial refunds",
    Owners: "Payments",
    "Content (Markdown)":
      "Allow partial refunds using refund. How should an over-limit refund be handled if the original payment already has multiple refunds?",
  }))
    await page.getByLabel(label, { exact: true }).fill(value);
  await page.getByLabel("Owners", { exact: true }).press("Enter");
  await page.getByLabel("Relationship type").selectOption("implements");
  await selectComboboxOption(page.getByLabel("Target document"), {
    label: /requirements\/refund\.md/,
  });
  await page.getByRole("button", { name: "Link", exact: true }).click();
  const preview = page.waitForResponse(
    (response) =>
      response.url().endsWith("/ai-review/preflight") && response.ok(),
  );
  await page.getByRole("button", { name: "Save draft" }).click();
  return (await preview).json();
}

async function runReview(page: Page) {
  const queued = page.waitForResponse(
    (response) =>
      response.url().endsWith("/ai-review") &&
      response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Review with AI" }).click();
  const response = await queued;
  expect(response.status()).toBe(202);
  const { sessionId } = await response.json();
  const status = await page.request.get(response.url());
  expect(status.ok()).toBe(true);
  await expect
    .poll(
      async () => {
        const latest = await (await page.request.get(response.url())).json();
        return (
          latest.session?.id === sessionId &&
          ["completed", "failed"].includes(latest.session.status)
        );
      },
      { timeout: 240_000, intervals: [1000] },
    )
    .toBe(true);
  return (await page.request.get(response.url())).json();
}

// Requires an indexed src/refund.ts, a refund requirement and a Penpot snapshot.
test("a contributor reviews refund feasibility against the displayed source revisions", async ({
  page,
}) => {
  const workspace = process.env.FEATURE_REVIEW_WORKSPACE;
  test.skip(!workspace, "Requires a configured feature-review workspace");
  test.setTimeout(300_000);
  await login(page);
  const pins = await createProposal(page, workspace!);
  expect(pins.designs.length).toBeGreaterThan(0);
  const sources = page.getByRole("region", { name: "Feature review sources" });
  await expect(sources).toContainText(pins.code.revision);
  await expect(sources).toContainText(pins.context.revision);
  const result = await runReview(page);
  expect(result.session.status, JSON.stringify(result.session)).toBe(
    "completed",
  );
  const report = result.report;
  expect(report).toMatchObject({
    sessionId: result.session.id,
    draftContentHash: pins.contentHash,
    baseRevision: pins.baseRevision,
    codeRevision: pins.code.revision,
    contextRevision: pins.context.revision,
    evidence: {
      codeFilesSupplied: pins.code.excerpts,
      contextArtifactsSupplied: pins.context.excerpts,
      designSnapshotIds: pins.designs.map(
        (design: { snapshotId: string }) => design.snapshotId,
      ),
      coverageNotes: expect.arrayContaining(pins.designNotes),
      citedExcerpts: expect.arrayContaining([
        expect.objectContaining({
          path: file,
          content: expect.stringContaining("function refund"),
        }),
      ]),
      contextExcerpts: expect.arrayContaining([
        expect.objectContaining({
          path: requirement,
          content: expect.stringContaining("amount collected"),
        }),
      ]),
    },
  });
  expect(["ready", "needs_clarification", "high_risk"]).toContain(
    report.feasibility,
  );
  expect(report.assessment.affectedSymbols).toContainEqual({
    path: file,
    name: "refund",
    line: 1,
  });
  expect(report.assessment.gaps.length).toBeGreaterThan(0);
  expect(report.assessment.risks.length).toBeGreaterThan(0);
  const allowed = [
    path,
    requirement,
    file,
    ...pins.designs.map((design: { snapshotId: string }) => design.snapshotId),
  ];
  for (const finding of [
    ...report.assessment.gaps,
    ...report.assessment.risks,
    report.assessment.uncertainty,
  ]) {
    expect(finding.detail.trim()).not.toBe("");
    expect(finding.sources.length).toBeGreaterThan(0);
    for (const citation of finding.sources) expect(allowed).toContain(citation);
  }
  await page.reload();
  const assessment = page.getByRole("region", { name: "Feature assessment" });
  await expect(assessment).toContainText(report.assessment.uncertainty.detail);
  await expect(assessment).toContainText(report.assessment.risks[0].detail);
  await expect(assessment).toContainText(report.assessment.gaps[0].detail);
  await expect(assessment).toContainText("src/refund.ts:1");
  await expect(
    assessment.getByRole("heading", { name: "Evidence coverage" }),
  ).toBeVisible();
});

test("a code-only contributor cannot open or dispatch a saved Product review", async ({
  page,
}) => {
  const workspace = process.env.FEATURE_REVIEW_CODE_WORKSPACE;
  const draftId = process.env.FEATURE_REVIEW_CODE_DRAFT;
  const draftNumber = process.env.FEATURE_REVIEW_CODE_DRAFT_NUMBER;
  test.skip(
    !workspace || !draftId || !draftNumber,
    "Requires the UUID and number of an existing feature in a code-only workspace",
  );
  await login(page);
  const url = `${await workspaceUrl(page, workspace!)}/drafts/${draftNumber}`;
  await page.goto(url);
  await expect(
    page.getByText("Draft access unavailable", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Review with AI" }),
  ).toHaveCount(0);
  for (const suffix of ["/preflight", ""]) {
    const response = await page.request.post(
      `/api/workspaces/${workspace}/drafts/${draftId}/ai-review${suffix}`,
      {
        data: {},
      },
    );
    expect(response.status()).toBe(403);
  }
});

// Product workspace with a context requirement, no application connection and
// an OpenAI-compatible profile at http://127.0.0.1:<provider port>/v1.
test("Product review handles missing code, changed drafts and unsupported citations", async ({
  page,
}) => {
  const workspace = process.env.FEATURE_REVIEW_PRODUCT_WORKSPACE;
  const port = process.env.FEATURE_REVIEW_PROVIDER_PORT;
  test.skip(
    !workspace || !port,
    "Requires a disposable Product workspace and provider port",
  );
  test.setTimeout(90_000);
  const finding = {
    detail: "The remaining refundable balance is unspecified.",
    sources: [requirement],
  };
  const report = {
    feasibility: "needs_clarification",
    summary: "Review the cumulative refund limit.",
    affectedFiles: [],
    recommendations: [
      {
        area: "scope",
        title: "Define the limit",
        detail: "Specify the remaining balance.",
      },
    ],
    questions: [],
    assessment: {
      affectedSymbols: [],
      gaps: [finding],
      risks: [],
      uncertainty: finding,
    },
  };
  let calls = 0;
  const provider = createServer((request, response) => {
    if (!request.url?.endsWith("/chat/completions")) {
      response.writeHead(404).end();
      return;
    }
    calls++;
    const choice = {
      index: 0,
      delta: { role: "assistant", content: JSON.stringify(report) },
      finish_reason: "stop",
    };
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(
      `data: ${JSON.stringify({ id: "review", object: "chat.completion.chunk", choices: [choice] })}\n\ndata: [DONE]\n\n`,
    );
  });
  await new Promise<void>((resolve, reject) =>
    provider.once("error", reject).listen(Number(port), "127.0.0.1", resolve),
  );
  try {
    await login(page);
    const pins = await createProposal(page, workspace!);
    expect(pins.code).toMatchObject({
      revision: null,
      excerpts: 0,
      note: "code repository is not configured",
    });
    expect(pins.designNotes).toContain(
      "Design is not enabled in this workspace.",
    );
    const sources = page.getByRole("region", {
      name: "Feature review sources",
    });
    await expect(sources).toContainText(pins.code.note);
    await expect(sources).toContainText(pins.designNotes[0]);
    const saved = await runReview(page);
    expect(saved.session.status).toBe("completed");
    expect(saved.report).toMatchObject({
      draftContentHash: pins.contentHash,
      contextRevision: pins.context.revision,
      codeRevision: null,
      evidence: {
        designSnapshotIds: [],
        codeFilesSupplied: 0,
        coverageNotes: expect.arrayContaining([
          pins.code.note,
          ...pins.designNotes,
        ]),
      },
    });
    await page
      .getByLabel("Markdown body", { exact: true })
      .fill("Clarify how prior refunds affect the remaining balance.");
    await expect(
      page.getByRole("button", { name: "Review with AI" }),
    ).toBeDisabled();
    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(
      page.getByText(/This draft was saved again after this review ran/),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Add to proposal" }),
    ).toBeDisabled();
    const draftNumber = new URL(page.url()).pathname.split("/").at(-1);
    const draftPath = `/api/workspaces/${workspace}/drafts/${draftNumber}`;
    const { id: draftId } = await (await page.request.get(draftPath)).json();
    const url = `/api/workspaces/${workspace}/drafts/${draftId}/ai-review`;
    const stale = await page.request.post(url, {
      data: { preflightDigest: pins.digest },
    });
    expect(stale.status()).toBe(409);
    expect((await (await page.request.get(url)).json()).session.id).toBe(
      saved.session.id,
    );
    expect(calls).toBe(1);

    finding.sources = ["context/product/requirements/not-supplied.md"];
    const rejected = await runReview(page);
    expect(calls).toBe(2);
    expect(rejected.session).toMatchObject({
      status: "failed",
      retryable: true,
    });
    expect(rejected.report).toEqual(saved.report);
    await page.reload();
    await expect(
      page.getByRole("button", { name: "Retry review" }),
    ).toBeVisible();
    await expect(
      page.getByText(/This draft was saved again after this review ran/),
    ).toBeVisible();
  } finally {
    provider.closeAllConnections();
    await new Promise<void>((resolve) => provider.close(() => resolve()));
  }
});
