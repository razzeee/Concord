import { expect, test } from "@playwright/test";

test("an admin previews, publishes and withdraws a Story", async ({
  page,
  browser,
}, info) => {
  test.setTimeout(60000);
  const id = "10000000-0000-4000-8000-000000000042";
  const base = `/api/workspaces/${id}`;
  const source = { connectionId: id, generation: 1 };
  const publication = {
    id: "checkout",
    revision: "one",
    title: "Checkout",
    url: "/api/public/stories/checkout",
  };
  let published = false;
  const permalink = `https://social.example.test${publication.url}?revision=one`;
  const loadPost = Promise.withResolvers<void>();
  const sendPost = Promise.withResolvers<void>();
  let stalePost = true;
  const replacement = {
    title: "Installments",
    summary: "Pay later.",
    permalink: `https://social.example.test${publication.url}?revision=two`,
  };
  const sendUpdate = Promise.withResolvers<void>();
  let updateAvailable = false;
  let updated = false;
  let delivery: {
    pending: number;
    retrying: number;
    sent: number;
    cancelled: number;
  } | null = null;
  let blocked = false;
  let paused = false;
  let answerStatus = "retrying";
  let installationPaused = false;
  let blockVersion = 0;
  let identity: {
    enabled: boolean;
    handle: string | null;
    version: string | null;
  } = { enabled: false, handle: null, version: null };
  let mode = "disabled";
  let decision = "submitted";
  let version = 1;
  let publishing = false;
  let projectPublished = false;
  let reviewUnavailable = false;
  const projectLink = { revision: "two", url: "/api/public/projects/billing" };
  const workspace = {
    id,
    name: "Billing",
    slug: "billing",
    capabilities: ["core", "product"],
    roles: ["admin"],
    actions: ["workspace.view", "workspace.setup", "product.use"],
    contextPublicationMode: "direct",
    workbenchPermissionMode: "supervised",
    archivedAt: null,
  };
  const responses: Record<string, unknown> = {
    "/api/session": {
      user: {
        id: "ada",
        name: "Ada",
        email: "ada@example.test",
        themePreference: "system",
      },
    },
    "/api/account/theme": { themePreference: "system" },
    "/api/workspaces": [workspace],
    [`${base}/repositories`]: [],
    [`${base}/workbench/threads`]: [],
    [`${base}/git-forge`]: null,
  };
  let removal: "pending" | "failed" | "accepted" | null = null;
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (!path.startsWith("/api/")) return route.continue();
    if (path === `${base}/events`)
      return route.fulfill({ contentType: "text/event-stream", body: "" });
    if (path === `${base}/federation/pause`) {
      if (route.request().method() === "PUT") {
        expect(route.request().postDataJSON()).toEqual({
          paused: !paused,
          previous: String(paused),
        });
        paused = !paused;
        if (paused && delivery) answerStatus = "cancelled";
      }
      return route.fulfill({
        json: {
          paused: paused || installationPaused,
          installationPaused,
          version: String(paused),
          changedBy: "Ada",
        },
      });
    }
    if (path === `${base}/federation/blocks`) {
      const target = "https://peer.example/users/ada";
      if (request.method() === "PUT") {
        expect(request.postDataJSON()).toEqual({
          kind: "actor",
          target,
          previous: blockVersion,
          blocked: !blocked,
          reason: blocked ? "Reviewed" : "Spam",
        });
        if (blocked && blockVersion === 1) {
          blockVersion++;
          return route.fulfill({
            status: 409,
            json: {
              error: {
                message: "Check the current blocks before trying again.",
                code: "conflict",
                requestId: "blocks",
              },
            },
          });
        }
        blocked = !blocked;
        blockVersion++;
      }
      return route.fulfill({
        json: {
          version: blockVersion,
          active: [
            { scope: "installation", kind: "domain", target: "peer.example" },
            ...(blocked ? [{ scope: "workspace", kind: "actor", target }] : []),
          ],
          history: [],
        },
      });
    }
    if (path === `${base}/federation/stories/posts/removals`) {
      if (request.method() === "POST") {
        expect(request.postDataJSON()).toEqual(
          removal
            ? { action: "retry", postId: "first", followId: "reader" }
            : { action: "remove", postId: "first" },
        );
        delivery = null;
        removal = "pending";
      }
      return route.fulfill({
        json: removal
          ? [
              {
                postId: "first",
                title: replacement.title,
                retiredAt: "2026-10-12T10:00:00Z",
                recipients: [
                  {
                    actor: "https://reader.example/users/ada",
                    followId: "reader",
                    status: removal,
                  },
                ],
              },
            ]
          : [],
      });
    }
    if (path === `${base}/federation/stories/checkout`) {
      await loadPost.promise;
      if (request.method() === "POST" && updateAvailable) {
        expect(request.postDataJSON()).toEqual({ approval: "replacement" });
        await sendUpdate.promise;
        if (stalePost)
          return route.fulfill({
            status: 409,
            json: {
              error: { message: "Check the latest story and sharing status." },
            },
          });
        updated = true;
        updateAvailable = false;
        delivery = { pending: 1, retrying: 0, sent: 0, cancelled: 0 };
      } else if (request.method() === "POST") {
        expect(request.postDataJSON()).toEqual({
          approval: removal ? "resumed" : "reviewed",
        });
        expect(delivery).toBeNull();
        await sendPost.promise;
        if (stalePost)
          return route.fulfill({
            status: 409,
            json: {
              error: { message: "Check the latest story and sharing status." },
            },
          });
        delivery = { pending: 1, retrying: 0, sent: 0, cancelled: 0 };
      }
      return route.fulfill({
        json: {
          title: "Checkout",
          summary: "Pay now.",
          permalink,
          handle: "@billing@social.example.test",
          actor: `https://social.example.test/api/federation/actors/${id}`,
          audience: "Public",
          postId: delivery ? (removal ? "second" : "first") : null,
          approval: delivery
            ? null
            : removal
              ? paused
                ? "paused"
                : "resumed"
              : "reviewed",
          ...(updated ? replacement : {}),
          update: updateAvailable
            ? { ...replacement, approval: "replacement" }
            : undefined,
          delivery,
        },
      });
    }
    if (path === `${base}/federation`) {
      if (request.method() === "PUT") {
        const change = request.postDataJSON();
        expect(change.previous).toBe(identity.version);
        expect(change.handle).toBe("billing");
        identity = {
          enabled: change.enabled,
          handle: change.handle,
          version: crypto.randomUUID(),
        };
      }
      return route.fulfill({
        json: {
          ...identity,
          followers: identity.enabled
            ? [
                {
                  actor: "https://reader.example/users/ada",
                  acceptance: "sent",
                },
              ]
            : [],
          publicWorkspace: published || projectPublished,
          domain: "social.example.test",
          operatorEnabled: true,
          proxyReady: true,
          originReady: true,
        },
      });
    }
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
        expect(input).toMatchObject({
          baseRevision: "source",
          latest: "new",
          source,
        });
        if (decision === "changes_requested")
          expect(input).toMatchObject({
            id: "proposal-1",
            feedback: "Which address?",
          });
        if (decision === "accepted")
          expect(input).toMatchObject({
            id: "proposal-2",
            markdown: "Send a receipt.",
          });
        return route.fulfill({ status: 204 });
      }
      if (reviewUnavailable) return route.fulfill({ status: 503 });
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
              source,
            },
            status: decision,
            posted: decision === "accepted",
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
  await page.clock.install();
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
  const feedback = page.getByLabel("Feedback for the contributor");
  const markdown = page.getByLabel("Reviewed Markdown");
  await feedback.fill("Which address?");
  await markdown.fill("Unsaved review");
  await expect(
    page.getByRole("button", { name: "Accept suggestion" }),
  ).toBeDisabled();
  await expect(markdown).toHaveAccessibleDescription(
    /Include the full suggested text/,
  );
  await expect(page.getByText("Not public", { exact: true })).toBeVisible();
  reviewUnavailable = true;
  await page.clock.fastForward(15000);
  await expect(page.getByText(/Could not load suggestions/)).toBeVisible();
  await expect(markdown).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Request changes" }),
  ).toHaveCount(0);
  reviewUnavailable = false;
  await page.clock.fastForward(15000);
  await expect(feedback).toHaveValue("Which address?");
  await expect(markdown).toHaveValue("Unsaved review");
  await page.getByRole("button", { name: "Request changes" }).click();
  await expect(page.getByText(/Changes requested by/)).toBeVisible();
  await page.getByRole("button", { name: "Hide suggestions" }).click();
  decision = "submitted";
  version = 2;
  await page.getByRole("button", { name: "Review suggestions" }).click();
  await page.getByLabel("Reviewed Markdown").fill("Send a receipt.");
  await page.getByRole("button", { name: "Accept suggestion" }).click();
  await expect(page.getByText("Accepted by Ada")).toBeVisible();
  await expect(
    page.getByText("Public suggestion", { exact: true }),
  ).toBeVisible();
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
  const link = page.getByRole("link", { name: "Checkout", exact: true });
  await expect(link).toHaveAttribute("href", publication.url);
  await page.reload();
  await expect(link).toBeVisible();
  const handle = page.getByLabel("Workspace handle");
  await handle.fill("billing");
  await handle.press("Enter");
  const blocks = page.getByRole("region", { name: "Workspace blocks" });
  await expect(blocks.getByText("Installation: peer.example")).toBeVisible();
  await blocks.getByLabel("Actor URL").fill("https://peer.example/users/ada");
  const reason = blocks.getByLabel("Reason");
  await reason.fill("Spam");
  await reason.press("Enter");
  await blocks.getByRole("button", { name: "Unblock" }).click();
  await expect(reason).toHaveValue("");
  await reason.fill("Reviewed");
  await blocks.getByRole("button", { name: "Confirm unblock" }).click();
  await expect(blocks.getByRole("alert")).toBeVisible();
  await expect(
    blocks.getByRole("button", { name: "Confirm unblock" }),
  ).toHaveCount(0);
  await blocks.getByRole("button", { name: "Unblock" }).click();
  await reason.fill("Reviewed");
  await blocks.getByRole("button", { name: "Confirm unblock" }).click();
  await expect(blocks.getByRole("button", { name: "Unblock" })).toHaveCount(0);
  await expect(blocks.getByText("Installation: peer.example")).toBeVisible();
  await expect(
    page.getByText("@billing@social.example.test", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("https://reader.example/users/ada"),
  ).toBeVisible();
  await expect(page.getByText("Acceptance sent")).toBeVisible();
  const share = page.getByRole("button", { name: "Preview post for Checkout" });
  await share.press("Enter");
  const post = page.getByRole("region", {
    name: "Fediverse post for Checkout",
  });
  await expect(post.getByText("Loading post…")).toBeVisible();
  loadPost.resolve();
  await expect(post.getByText(/copies/)).toBeVisible();
  await expect(post).toContainText("@billing@social.example.test");
  await expect(post).toContainText("Public");
  await expect(post).toContainText("Pay now.");
  await expect(post.getByRole("link", { name: permalink })).toHaveAttribute(
    "href",
    permalink,
  );
  const pauseButton = page.getByRole("button", { name: "Pause federation" });
  await pauseButton.click();
  const resumeButton = page.getByRole("button", { name: "Resume federation" });
  await expect(resumeButton).toBeEnabled();
  await expect(
    post.getByRole("button", { name: "Share publicly" }),
  ).toBeDisabled();
  await resumeButton.press("Enter");
  await expect(
    post.getByRole("button", { name: "Share publicly" }),
  ).toBeEnabled();
  await post.getByRole("button", { name: "Cancel" }).click();
  await expect(post).toHaveCount(0);
  await share.click();
  await post.getByRole("button", { name: "Share publicly" }).press("Enter");
  await expect(post.getByRole("button", { name: "Sharing…" })).toBeDisabled();
  sendPost.resolve();
  await expect(post.getByRole("alert")).toBeVisible();
  stalePost = false;
  await post.getByRole("button", { name: "Share publicly" }).click();
  await expect(post.getByText("Pending: 1")).toBeVisible();
  delivery = { pending: 0, retrying: 1, sent: 0, cancelled: 0 };
  await page.clock.fastForward(11000);
  await expect(post.getByText("Retrying: 1")).toBeVisible();
  delivery = { pending: 0, retrying: 0, sent: 1, cancelled: 0 };
  await page.clock.fastForward(11000);
  await expect(post.getByText("Sent: 1")).toBeVisible();
  const moderator = await browser.newPage();
  const participant = await browser.newPage();
  const local = {
    id: crypto.randomUUID(),
    author: "Lee",
    text: "Will vouchers still work?",
    createdAt: "2026-10-12T09:00:00Z",
  };
  const remote = {
    ...local,
    id: crypto.randomUUID(),
    author: "https://reader.example/users/ada",
    text: "Can I split the payment?",
  };
  const answer = {
    ...local,
    id: crypto.randomUUID(),
    author: "@sam@social.example.test",
    replyTo: remote.id,
    text: "Yes, in two installments.",
  };
  for (const tab of [moderator, participant]) {
    const name = tab === moderator ? "Jo" : "Sam";
    const user = {
      id: crypto.randomUUID(),
      name,
      email: `${name}@example.test`,
      themePreference: "system",
    };
    await tab.emulateMedia({
      colorScheme: info.project.name === "narrow" ? "dark" : "light",
      reducedMotion: "reduce",
    });
    await tab.route(
      (url) => url.pathname.startsWith("/api/"),
      (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === "/api/session")
          return route.fulfill({ json: { user, impersonation: null } });
        if (path === `/api/discussions/${id}`)
          return route.fulfill({
            json: {
              title: "Checkout",
              locked: false,
              blocked: false,
              policy: "immediate",
              comments: removal ? [local] : [local, remote, answer],
              moderation:
                tab === moderator
                  ? {
                      version: null,
                      remotePolicy: "first-post",
                      blockedAuthors: [],
                      history: [],
                      queue: (removal ? [local] : [local, remote, answer]).map(
                        (comment) => ({
                          ...comment,
                          authorId: null,
                          status: "approved",
                        }),
                      ),
                    }
                  : null,
              outgoing:
                tab === participant && !removal
                  ? [{ id: answer.id, text: answer.text, status: answerStatus }]
                  : [],
            },
          });
        return route.fulfill({ json: [] });
      },
    );
    await tab.goto(`/discussion/${id}`);
    await expect(tab.getByText(answer.text, { exact: true })).toHaveCount(1);
  }
  await expect(
    moderator.getByRole("heading", { name: "Moderation" }),
  ).toBeVisible();
  await expect(
    participant.getByRole("heading", { name: "Moderation" }),
  ).toHaveCount(0);
  await expect(
    participant.getByText("Delivery failed. Retrying automatically."),
  ).toBeVisible();
  installationPaused = true;
  await page.clock.fastForward(11000);
  await expect(
    page.getByText("Federation is paused across this installation."),
  ).toBeVisible();
  await expect(resumeButton).toBeDisabled();
  installationPaused = false;
  await page.clock.fastForward(11000);
  await expect(pauseButton).toBeEnabled();
  await expect(
    post.getByRole("button", { name: "Share publicly" }),
  ).toHaveCount(0);
  updateAvailable = true;
  await page.clock.fastForward(11000);
  await expect(post.getByText("Pay later.")).toBeVisible();
  await expect(post.getByText("Pay now.")).toBeVisible();
  await expect(
    post.getByRole("link", { name: replacement.permalink }),
  ).toHaveAttribute("href", replacement.permalink);
  await expect(post.getByText(/copies/)).toBeVisible();
  await post.getByRole("button", { name: "Close" }).click();
  await share.press("Enter");
  stalePost = true;
  const update = post.getByRole("button", { name: "Update publicly" });
  await pauseButton.press("Enter");
  await expect(update).toBeDisabled();
  await resumeButton.click();
  await expect(participant.getByText("Public delivery stopped")).toBeVisible();
  await expect(update).toBeEnabled();
  await update.press("Enter");
  await expect(post.getByRole("button", { name: "Updating…" })).toBeDisabled();
  sendUpdate.resolve();
  await expect(post.getByRole("alert")).toBeVisible();
  stalePost = false;
  await update.click();
  await expect(post.getByText("Pay now.")).toHaveCount(0);
  await expect(post.getByText("Pending: 1")).toBeVisible();
  await expect(post.getByRole("link")).toHaveAttribute(
    "href",
    replacement.permalink,
  );
  await expect(update).toHaveCount(0);
  await pauseButton.press("Enter");
  await expect(resumeButton).toBeEnabled();
  await expect(participant.getByText("Public delivery stopped")).toBeVisible();
  await page.getByRole("button", { name: "Disable discovery" }).click();
  const enableDiscovery = page.getByRole("button", {
    name: "Enable discovery",
  });
  await expect(enableDiscovery).toBeEnabled();
  await page.getByRole("button", { name: "Check post for Checkout" }).click();
  const remove = post.getByRole("button", { name: "Remove post" });
  await remove.press("Enter");
  await expect(post.getByText("Confirm removal")).toBeVisible();
  await post.getByRole("button", { name: "Cancel" }).click();
  await remove.click();
  await post.getByRole("button", { name: "Confirm removal" }).press("Enter");
  await expect(page.getByText("Request pending")).toBeVisible();
  await expect(page.getByText("Removed locally")).toBeVisible();
  await expect(post.getByText("This story has no active post.")).toBeVisible();
  await expect(
    post.getByRole("button", { name: "Share publicly" }),
  ).toHaveCount(0);
  await enableDiscovery.click();
  await share.click();
  await expect(link).toBeVisible();
  removal = "failed";
  await page.clock.fastForward(11000);
  await expect(page.getByText("Request failed")).toBeVisible();
  for (const tab of [moderator, participant]) {
    await expect(tab.getByText(remote.text)).toHaveCount(0);
    await expect(tab.getByText(local.text)).toBeVisible();
  }
  await page.getByRole("button", { name: "Retry request" }).press("Enter");
  await expect(page.getByText("Request pending")).toBeVisible();
  removal = "accepted";
  await page.clock.fastForward(11000);
  await expect(page.getByText("Request accepted")).toBeVisible();
  await expect(
    post.getByRole("link", { name: replacement.permalink }),
  ).toBeVisible();
  const reshare = post.getByRole("button", { name: "Share publicly" });
  await expect(reshare).toBeDisabled();
  await resumeButton.click();
  await reshare.click();
  await expect(post.getByText("Pending: 1")).toBeVisible();
  for (const tab of [moderator, participant]) {
    await tab.reload();
    await expect(tab.getByText(local.text)).toBeVisible();
    await expect(tab.getByText(remote.text)).toHaveCount(0);
    await expect(
      tab.getByText("Delivery failed. Retrying automatically."),
    ).toHaveCount(0);
    await tab.close();
  }
  await page.getByRole("button", { name: "Disable discovery" }).click();
  await expect(
    page.getByRole("button", { name: "Enable discovery" }),
  ).toBeEnabled();
  await expect(
    page.getByText("@billing@social.example.test", { exact: true }),
  ).toBeVisible();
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
  removal = "failed";
  workspace.capabilities = ["core"];
  workspace.actions = ["workspace.view", "workspace.setup"];
  await page.reload();
  await expect(page.getByText("Request failed")).toBeVisible();
  await expect(page.getByText("Fediverse discovery")).toHaveCount(0);
  await page.getByRole("button", { name: "Retry request" }).click();
  await expect(page.getByText("Request pending")).toBeVisible();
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
  await page.clock.install();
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
  await button("Revise").click();
  await text.fill("Offer a printable receipt.");
  requested = true;
  await page.clock.fastForward(15000);
  await expect(page.getByText("Include a printable option.")).toBeVisible();
  await expect(text).toHaveValue("Offer a printable receipt.");
  requested = false;
  await button("Preview changes").click();
  await button("Submit proposal").click();
  await expect(page.getByText("Offer a printable receipt.")).toBeVisible();
  await button("Withdraw proposal").click();
  await expect(page.getByText("Withdrawn by Sam")).toBeVisible();
});

test("a Product reviewer can open Suggested changes without workspace setup access", async ({
  page,
}, info) => {
  const narrow = info.project.name === "narrow";
  await page.emulateMedia({ colorScheme: narrow ? "dark" : "light" });
  const id = "10000000-0000-4000-8000-000000000042";
  const responses: Record<string, unknown> = {
    "/api/session": { user: { id: "ada", name: "Ada" } },
    "/api/workspaces": [
      {
        id,
        slug: "billing",
        name: "Billing",
        actions: ["workspace.view", "product.use"],
        capabilities: ["core", "product"],
        roles: ["product_owner"],
      },
    ],
    [`/api/workspaces/${id}/repositories`]: [
      { kind: "context", revision: "source" },
    ],
    [`/api/workspaces/${id}/artifacts`]: {
      indexedRevision: "source",
      artifacts: [],
    },
    [`/api/workspaces/${id}/suggestions`]: [
      {
        title: "Checkout",
        contributor: "Sam",
        status: "submitted",
        version: 1,
        original: "Pay now.",
        latest: "Pay by card.",
        current: "Pay by card.",
        text: "Send a receipt.",
        pin: {
          id: "proposal-1",
          baseRevision: "source",
          latest: "new",
          source: { connectionId: id, generation: 1 },
        },
      },
    ],
  };
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (!path.startsWith("/api/")) return route.continue();
    if (path.endsWith("/events"))
      return route.fulfill({ contentType: "text/event-stream", body: "" });
    return route.fulfill({ json: responses[path] ?? [] });
  });
  await page.goto("/billing/product");
  if (narrow)
    await page
      .getByRole("button", { name: "Workspace navigation: Stories" })
      .click();
  const nav = page.getByRole("navigation", { name: "Workspace", exact: true });
  await expect(
    nav.getByRole("link", { name: "Settings", exact: true }),
  ).toHaveCount(0);
  await expect(
    nav.getByRole("link", { name: "Suggested changes" }),
  ).toHaveCount(0);
  if (narrow) await nav.getByRole("link", { name: "Stories" }).click();
  await page.getByRole("tab", { name: "In review" }).click();
  const link = page.getByRole("link", { name: "Suggested changes 1" });
  await link.click();
  const heading = page.getByRole("heading", { name: "Suggested changes" });
  await expect(heading).toBeVisible();
  await expect(page.getByLabel("Reviewed Markdown")).toHaveValue(
    "Pay by card.",
  );
  await page.goBack();
  await expect(heading).not.toBeVisible();
  await expect(link).toBeVisible();
  responses[`/api/workspaces/${id}/suggestions`] = [];
  await Promise.all([
    page.waitForResponse(`**/api/workspaces/${id}/suggestions`),
    page.reload(),
  ]);
  await expect(page.getByText("No submissions yet.")).toBeVisible();
  await expect(
    page.getByRole("link", { name: /Suggested changes/ }),
  ).toHaveCount(0);
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox").fill("Suggested changes");
  await page.getByRole("option", { name: "Suggested changes" }).click();
  await expect(heading).toBeVisible();
});
