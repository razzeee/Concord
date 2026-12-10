import { artifactUrl, workspaceUrl } from "./workspace-url";
import {
  checkChangedImpactDraft,
  recoverImpactDraft,
} from "./recover-impact-draft";
import { expect, test } from "@playwright/test";
import { createRequire } from "node:module";

// Disposable workspace with two indexed versions of the refund-limit requirement
// and a feature explicitly linking its implementation and test in the application.
// Include tests/fixtures/requirement-impact in the after commit and enable Delivery.
test.use({ trace: "off", video: "off" });

test("follow every requirement impact citation after the context and application sources advance", async ({
  page,
}) => {
  const workspace = process.env.REQUIREMENT_IMPACT_WORKSPACE;
  const advancedCode = process.env.IMPACT_NEW_CODE_HEAD;
  const dbUrl = process.env.IMPACT_DISPOSABLE_DATABASE;
  test.skip(
    !workspace || !process.env.IMPACT_UNINDEXED_HEAD || !advancedCode || !dbUrl,
    "Requires advanced Git sources and a disposable indexed workspace",
  );
  test.setTimeout(90_000);
  const before = process.env.IMPACT_BEFORE!;
  const after = process.env.IMPACT_AFTER!;
  const code = process.env.IMPACT_CODE!;
  const path = "context/product/requirements/refunds.md";
  await page.goto("/login");
  await page.getByLabel("Email").fill(process.env.FEATURE_REVIEW_EMAIL!);
  await page.getByLabel("Password").fill(process.env.FEATURE_REVIEW_PASSWORD!);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Account menu" }),
  ).toBeVisible();
  await page.goto(artifactUrl(await workspaceUrl(page, workspace!), path));
  await page.getByLabel("Before revision").selectOption(before);
  await page.getByLabel("After revision").selectOption(after);
  await page
    .getByRole("button", { name: "Compare requirement revisions" })
    .click();
  const panel = page.getByRole("region", { name: "Requirement impact report" });
  await expect(panel).toContainText(
    `source ${process.env.IMPACT_UNINDEXED_HEAD}`,
  );
  const { Pool } = createRequire(
    `${process.cwd()}/packages/database/package.json`,
  )("pg");
  const db = new Pool({ connectionString: dbUrl });
  try {
    const moved = await db.query(
      "update repository_connections set current_revision=$1 where workspace_id=$2 and kind='primary_application' and current_revision=$3 returning id",
      [advancedCode, workspace, code],
    );
    expect(moved.rowCount).toBe(1);
    try {
      await panel
        .getByText(`Code: src/refund.ts:2 · remainingBalance @ ${code}`, {
          exact: true,
        })
        .click();
      await panel
        .getByText(`Test: tests/refund.test.ts:1 @ ${code}`, { exact: true })
        .click();
      const expected: Record<string, string> = {
        [`${path}@${before}`]: "The limit is $50 per refund.",
        [`${path}@${after}`]:
          "The limit is $50 across all refunds on one payment.",
        [`context/product/features/partial-refunds.md@${after}`]:
          "app:src/refund.ts#remainingBalance",
        [`context/product/decisions/cumulative-limit.md@${after}`]:
          "Use the remaining payment balance",
        [`context/delivery/plans/refund-rollout.md@${after}`]:
          "Enable the cumulative limit",
        [`context/delivery/acceptance-evidence/refund-receipt.md@${after}`]:
          "The second refund",
        [`context/product/features/manual-refunds.md@${before}`]:
          "Issue the refund manually.",
        [`context/product/features/manual-refunds.md@${after}`]:
          "No visible artifact at this path",
        [`src/refund.ts@${code}`]: "export function remainingBalance",
        [`tests/refund.test.ts@${code}`]: "rejects cumulative over-refunds",
      };
      const visited = new Set<string>();
      for (const link of await panel.getByRole("link").all()) {
        const popup = page.waitForEvent("popup");
        await link.click();
        const evidence = await popup;
        await evidence.waitForLoadState("domcontentloaded");
        const url = new URL(evidence.url());
        const key = `${url.searchParams.get("path")}@${url.searchParams.get("revision")}`;
        expect(Object.keys(expected)).toContain(key);
        const target = url.hash
          ? evidence.locator(url.hash)
          : evidence.getByRole("region", { name: "Pinned context evidence" });
        await expect(target).toContainText(expected[key]!);
        await expect(target).not.toContainText(
          "Restored only at the unindexed head",
        );
        visited.add(key);
        await evidence.close();
      }
      expect([...visited].sort()).toEqual(Object.keys(expected).sort());
    } finally {
      await db.query(
        "update repository_connections set current_revision=$1 where id=$2",
        [code, moved.rows[0].id],
      );
    }
  } finally {
    await db.end();
  }
});

test("explain the change in limit scope with both pinned passages and retain it in a draft", async ({
  page,
}) => {
  const workspace = process.env.REQUIREMENT_IMPACT_WORKSPACE;
  test.skip(
    !workspace || !process.env.IMPACT_PUBLISHER_EMAIL,
    "Requires a Delivery editor and two indexed refund-limit revisions",
  );
  const before = process.env.IMPACT_BEFORE!;
  const after = process.env.IMPACT_AFTER!;
  const path = "context/product/requirements/refunds.md";
  await page.goto("/login");
  await page.getByLabel("Email").fill(process.env.IMPACT_PUBLISHER_EMAIL!);
  await page
    .getByLabel("Password")
    .fill(process.env.IMPACT_PUBLISHER_PASSWORD!);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Account menu" }),
  ).toBeVisible();
  await page.goto(artifactUrl(await workspaceUrl(page, workspace!), path));
  await page.getByLabel("Before revision").selectOption(before);
  await page.getByLabel("After revision").selectOption(after);
  await page
    .getByRole("button", { name: "Compare requirement revisions" })
    .click();
  const change = page.getByRole("region", { name: "Changed meaning" });
  const explanation =
    "The $50 limit now applies to the cumulative total across all refunds on one payment. Previously it applied separately per refund.";
  await expect(change).toContainText(explanation);
  const passages = [
    ["Before", before, "The limit is $50 per refund."],
    ["After", after, "The limit is $50 across all refunds on one payment."],
  ] as const;
  for (const [label, revision, quote] of passages) {
    const citation = change.getByRole("group", { name: `${label} evidence` });
    await expect(citation).toContainText(`${path} @ ${revision}`);
    await expect(citation).toContainText(quote);
  }
  await recoverImpactDraft(page);
  const originalUrl = page.url();
  await page.reload();
  const body = await page.getByLabel("Markdown body").inputValue();
  expect(body).toContain(explanation);
  for (const [label, revision, quote] of passages) {
    expect(body).toContain(
      `${label} evidence: ${path} @ ${revision}\n\n    ${quote}`,
    );
  }
  await page.goBack();
  await page.getByLabel("Before revision").selectOption(after);
  await page.getByLabel("After revision").selectOption(before);
  await page
    .getByRole("button", { name: "Compare requirement revisions" })
    .click();
  await checkChangedImpactDraft(
    page,
    originalUrl,
    body,
    `After evidence: ${path} @ ${before}`,
  );
});

test("unavailable application evidence is unknown and code-only access cannot retrieve the comparison", async ({
  page,
}) => {
  const workspace = process.env.REQUIREMENT_IMPACT_WORKSPACE;
  const databaseUrl = process.env.IMPACT_DISPOSABLE_DATABASE;
  test.skip(
    !workspace || !databaseUrl,
    "Requires a disposable indexed requirement workspace",
  );
  const { Pool } = createRequire(
    `${process.cwd()}/packages/database/package.json`,
  )("pg");
  const db = new Pool({ connectionString: databaseUrl });
  const root = `/api/workspaces/${workspace}/requirements/refund-limit`;
  const before = process.env.IMPACT_BEFORE!;
  const after = process.env.IMPACT_AFTER!;
  try {
    const { rows: runs } = await db.query(
      "update application_index_runs set current = false where workspace_id = $1 and current returning id",
      [workspace],
    );
    let offlineIds: string[] = [];
    try {
      expect(runs).toHaveLength(1);
      const offline = await db.query(
        "update repository_connections set status='unavailable' where workspace_id=$1 and kind='context' and status='current' returning id",
        [workspace],
      );
      offlineIds = offline.rows.map((row: { id: string }) => row.id);
      expect(offline.rowCount).toBe(1);
      await page.goto("/login");
      await page.getByLabel("Email").fill(process.env.FEATURE_REVIEW_EMAIL!);
      await page
        .getByLabel("Password")
        .fill(process.env.FEATURE_REVIEW_PASSWORD!);
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await expect(
        page.getByRole("button", { name: "Account menu" }),
      ).toBeVisible();
      await page.goto(
        artifactUrl(
          await workspaceUrl(page, workspace!),
          "context/product/requirements/refunds.md",
        ),
      );
      await page.getByLabel("Before revision").selectOption(before);
      await page.getByLabel("After revision").selectOption(after);
      const response = page.waitForResponse((r) =>
        r.url().endsWith(`${root}/impact`),
      );
      await page
        .getByRole("button", { name: "Compare requirement revisions" })
        .click();
      const result = await response;
      expect(result.status()).toBe(200);
      const report = await result.json();
      expect(report.codeRevision).toBeNull();
      expect(report.features).toContainEqual(
        expect.objectContaining({
          path: "context/product/features/partial-refunds.md",
          revision: after,
          references: [],
        }),
      );
      const panel = page.getByRole("region", {
        name: "Requirement impact report",
      });
      await expect(panel).toContainText("Code and test coverage is unknown");
      await expect(panel).toContainText("code index is unavailable");
      await expect(panel).toContainText(
        "Current Product impact is unknown: the context source is unavailable.",
      );
      await expect(panel).not.toContainText("No linked test was verified");
      await expect(panel).not.toContainText("export function remainingBalance");

      const {
        rows: [access],
      } = await db.query("select capabilities from workspaces where id = $1", [
        workspace,
      ]);
      await db.query(
        "update workspaces set capabilities = ARRAY['core'] where id = $1",
        [workspace],
      );
      try {
        await page.reload();
        await expect(
          page.getByRole("button", { name: "Account menu" }),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Compare requirement revisions" }),
        ).toHaveCount(0);
        await expect(panel).toHaveCount(0);
        const selection = { before, after };
        const query = new URLSearchParams({
          connectionId: report.contextConnectionId,
          path: report.before.path,
          revision: before,
        });
        const evidence = await page.request.get(
          `/api/workspaces/${workspace}/context-evidence?${query}`,
        );
        expect(evidence.status()).toBe(403);
        expect(await evidence.text()).not.toContain(report.before.text);
        for (const denied of [
          await page.request.get(`${root}/revisions`),
          await page.request.post(`${root}/impact`, {
            data: selection,
            headers: { origin: new URL(page.url()).origin },
          }),
        ]) {
          expect(denied.status()).toBe(403);
          expect(await denied.json()).toMatchObject({
            error: {
              message:
                "Product access is required for requirement impact review",
            },
          });
          for (const pin of [before, after])
            expect(await denied.text()).not.toContain(pin);
        }
      } finally {
        await db.query(
          "update workspaces set capabilities = $1 where id = $2",
          [access.capabilities, workspace],
        );
      }
    } finally {
      await db.query(
        "update repository_connections set status='current' where id=any($1::uuid[])",
        [offlineIds],
      );
      await db.query(
        "update application_index_runs set current = true where id = any($1::uuid[])",
        [runs.map((run: { id: string }) => run.id)],
      );
    }
  } finally {
    await db.end();
  }
});
// Include requirement-impact-deletion/before in the before commit, remove
// manual-refunds.md from the after commit, then restore it with the title
// below in a third commit. Record that head on the source without indexing it.
test("a deleted feature is cited at the selected revisions when the context index is stale", async ({
  page,
}) => {
  const workspace = process.env.REQUIREMENT_IMPACT_WORKSPACE;
  const sourceRevision = process.env.IMPACT_UNINDEXED_HEAD;
  test.skip(
    !workspace || !sourceRevision,
    "Requires the deleted-feature fixture with a synchronized, unindexed third commit",
  );
  const before = process.env.IMPACT_BEFORE!;
  const after = process.env.IMPACT_AFTER!;
  const removed = "context/product/features/manual-refunds.md";
  await page.goto("/login");
  await page.getByLabel("Email").fill(process.env.FEATURE_REVIEW_EMAIL!);
  await page.getByLabel("Password").fill(process.env.FEATURE_REVIEW_PASSWORD!);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Account menu" }),
  ).toBeVisible();
  await page.goto(
    artifactUrl(
      await workspaceUrl(page, workspace!),
      "context/product/requirements/refunds.md",
    ),
  );
  await page.getByLabel("Before revision").selectOption(before);
  await page.getByLabel("After revision").selectOption(after);
  const result = page.waitForResponse((response) =>
    response.url().endsWith("/impact"),
  );
  await page
    .getByRole("button", { name: "Compare requirement revisions" })
    .click();
  const report = await (await result).json();
  expect(report.deletedArtifacts).toEqual([
    {
      path: removed,
      stableId: "manual-refunds",
      before,
      after,
      edge: {
        source: removed,
        relationship: "implements",
        target: "context/product/requirements/refunds.md",
      },
    },
  ]);
  const panel = page.getByRole("region", { name: "Requirement impact report" });
  await expect(panel).toContainText(`Deleted: manual-refunds · ${removed}`);
  await expect(panel).toContainText(`Present at ${before}; absent at ${after}`);
  await expect(panel).toContainText(
    `Stale context index: indexed ${after}; source ${sourceRevision}.`,
  );
  await expect(panel).not.toContainText("Restored only at the unindexed head");
  await expect(
    page
      .getByLabel("After revision")
      .locator(`option[value="${sourceRevision}"]`),
  ).toHaveCount(0);
});
test("compare recorded refund limits and follow their pinned feature, symbol and test evidence", async ({
  page,
}) => {
  const workspace = process.env.REQUIREMENT_IMPACT_WORKSPACE;
  test.skip(!workspace, "Requires the indexed requirement-impact fixture");
  const before = process.env.IMPACT_BEFORE!;
  const after = process.env.IMPACT_AFTER!;
  const code = process.env.IMPACT_CODE!;
  await page.goto("/login");
  await page.getByLabel("Email").fill(process.env.FEATURE_REVIEW_EMAIL!);
  await page.getByLabel("Password").fill(process.env.FEATURE_REVIEW_PASSWORD!);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Account menu" }),
  ).toBeVisible();
  await page.goto(
    artifactUrl(
      await workspaceUrl(page, workspace!),
      "context/product/requirements/refunds.md",
    ),
  );
  await page.getByLabel("Before revision").selectOption(before);
  await page.getByLabel("After revision").selectOption(after);
  const result = page.waitForResponse((response) =>
    response.url().endsWith("/impact"),
  );
  await page
    .getByRole("button", { name: "Compare requirement revisions" })
    .click();
  const response = await result;
  expect(response.status()).toBe(200);
  const report = await response.json();
  expect(report.before).toMatchObject({
    revision: before,
    text: expect.stringContaining("per refund"),
  });
  expect(report.after).toMatchObject({
    revision: after,
    text: expect.stringContaining("across all refunds"),
  });
  expect(report.codeRevision).toBe(code);
  expect(report.features).toHaveLength(1);
  expect(report.features[0]).toMatchObject({
    revision: after,
    relationship: "implements",
    path: "context/product/features/partial-refunds.md",
  });
  expect(report.features[0].references).toEqual([
    expect.objectContaining({
      revision: code,
      path: "src/refund.ts",
      symbol: "remainingBalance",
      line: 2,
      testFile: false,
    }),
    expect.objectContaining({
      revision: code,
      path: "tests/refund.test.ts",
      line: 1,
      testFile: true,
    }),
  ]);
  const panel = page.getByRole("region", { name: "Requirement impact report" });
  const decision = "context/product/decisions/cumulative-limit.md";
  const plan = "context/delivery/plans/refund-rollout.md";
  const evidence = "context/delivery/acceptance-evidence/refund-receipt.md";
  expect(
    report.relatedArtifacts.map((item: { path: string }) => item.path),
  ).toEqual([decision, plan, evidence]);
  for (const [index, path] of [decision, plan, evidence].entries()) {
    const artifact = report.relatedArtifacts[index];
    expect(artifact.revision).toBe(after);
    expect([artifact.edge.source, artifact.edge.target].sort()).toEqual(
      [path, [report.features[0].path, decision, plan][index]].sort(),
    );
    await expect(
      panel.getByText(`${path} @ ${after}`, { exact: true }),
    ).toHaveCount(1);
  }
  await expect(
    panel.getByText(`${report.features[0].path} @ ${after}`, { exact: true }),
  ).toHaveCount(1);
  await expect(panel).toContainText(before);
  await expect(panel).toContainText(after);
  await expect(panel).toContainText("across all refunds");
  await panel
    .getByText(`Code: src/refund.ts:2 · remainingBalance @ ${code}`, {
      exact: true,
    })
    .click();
  await expect(panel).toContainText("export function remainingBalance");
  await panel
    .getByText(`Test: tests/refund.test.ts:1 @ ${code}`, { exact: true })
    .click();
  await expect(panel).toContainText("rejects cumulative over-refunds");
  await expect(panel).toContainText(
    "Unresolved application reference: src/refund.ts#imaginarySymbol",
  );
  await page.getByLabel("After revision").selectOption(before);
  await expect(panel).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Compare requirement revisions" }),
  ).toBeDisabled();
});

test("a saved requirement impact report changes main only after human publication", async ({
  page,
  request,
}) => {
  const workspace = process.env.REQUIREMENT_IMPACT_WORKSPACE;
  const remote = process.env.IMPACT_PUBLICATION_REPO_API;
  test.skip(
    !workspace || !remote,
    "Requires a disposable protected Forgejo repository and workspace owner",
  );
  test.setTimeout(150_000);
  const author = { authorization: `token ${process.env.IMPACT_AUTHOR_TOKEN}` };
  const reviewer = {
    authorization: `token ${process.env.IMPACT_REVIEWER_TOKEN}`,
  };
  const head = async () =>
    (
      await (
        await request.get(`${remote}/branches/main`, { headers: author })
      ).json()
    ).commit.id;
  const base = await head();
  const before = process.env.IMPACT_BEFORE!;
  const after = process.env.IMPACT_AFTER!;
  const code = process.env.IMPACT_CODE!;
  await page.goto("/login");
  await page.getByLabel("Email").fill(process.env.IMPACT_PUBLISHER_EMAIL!);
  await page
    .getByLabel("Password")
    .fill(process.env.IMPACT_PUBLISHER_PASSWORD!);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Account menu" }),
  ).toBeVisible();
  await page.goto(
    artifactUrl(
      await workspaceUrl(page, workspace!),
      "context/product/requirements/refunds.md",
    ),
  );
  await page.getByLabel("Before revision").selectOption(before);
  await page.getByLabel("After revision").selectOption(after);
  await page
    .getByRole("button", { name: "Compare requirement revisions" })
    .click();
  const created = page.waitForResponse(
    (response) =>
      response.url().endsWith("/drafts") &&
      response.request().method() === "POST",
  );
  await page
    .getByRole("button", { name: "Save impact report as draft" })
    .click();
  const response = await created;
  expect(response.status()).toBe(201);
  const draft = await response.json();
  await expect(page).toHaveURL(new RegExp(`/drafts/${draft.number}$`));
  await page.reload();
  const body = page.locator('textarea[name="markdown"]');
  await expect(body).toHaveValue(draft.artifact.markdown);
  for (const citation of [
    `context/product/requirements/refunds.md @ ${before}`,
    `context/product/requirements/refunds.md @ ${after}`,
    `context/product/features/partial-refunds.md @ ${after}`,
    `context/product/decisions/cumulative-limit.md @ ${after}`,
    `context/delivery/plans/refund-rollout.md @ ${after}`,
    `context/delivery/acceptance-evidence/refund-receipt.md @ ${after}`,
    `src/refund.ts:2 · remainingBalance @ ${code}`,
    `tests/refund.test.ts:1 @ ${code}`,
    "Unresolved application reference: src/refund.ts#imaginarySymbol",
  ])
    expect(draft.artifact.markdown).toContain(citation);
  expect(await head()).toBe(base);
  const contents = (ref: string) =>
    request.get(`${remote}/contents/${draft.path}?ref=${ref}`, {
      headers: author,
    });
  expect((await contents("main")).status()).toBe(404);
  const prepared = page.waitForResponse((response) =>
    response.url().endsWith("/changes/preview"),
  );
  await page.getByRole("button", { name: "Request review" }).click();
  const preview = await (await prepared).json();
  expect(preview.errors).toEqual([]);
  expect(await head()).toBe(base);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Request review" })
    .click();
  const external = page.getByRole("link", { name: /Open pull request #/ });
  await expect(external).toBeVisible({ timeout: 60_000 });
  const number = (await external.getAttribute("href"))!.split("/").at(-1);
  const pr = `${remote}/pulls/${number}`;
  const proposed = (await (await request.get(pr, { headers: author })).json())
    .head.sha;
  const markdown = async (ref: string) =>
    Buffer.from(
      (await (await contents(ref)).json()).content,
      "base64",
    ).toString();
  expect(await markdown(proposed)).toBe(preview.markdown);
  const merge = { Do: "merge", head_commit_id: proposed };
  expect(
    (
      await request.post(`${pr}/merge`, { headers: author, data: merge })
    ).status(),
  ).toBe(405);
  expect(await head()).toBe(base);
  expect(
    (
      await request.post(`${pr}/reviews`, {
        headers: reviewer,
        data: {
          event: "APPROVED",
          commit_id: proposed,
          body: "Verified report citations.",
        },
      })
    ).ok(),
  ).toBe(true);
  await expect(
    page.getByText("Approved, waiting for merge", { exact: true }),
  ).toBeVisible({ timeout: 60_000 });
  expect(await head()).toBe(base);
  expect((await contents("main")).status()).toBe(404);
  expect(
    (await request.post(`${pr}/merge`, { headers: author, data: merge })).ok(),
  ).toBe(true);
  await expect(
    page.getByText("Changes published", { exact: true }),
  ).toBeVisible({ timeout: 60_000 });
  expect(await head()).not.toBe(base);
  expect(await markdown("main")).toBe(preview.markdown);
  expect(preview.markdown).toContain(draft.artifact.markdown);
});
