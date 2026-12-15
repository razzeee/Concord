import { workspaceUrl } from "./workspace-url";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { selectComboboxOption } from "./combobox";

// Live, additive acceptance. Never provision, reset, or clean up the target workspace.
// Explicitly opt in and supply an existing direct-publication Product workspace.
test.use({ trace: "off", video: "off" }); // Login credentials must not enter traces.
test.describe("retained Product story authoring", () => {
  test.skip(
    process.env.PO_STORY_TEST !== "1",
    "Set PO_STORY_TEST=1 for live retained acceptance",
  );
  test.describe.configure({ retries: 0 });

  test("create linked and unlinked stories, reload, publish, find, and revise", async ({
    page,
    browser,
  }, testInfo) => {
    test.setTimeout(180_000);
    const required = (name: string) => {
      const value = process.env[name];
      if (!value) throw new Error(`Live story acceptance requires ${name}`);
      return value;
    };
    const baseURL = required("PLAYWRIGHT_BASE_URL");
    const workspace = required("PO_STORY_WORKSPACE_ID");
    const email = required("PO_STORY_EMAIL");
    const password = required("PO_STORY_PASSWORD");
    const deniedEmail = required("PO_STORY_DENIED_EMAIL");
    const deniedPassword = required("PO_STORY_DENIED_PASSWORD");
    const feature = required("PO_STORY_FEATURE_ID");
    const gitDir = required("PO_STORY_GIT_DIR");
    const root = `/api/workspaces/${workspace}`;
    const run = `${testInfo.project.name}-${randomUUID()}`;
    const evidence: object[] = [];
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    async function login(target: Page, user: string, secret: string) {
      await target.goto(new URL("/login", baseURL).href);
      await target.getByLabel("Email").fill(user);
      await target.getByLabel("Password").fill(secret);
      await target
        .getByRole("button", { name: "Sign in", exact: true })
        .click();
      await expect(
        target.getByRole("button", { name: "Account menu" }),
      ).toBeVisible();
    }
    await login(page, email, password);
    const product = `${await workspaceUrl(page, workspace)}/product`;
    const json = async (url: string) => {
      const response = await page.request.get(url);
      expect(response.ok(), `GET ${url}: ${response.status()}`).toBe(true);
      return response.json();
    };
    const workspaces = await json("/api/workspaces");
    expect(
      workspaces.find((item: { id: string }) => item.id === workspace),
    ).toMatchObject({ contextPublicationMode: "direct" });
    const noOverflow = async () =>
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <=
            document.documentElement.clientWidth,
        ),
      ).toBe(true);
    async function saveReload() {
      const saved = page.waitForResponse(
        (response) =>
          (response.request().method() === "PATCH" &&
            response.url().includes(`${root}/drafts/`)) ||
          (response.request().method() === "POST" &&
            response.url().endsWith(`${root}/drafts`)),
      );
      await page
        .getByRole("button", { name: "Save draft", exact: true })
        .click();
      expect((await saved).ok()).toBe(true);
      await expect(page).toHaveURL(/\/drafts\/\d+$/);
      await page.reload();
      await expect(page.getByLabel("Title", { exact: true })).toBeVisible();
    }
    async function preview() {
      const result = page.waitForResponse(
        (response) =>
          response.url().endsWith("/preview") &&
          response.request().method() === "POST",
      );
      await page
        .getByRole("button", { name: "Publish story", exact: true })
        .click();
      const response = await result;
      expect(response.ok()).toBe(true);
      return response.json();
    }
    async function publish(expectedMarkdown: string, existingPath?: string) {
      const draftURL = page.url();
      const id = new URL(draftURL).pathname.split("/").at(-1)!;
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "Publish story", exact: true })
        .click();
      const confirmed = existingPath
        ? page.getByRole("button", { name: "Edit story", exact: true })
        : page.getByText("Changes published", { exact: true });
      await expect(
        confirmed.or(
          page.getByRole("button", {
            name: "Update draft to latest version",
            exact: true,
          }),
        ),
      ).toBeVisible({ timeout: 45_000 });
      // A real source synchronization may fence publication while the user is editing.
      // Follow the offered human flow once, and require identical proposed Git bytes.
      if (
        await page
          .getByRole("button", {
            name: "Update draft to latest version",
            exact: true,
          })
          .isVisible()
      ) {
        const stale = await json(`${root}/drafts/${id}`);
        await page
          .getByRole("button", {
            name: "Update draft to latest version",
            exact: true,
          })
          .click();
        const rebased = await preview();
        expect(rebased.errors).toEqual([]);
        expect(rebased.markdown).toBe(expectedMarkdown);
        evidence.push({
          recoveredStaleDraft: id,
          baseRevision: stale.baseRevision,
          conflictRevision: stale.conflictRevision,
        });
        await page
          .getByRole("button", { name: "Publish story", exact: true })
          .click();
      }
      await expect(confirmed).toBeVisible({ timeout: 45_000 });
      if (existingPath) {
        expect(new URL(page.url()).pathname).toContain(
          `/artifacts/${existingPath}`,
        );
        await page.goto(draftURL);
      }
      await page.reload();
      await expect(
        page.getByText("Changes published", { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("link", { name: "View published story", exact: true }),
      ).toBeVisible();
      const draft = await json(`${root}/drafts/${id}`);
      expect(draft.status).toBe("published");
      expect(draft.publishedRevision).toMatch(/^[a-f0-9]{40}$/);
      expect(draft.publishedMarkdown).toBe(expectedMarkdown);
      const args = [
        "--git-dir",
        gitDir,
        "show",
        `${draft.publishedRevision}:${draft.path}`,
      ];
      const bytes = process.env.PO_STORY_GIT_CONTAINER
        ? execFileSync("docker", [
            "exec",
            process.env.PO_STORY_GIT_CONTAINER,
            "git",
            ...args,
          ])
        : execFileSync("git", args);
      expect(bytes.equals(Buffer.from(expectedMarkdown, "utf8"))).toBe(true);
      await expect
        .poll(
          async () =>
            (await json(`${root}/artifacts?type=story`)).indexedRevision,
          { timeout: 30_000 },
        )
        .toBe(draft.publishedRevision);
      evidence.push({
        url: draftURL,
        draftId: id,
        artifactId: draft.artifact.id,
        path: draft.path,
        revision: draft.publishedRevision,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      });
      return draft;
    }
    try {
      for (const linked of [false, true]) {
        const title = `PO acceptance ${run} ${linked ? "linked" : "unlinked"}`;
        const description =
          "As a shopper I can reopen my receipt after checkout.";
        const criteria =
          "- Receipt survives reload.\n- Receipt identifies the order.";
        const preamble = "Human editorial preamble.\n\n";
        const notes =
          "## Notes\n\nKeep [receipt details][receipt] and this human note.\n\n[receipt]: https://example.com/receipt\n";
        await page.goto(await workspaceUrl(page, workspace!));
        await page
          .getByRole("link", { name: "Write a story", exact: true })
          .click();
        const create = page.getByRole("button", {
          name: "New story",
          exact: true,
        });
        await create.focus();
        await page.keyboard.press("Enter");
        await expect(page.getByLabel("Title", { exact: true })).toBeVisible();
        await saveReload();
        const draftURL = page.url();
        const id = new URL(draftURL).pathname.split("/").at(-1)!;
        const initial = await json(`${root}/drafts/${id}`);
        expect(initial.artifact.id).toMatch(/^story-[a-f0-9-]{36}$/);
        expect(initial.path).toBe(
          `context/product/stories/${initial.artifact.id}.md`,
        );
        const invalid = await preview();
        expect(invalid.errors.length).toBeGreaterThan(0);
        const confirmation = page.getByRole("dialog", {
          name: "Check changes",
        });
        await expect(confirmation).toContainText(invalid.errors[0].message);
        await expect(
          confirmation.getByRole("button", {
            name: "Publish story",
            exact: true,
          }),
        ).toBeDisabled();
        await confirmation
          .getByRole("button", { name: "Continue editing" })
          .click();
        await page.getByLabel("Title", { exact: true }).focus();
        await page.keyboard.type(title);
        await page.keyboard.press("Tab");
        await expect(
          page.getByLabel("Description", { exact: true }),
        ).toBeFocused();
        await page.getByLabel("Description", { exact: true }).fill(description);
        await page
          .getByLabel("Acceptance criteria", { exact: true })
          .fill(criteria);
        await page.getByLabel("Owner", { exact: true }).fill(email);
        await page
          .getByLabel("Artifact status", { exact: true })
          .selectOption("active");
        await expect(page.getByLabel("Feature, optional")).toBeEnabled();
        await selectComboboxOption(page.getByLabel("Feature, optional"), {
          value: linked ? feature : "",
        });
        await page.getByRole("button", { name: "Edit full Markdown" }).click();
        await page
          .getByLabel("Markdown body")
          .fill(
            `${preamble}## Description\n\n${description}\n\n## Acceptance criteria\n\n${criteria}\n\n${notes}`,
          );
        await page
          .getByRole("button", { name: "Return to story fields" })
          .click();
        await noOverflow();
        await saveReload();
        for (const [label, value] of [
          ["Title", title],
          ["Description", description],
          ["Acceptance criteria", criteria],
          ["Owner", email],
          ["Artifact status", "active"],
        ]) {
          await expect(page.getByLabel(label!, { exact: true })).toHaveValue(
            value!,
          );
        }
        await expect(
          page.getByLabel("Feature, optional", { exact: true }),
        ).toHaveAttribute("data-value", linked ? feature : "");
        await page
          .getByRole("link", { name: "All stories", exact: true })
          .click();
        const savedSection = page.locator("#drafts");
        await savedSection
          .getByRole("link", { name: title, exact: true })
          .click();
        const oldPreview = await preview();
        expect(oldPreview.errors).toEqual([]);
        await confirmation
          .getByRole("button", { name: "Continue editing" })
          .click();
        await page
          .getByLabel("Title", { exact: true })
          .fill(`${title} revised title`);
        const revisedPreview = await preview();
        expect(revisedPreview.contentHash).not.toBe(oldPreview.contentHash);
        await expect(confirmation).toContainText(`${title} revised title`);
        await confirmation
          .getByRole("button", { name: "Continue editing" })
          .click();
        await page.getByLabel("Title", { exact: true }).fill(title);
        await saveReload();
        const valid = await preview();
        expect(valid.errors).toEqual([]);
        expect(valid.markdown).toBe(oldPreview.markdown);
        await page.screenshot({
          path: testInfo.outputPath(
            `${linked ? "linked" : "unlinked"}-preview.png`,
          ),
          fullPage: true,
        });
        const published = await publish(valid.markdown);
        expect(published.artifact.id).toBe(initial.artifact.id);
        expect(published.artifact.relationships).toEqual(
          linked ? [{ type: "part-of", target: feature }] : [],
        );
        await noOverflow();
        await page.goto(product);
        await page.getByLabel("Search stories").fill(title);
        await page.getByLabel("Owner filter").fill(email);
        await page.getByLabel("Artifact status filter").selectOption("active");
        await page
          .getByLabel("Feature filter")
          .selectOption(linked ? feature : "@unlinked");
        await page.getByRole("button", { name: "Apply filters" }).click();
        await expect(page).toHaveURL(/q=/);
        await page.reload();
        await expect(page.getByLabel("Search stories")).toHaveValue(title);
        await expect(page.getByLabel("Owner filter")).toHaveValue(email);
        await expect(page.getByLabel("Artifact status filter")).toHaveValue(
          "active",
        );
        await expect(page.getByLabel("Feature filter")).toHaveValue(
          linked ? feature : "@unlinked",
        );
        const indexed = page.locator("#published-stories");
        const canonical = indexed.getByRole("link", {
          name: title,
          exact: true,
        });
        await expect(canonical).toHaveAttribute(
          "href",
          new RegExp(published.publishedRevision),
        );
        await canonical.click();
        await page
          .getByRole("button", { name: "Edit story", exact: true })
          .click();
        const revisedDescription = `${description} The order date is visible.`;
        await page
          .getByLabel("Description", { exact: true })
          .fill(revisedDescription);
        await saveReload();
        await expect(
          page.getByLabel("Description", { exact: true }),
        ).toHaveValue(revisedDescription);
        const revised = await preview();
        expect(revised.errors).toEqual([]);
        expect(revised.markdown).toContain(preamble);
        expect(revised.markdown).toContain(notes);
        expect(revised.markdown).toContain(criteria);
        const receipt = await publish(revised.markdown, initial.path);
        expect(receipt.artifact.id).toBe(initial.artifact.id);
        expect(receipt.path).toBe(initial.path);
        expect(receipt.publishedRevision).not.toBe(published.publishedRevision);
        await page.screenshot({
          path: testInfo.outputPath(
            `${linked ? "linked" : "unlinked"}-receipt.png`,
          ),
          fullPage: true,
        });
      }
      // Retain a saved, incomplete story that a product owner can resume.
      await page.goto(product);
      await page
        .getByRole("button", { name: "New story", exact: true })
        .click();
      const resumeTitle = `Resume PO acceptance ${run}`;
      await page.getByLabel("Title", { exact: true }).fill(resumeTitle);
      await page
        .getByLabel("Description", { exact: true })
        .fill("Continue defining acceptance criteria here.");
      await saveReload();
      const retainedURL = page.url();
      evidence.push({ savedDraftURL: retainedURL, title: resumeTitle });
      // Abort only this owned draft's preview to exercise a real visible transport error.
      const previewURL = `**${root}/changes/preview`;
      await page.route(previewURL, (route) => route.abort("failed"));
      await page
        .getByRole("button", { name: "Publish story", exact: true })
        .click();
      await expect(
        page.getByRole("alert").filter({ hasText: /fetch|network/i }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Publish story", exact: true }),
      ).toBeDisabled();
      await page.getByRole("button", { name: "Continue editing" }).click();
      await expect(page.getByLabel("Title", { exact: true })).toHaveValue(
        resumeTitle,
      );
      await page.unroute(previewURL);
      expect((await preview()).errors.length).toBeGreaterThan(0);
      await page.screenshot({
        path: testInfo.outputPath("retained-incomplete.png"),
        fullPage: true,
      });
      await noOverflow();
      const deniedContext = await browser.newContext({ baseURL });
      try {
        const denied = await deniedContext.newPage();
        await login(denied, deniedEmail, deniedPassword);
        await denied.goto(retainedURL);
        await expect(
          denied.getByText("Draft access unavailable", { exact: true }),
        ).toBeVisible();
        await expect(denied.getByLabel("Title", { exact: true })).toHaveCount(
          0,
        );
        const response = await denied.request.get(
          `${root}/drafts/${new URL(retainedURL).pathname.split("/").at(-1)}`,
        );
        expect(response.status()).toBe(403);
        await denied.screenshot({
          path: testInfo.outputPath("permission-denied.png"),
          fullPage: true,
        });
      } finally {
        await deniedContext.close();
      }
      expect(errors).toEqual([]);
    } finally {
      await testInfo.attach("retained-records", {
        body: JSON.stringify(
          {
            timestamp: new Date().toISOString(),
            baseURL,
            workspace,
            run,
            evidence,
          },
          null,
          2,
        ),
        contentType: "application/json",
      });
      console.log(JSON.stringify({ workspace, run, evidence }));
    }
  });
});
