import { artifactUrl, workspaceUrl } from "./workspace-url";
import {
  checkChangedImpactDraft,
  recoverImpactDraft,
} from "./recover-impact-draft";
import type { GetApiWorkspacesWorkspaceIdStoriesStoryArtifactIdDesignLinks200 as DesignLinks } from "../../apps/web/src/api/generated/models";
import type { PenpotSnapshotHistory } from "@concord/contracts";
import { expect, test } from "@playwright/test";
import { selectComboboxOption } from "./combobox";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";

async function login(
  page: Page,
  email = process.env.FEATURE_REVIEW_EMAIL!,
  password = process.env.FEATURE_REVIEW_PASSWORD!,
) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Account menu" }),
  ).toBeVisible();
}

// Disposable Design-enabled workspace whose context repository requires a
// separate approval on main. The review profile suggests the fixture object.
test.use({ trace: "off", video: "off" });
test("a reviewed Penpot mapping becomes canonical only after the approved head merges", async ({
  page,
  request,
}) => {
  const workspace = process.env.PENPOT_REVIEW_WORKSPACE;
  test.skip(!workspace, "Requires a disposable Forgejo review workspace");
  test.setTimeout(360_000);
  const snapshotId = process.env.PENPOT_REVIEW_SNAPSHOT!;
  const objectId = process.env.PENPOT_REVIEW_OBJECT!;
  const remote = process.env.PENPOT_REVIEW_REPO_API!;
  const author = {
    authorization: `token ${process.env.PENPOT_REVIEW_AUTHOR_TOKEN}`,
  };
  const reviewer = {
    authorization: `token ${process.env.PENPOT_REVIEW_REVIEWER_TOKEN}`,
  };
  const head = async () =>
    (
      await (
        await request.get(`${remote}/branches/main`, { headers: author })
      ).json()
    ).commit.id;
  const base = await head();
  await login(page);
  const id = "partial-refunds";
  const mappings = async () => {
    const response = await page.request.get(
      `/api/workspaces/${workspace}/stories/${id}/design-links`,
    );
    expect(response.ok()).toBe(true);
    return (await response.json()).reviewedMappings;
  };
  const path = `context/product/features/${id}.md`;
  await page.goto(`${await workspaceUrl(page, workspace!)}/drafts/new`);
  await page.getByRole("button", { name: /Git metadata/ }).click();
  for (const [label, value] of Object.entries({
    "Repository path": path,
    "Stable ID": id,
    Title: "Partial refunds",
    Owners: "Payments",
    "Content (Markdown)":
      "Confirm the amount and original payment before issuing a partial refund.",
  }))
    await page.getByLabel(label, { exact: true }).fill(value);
  await page.getByLabel("Owners", { exact: true }).press("Enter");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(
    page.getByRole("region", { name: "Feature review sources" }),
  ).toContainText(snapshotId);
  await page.getByRole("button", { name: "Review with AI" }).click();
  const add = page.getByRole("button", { name: "Add Penpot object to draft" });
  await expect(add).toBeVisible({ timeout: 240_000 });
  await add.click();
  const field = page.locator('input[name="relationships"]');
  const link = await field.inputValue();
  expect(link).toContain(`/${snapshotId}/${objectId}`);
  await add.click();
  expect(await field.inputValue()).toBe(link);
  await page.route(
    "**/changes/preview",
    async (route) => {
      const data = route.request().postDataJSON();
      for (const relationship of data.artifact.relationships)
        relationship.target = relationship.target.replace(
          objectId,
          "not-in-the-reviewed-snapshot",
        );
      const response = await route.fetch({ postData: data });
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  const invalid = page.waitForResponse(
    (r) => r.url().endsWith("/preview") && r.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Request review" }).click();
  expect((await (await invalid).json()).errors).toContainEqual(
    expect.objectContaining({ code: "unsupported_penpot_mapping" }),
  );
  await expect(
    page.getByRole("dialog").getByRole("button", { name: "Request review" }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Continue editing" }).click();
  const preview = page.waitForResponse(
    (r) => r.url().endsWith("/preview") && r.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Request review" }).click();
  const checked = await (await preview).json();
  expect(checked.errors).toEqual([]);
  expect(checked.markdown).toContain(link.slice("represented-by: ".length));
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
  const content = async (ref: string) =>
    Buffer.from(
      (
        await (
          await request.get(`${remote}/contents/${path}?ref=${ref}`, {
            headers: author,
          })
        ).json()
      ).content,
      "base64",
    ).toString();
  expect(await content(proposed)).toBe(checked.markdown);
  const merge = { Do: "merge", head_commit_id: proposed };
  expect(
    (
      await request.post(`${pr}/merge`, { headers: author, data: merge })
    ).status(),
  ).toBe(405);
  expect(await head()).toBe(base);
  expect(await mappings()).toEqual([]);
  const approval = await request.post(`${pr}/reviews`, {
    headers: reviewer,
    data: {
      event: "APPROVED",
      commit_id: proposed,
      body: "Confirmed the pinned object.",
    },
  });
  expect(approval.ok()).toBe(true);
  await expect(
    page.getByText("Approved, waiting for merge", { exact: true }),
  ).toBeVisible({ timeout: 60_000 });
  expect(await head()).toBe(base);
  expect(await mappings()).toEqual([]);
  expect(
    (await request.post(`${pr}/merge`, { headers: author, data: merge })).ok(),
  ).toBe(true);
  await expect(
    page.getByText("Changes published", { exact: true }),
  ).toBeVisible({ timeout: 90_000 });
  const revision = await head();
  expect(revision).not.toBe(base);
  expect(await content(revision)).toBe(checked.markdown);
  await expect.poll(mappings, { timeout: 60_000 }).toEqual([
    expect.objectContaining({
      target: link.slice("represented-by: ".length),
      objectId,
      snapshotId,
      artifactRevision: revision,
      stale: false,
      unavailable: false,
    }),
  ]);
  await page.goto(artifactUrl(await workspaceUrl(page, workspace!), path));
  await expect(
    page.getByText(/proposed by agent, published through draft/),
  ).toBeVisible();
  await expect(
    page.getByText(`Artifact revision ${revision}`, { exact: true }),
  ).toBeVisible();
});

test("compare two recorded design snapshots and cite the linked feature", async ({
  page,
}) => {
  const workspace = process.env.PENPOT_REVIEW_WORKSPACE;
  const databaseUrl = process.env.PENPOT_REVIEW_DISPOSABLE_DATABASE;
  test.skip(
    !workspace || !databaseUrl,
    "Requires the published feature mapping and disposable snapshot history",
  );
  const { Pool } = createRequire(
    `${process.cwd()}/packages/database/package.json`,
  )("pg");
  const database = new Pool({ connectionString: databaseUrl });
  const accepted = process.env.PENPOT_REVIEW_SNAPSHOT!;
  const objectId = process.env.PENPOT_REVIEW_OBJECT!;
  const path = "context/product/features/partial-refunds.md";
  try {
    const {
      rows: [original],
    } = await database.query("select * from penpot_snapshots where id = $1", [
      accepted,
    ]);
    const name = original.objects.find(
      (object: { id: string }) => object.id === objectId,
    ).name;
    // An earlier design called this board something else. Include an unrelated
    // board to ensure the comparison follows the object ID, not array position.
    const earlier = {
      ...original,
      id: randomUUID(),
      source_revision: "previous-confirmation",
      created_at: new Date(new Date(original.created_at).getTime() - 60_000),
      objects: [
        { ...original.objects[0], id: randomUUID(), name: "Unrelated screen" },
        ...original.objects.map((object: { id: string }) =>
          object.id === objectId
            ? { ...object, name: "Review full refund" }
            : object,
        ),
      ],
    };
    const initialSnapshot = {
      ...earlier,
      id: randomUUID(),
      source_revision: "initial-confirmation",
      created_at: new Date(new Date(earlier.created_at).getTime() - 60_000),
    };
    await database.query(
      "insert into penpot_snapshots select * from json_populate_recordset(null::penpot_snapshots, $1)",
      [JSON.stringify([initialSnapshot, earlier])],
    );
    await login(page);
    const url = `/api/workspaces/${workspace}/stories/partial-refunds/design-links`;
    const mappings = async () =>
      (await (await page.request.get(url)).json()).reviewedMappings;
    const initial = await mappings();
    expect(initial).toContainEqual(
      expect.objectContaining({ objectId, snapshotId: accepted }),
    );
    const pin = initial.find(
      (mapping: { objectId: string }) => mapping.objectId === objectId,
    );
    await page.goto(artifactUrl(await workspaceUrl(page, workspace!), path));
    const row = page.getByRole("group", {
      name: `Mapping: ${name}`,
      exact: true,
    });
    await row.getByRole("button", { name: "Snapshot history" }).click();
    await row.getByLabel("Before snapshot").selectOption(earlier.id);
    await row.getByLabel("After snapshot").selectOption(accepted);
    const compare = row.getByRole("button", {
      name: "Compare design snapshots",
    });
    await compare.click();
    const report = row.getByRole("region", { name: "Design impact report" });
    await expect(report).toContainText(
      `Name changed from “Review full refund” to “${name}”`,
    );
    await expect(report).toContainText(
      `Before: board “Review full refund” · revision ${earlier.source_revision} · snapshot ${earlier.id}`,
    );
    await expect(report).toContainText(
      `After: board “${name}” · revision ${original.source_revision} · snapshot ${accepted}`,
    );
    await expect(report).toContainText(
      `Source ${original.source_id} · object ${objectId}`,
    );
    await expect(report).toContainText(
      "Affected feature: partial-refunds has a represented-by mapping",
    );
    await expect(report).toContainText(
      `${path} · artifact revision ${pin.artifactRevision}`,
    );
    await expect(report).not.toContainText("Unrelated screen");
    await expect(
      report.getByRole("button", { name: "Save impact report as draft" }),
    ).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(report).toBeVisible();
    expect(
      await report.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
    await row.getByLabel("After snapshot").selectOption(earlier.id);
    await expect(compare).toBeDisabled();
    await expect(report).toHaveCount(0);
    expect(await mappings()).toEqual(initial);
  } finally {
    await database.end();
  }
});

test("an unavailable design source retains snapshot citations and unknown current impact in the draft", async ({
  page,
}) => {
  const workspace = process.env.PENPOT_REVIEW_WORKSPACE;
  const databaseUrl = process.env.PENPOT_REVIEW_DISPOSABLE_DATABASE;
  test.skip(
    !workspace || !databaseUrl || !process.env.IMPACT_PUBLISHER_EMAIL,
    "Requires retained design history and a disposable workspace with Delivery access",
  );
  await login(
    page,
    process.env.IMPACT_PUBLISHER_EMAIL,
    process.env.IMPACT_PUBLISHER_PASSWORD,
  );
  const root = `/api/workspaces/${workspace}`;
  const acceptedMapping = async () => {
    const response = await page.request.get(
      `${root}/stories/partial-refunds/design-links`,
    );
    const mappings: DesignLinks = await response.json();
    const pin = mappings.reviewedMappings.find(
      (item) => item.objectId === process.env.PENPOT_REVIEW_OBJECT,
    );
    if (!pin) throw new Error("Refund board mapping is missing");
    return pin;
  };
  const pin = await acceptedMapping();
  expect(pin.unavailable).toBe(false);
  const { Pool } = createRequire(
    `${process.cwd()}/packages/database/package.json`,
  )("pg");
  const db = new Pool({ connectionString: databaseUrl });
  try {
    const offline = await db.query(
      "update penpot_sources set status = 'unavailable' where id = $1 and status = 'current' returning id",
      [pin.sourceId],
    );
    expect(offline.rowCount).toBe(1);
    try {
      const history: PenpotSnapshotHistory = await (
        await page.request.get(
          `${root}/penpot/sources/${pin.sourceId}/snapshots`,
        )
      ).json();
      const before = history.snapshots.find(
        (snapshot) => snapshot.sourceRevision === "previous-confirmation",
      );
      const after = history.snapshots.find(
        (snapshot) => snapshot.id === pin.snapshotId,
      );
      const initialSnapshot = history.snapshots.find(
        (snapshot) => snapshot.sourceRevision === "initial-confirmation",
      );
      if (!initialSnapshot || !before || !after)
        throw new Error("Refund board snapshot history is incomplete");
      await page.goto(
        artifactUrl(
          await workspaceUrl(page, workspace!),
          "context/product/features/partial-refunds.md",
        ),
      );
      const row = page.getByRole("group", {
        name: `Mapping: ${pin.name}`,
        exact: true,
      });
      await expect(row).toContainText("Design unavailable");
      await row.getByRole("button", { name: "Snapshot history" }).click();
      await row.getByLabel("Before snapshot").selectOption(before.id);
      await row.getByLabel("After snapshot").selectOption(after.id);
      await row
        .getByRole("button", { name: "Compare design snapshots" })
        .click();
      const report = row.getByRole("region", { name: "Design impact report" });
      const evidence = [
        "Current design impact is unknown: the Penpot source is unavailable.",
        `Before: board “Review full refund” · revision ${before.sourceRevision} · snapshot ${before.id}`,
        `After: board “${pin.name}” · revision ${after.sourceRevision} · snapshot ${after.id}`,
        `Source ${pin.sourceId} · object ${pin.objectId}`,
      ];
      for (const text of evidence) await expect(report).toContainText(text);
      await page.clock.install();
      await recoverImpactDraft(page, async () => {
        await db.query(
          "update penpot_sources set status = 'current' where id = $1",
          [pin.sourceId],
        );
        const refreshed = page.waitForResponse((response) =>
          response.url().endsWith(`/sources/${pin.sourceId}/snapshots`),
        );
        await page.clock.fastForward(11_000);
        await page.evaluate(() =>
          window.dispatchEvent(new Event("visibilitychange")),
        );
        expect((await (await refreshed).json()).sourceStatus).toBe("current");
        await expect(report).toContainText(evidence[0]!);
      });
      const originalUrl = page.url();
      await page.reload();
      const saved = await page.getByLabel("Markdown body").inputValue();
      for (const text of evidence) expect(saved).toContain(text);
      await page.goBack();
      await row
        .getByRole("button", { name: "Snapshot history", expanded: false })
        .click();
      await row.getByLabel("Before snapshot").selectOption(initialSnapshot.id);
      await row.getByLabel("After snapshot").selectOption(after.id);
      await row
        .getByRole("button", { name: "Compare design snapshots" })
        .click();
      await checkChangedImpactDraft(
        page,
        originalUrl,
        saved,
        `Before: board “Review full refund” · revision ${initialSnapshot.sourceRevision} · snapshot ${initialSnapshot.id}`,
      );
      expect((await acceptedMapping()).snapshotId).toBe(pin.snapshotId);
    } finally {
      await db.query(
        "update penpot_sources set status = 'current' where id = $1",
        [pin.sourceId],
      );
    }
  } finally {
    await db.end();
  }
});

// Separate opt-in: advances the design source in the disposable workspace
// created for the publication case above.
test("validation and impact review keep the published design pin after synchronization", async ({
  page,
}) => {
  const workspace = process.env.PENPOT_REVIEW_WORKSPACE;
  const databaseUrl = process.env.PENPOT_REVIEW_DISPOSABLE_DATABASE;
  test.skip(
    !workspace || !databaseUrl,
    "Requires the published mapping and a disposable database",
  );
  test.setTimeout(360_000);
  const { Pool } = createRequire(
    `${process.cwd()}/packages/database/package.json`,
  )("pg");
  const database = new Pool({ connectionString: databaseUrl });
  const accepted = process.env.PENPOT_REVIEW_SNAPSHOT!;
  try {
    const {
      rows: [original],
    } = await database.query("select * from penpot_snapshots where id = $1", [
      accepted,
    ]);
    const nextName = `Unaccepted design ${randomUUID()}`;
    const newer = {
      ...original,
      id: randomUUID(),
      source_revision: `${original.source_revision}-next`,
      source_modified_at: new Date(),
      objects: original.objects.map((object: { name: string }) => ({
        ...object,
        name: nextName,
      })),
    };
    await database.query(
      "insert into penpot_snapshots select * from json_populate_record(null::penpot_snapshots, $1)",
      [JSON.stringify(newer)],
    );
    const advanced = await database.query(
      "update penpot_sources set current_snapshot_id = $1 where id = $2 and current_snapshot_id = $3",
      [newer.id, original.source_id, accepted],
    );
    expect(advanced.rowCount).toBe(1);
    await login(page);
    await page.goto(
      artifactUrl(
        await workspaceUrl(page, workspace!),
        "context/product/features/partial-refunds.md",
      ),
    );
    await page.getByRole("button", { name: "Edit document" }).click();
    await page
      .getByLabel("Markdown body", { exact: true })
      .fill("Show the remaining refundable amount before confirming.");
    await page.getByRole("button", { name: "Save draft" }).click();
    const sources = page.getByRole("region", {
      name: "Feature review sources",
    });
    for (const kind of ["validation", "impact"]) {
      await page.getByLabel("Review type").selectOption(kind);
      await expect(sources).toContainText(accepted);
      await expect(sources).toContainText("A newer revision exists");
      await expect(sources).not.toContainText(newer.id);
      const queued = page.waitForResponse(
        (r) =>
          r.url().endsWith("/ai-review") && r.request().method() === "POST",
      );
      await page.getByRole("button", { name: "Review with AI" }).click();
      const response = await queued;
      expect(response.status()).toBe(202);
      const { sessionId } = await response.json();
      await expect(
        page.getByText(
          kind === "impact"
            ? "Change impact report"
            : "Feature validation report",
          { exact: true },
        ),
      ).toBeVisible({ timeout: 120_000 });
      const report = (await (await page.request.get(response.url())).json())
        .report;
      expect(report).toMatchObject({
        sessionId,
        reviewKind: kind,
        evidence: {
          designSnapshotIds: [accepted],
          coverageNotes: expect.arrayContaining([
            expect.stringContaining("A newer revision exists"),
          ]),
        },
      });
      const {
        rows: [input],
      } = await database.query(
        "select instruction from proposal_review_inputs where session_id = $1",
        [sessionId],
      );
      expect(input.instruction).toContain(original.objects[0].name);
      expect(input.instruction).not.toContain(newer.id);
      expect(input.instruction).not.toContain(nextName);
      if (kind === "impact")
        expect(input.instruction).toContain("previousFeature");
    }
  } finally {
    await database.end();
  }
});

test("a published feature keeps inspectable pins after remapping and object deletion", async ({
  page,
}) => {
  const workspace = process.env.PENPOT_REVIEW_WORKSPACE;
  const databaseUrl = process.env.PENPOT_REVIEW_DISPOSABLE_DATABASE;
  test.skip(
    !workspace || !databaseUrl,
    "Requires the published mapping and a disposable database",
  );
  test.setTimeout(90_000);
  const { Pool } = createRequire(
    `${process.cwd()}/packages/database/package.json`,
  )("pg");
  const database = new Pool({ connectionString: databaseUrl });
  const accepted = process.env.PENPOT_REVIEW_SNAPSHOT!;
  const root = `/api/workspaces/${workspace}`;
  const mappings = `${root}/stories/partial-refunds/design-links`;
  try {
    const {
      rows: [original],
    } = await database.query("select * from penpot_snapshots where id = $1", [
      accepted,
    ]);
    const {
      rows: [source],
    } = await database.query("select * from penpot_sources where id = $1", [
      original.source_id,
    ]);
    const board = original.objects.find(
      (item: { id: string }) => item.id === process.env.PENPOT_REVIEW_OBJECT,
    );
    const fixtures = ["file", "flow", "component"].map((kind) => ({
      ...board,
      id: kind === "file" ? source.file_id : randomUUID(),
      kind,
      name: `Refund ${kind}`,
    }));
    const component = fixtures[2]!;
    const advance = async (revision: string, objects: typeof fixtures) => {
      const snapshot = {
        ...original,
        id: randomUUID(),
        objects,
        source_revision: revision,
        created_at: new Date(),
        source_modified_at: new Date(),
      };
      await database.query(
        "insert into penpot_snapshots select * from json_populate_record(null::penpot_snapshots, $1)",
        [JSON.stringify(snapshot)],
      );
      await database.query(
        "update penpot_sources set current_snapshot_id = $1 where id = $2",
        [snapshot.id, source.id],
      );
      return snapshot.id;
    };
    const first = await advance("with-components", [board, ...fixtures]);
    await login(page);
    await page.goto(
      artifactUrl(
        await workspaceUrl(page, workspace!),
        "context/product/features/partial-refunds.md",
      ),
    );
    const read = async () => {
      const response = await page.request.get(mappings);
      expect(response.status()).toBe(200);
      return response.json();
    };
    for (const object of fixtures) {
      await selectComboboxOption(
        page.getByLabel("Attach Penpot board or component"),
        `${source.id}:${object.id}:${first}`,
      );
      const saved = page.waitForResponse(
        (r) => r.url().endsWith(mappings) && r.request().method() === "POST",
      );
      await page
        .getByRole("button", { name: "Link design", exact: true })
        .click();
      expect((await saved).status()).toBe(201);
    }
    const initial = await read();
    expect(initial.links).toHaveLength(fixtures.length);
    const old = initial.links.find(
      (link: { penpotObjectId: string }) =>
        link.penpotObjectId === component.id,
    );
    expect(old).toMatchObject({
      pinnedSnapshotId: first,
      stale: false,
      unavailable: false,
    });
    const renamed = { ...component, name: "Accepted refund control" };
    const remapped = await advance("redesigned", [
      board,
      ...fixtures.slice(0, 2),
      renamed,
    ]);
    await page.reload();
    const componentRow = page.getByRole("group", {
      name: "Mapping: Refund component",
      exact: true,
    });
    await expect(componentRow).toContainText("Revision changed");
    await componentRow.getByRole("button", { name: "Re-pin latest" }).click();
    const confirmed = page.getByRole("group", {
      name: `Mapping: ${renamed.name}`,
      exact: true,
    });
    await expect(confirmed).toBeVisible();
    const changed = await read();
    expect(changed.links).toHaveLength(initial.links.length);
    expect(changed.links).toContainEqual(
      expect.objectContaining({
        id: old.id,
        objectName: renamed.name,
        pinnedSnapshotId: remapped,
        artifactRevision: old.artifactRevision,
        stale: false,
        unavailable: false,
      }),
    );

    await database.query(
      "update penpot_sources set status = 'unavailable' where id = $1",
      [source.id],
    );
    await page.reload();
    await expect(confirmed).toContainText("Design unavailable");
    await confirmed.getByRole("button", { name: "Snapshot history" }).click();
    await expect(confirmed).toContainText(`Pinned · Current · ${renamed.name}`);
    const deleted = await advance("objects-removed", fixtures.slice(0, 2));
    await database.query(
      "update penpot_sources set status = 'current' where id = $1",
      [source.id],
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.reload();
    for (const [row, name] of [
      [confirmed, renamed.name],
      [
        page.getByRole("group", {
          name: `Mapping: ${board.name}`,
          exact: true,
        }),
        board.name,
      ],
    ] as const) {
      await expect(row).toContainText("Design unavailable");
      await row.getByRole("button", { name: "Snapshot history" }).click();
      await expect(row).toContainText(`Pinned · ${name}`);
      await expect(row).toContainText(
        "Current · Object absent · revision objects-removed",
      );
      await row.getByRole("button", { name: "Snapshot history" }).click();
      await expect(row.getByText(/Current · Object absent/)).toHaveCount(0);
    }
    const retained = await read();
    expect(retained.links).toContainEqual(
      expect.objectContaining({
        id: old.id,
        pinnedSnapshotId: remapped,
        currentSnapshotId: deleted,
        unavailable: true,
      }),
    );
    expect(retained.reviewedMappings).toContainEqual(
      expect.objectContaining({
        snapshotId: accepted,
        currentSnapshotId: deleted,
        unavailable: true,
      }),
    );

    // Revoke capabilities in the same workspace so the guessed IDs remain real.
    const detailUrl = `${root}/artifact?path=context/product/features/partial-refunds.md`;
    const { artifact } = await (await page.request.get(detailUrl)).json();
    const {
      rows: [before],
    } = await database.query(
      "select capabilities from workspaces where id = $1",
      [workspace],
    );
    await database.query(
      "update workspaces set capabilities = ARRAY['core'] where id = $1",
      [workspace],
    );
    try {
      await page.reload();
      for (const url of [
        mappings,
        `${root}/penpot/sources/${source.id}/snapshots`,
      ]) {
        const denied = await page.request.get(url);
        expect(denied.status()).toBe(403);
        expect(await denied.text()).not.toContain(remapped);
      }
      for (const url of [
        detailUrl,
        `${root}/artifacts/${artifact.artifactId}/neighborhood`,
      ]) {
        expect((await page.request.get(url)).status()).toBe(404);
      }
      const listed = await page.request.get(`${root}/artifacts`);
      expect(listed.ok()).toBe(true);
      expect(await listed.text()).not.toContain(accepted);
      await expect(
        page.getByRole("button", { name: "Snapshot history" }),
      ).toHaveCount(0);
      await expect(page.getByText(renamed.name, { exact: true })).toHaveCount(
        0,
      );
    } finally {
      await database.query(
        "update workspaces set capabilities = $1 where id = $2",
        [before.capabilities, workspace],
      );
    }
  } finally {
    await database.end();
  }
});

test("publish a linked design comparison with both recorded snapshot citations", async ({
  page,
  request,
}) => {
  const workspace = process.env.PENPOT_REVIEW_WORKSPACE;
  test.skip(
    !workspace ||
      !process.env.IMPACT_PUBLISHER_EMAIL ||
      !process.env.PENPOT_REVIEW_DISPOSABLE_DATABASE,
    "Requires the retained board history and a Delivery editor in a protected Forgejo workspace",
  );
  test.setTimeout(150_000);
  const remote = process.env.PENPOT_REVIEW_REPO_API!;
  const author = {
    authorization: `token ${process.env.PENPOT_REVIEW_AUTHOR_TOKEN}`,
  };
  const reviewer = {
    authorization: `token ${process.env.PENPOT_REVIEW_REVIEWER_TOKEN}`,
  };
  const head = async () =>
    (
      await (
        await request.get(`${remote}/branches/main`, { headers: author })
      ).json()
    ).commit.id;
  const base = await head();
  await login(
    page,
    process.env.IMPACT_PUBLISHER_EMAIL,
    process.env.IMPACT_PUBLISHER_PASSWORD,
  );
  const root = `/api/workspaces/${workspace}`;
  const path = "context/product/features/partial-refunds.md";
  const mappings = await (
    await page.request.get(`${root}/stories/partial-refunds/design-links`)
  ).json();
  const pin = mappings.reviewedMappings.find(
    (item: { objectId: string }) =>
      item.objectId === process.env.PENPOT_REVIEW_OBJECT,
  );
  const history = await (
    await page.request.get(`${root}/penpot/sources/${pin.sourceId}/snapshots`)
  ).json();
  const before = history.snapshots.find(
    (snapshot: { sourceRevision: string }) =>
      snapshot.sourceRevision === "previous-confirmation",
  );
  await page.goto(artifactUrl(await workspaceUrl(page, workspace!), path));
  const row = page.getByRole("group", {
    name: `Mapping: ${pin.name}`,
    exact: true,
  });
  await row.getByRole("button", { name: "Snapshot history" }).click();
  await row.getByLabel("Before snapshot").selectOption(before.id);
  await row.getByLabel("After snapshot").selectOption(pin.snapshotId);
  await row.getByRole("button", { name: "Compare design snapshots" }).click();
  const report = row.getByRole("region", { name: "Design impact report" });
  expect(pin.currentSnapshotId).not.toBe(pin.snapshotId);
  for (const [label, citation, passage] of [
    ["Before snapshot", before.id, "Review full refund"],
    ["After snapshot", pin.snapshotId, pin.name],
    ["Mapped feature", pin.artifactRevision, pin.target],
  ]) {
    const opened = page.waitForEvent("popup");
    await report.getByRole("link", { name: label, exact: true }).click();
    const evidence = await opened;
    const detail = evidence.getByRole("region", {
      name:
        label === "Mapped feature"
          ? "Pinned context evidence"
          : "Pinned design evidence",
    });
    await expect(detail).toContainText(citation);
    await expect(detail).toContainText(passage);
    await evidence.close();
  }
  const created = page.waitForResponse(
    (r) => r.url().endsWith("/drafts") && r.request().method() === "POST",
  );
  await row
    .getByRole("button", { name: "Save impact report as draft" })
    .click();
  const response = await created;
  expect(response.status()).toBe(201);
  const draft = await response.json();
  await expect(page).toHaveURL(new RegExp(`/drafts/${draft.number}$`));
  await page.reload();
  await expect(page.getByLabel("Markdown body")).toHaveValue(
    draft.artifact.markdown,
  );
  for (const citation of [
    `Before: board “Review full refund” · revision ${before.sourceRevision} · snapshot ${before.id}`,
    `After: board “${pin.name}” · revision ${pin.revision} · snapshot ${pin.snapshotId}`,
    `Source ${pin.sourceId} · object ${pin.objectId}`,
    `${path} · artifact revision ${pin.artifactRevision}`,
  ])
    expect(draft.artifact.markdown).toContain(citation);
  const contents = (ref: string) =>
    request.get(`${remote}/contents/${draft.path}?ref=${ref}`, {
      headers: author,
    });
  expect(await head()).toBe(base);
  expect((await contents("main")).status()).toBe(404);
  const prepared = page.waitForResponse((r) =>
    r.url().endsWith("/changes/preview"),
  );
  await page.getByRole("button", { name: "Request review" }).click();
  const preview = await (await prepared).json();
  expect(preview.errors).toEqual([]);
  expect(preview.markdown).toContain(draft.artifact.markdown);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Request review" })
    .click();
  const external = page.getByRole("link", { name: /Open pull request #/ });
  await expect(external).toBeVisible({ timeout: 60_000 });
  const pr = `${remote}/pulls/${(await external.getAttribute("href"))!.split("/").at(-1)}`;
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
          body: "Confirmed both snapshot citations.",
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
});
