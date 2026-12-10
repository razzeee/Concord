import { expect, test, type Page } from "@playwright/test";
import type { PenpotSource, PenpotSnapshotMetadata } from "@concord/contracts";
import { workspaceNavigation } from "./workspace-navigation";

const workspaceId = "10000000-0000-4000-8000-000000000001";
const connection = {
  id: "20000000-0000-4000-8000-000000000001",
  baseUrl: "https://design.example",
  account: { id: workspaceId, name: "Design team" },
  status: "current",
  errorCode: null,
  credentialConfigured: true,
};
const base = `/api/workspaces/${workspaceId}/penpot`;
const otherWorkspaceId = "10000000-0000-4000-8000-000000000002";
const fileId = "30000000-0000-4000-8000-000000000001";
const source: PenpotSource = {
  id: "40000000-0000-4000-8000-000000000001",
  fileId,
  name: "Checkout",
  status: "current",
  errorCode: null,
  sourceUrl: `https://design.example/${"long-path/".repeat(30)}${fileId}`,
  synchronizedAt: "2026-09-06T12:00:00Z",
  currentSnapshotId: "50000000-0000-4000-8000-000000000001",
};
const snapshot: PenpotSnapshotMetadata = {
  id: source.currentSnapshotId!,
  sourceRevision: '[42,8,"2026-09-06T12:00:00Z","Checkout"]',
  checksum: "a".repeat(64),
  sourceUrl: source.sourceUrl!,
  createdAt: "2026-09-06T12:00:00Z",
  externalSnapshotId: null,
  objects: ["file", "board", "flow", "component"].map((kind) => ({
    id: `${kind}-${"external-id".repeat(20)}`,
    kind: kind as "file" | "board" | "flow" | "component",
    name: `Checkout ${kind}`,
    pageId: fileId,
    sourceUrl: source.sourceUrl!,
  })),
};

async function fixtures(page: Page, role = "admin", design = true) {
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/session")
      return route.fulfill({
        json: {
          user: { id: workspaceId, name: "Designer", themePreference: "light" },
        },
      });
    if (path === "/api/workspaces")
      return route.fulfill({
        json: [workspaceId, otherWorkspaceId].map((id) => ({
          id,
          slug: id === workspaceId ? "design-workspace" : "other-workspace",
          name: id === workspaceId ? "Design workspace" : "Other workspace",
          roles: [role],
          capabilities: design ? ["core", "design"] : ["core"],
          actions: [
            ...(role === "admin" ? ["workspace.setup"] : []),
            ...(design ? ["design.use"] : []),
          ],
        })),
      });
    if (path.endsWith("/modules/design"))
      return route.fulfill({ json: { module: "design", status: "available" } });
    if (path === base) return route.fulfill({ json: { connection } });
    if (path === `${base}/sources`)
      return route.fulfill({ json: { sources: [] } });
    if (path === `/api/workspaces/${otherWorkspaceId}/penpot`)
      return route.fulfill({ json: { connection: null } });
    if (path === `/api/workspaces/${otherWorkspaceId}/penpot/sources`)
      return route.fulfill({ json: { sources: [] } });
    return route.fulfill({
      status: 404,
      json: { error: { message: "Unexpected fixture request" } },
    });
  });
}

test("owner opens Penpot from Design, tests and saves credentials without retaining the password", async ({
  page,
}) => {
  await fixtures(page);
  let saved = false;
  await page.route(`**${base}/test`, async (route) => {
    expect(route.request().postDataJSON()).toEqual({
      baseUrl: "https://design.example",
      token: "fixture-token",
    });
    await route.fulfill({ json: { account: connection.account } });
  });
  await page.route(`**${base}`, async (route) => {
    if (route.request().method() === "PUT") {
      expect(route.request().postDataJSON()).toEqual({
        baseUrl: "https://design.example",
        token: "fixture-token",
      });
      saved = true;
    }
    await route.fulfill({ json: { connection: saved ? connection : null } });
  });
  await page.goto(`/design-workspace/design`);
  await page
    .getByRole("link", { name: "Configure manually in Sources" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Penpot connection" }),
  ).toBeVisible();
  await page.getByLabel("Instance URL").fill("https://design.example");
  await expect(page.getByLabel("Access token")).toHaveAttribute(
    "type",
    "password",
  );
  await page.getByLabel("Access token").fill("fixture-token");
  await page
    .getByRole("button", { name: "Test connection", exact: true })
    .click();
  await expect(
    page.getByText(
      "Connected as Design team. Credentials have not been saved.",
    ),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Save connection", exact: true })
    .click();
  await expect(page.getByLabel("Access token")).toHaveValue("");
  await expect(
    page.getByText(
      "Connection saved. Any previous callback URL is now invalid.",
    ),
  ).toBeVisible();
});

test("connection health refreshes while open after credential revocation and recovery", async ({
  page,
}) => {
  // Install before navigation so React Query creates its timers on the controlled clock.
  await page.clock.install();
  await fixtures(page, "viewer");
  let revoked = false;
  await page.route(`**${base}`, (route) =>
    route.fulfill({
      json: {
        connection: {
          ...connection,
          status: revoked ? "unavailable" : "current",
          errorCode: revoked ? "penpot_credential_revoked" : null,
        },
      },
    }),
  );
  await page.goto("/design-workspace/repositories");
  await expect(page.getByText("Current", { exact: true })).toBeVisible();

  revoked = true;
  await page.clock.fastForward(10_000);
  await expect(page.getByText("Unavailable", { exact: true })).toBeVisible();
  await expect(
    page.getByText("penpot credential revoked", { exact: true }),
  ).toBeVisible();

  revoked = false;
  await page.clock.fastForward(10_000);
  await expect(page.getByText("Current", { exact: true })).toBeVisible();
  await expect(
    page.getByText("penpot credential revoked", { exact: true }),
  ).toHaveCount(0);
});

test("retained history refreshes while open without changing the current live snapshot ID", async ({
  page,
}) => {
  await page.clock.install();
  await fixtures(page, "viewer");
  let imported = false;
  const historical: PenpotSnapshotMetadata = {
    ...snapshot,
    id: "50000000-0000-4000-8000-000000000002",
    externalSnapshotId: "60000000-0000-4000-8000-000000000001",
    sourceRevision: '[12,0,"60000000-0000-4000-8000-000000000001"]',
    checksum: "b".repeat(64),
    objects: [{ ...snapshot.objects[1]!, name: "Earlier checkout board" }],
  };
  // The live source response stays identical even after saved history finishes importing.
  await page.route(`**${base}/sources`, (route) =>
    route.fulfill({ json: { sources: [source] } }),
  );
  await page.route(`**${base}/sources/${source.id}/snapshots`, (route) =>
    route.fulfill({
      json: {
        snapshots: imported ? [snapshot, historical] : [snapshot],
        linkedArtifacts: imported
          ? [
              {
                snapshotId: historical.id,
                objectId: historical.objects[0]!.id,
                artifactId: "checkout",
                path: "context/features/checkout.md",
                title: "Checkout feature",
                type: "feature",
                source: "reviewed",
              },
            ]
          : [],
      },
    }),
  );
  await page.goto(`/design-workspace/design`);
  const card = page.getByLabel("Design source Checkout", { exact: true });
  const live = card
    .locator("summary")
    .filter({ hasText: "Revision 42 / version 8 / Current snapshot" });
  const prior = card
    .locator("summary")
    .filter({ hasText: "Revision 12 / version 0 / Prior snapshot" });
  await expect(live).toBeVisible();
  await expect(prior).toHaveCount(0);

  imported = true;
  await page.clock.fastForward(10_000);
  await expect(prior).toBeVisible();
  await expect(live).toBeVisible();
  await prior.click();
  await expect(
    card.getByText(historical.externalSnapshotId!, { exact: true }),
  ).toBeVisible();
  await expect(
    card.getByText(historical.checksum, { exact: true }),
  ).toBeVisible();
  await expect(
    card.getByRole("link", { name: "Earlier checkout board", exact: true }),
  ).toHaveAttribute("href", source.sourceUrl!);
  await expect(
    card.getByRole("link", { name: "feature Checkout feature" }),
  ).toBeVisible();
  await live.click();
  const liveBoard = card.locator("li").filter({
    has: page.getByRole("link", { name: "Checkout board", exact: true }),
  });
  await expect(liveBoard).toBeVisible();
  await expect(liveBoard.getByText("Linked to:")).toHaveCount(0);
});

test("readers inspect all source health states and retained objects without owner controls or overflow", async ({
  page,
}) => {
  await fixtures(page, "viewer");
  await page.route(`**${base}`, (route) =>
    route.fulfill({
      json: {
        connection: {
          ...connection,
          baseUrl: `https://design.example/${"long-instance-path".repeat(30)}`,
        },
      },
    }),
  );
  await page.route(`**${base}/sources`, (route) =>
    route.fulfill({
      json: {
        sources: ["current", "stale", "unavailable", "failed"].map(
          (status, index) => ({
            ...source,
            id: `${source.id.slice(0, -1)}${index + 1}`,
            name: `Checkout ${status}`,
            status,
            errorCode:
              status === "failed"
                ? "penpot_revision_conflict"
                : status === "unavailable"
                  ? "penpot_credential_revoked"
                  : null,
          }),
        ),
      },
    }),
  );
  await page.route(`**${base}/sources/*/snapshots`, (route) =>
    route.fulfill({
      json: {
        snapshots: [
          snapshot,
          {
            ...snapshot,
            id: "50000000-0000-4000-8000-000000000002",
            externalSnapshotId: fileId,
            sourceRevision: '[12,0,"historical-id"]',
          },
          {
            ...snapshot,
            id: "50000000-0000-4000-8000-000000000003",
            sourceRevision: '{"unknown":"private revision representation"}',
            objects: [],
          },
        ],
      },
    }),
  );
  await page.goto(`/design-workspace/design`);
  for (const status of ["Current", "Stale", "Unavailable", "Failed"]) {
    const card = page.getByLabel(
      `Design source Checkout ${status.toLowerCase()}`,
      { exact: true },
    );
    await expect(card.getByText(status, { exact: true })).toBeVisible();
    await card
      .locator("summary")
      .filter({ hasText: "Revision 42 / version 8" })
      .click();
    await expect(
      card
        .locator("details[open]")
        .getByText(snapshot.checksum, { exact: true }),
    ).toBeVisible();
    for (const kind of ["file", "board", "flow", "component"])
      await expect(
        card.getByRole("link", { name: `Checkout ${kind}`, exact: true }),
      ).toHaveAttribute("href", source.sourceUrl!);
    await expect(
      card
        .locator("summary")
        .filter({ hasText: "Revision 12 / version 0 / Prior snapshot" }),
    ).toBeVisible();
    await expect(
      card.locator("summary").filter({ hasText: "Imported revision" }),
    ).toBeVisible();
  }
  await expect(
    page.getByText("private revision representation", { exact: false }),
  ).toHaveCount(0);
  await expect(page.getByLabel("Access token")).toHaveCount(0);
  await expect(
    page.getByRole("button", {
      name: /Save connection|Test connection|Add file|Synchronize|Generate new callback/,
    }),
  ).toHaveCount(0);
  const overflowing = await page.evaluate(() =>
    [
      ...document.querySelectorAll(
        "main section, main details, main dd, main li",
      ),
    ]
      .filter((element) => element.scrollWidth > element.clientWidth + 1)
      .map((element) => ({
        tag: element.tagName,
        text: element.textContent?.slice(0, 100),
        width: element.clientWidth,
        scrollWidth: element.scrollWidth,
      })),
  );
  expect(overflowing).toEqual([]);
});

test("owner adds a UUID and retries failed manual synchronization while keeping prior snapshots", async ({
  page,
}) => {
  await fixtures(page);
  let added = false;
  let attempts = 0;
  await page.route(`**${base}/sources`, async (route) => {
    if (route.request().method() === "POST") {
      expect(route.request().postDataJSON()).toEqual({ fileId });
      added = true;
      return route.fulfill({ status: 202, json: { source } });
    }
    return route.fulfill({
      json: {
        sources: added
          ? [
              {
                ...source,
                status: "failed",
                errorCode: "penpot_revision_conflict",
              },
            ]
          : [],
      },
    });
  });
  await page.route(`**${base}/sources/${source.id}/snapshots`, (route) =>
    route.fulfill({ json: { snapshots: [snapshot] } }),
  );
  await page.route(`**${base}/sources/${source.id}/synchronize`, (route) => {
    expect(route.request().method()).toBe("POST");
    attempts++;
    return route.fulfill(
      attempts === 1
        ? { status: 503, json: { error: { message: "Unavailable" } } }
        : { status: 202, json: { source: { ...source, status: "stale" } } },
    );
  });
  await page.goto("/design-workspace/repositories");
  await page.getByLabel("File UUID").fill("not-a-uuid");
  await page.getByRole("button", { name: "Add file", exact: true }).click();
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "Enter a valid Penpot file UUID" }),
  ).toBeVisible();
  expect(added).toBe(false);
  await page.getByLabel("File UUID").fill(fileId);
  await page.getByRole("button", { name: "Add file", exact: true }).click();
  await expect.poll(() => added).toBe(true);
  await (
    await workspaceNavigation(page)
  )
    .getByRole("link", { name: "Design", exact: true })
    .click();
  const card = page.getByLabel("Design source Checkout", { exact: true });
  await expect(card.getByText("Failed", { exact: true })).toBeVisible();
  await page
    .getByRole("button", { name: "Retry synchronization", exact: true })
    .click();
  await expect(
    card
      .getByRole("alert")
      .filter({ hasText: "Could not request synchronization" }),
  ).toBeVisible();
  await card.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(card.getByRole("status")).toContainText(
    "Synchronization requested",
  );
  expect(attempts).toBe(2);
  await card.locator("summary").click();
  await expect(
    card.getByText(snapshot.checksum, { exact: true }),
  ).toBeVisible();
});

test("callback generation is explicit, rotates, clears on save and never follows a workspace switch", async ({
  page,
}) => {
  await fixtures(page);
  let generations = 0;
  const secret = `https://concord.example/api/webhooks/penpot/${fileId}/${"fixture-secret".repeat(20)}`;
  const messages: string[] = [];
  page.on("console", (message) => messages.push(message.text()));
  await page.route(`**${base}/webhook`, (route) => {
    generations++;
    return route.fulfill({ json: { url: `${secret}${generations}` } });
  });
  await page.goto("/design-workspace/repositories");
  await expect(
    page.getByRole("button", { name: "Generate new callback URL" }),
  ).toBeVisible();
  expect(generations).toBe(0);
  await expect(
    page.getByRole("alert").filter({ hasText: "Callback URL is a secret" }),
  ).toContainText("re-saving the connection invalidates the old callback URL");
  await page.getByRole("button", { name: "Generate new callback URL" }).click();
  await expect(page.getByLabel("One-time callback URL")).toHaveValue(
    `${secret}1`,
  );
  expect(
    await page
      .getByLabel("One-time callback URL")
      .evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
  ).toBe(true);
  await page.getByRole("button", { name: "Generate new callback URL" }).click();
  await expect(page.getByLabel("One-time callback URL")).toHaveValue(
    `${secret}2`,
  );
  await page.getByLabel("Access token").fill("fixture-token");
  await page
    .getByRole("button", { name: "Save connection", exact: true })
    .click();
  await expect(page.getByLabel("Access token")).toHaveValue("");
  await expect(page.getByLabel("One-time callback URL")).toHaveCount(0);
  await page.getByRole("button", { name: "Generate new callback URL" }).click();
  await expect(page.getByLabel("One-time callback URL")).toHaveValue(
    `${secret}3`,
  );
  await page.getByLabel("Access token").fill("unsaved-token");
  await workspaceNavigation(page);
  await page.getByRole("link", { name: "All workspaces" }).click();
  await page.getByRole("link", { name: /Other workspace/ }).click();
  await (
    await workspaceNavigation(page)
  )
    .getByRole("link", { name: "Sources", exact: true })
    .click();
  await expect(page.getByLabel("Access token")).toHaveValue("");
  await expect(page.getByLabel("Instance URL")).toHaveValue("");
  await expect(page.getByLabel("One-time callback URL")).toHaveCount(0);
  await expect(page.getByText("Design team", { exact: true })).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      JSON.stringify({ ...localStorage, ...sessionStorage }),
    ),
  ).not.toMatch(/fixture-secret|fixture-token|unsaved-token/);
  expect(messages.join("\n")).not.toMatch(
    /fixture-secret|fixture-token|unsaved-token/,
  );
});

test("design-disabled workspaces make no Penpot requests and expose no controls", async ({
  page,
}) => {
  await fixtures(page, "admin", false);
  const requests: string[] = [];
  page.on("request", (request) => {
    if (
      new URL(request.url()).pathname.startsWith("/api/") &&
      new URL(request.url()).pathname.includes("/penpot")
    )
      requests.push(request.url());
  });
  await page.goto(`/design-workspace/design`);
  await expect(
    page.getByText("Design unavailable", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Design", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByLabel("Access token")).toHaveCount(0);
  expect(requests).toEqual([]);
});

test("failed credential and callback requests can be retried without displaying server-echoed secrets", async ({
  page,
}) => {
  await fixtures(page);
  let fail = true;
  const sensitiveError = {
    status: 503,
    json: {
      error: { message: "fixture-token https://example.test/secret-callback" },
    },
  };
  await page.route(`**${base}/test`, (route) =>
    route.fulfill(
      fail ? sensitiveError : { json: { account: connection.account } },
    ),
  );
  await page.route(`**${base}`, (route) =>
    route.fulfill(
      route.request().method() === "PUT" && fail
        ? sensitiveError
        : { json: { connection } },
    ),
  );
  await page.route(`**${base}/webhook`, (route) =>
    route.fulfill(
      fail
        ? sensitiveError
        : { json: { url: "https://example.test/secret-callback" } },
    ),
  );
  await page.goto("/design-workspace/repositories");
  await page.getByLabel("Access token").fill("fixture-token");
  await page
    .getByRole("button", { name: "Test connection", exact: true })
    .click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Connection test failed" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Save connection", exact: true })
    .click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Connection save failed" }),
  ).toBeVisible();
  await expect(page.getByLabel("Access token")).toHaveValue("fixture-token");
  await page.getByRole("button", { name: "Generate new callback URL" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Callback generation failed" }),
  ).toBeVisible();
  await expect(page.getByLabel("One-time callback URL")).toHaveCount(0);
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: /fixture-token|secret-callback/ }),
  ).toHaveCount(0);
  fail = false;
  await page
    .getByRole("button", { name: "Test connection", exact: true })
    .click();
  await expect(
    page.getByText(
      "Connected as Design team. Credentials have not been saved.",
    ),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Save connection", exact: true })
    .click();
  await expect(page.getByLabel("Access token")).toHaveValue("");
  await page.getByRole("button", { name: "Generate new callback URL" }).click();
  await expect(page.getByLabel("One-time callback URL")).toHaveValue(
    "https://example.test/secret-callback",
  );
  await page.getByRole("button", { name: "Hide callback URL" }).click();
  await expect(page.getByLabel("One-time callback URL")).toHaveCount(0);
});

test("late source and callback responses cannot populate a different workspace", async ({
  page,
}) => {
  await fixtures(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(`**${base}/sources`, async (route) => {
    await gate;
    await route.fulfill({ json: { sources: [source] } });
  });
  await page.route(`**${base}/webhook`, async (route) => {
    await gate;
    await route.fulfill({ json: { url: "https://example.test/late-secret" } });
  });
  await page.goto("/design-workspace/repositories");
  await page.getByRole("button", { name: "Generate new callback URL" }).click();
  await expect(
    page.getByRole("button", { name: "Generating..." }),
  ).toBeDisabled();
  await workspaceNavigation(page);
  await page.getByRole("link", { name: "All workspaces" }).click();
  await page.getByRole("link", { name: /Other workspace/ }).click();
  await (
    await workspaceNavigation(page)
  )
    .getByRole("link", { name: "Sources", exact: true })
    .click();
  await expect(page.getByLabel("Instance URL")).toHaveValue("");
  const callbackResponse = page.waitForResponse((response) =>
    response.url().endsWith(`${base}/webhook`),
  );
  release();
  await callbackResponse;
  await expect(page.getByLabel("One-time callback URL")).toHaveCount(0);
  await expect(
    page.getByLabel("Design source Checkout", { exact: true }),
  ).toHaveCount(0);
  await workspaceNavigation(page);
  await page.getByRole("link", { name: "All workspaces" }).click();
  await page.getByRole("link", { name: /Design workspace/ }).click();
  await (
    await workspaceNavigation(page)
  )
    .getByRole("link", { name: "Sources", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Generate new callback URL" }),
  ).toBeEnabled();
  await expect(page.getByLabel("One-time callback URL")).toHaveCount(0);
});

test("connection, source and snapshot reads announce loading and recover through retry", async ({
  page,
}) => {
  await fixtures(page, "viewer");
  let fail = true;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(`**${base}`, async (route) => {
    await gate;
    return route.fulfill(
      fail ? { status: 503, json: {} } : { json: { connection } },
    );
  });
  await page.route(`**${base}/sources`, (route) =>
    route.fulfill(
      fail ? { status: 503, json: {} } : { json: { sources: [source] } },
    ),
  );
  let snapshotsFail = true;
  await page.route(`**${base}/sources/${source.id}/snapshots`, (route) =>
    route.fulfill(
      snapshotsFail
        ? { status: 503, json: {} }
        : { json: { snapshots: [snapshot] } },
    ),
  );
  await page.goto(`/design-workspace/design`);
  await expect(
    page.getByRole("status", { name: "Loading Penpot workspace" }),
  ).toBeVisible();
  release();
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "Could not load Penpot connection" }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "Could not load design sources" }),
  ).toBeVisible();
  fail = false;
  await page
    .getByRole("alert")
    .filter({ hasText: "Could not load Penpot connection" })
    .getByRole("button", { name: "Retry" })
    .click();
  await page
    .getByRole("alert")
    .filter({ hasText: "Could not load design sources" })
    .getByRole("button", { name: "Retry" })
    .click();
  await expect(
    page.getByText("Connected as Design team", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("alert").filter({ hasText: "Could not load snapshots" }),
  ).toBeVisible();
  snapshotsFail = false;
  await page
    .getByRole("alert")
    .filter({ hasText: "Could not load snapshots" })
    .getByRole("button", { name: "Retry" })
    .click();
  await expect(
    page.locator("summary").filter({ hasText: "Revision 42" }),
  ).toBeVisible();
});
