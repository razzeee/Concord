import { expect, test } from "@playwright/test";
import { issueStream } from "./issue-stream";
import {
  browserCheckConfirmationSchema,
  draftPreviewAction,
  draftPreviewExpectation,
  previewScreenshotAction,
  previewScreenshotExpectation,
  type BrowserCheck,
} from "@werkli/contracts";

test("review one criterion before each attempt and keep the original evidence after archival", async ({
  page,
}, testInfo) => {
  test.setTimeout(90000);
  const workspaceId = "11111111-2222-4333-8444-555555555555";
  const base = `/api/workspaces/${workspaceId}`;
  const send = await issueStream(page, `${base}/events`);
  let hasLink = true;
  const path = "context/product/stories/draft.md";
  const criterion = {
    offset: 25,
    text: "- The submitted draft persists after reload.",
  };
  const revision = "a".repeat(40);
  const deletion = { offset: 70, text: "- Only the owner can delete a draft." };
  const application = {
    connectionId: workspaceId,
    fullName: "drafts/web",
    generation: 1,
    revision: "b".repeat(40),
  };
  let archived = false;
  let canRun = true;
  let reordered = false;
  const attempts: BrowserCheck[] = [];
  const confirmations = new Map<string, BrowserCheck>();
  const linkedConfirmationId = crypto.randomUUID();
  let loseResponse = true;
  let skipHistoryOnce = false;
  let rateLimitReplay = false;
  let preUpgradeHistory = false;
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    async (route) => {
      const url = new URL(route.request().url()).pathname;
      const storyRevision = archived
        ? "c".repeat(40)
        : reordered
          ? "d".repeat(40)
          : revision;
      const thread = {
        id: workspaceId,
        number: 7,
        status: "active",
        title: "Fix drafts",
        branch: "fix",
        applicationConnectionId: application.connectionId,
        applicationSourceGeneration: application.generation,
        storyRevision,
        storyPath: path,
        storyArtifactId: "draft",
        updatedAt: new Date().toISOString(),
      };
      if (url.endsWith("/stream")) return route.fulfill({ status: 204 });
      if (url.endsWith("/workbench/threads"))
        return route.fulfill({ json: legacyLink && reordered ? [thread] : [] });
      if (
        url.includes("/workbench/threads/") &&
        (url.endsWith(workspaceId) || url.endsWith("/7"))
      )
        return route.fulfill({
          json: {
            thread,
            view: {
              busy: false,
              items: [],
              activeTools: [],
              pendingQuestions: [],
              queuedInputs: 0,
            },
            diff: { changedFiles: [], diff: "" },
          },
        });
      const criteria = archived
        ? []
        : reordered
          ? [
              { offset: 25, text: "- Give the draft a title." },
              { ...criterion, offset: 51 },
            ]
          : [criterion, deletion];
      if (
        attempts.some(
          (attempt) =>
            attempt.hasScreenshot &&
            url ===
              `${base}/stories/draft/browser-checks/${attempt.id}/screenshot`,
        )
      )
        return route.fulfill({
          contentType: "image/png",
          body: Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAZwAAANMAQAAAABAmyaSAAAAQklEQVR4nO3BMQEAAADCoPVPbQo/oAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB4G668AAH93C17AAAAAElFTkSuQmCC",
            "base64",
          ),
        });
      if (url.endsWith("/stories/draft/browser-checks")) {
        if (route.request().method() === "POST") {
          if (preUpgradeHistory)
            return route.fulfill({
              status: 409,
              json: {
                error: {
                  code: "legacy_confirmation_unknown",
                  message:
                    "This older proposal cannot be matched to your check history.",
                },
              },
            });
          const { confirmationId, expectedActorId, ...proposal } =
            browserCheckConfirmationSchema.parse(
              route.request().postDataJSON(),
            );
          const existing = confirmations.get(confirmationId);
          if (existing && rateLimitReplay) {
            rateLimitReplay = false;
            skipHistoryOnce = true;
            return route.fulfill({
              status: 429,
              json: { error: { message: "Too many requests" } },
            });
          }
          if (existing) return route.fulfill({ status: 201, json: existing });
          attempts.unshift({
            ...proposal,
            id: crypto.randomUUID(),
            confirmedBy: expectedActorId,
            confirmedAt: new Date().toISOString(),
            outcome: reordered ? "Pending" : "Blocked",
            observation: reordered
              ? "The confirmed check is waiting for its runner result."
              : "This application revision has no indexed werkli-draft-preview.json.",
            hasScreenshot: false,
          });
          confirmations.set(confirmationId, attempts[0]!);
          if (loseResponse) {
            loseResponse = false;
            skipHistoryOnce = true;
            return route.abort("connectionreset");
          }
          return route.fulfill({ status: 201, json: attempts[0] });
        }
        const history =
          skipHistoryOnce || preUpgradeHistory
            ? []
            : Array.from(confirmations, ([confirmationId, attempt]) => ({
                ...attempt,
                confirmationId,
              })).reverse();
        skipHistoryOnce = false;
        return route.fulfill({
          json: {
            storyRevision,
            storyCurrent: !archived,
            criteria,
            application,
            previewDefaults:
              application.revision === "b".repeat(40)
                ? {
                    action: draftPreviewAction,
                    expected: draftPreviewExpectation,
                  }
                : null,
            attempts: history,
          },
        });
      }
      const artifact = {
        id: "draft",
        path,
        type: "story",
        title: "Submit a draft",
        status: archived ? "archived" : "approved",
        owners: [],
        capabilities: ["product"],
        properties: {},
        links: [],
        relationships: [],
        errors: [],
        authoritative: true,
        markdown: `## Acceptance criteria\n${archived ? "The draft has a title." : criteria.map((item) => item.text).join("\n")}`,
      };
      const responses: Record<string, unknown> = {
        "/api/session": {
          user: {
            id: workspaceId,
            name: "Engineer",
            email: "engineer@example.test",
          },
        },
        "/api/account/theme": { themePreference: "system" },
        "/api/workspaces": [
          {
            id: workspaceId,
            slug: "drafts",
            name: "Drafts",
            roles: [canRun ? "engineer" : "viewer"],
            capabilities: ["core", "product", "delivery"],
            actions: canRun
              ? ["workspace.view", "engineering.use", "delivery.use"]
              : ["workspace.view"],
          },
        ],
        [`${base}/forge-issues`]: {
          issues: hasLink
            ? [
                {
                  repository: "drafts/web",
                  number: 42,
                  url: "https://forge.test/drafts/web/issues/42",
                },
              ]
            : [],
        },
        [`${base}/artifact`]: {
          artifact,
          indexStatus: "current",
          sourceStatus: "current",
          sourceRevision: storyRevision,
          indexedRevision: storyRevision,
          backlinks: [],
          incomingRelationships: [],
          outgoingRelationships: [],
        },
        [`${base}/artifacts`]: {
          indexStatus: "current",
          indexedRevision: storyRevision,
          artifacts: [artifact],
        },
        [`${base}/analysis-sessions`]: { sessions: [] },
        [`${base}/pull-requests`]: { pullRequests: [] },
        [`${base}/drafts`]: { drafts: [] },
      };
      return route.fulfill({ json: responses[url] ?? [] });
    },
  );
  await page.emulateMedia({
    colorScheme: testInfo.project.name === "narrow" ? "dark" : "light",
  });
  const linkedProposal = {
    application,
    storyRevision: revision,
    criterion,
    action: previewScreenshotAction,
    expected: previewScreenshotExpectation,
    width: 412,
    height: 844,
  };
  const legacyLink = testInfo.project.name === "narrow";
  const reviewUrl = `/drafts/artifacts/${path}#${new URLSearchParams({ browserCheck: JSON.stringify(linkedProposal), ...(legacyLink ? {} : { confirmationId: linkedConfirmationId }) })}`;
  await page.clock.install();
  await page.goto(reviewUrl, { waitUntil: "domcontentloaded" });
  const linked = page.getByRole("link", { name: "drafts/web issue #42" });
  await expect(linked).toHaveAttribute(
    "href",
    "https://forge.test/drafts/web/issues/42",
  );
  await expect(linked).toBeVisible();
  hasLink = false;
  await send("workbench.issues_changed");
  await expect(linked).toHaveCount(0);
  hasLink = true;
  await send("open");
  await expect(linked).toBeVisible();
  hasLink = false;
  await page.clock.fastForward(16_000);
  await expect(linked).toHaveCount(0);
  const card = page.getByLabel("Browser checks", { exact: true });
  const select = card.getByLabel("Acceptance criterion");
  await expect(select).toHaveValue(String(criterion.offset));
  await expect(card.getByLabel("Action", { exact: true })).toHaveValue(
    linkedProposal.action,
  );
  await expect(card.getByLabel("Viewport width")).toHaveValue("412");
  await expect(
    card.getByText("This capture does not test the acceptance criterion."),
  ).toBeVisible();
  await expect(
    card.getByText("Application repository: drafts/web", { exact: false }),
  ).toBeVisible();
  expect(attempts).toHaveLength(0);
  await card.screenshot({ path: testInfo.outputPath("linked-proposal.png") });
  await card.getByRole("button", { name: "Cancel" }).click();
  await expect(card.getByText("No confirmed checks yet.")).toBeVisible();
  await expect(page).not.toHaveURL(/#browserCheck=/);
  await select.selectOption(String(criterion.offset));
  await expect(card.getByLabel("Action", { exact: true })).toHaveValue(
    draftPreviewAction,
  );
  await expect(card.getByLabel("Expected outcome")).toHaveValue(
    draftPreviewExpectation,
  );
  await expect(card.getByText(/^This preview can submit/)).toBeVisible();
  await card.getByText("Supported action and outcomes").click();
  await expect(
    card.getByText("The list is empty after reload.", { exact: true }),
  ).toBeVisible();
  await card.getByText("Supported action and outcomes").click();
  await expect(
    card.getByRole("button", { name: "Confirm browser check" }),
  ).toBeEnabled();
  await card.screenshot({
    path: testInfo.outputPath("persistence-proposal.png"),
  });
  await select.selectOption(String(deletion.offset));
  await expect(card.getByLabel("Action", { exact: true })).toHaveValue("");
  await expect(card.getByLabel("Expected outcome")).toHaveValue(
    "Only the owner can delete a draft.",
  );
  await expect(
    card.getByRole("button", { name: "Confirm browser check" }),
  ).toBeDisabled();
  await card.screenshot({ path: testInfo.outputPath("deletion-untested.png") });
  await card.getByRole("button", { name: "Cancel" }).click();
  await expect(select).toHaveValue("");
  expect(attempts).toHaveLength(0);
  application.revision = "f".repeat(40);
  await page.goto(reviewUrl);
  await card.getByRole("button", { name: "Review current revision" }).click();
  await card
    .getByLabel("Expected outcome")
    .fill("My named draft remains in the list.");
  await card.getByLabel("Viewport width").fill("412");
  await card
    .getByLabel("Action", { exact: true })
    .fill("Submit a named draft.\nReload the page.");
  expect(attempts).toHaveLength(0);
  await card.getByRole("button", { name: "Confirm browser check" }).click();
  await expect(card.getByRole("alert")).toBeVisible();
  await expect(select).toBeDisabled();
  await expect(card.getByLabel("Expected outcome")).toBeDisabled();
  if (!legacyLink) expect(confirmations.has(linkedConfirmationId)).toBe(true);
  await card.getByRole("button", { name: "Confirm browser check" }).click();
  await expect(
    card.getByRole("button", { name: "Confirm browser check" }),
  ).toHaveCount(0);
  expect(attempts).toHaveLength(1);
  await expect(
    card.getByRole("heading", {
      name: "Blocked This application revision has no indexed werkli-draft-preview.json.",
    }),
  ).toBeVisible();
  expect(attempts[0]).toMatchObject({
    action: "Submit a named draft.\nReload the page.",
    width: 412,
    expected: "My named draft remains in the list.",
    criterion,
    storyRevision: revision,
    application,
  });
  application.revision = "e".repeat(40);
  await page.goto(reviewUrl);
  await expect(
    card.getByText("You already confirmed this check."),
  ).toBeVisible();
  await card.getByRole("button", { name: "Dismiss proposal" }).click();
  expect(attempts).toHaveLength(1);
  await select.selectOption(String(criterion.offset));
  reordered = true;
  await expect(card.getByRole("button", { name: "Reload story" })).toBeVisible({
    timeout: 20000,
  });
  await expect(
    card.getByRole("button", { name: "Confirm browser check" }),
  ).toBeDisabled();
  await card.screenshot({
    path: testInfo.outputPath("story-revision-changed.png"),
  });
  await expect(card.getByText(/^Action: Submit a named draft/)).toHaveCSS(
    "white-space",
    "pre-wrap",
  );
  await card.getByRole("button", { name: "Reload story" }).click();
  await card.getByRole("button", { name: "Retry check" }).click();
  await expect(select).toHaveValue("51");
  await expect(card.getByLabel("Expected outcome")).toHaveValue(
    attempts[0]!.expected,
  );
  expect(attempts).toHaveLength(1);
  await select.selectOption("25");
  await expect(card.getByLabel("Expected outcome")).toHaveValue(
    "Give the draft a title.",
  );
  await card.getByRole("button", { name: "Retry check" }).click();
  loseResponse = true;
  await card.getByRole("button", { name: "Confirm browser check" }).click();
  await expect(card.getByRole("alert")).toBeVisible();
  rateLimitReplay = true;
  await card.getByRole("button", { name: "Confirm browser check" }).click();
  await expect(card.getByText("Too many requests")).toBeVisible();
  await expect(select).toBeDisabled();
  if (legacyLink) attempts[0]!.expected = "The list is empty after reload.";
  const legacyKey = await page.evaluate(() => {
    const key = Object.keys(sessionStorage).find((key) =>
      key.startsWith('["werkli.browser-check",'),
    )!;
    const legacy = key.replace("werkli", "concord");
    sessionStorage.setItem(legacy, sessionStorage.getItem(key)!);
    sessionStorage.removeItem(key);
    return legacy;
  });
  await page.addInitScript((legacy) => {
    if (!sessionStorage.getItem(legacy)) return;
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (
        sessionStorage.getItem(legacy) &&
        key === legacy.replace("concord", "werkli")
      )
        throw new DOMException("Storage full", "QuotaExceededError");
      write.call(this, key, value);
    };
  }, legacyKey);
  await page.reload();
  await expect(
    card.getByText(
      legacyLink
        ? "This check was already confirmed with different details. Use Retry check to run another attempt."
        : "You already confirmed this check.",
    ),
  ).toBeVisible();
  expect(attempts).toHaveLength(2);
  await card.screenshot({
    path: testInfo.outputPath("recovered-confirmation.png"),
  });
  await card.getByRole("button", { name: "Dismiss proposal" }).click();
  expect(
    await page.evaluate((key) => sessionStorage.getItem(key), legacyKey),
  ).toBeNull();
  const pending = card.getByRole("article").filter({
    hasText: "The confirmed check is waiting for its runner result.",
  });
  await expect(pending).toBeVisible();
  await expect(pending.getByText("Screenshot unavailable")).toHaveCount(0);
  await pending.screenshot({ path: testInfo.outputPath("pending-check.png") });
  Object.assign(attempts[0]!, {
    outcome: "Blocked",
    observation: "The contributor fixture is missing.",
  });
  await expect(card.getByText("Screenshot unavailable")).toHaveCount(2, {
    timeout: 20000,
  });
  expect(attempts[0]).toMatchObject({
    storyRevision: "d".repeat(40),
    criterion: { ...criterion, offset: 51 },
  });
  expect(attempts[1]).toMatchObject({ storyRevision: revision, criterion });
  for (const outcome of ["Failed", "Passed"] as const) {
    await card.getByRole("button", { name: "Retry check" }).first().click();
    await card.getByRole("button", { name: "Confirm browser check" }).click();
    await expect(pending).toBeVisible();
    Object.assign(attempts[0]!, {
      outcome,
      observation:
        outcome === "Passed"
          ? "The submitted draft is listed after reload."
          : "The list is empty after reload.",
      hasScreenshot: outcome === "Passed",
    });
    await page.reload();
    await expect(
      card.getByRole("heading", {
        name: `${outcome} ${attempts[0]!.observation}`,
      }),
    ).toBeVisible();
    if (outcome === "Failed") {
      await card
        .getByRole("button", { name: "Investigate in Workbench" })
        .click();
      if (legacyLink) await expect(page).toHaveURL(/\/drafts\/workbench\/7$/);
      const prompt = legacyLink
        ? page.getByRole("textbox").last()
        : page.getByRole("dialog").locator("textarea");
      await expect(prompt).toHaveValue(/The list is empty after reload/);
      await expect(prompt).toHaveValue(new RegExp(application.revision));
      if (legacyLink) await page.goBack();
      else await page.keyboard.press("Escape");
    }
  }
  if (legacyLink) {
    preUpgradeHistory = true;
    reordered = false;
    application.revision = "b".repeat(40);
    await page.goto(reviewUrl);
    await page.reload();
    await card.getByRole("button", { name: "Confirm browser check" }).click();
    await expect(
      card.getByText(/^This older proposal cannot be matched/),
    ).toBeVisible();
    await page.reload();
    await expect(
      card.getByText(/^This older proposal cannot be matched/),
    ).toBeVisible();
    await expect(
      card.getByRole("button", { name: "Confirm browser check" }),
    ).toBeDisabled();
    await card.getByRole("button", { name: "Cancel", exact: true }).click();
    preUpgradeHistory = false;
    reordered = true;
  }
  canRun = false;
  const original = attempts[1]!.application;
  attempts[0]!.application = {
    ...original,
    fullName: "drafts/replacement",
    generation: original.generation + 1,
  };
  delete attempts[2]!.application.fullName;
  await page.reload();
  const recorded = card.getByRole("article");
  await expect(recorded.nth(0)).toContainText(
    "Application repository: drafts/replacement",
  );
  await expect(recorded.nth(0)).toContainText(
    `Connection: ${original.connectionId} (generation 2)`,
  );
  await expect(recorded.nth(1)).toContainText(
    "Application repository: drafts/web",
  );
  await expect(recorded.nth(1)).toContainText(
    `Connection: ${original.connectionId} (generation 1)`,
  );
  await expect(recorded.nth(0)).toContainText(original.revision);
  await expect(recorded.nth(1)).toContainText(original.revision);
  await expect(recorded.nth(2)).toContainText(
    "Application repository: Name not recorded",
  );
  await expect(
    card.getByRole("link", { name: "Open screenshot" }),
  ).toBeVisible();
  await expect(card.getByRole("button")).toHaveCount(0);
  await expect(card.getByLabel("Acceptance criterion")).toHaveCount(0);
  await card.getByRole("link", { name: "Open screenshot" }).click();
  await expect(page.locator("img")).toHaveJSProperty("naturalWidth", 412);
  archived = true;
  await page.goBack();
  await page.reload();
  await expect(
    card.getByRole("heading", {
      name: "Passed The submitted draft is listed after reload.",
    }),
  ).toBeVisible();
  await expect(
    card.getByRole("heading", {
      name: "Failed The list is empty after reload.",
    }),
  ).toBeVisible();
  await expect(
    card.getByRole("link", { name: "Open screenshot" }),
  ).toHaveAttribute(
    "href",
    `${base}/stories/draft/browser-checks/${attempts[0]!.id}/screenshot`,
  );
  await expect(card.getByText("Tested an earlier story revision")).toHaveCount(
    2,
  );
  await expect(
    card.getByText("Confirmed against an earlier story revision"),
  ).toHaveCount(2);
  await expect(
    card
      .getByRole("listitem")
      .filter({ hasText: "The submitted draft persists after reload." }),
  ).toHaveCount(4);
  await expect(card.getByRole("button")).toHaveCount(0);
  const screenshot = testInfo.outputPath("archived-checks.png");
  await card.locator("article").first().screenshot({ path: screenshot });
  await testInfo.attach("Archived story check history", {
    path: screenshot,
    contentType: "image/png",
  });
  await card.getByRole("link", { name: "Open screenshot" }).click();
  await expect(page.locator("img")).toHaveJSProperty("naturalWidth", 412);
});
