import { expect, test } from "@playwright/test";

test("an admin previews, publishes and withdraws a Story", async ({
  page,
}, info) => {
  const id = "10000000-0000-4000-8000-000000000042";
  const base = `/api/workspaces/${id}`;
  const publication = {
    id: "checkout",
    revision: "one",
    title: "Checkout",
    url: "/api/public/stories/checkout",
  };
  let published = false;
  let mode = "disabled";
  let decision = "submitted";
  let version = 1;
  let publishing = false;
  let projectPublished = false;
  const projectLink = { revision: "two", url: "/api/public/projects/billing" };
  const responses: Record<string, unknown> = {
    "/api/session": {
      user: {
        name: "Ada",
        email: "ada@example.test",
        themePreference: "system",
      },
    },
    "/api/account/theme": { themePreference: "system" },
    "/api/workspaces": [
      {
        id,
        name: "Billing",
        slug: "billing",
        capabilities: ["core", "product"],
        roles: ["admin"],
        actions: ["workspace.view", "workspace.setup", "product.use"],
        contextPublicationMode: "direct",
        workbenchPermissionMode: "supervised",
        archivedAt: null,
      },
    ],
    [`${base}/repositories`]: [],
    [`${base}/workbench/threads`]: [],
    [`${base}/git-forge`]: null,
  };
  await page.route("**/api/**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (!path.startsWith("/api/")) return route.continue();
    if (path === `${base}/events`)
      return route.fulfill({ contentType: "text/event-stream", body: "" });
    if (path === `${base}/suggestion-policy`) {
      if (request.method() === "PUT") {
        expect(request.postDataJSON().previous).toBe(mode);
        mode = request.postDataJSON().mode;
      }
      return route.fulfill({ json: { mode } });
    }
    if (path === `${base}/suggestions`) {
      if (request.method() === "POST") {
        const input = request.postDataJSON();
        decision = input.decision;
        if (decision === "changes_requested")
          expect(input.feedback).toBe("Which address?");
        if (decision === "accepted")
          expect(input.markdown).toBe("Send a receipt.");
        return route.fulfill({ status: 204 });
      }
      return route.fulfill({
        json: [
          {
            title: "Checkout",
            contributor: "Sam",
            version,
            original: "Pay now.",
            latest: "Pay by card.",
            current: "Pay by card.",
            text: version === 1 ? "Email a receipt." : "Send a receipt.",
            pin: {
              id: `proposal-${version}`,
              baseRevision: "source",
              latest: "new",
            },
            status: decision,
            reviewer: decision === "submitted" ? null : "Ada",
            feedback:
              decision === "changes_requested" ? "Which address?" : null,
            change: decision === "accepted" ? { requestId: "operation" } : null,
            publicationMode: "direct",
            publication: publishing ? "publishing" : null,
          },
        ],
      });
    }
    if (path === `${base}/changes/preview`)
      return route.fulfill({
        json: { diff: "+Send a receipt.", errors: [], contentHash: "checked" },
      });
    if (path === `${base}/changes/submit`) {
      expect(request.postDataJSON()).toEqual({
        requestId: "operation",
        suggestionId: "proposal-2",
        publicationMode: "direct",
        contentHash: "checked",
      });
      publishing = true;
      return route.abort();
    }
    if (path === `${base}/public-project`) {
      if (request.method() === "POST") {
        expect(request.postDataJSON()).toEqual({
          project: { delivery: "In progress" },
          selection: ["feature"],
          approval: "progress",
          confirm: true,
        });
        projectPublished = true;
      }
      return route.fulfill({ json: projectPublished ? projectLink : null });
    }
    if (
      path === `${base}/public-project/two` &&
      request.method() === "DELETE"
    ) {
      projectPublished = false;
      return route.fulfill({ status: 204 });
    }
    if (path === `${base}/public-stories`) {
      if (request.method() === "POST") {
        expect(request.postDataJSON()).toEqual({
          selection: ["story"],
          approval: "review",
          confirm: true,
        });
        published = true;
        return route.fulfill({ json: publication });
      }
      return route.fulfill({ json: published ? [publication] : [] });
    }
    if (
      path === `${base}/public-stories/checkout/one` &&
      request.method() === "DELETE"
    ) {
      published = false;
      return route.fulfill({ status: 204 });
    }
    if (path === `${base}/publication-preview`) {
      const { selection, approval, project } = request.postDataJSON();
      if (project) {
        const selected = selection?.includes("feature") ?? false;
        return route.fulfill({
          json: {
            visibility: "private",
            publicContext: false,
            choices: [{ id: "feature", title: "Invoices", selected }],
            warnings: [],
            documents: selected
              ? [
                  {
                    title: "Invoices",
                    type: "feature",
                    status: "active",
                    text: "Download a receipt.",
                    contributors: [],
                    attachments: [],
                    relationships: [],
                  },
                ]
              : [],
            fingerprint: selected ? "progress" : null,
          },
        });
      }
      const selected = selection?.includes("story") ?? false;
      const blocked = selection?.includes("secret") ?? false;
      const missing = selection?.includes("unsupported") ?? false;
      if (approval) expect(approval).toBe("review");
      return route.fulfill({
        json: {
          visibility: "private",
          publicContext: false,
          choices: [
            { id: "story", title: "Checkout", selected },
            { id: "secret", title: "Setup", selected: blocked },
            { id: "unsupported", title: "Manual", selected: missing },
          ],
          warnings: missing
            ? ["attachment"]
            : blocked
              ? ["secret"]
              : selected
                ? ["personal", "references"]
                : [],
          documents:
            selected && !blocked && !missing
              ? [
                  {
                    title: "Checkout",
                    type: "story",
                    status: "approved",
                    text: "Pay now.",
                    attachments: [
                      { label: "Receipt", text: "Paid" },
                      {
                        label: "Payment totals",
                        text: "",
                        png: "iVBORw0KGgoAAAANSUhEUgAAAPAAAABECAMAAACI0EjDAAAABlBMVEXt8/Yjd2pUNk2rAAAACXBIWXMAAAsTAAALEwEAmpwYAAAAd0lEQVR4nO3PsQ3DQAwEwdv+m3bORMCDMsjXTgeTSJIkSWrBZWK44DJ5wmViuOAyecJlYrjgMpEkSRqDNQyfYY3DYMUa6cEahs+wxmGwYo304GthSZKkv2EYw90Ypj1YMUzexjCGuzFMe7BimLyNr4UlSZKkHPkBWZ8SW5rRywIAAAAASUVORK5CYII=",
                      },
                    ],
                    contributors: [{ name: "Ada", avatarUrl: null }],
                    relationships: [],
                  },
                ]
              : [],
          fingerprint: selected && !blocked && !missing ? "review" : null,
        },
      });
    }
    return path in responses
      ? route.fulfill({ json: responses[path] })
      : route.fulfill({
          status: 404,
          json: { error: { message: "Unavailable" } },
        });
  });
  await page.emulateMedia({
    reducedMotion: "reduce",
    colorScheme: info.project.name === "narrow" ? "dark" : "light",
  });
  await page.goto("/billing/settings");
  const suggestions = page.getByLabel("Suggested edits");
  await expect(suggestions).toHaveValue("disabled");
  await suggestions.selectOption("review-all");
  await expect(suggestions).toHaveValue("review-all");
  await page.getByRole("button", { name: "Review suggestions" }).click();
  await expect(page.getByText("Pay now.", { exact: true })).toBeVisible();
  await expect(
    page.getByText("Pay by card.", { exact: true }).first(),
  ).toBeVisible();
  await page.getByLabel("Feedback for the contributor").fill("Which address?");
  await page.getByRole("button", { name: "Request changes" }).click();
  await expect(page.getByText(/Changes requested by/)).toBeVisible();
  await page.getByRole("button", { name: "Hide suggestions" }).click();
  decision = "submitted";
  version = 2;
  await page.getByRole("button", { name: "Review suggestions" }).click();
  await page.getByLabel("Reviewed Markdown").fill("Send a receipt.");
  await page.getByRole("button", { name: "Accept suggestion" }).click();
  await expect(page.getByText("Accepted by Ada")).toBeVisible();
  expect(publishing).toBe(false);
  await page.getByRole("button", { name: "Check publication" }).click();
  await page
    .getByRole("button", { name: "Publish story", exact: true })
    .click();
  await expect(page.getByText("Publication in progress")).toBeVisible();
  await suggestions.selectOption("disabled");
  await expect(suggestions).toHaveValue("disabled");
  await expect(
    page.getByRole("button", { name: "Preview as a visitor" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Preview as a visitor" }).click();
  const story = page.getByRole("checkbox", { name: "Checkout" });
  await expect(story).not.toBeChecked();
  await story.press("Space");
  const result = page.getByRole("region", { name: "Visitor view" });
  await expect(result).toHaveText(/Pay now\./);
  await expect(result).toContainText("Paid");
  await expect(result).toContainText("Ada");
  await expect(page.getByText(/Review personal information/)).toBeVisible();
  await expect(page.getByText(/omitted private references/)).toBeVisible();
  const image = result.getByRole("img", { name: "Payment totals" });
  await expect(image).toHaveJSProperty("naturalWidth", 240);
  await page.getByRole("button", { name: "Confirm review" }).click();
  await expect(
    page.getByText("Review confirmed. This workspace is still private."),
  ).toBeVisible();
  const setup = page.getByRole("checkbox", { name: "Setup" });
  await setup.click();
  await expect(page.getByText(/secret detected/i)).toBeVisible();
  await expect(result).not.toBeVisible();
  await setup.click();
  await expect(result).toContainText("Paid");
  const manual = page.getByRole("checkbox", { name: "Manual" });
  await manual.click();
  await expect(page.getByText("Attachment unavailable")).toBeVisible();
  await expect(image).not.toBeVisible();
  await expect(
    page.getByRole("button", { name: "Confirm review" }),
  ).not.toBeVisible();
  await manual.click();
  await expect(image).toBeVisible();
  await story.click();
  await expect(result).not.toBeVisible();
  await expect(story).not.toBeChecked();
  await page.getByRole("button", { name: "Close preview" }).click();
  expect(published).toBe(false);
  await page.getByRole("button", { name: "Preview as a visitor" }).click();
  await story.click();
  await page.getByRole("button", { name: "Confirm review" }).click();
  const publish = page.getByRole("button", { name: "Make story public" });
  await expect(publish).toBeVisible();
  await publish.click();
  const link = page.getByRole("link", { name: "Checkout" });
  await expect(link).toHaveAttribute("href", publication.url);
  await page.reload();
  await expect(link).toBeVisible();
  await page.getByRole("button", { name: "Withdraw story" }).click();
  await expect(link).not.toBeVisible();
  await expect(page.getByText("Private", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Preview project progress" }).click();
  await page.getByRole("checkbox", { name: "Invoices" }).click();
  await expect(result).toContainText("Download a receipt.");
  await page.getByLabel("Delivery status").selectOption("In progress");
  await expect(result).toContainText("In progress");
  await page.getByRole("button", { name: "Confirm review" }).click();
  await page.getByRole("button", { name: "Publish project progress" }).click();
  const progress = page.getByRole("link", { name: "Project progress" });
  await expect(progress).toHaveAttribute("href", projectLink.url);
  await page.reload();
  await expect(progress).toBeVisible();
  await page.getByRole("button", { name: "Withdraw project progress" }).click();
  await expect(progress).not.toBeVisible();
  await expect(page.getByText("Private", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Preview as a visitor" }),
  ).toBeVisible();
});

test("a nonmember previews, revises and withdraws a suggestion", async ({
  page,
}, info) => {
  const revision = "10000000-0000-4000-8000-000000000042";
  const original = "Send a receipt after payment.";
  let requested = false;
  let proposal: {
    version: number;
    status: string;
    text: string;
    posted: boolean;
  } | null = null;
  await page.emulateMedia({
    colorScheme: info.project.name === "narrow" ? "dark" : "light",
  });
  await page.route("**/api/**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (!path.startsWith("/api/")) return route.continue();
    if (path === "/api/session")
      return route.fulfill({
        json: { user: { id: "sam", name: "Sam", themePreference: "system" } },
      });
    if (path === `/api/account/suggestions/${revision}`) {
      if (request.method() === "POST") {
        const { action, text, version, mode } = request.postDataJSON();
        expect(version).toBe(proposal?.version ?? 0);
        if (action === "submit") expect(mode).toBe("review-all");
        proposal = {
          version: version + 1,
          status:
            action === "save"
              ? "draft"
              : action === "submit"
                ? "submitted"
                : "withdrawn",
          text: text ?? proposal?.text,
          posted: false,
        };
      }
      return route.fulfill({
        json: {
          revision,
          title: "Checkout",
          url: "/api/public/stories/checkout",
          mode: "review-all",
          original,
          proposal: requested
            ? {
                ...proposal,
                status: "changes_requested",
                feedback: "Include a printable option.",
              }
            : proposal,
          lastSubmission: null,
        },
      });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto(`/suggest/${revision}`);
  const text = page.getByLabel("Proposed text");
  const button = (name: string) => page.getByRole("button", { name });
  await expect(text).toHaveValue(original);
  await text.fill("Email a receipt.");
  await button("Save draft").click();
  await expect(page.getByText("Draft by Sam")).toBeVisible();
  await page.reload();
  await expect(text).toHaveValue("Email a receipt.");
  await button("Preview changes").click();
  await expect(page.getByText(original)).toBeVisible();
  await expect(page.getByText("Email a receipt.")).toBeVisible();
  await button("Back to editing").click();
  await button("Preview changes").click();
  await button("Submit proposal").click();
  await expect(page.getByText("Submitted by Sam")).toBeVisible();
  requested = true;
  await page.reload();
  await expect(page.getByText("Include a printable option.")).toBeVisible();
  requested = false;
  await button("Revise").click();
  await text.fill("Offer a printable receipt.");
  await button("Preview changes").click();
  await button("Submit proposal").click();
  await expect(page.getByText("Offer a printable receipt.")).toBeVisible();
  await button("Withdraw proposal").click();
  await expect(page.getByText("Withdrawn by Sam")).toBeVisible();
});
