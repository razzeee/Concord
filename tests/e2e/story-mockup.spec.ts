import { expect, test } from "@playwright/test";
import { selectComboboxOption } from "./combobox";

test("recover the snapshot link for the selected design file after reload", async ({
  page,
}) => {
  const workspaceId = "11111111-2222-4333-8444-555555555555";
  const base = `/api/workspaces/${workspaceId}`;
  const sources = ["Desktop", "Mobile"].map((sourceName, index) => ({
    sourceId: `source-${index}`,
    sourceName,
    fileId: `file-${index}`,
  }));
  const revision = "a".repeat(40);
  const story = {
    id: "refunds",
    title: "Refund a payment",
    path: "context/product/stories/refunds.md",
    type: "story",
    status: "approved",
    owners: ["Product team"],
    capabilities: ["product"],
    properties: {},
    authoritative: true,
    markdown: "Show the original payment before issuing a refund.",
    errors: [],
    links: [],
    relationships: [],
  };
  const board = {
    id: "result",
    storyArtifactId: story.id,
    penpotSourceId: "source-1",
    penpotObjectId: "board-2",
    objectKind: "board",
    objectName: "Refund confirmation",
    sourceUrl:
      "https://penpot.test/#/workspace?file-id=file-1&selection=board-2",
    artifactRevision: revision,
  };
  let connectedSources = [sources[0]!];
  let writes = 0;
  let pinnedSnapshotId: string | null = null;
  let reader = false;
  let delivery = { status: "in-review", assignees: ["@ada@team.example"] };
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/penpot-mockup")) {
        expect(route.request().postDataJSON()).toEqual({
          sourceId: "source-1",
          artifactRevision: revision,
        });
        writes++;
        return route.fulfill({
          status: 201,
          json: {
            boardName: board.objectName,
            boardWriteConfirmed: true,
            shapeCount: 3,
            generator: { mode: "wireframe" },
            snapshotId: null,
            linkId: null,
          },
        });
      }
      if (path.endsWith("/penpot-mockup/result/complete"))
        pinnedSnapshotId = "snapshot-2";
      const responses: Record<string, unknown> = {
        "/api/session": {
          user: {
            id: reader ? "reader" : "author",
            name: reader ? "Reader" : "Designer",
            email: "member@example.test",
          },
        },
        "/api/workspaces": [
          {
            id: workspaceId,
            slug: "atlas",
            name: "Atlas",
            roles: [reader ? "viewer" : "designer"],
            actions: reader
              ? ["workspace.view"]
              : ["workspace.view", "design.use"],
            capabilities: ["core", "product", "design"],
          },
        ],
        "/api/account/theme": { themePreference: "system" },
        [`${base}/artifact`]: {
          artifact: story,
          delivery,
          indexedRevision: revision,
          sourceRevision: revision,
          indexStatus: "current",
          sourceStatus: "current",
          historical: false,
          backlinks: [],
          incomingRelationships: [],
          outgoingRelationships: [],
        },
        [`${base}/drafts`]: { drafts: [] },
        [`${base}/analysis-sessions`]: { sessions: [] },
        [`${base}/pull-requests`]: { pullRequests: [] },
        [`${base}/stories/refunds/design-links`]: {
          sources: connectedSources,
          availableObjects: [],
          reviewedMappings: [],
          links: writes
            ? [
                {
                  ...board,
                  mockupSnapshotPending: !pinnedSnapshotId,
                  pinnedSnapshotId,
                  currentSnapshotId: pinnedSnapshotId,
                  unavailable: !pinnedSnapshotId,
                  stale: !pinnedSnapshotId,
                },
              ]
            : [],
        },
        [`${base}/stories/refunds/penpot-mockup/result/complete`]: {
          snapshotId: pinnedSnapshotId,
        },
      };
      return route.fulfill({ json: responses[path] ?? [] });
    },
  );
  await page.clock.install();
  const loaded = page.waitForResponse((response) =>
    response.url().endsWith("/design-links"),
  );
  await page.goto(`/atlas/artifacts/${story.path}`);
  await loaded;
  await expect(
    page.getByText("Delivery status", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("In review", { exact: true })).toBeVisible();
  await expect(
    page.getByText("@ada@team.example", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Generate mockup" }).click();
  const submit = page.getByRole("button", { name: "Generate mockup" }).last();
  await expect(page.getByText("File file-0", { exact: true })).toBeVisible();
  connectedSources = [sources[1]!];
  await page.clock.fastForward(16_000);
  await expect(submit).toBeDisabled();
  connectedSources = sources;
  const refreshed = page.waitForResponse((response) =>
    response.url().endsWith("/design-links"),
  );
  await page.clock.fastForward(16_000);
  await refreshed;
  await selectComboboxOption(page.getByLabel("Destination file"), {
    value: "source-1",
  });
  await expect(page.getByText("File file-1", { exact: true })).toBeVisible();
  await page.getByLabel("Prompt (optional)").press("Enter");
  const result = page.getByRole("group", {
    name: `Mapping: ${board.objectName}`,
  });
  await expect(result).toContainText("Snapshot link incomplete");
  await page.reload();
  await expect(
    result.getByRole("link", { name: board.objectName }),
  ).toHaveAttribute("href", board.sourceUrl);
  await result.getByRole("button", { name: "Complete snapshot link" }).click();
  await expect(result).toContainText("Snapshot snapshot-2");
  reader = true;
  delivery = { status: "done", assignees: [] };
  await page.reload();
  await expect(page.getByText("Done", { exact: true })).toBeVisible();
  await expect(page.getByText("Unassigned")).toBeVisible();
  await expect(page.getByText("@ada@team.example")).toHaveCount(0);
  await expect(result).toContainText("Object board-2");
  await expect(result).toContainText("Snapshot snapshot-2");
  await expect(result.getByRole("button", { name: "Unlink" })).toHaveCount(0);
  expect(writes).toBe(1);
});
