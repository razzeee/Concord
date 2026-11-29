import { expect, test } from "@playwright/test";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";

// Disposable Design-enabled workspace whose context repository requires a
// separate approval on main. The review profile suggests the fixture object.
test.use({ trace: "off", video: "off" });
test("a reviewed Penpot mapping becomes canonical only after the approved head merges", async ({ page, request }) => {
  const workspace = process.env.PENPOT_REVIEW_WORKSPACE;
  test.skip(!workspace, "Requires a disposable Forgejo review workspace");
  test.setTimeout(360_000);
  const snapshotId = process.env.PENPOT_REVIEW_SNAPSHOT!;
  const objectId = process.env.PENPOT_REVIEW_OBJECT!;
  const remote = process.env.PENPOT_REVIEW_REPO_API!;
  const author = { authorization: `token ${process.env.PENPOT_REVIEW_AUTHOR_TOKEN}` };
  const reviewer = { authorization: `token ${process.env.PENPOT_REVIEW_REVIEWER_TOKEN}` };
  const head = async () => (await (await request.get(`${remote}/branches/main`, { headers: author })).json()).commit.id;
  const base = await head();
  await page.goto("/login");
  await page.getByLabel("Email").fill(process.env.FEATURE_REVIEW_EMAIL!);
  await page.getByLabel("Password").fill(process.env.FEATURE_REVIEW_PASSWORD!);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Account menu" })).toBeVisible();
  const id = "partial-refunds";
  const mappings = async () => {
    const response = await page.request.get(`/api/workspaces/${workspace}/stories/${id}/design-links`);
    expect(response.ok()).toBe(true);
    return (await response.json()).reviewedMappings;
  };
  const path = `context/product/features/${id}.md`;
  await page.goto(`/workspaces/${workspace}/drafts/new`);
  for (const [label, value] of Object.entries({
    "Repository path": path, "Stable ID": id, Title: "Partial refunds", Owners: "Payments",
    "Markdown body": "Confirm the amount and original payment before issuing a partial refund.",
  })) await page.getByLabel(label, { exact: true }).fill(value);
  await page.getByRole("button", { name: "Create draft" }).click();
  await expect(page.getByRole("region", { name: "Feature review sources" })).toContainText(snapshotId);
  await page.getByRole("button", { name: "Review with AI" }).click();
  const add = page.getByRole("button", { name: "Add Penpot object to draft" });
  await expect(add).toBeVisible({ timeout: 240_000 });
  await add.click();
  const field = page.getByLabel("Relationships", { exact: true });
  const link = await field.inputValue();
  expect(link).toContain(`/${snapshotId}/${objectId}`);
  await add.click();
  expect(await field.inputValue()).toBe(link);
  await field.fill(link.replace(objectId, "not-in-the-reviewed-snapshot"));
  const invalid = page.waitForResponse(r => r.url().endsWith("/preview") && r.request().method() === "POST");
  await page.getByRole("button", { name: "Save and preview" }).click();
  expect((await (await invalid).json()).errors).toContainEqual(expect.objectContaining({ code: "unsupported_penpot_mapping" }));
  await expect(page.getByRole("button", { name: "Send for Forgejo review" })).toBeDisabled();
  await field.fill(link);
  const preview = page.waitForResponse(r => r.url().endsWith("/preview") && r.request().method() === "POST");
  await page.getByRole("button", { name: "Save and preview" }).click();
  const checked = await (await preview).json();
  expect(checked.errors).toEqual([]);
  expect(checked.markdown).toContain(link.slice("represented-by: ".length));
  await page.getByRole("button", { name: "Send for Forgejo review" }).click();
  const external = page.getByRole("link", { name: /Open pull request #/ });
  await expect(external).toBeVisible({ timeout: 60_000 });
  const number = (await external.getAttribute("href"))!.split("/").at(-1);
  const pr = `${remote}/pulls/${number}`;
  const proposed = (await (await request.get(pr, { headers: author })).json()).head.sha;
  const content = async (ref: string) => Buffer.from((await (await request.get(`${remote}/contents/${path}?ref=${ref}`, { headers: author })).json()).content, "base64").toString();
  expect(await content(proposed)).toBe(checked.markdown);
  const merge = { Do: "merge", head_commit_id: proposed };
  expect((await request.post(`${pr}/merge`, { headers: author, data: merge })).status()).toBe(405);
  expect(await head()).toBe(base);
  expect(await mappings()).toEqual([]);
  const approval = await request.post(`${pr}/reviews`, { headers: reviewer, data: { event: "APPROVED", commit_id: proposed, body: "Confirmed the pinned object." } });
  expect(approval.ok()).toBe(true);
  await expect(page.getByText("Approved, waiting for merge", { exact: true })).toBeVisible({ timeout: 60_000 });
  expect(await head()).toBe(base);
  expect(await mappings()).toEqual([]);
  expect((await request.post(`${pr}/merge`, { headers: author, data: merge })).ok()).toBe(true);
  await expect(page.getByText("Changes published", { exact: true })).toBeVisible({ timeout: 90_000 });
  const revision = await head();
  expect(revision).not.toBe(base);
  expect(await content(revision)).toBe(checked.markdown);
  await expect.poll(mappings, { timeout: 60_000 }).toEqual([expect.objectContaining({
    target: link.slice("represented-by: ".length), objectId, snapshotId, artifactRevision: revision, stale: false, unavailable: false,
  })]);
  await page.goto(`/workspaces/${workspace}/artifact?path=${encodeURIComponent(path)}`);
  await expect(page.getByText(/proposed by agent, published through draft/)).toBeVisible();
  await expect(page.getByText(`Artifact revision ${revision}`, { exact: true })).toBeVisible();
});

// Separate opt-in: advances the design source in the disposable workspace
// created for the publication case above.
test("validation and impact review keep the published design pin after synchronization", async ({ page }) => {
  const workspace = process.env.PENPOT_REVIEW_WORKSPACE;
  const databaseUrl = process.env.PENPOT_REVIEW_DISPOSABLE_DATABASE;
  test.skip(!workspace || !databaseUrl, "Requires the published mapping and a disposable database");
  test.setTimeout(360_000);
  const { Pool } = createRequire(`${process.cwd()}/packages/database/package.json`)("pg");
  const database = new Pool({ connectionString: databaseUrl });
  const accepted = process.env.PENPOT_REVIEW_SNAPSHOT!;
  try {
    const { rows: [original] } = await database.query("select * from penpot_snapshots where id = $1", [accepted]);
    const nextName = `Unaccepted design ${randomUUID()}`;
    const newer = { ...original, id: randomUUID(), source_revision: `${original.source_revision}-next`, source_modified_at: new Date(),
      objects: original.objects.map((object: { name: string }) => ({ ...object, name: nextName })) };
    await database.query("insert into penpot_snapshots select * from json_populate_record(null::penpot_snapshots, $1)", [JSON.stringify(newer)]);
    const advanced = await database.query("update penpot_sources set current_snapshot_id = $1 where id = $2 and current_snapshot_id = $3", [newer.id, original.source_id, accepted]);
    expect(advanced.rowCount).toBe(1);
    await page.goto("/login");
    await page.getByLabel("Email").fill(process.env.FEATURE_REVIEW_EMAIL!);
    await page.getByLabel("Password").fill(process.env.FEATURE_REVIEW_PASSWORD!);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("button", { name: "Account menu" })).toBeVisible();
    await page.goto(`/workspaces/${workspace}/artifact?path=context/product/features/partial-refunds.md`);
    await page.getByRole("button", { name: "Edit draft" }).click();
    await page.getByLabel("Markdown body", { exact: true }).fill("Show the remaining refundable amount before confirming.");
    await page.getByRole("button", { name: "Save and preview" }).click();
    const sources = page.getByRole("region", { name: "Feature review sources" });
    for (const kind of ["validation", "impact"]) {
      await page.getByLabel("Review type").selectOption(kind);
      await expect(sources).toContainText(accepted);
      await expect(sources).toContainText("A newer revision exists");
      await expect(sources).not.toContainText(newer.id);
      const queued = page.waitForResponse(r => r.url().endsWith("/ai-review") && r.request().method() === "POST");
      await page.getByRole("button", { name: "Review with AI" }).click();
      const response = await queued;
      expect(response.status()).toBe(202);
      const { sessionId } = await response.json();
      await expect(page.getByText(kind === "impact" ? "Change impact report" : "Feature validation report", { exact: true })).toBeVisible({ timeout: 120_000 });
      const report = (await (await page.request.get(response.url())).json()).report;
      expect(report).toMatchObject({ sessionId, reviewKind: kind, evidence: { designSnapshotIds: [accepted],
        coverageNotes: expect.arrayContaining([expect.stringContaining("A newer revision exists")]) } });
      const { rows: [input] } = await database.query("select instruction from proposal_review_inputs where session_id = $1", [sessionId]);
      expect(input.instruction).toContain(original.objects[0].name);
      expect(input.instruction).not.toContain(newer.id);
      expect(input.instruction).not.toContain(nextName);
      if (kind === "impact") expect(input.instruction).toContain("previousFeature");
    }
  } finally {
    await database.end();
  }
});
