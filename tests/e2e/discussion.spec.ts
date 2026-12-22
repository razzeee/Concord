import { expect, test } from "@playwright/test";

test("send a public answer only to a federated parent and follow delivery", async ({
  page,
}) => {
  const id = "20000000-0000-4000-8000-000000000001";
  const local = {
    id: "20000000-0000-4000-8000-000000000002",
    author: "Sam",
    text: "What about vouchers?",
    createdAt: "2026-12-14T12:00:00Z",
  };
  const remote = {
    ...local,
    id: "20000000-0000-4000-8000-000000000003",
    author: "https://peer.example/users/ada",
    text: "Can I pay by card?",
  };
  const identity = "@jo@social.example.test";
  const post = "https://social.example.test/stories/checkout";
  const text = "Yes, we accept debit and credit cards.";
  let status = "pending";
  let sent = "";
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    (route) => {
      const request = route.request();
      if (request.url().endsWith("/api/session"))
        return route.fulfill({
          json: {
            user: {
              id,
              name: "Jo",
              email: "jo@example.test",
              themePreference: "system",
              isAdministrator: false,
            },
            impersonation: null,
          },
        });
      if (!request.url().endsWith(`/api/discussions/${id}`))
        return route.fulfill({ json: [] });
      if (request.method() === "POST") {
        const body = request.postDataJSON();
        expect(body).toEqual({
          text,
          replyTo: remote.id,
          publish: {
            identity,
            post,
            audience: "Public",
            id: expect.any(String),
          },
        });
        sent = body.publish.id;
        return route.fulfill({ status: 201, json: { approved: true } });
      }
      return route.fulfill({
        json: {
          title: "Checkout",
          locked: false,
          blocked: false,
          policy: "immediate",
          moderation: null,
          publicSend: {
            identity,
            post,
            audience: "Public",
            parents: [remote.id],
          },
          comments: [
            local,
            remote,
            ...(sent
              ? [
                  {
                    ...local,
                    id: sent,
                    text,
                    author: identity,
                    replyTo: remote.id,
                  },
                ]
              : []),
          ],
          outgoing: sent ? [{ id: sent, text, status }] : [],
        },
      });
    },
  );
  await page.goto(`/discussion/${id}`);
  const send = page.getByRole("button", { name: "Send publicly" });
  const reply = page.getByRole("button", { name: "Reply", exact: true });
  await reply.first().click();
  await expect(send).toHaveCount(0);
  await page.getByRole("button", { name: "Cancel reply" }).click();
  await reply.last().click();
  await page.getByLabel("Your comment").fill(text);
  await expect(page.getByText(identity, { exact: false })).toBeVisible();
  await send.press("Enter");
  await expect(page.getByText("Public delivery pending")).toBeVisible();
  status = "retrying";
  await expect(
    page.getByText("Delivery failed. Retrying automatically."),
  ).toBeVisible();
  status = "sent";
  await expect(page.getByText("Public reply sent")).toBeVisible();
  await expect(page.getByText(text, { exact: true })).toHaveCount(1);
});

test("review remote replies separately and report a published reply privately", async ({
  page,
  context,
}, info) => {
  const id = "20000000-0000-4000-8000-000000000001";
  const revision = "20000000-0000-4000-8000-000000000002";
  const comment = {
    id: "20000000-0000-4000-8000-000000000003",
    author: "https://peer.example/users/ada",
    createdAt: "2026-12-14T12:00:00Z",
    text: "Can I use a gift card?",
    remoteRevision: revision,
  };
  const moderation = {
    version: null as string | null,
    remotePolicy: "disabled",
    blockedAuthors: [],
    history: [],
    queue: [] as object[],
  };
  const discussion = {
    title: "Checkout",
    locked: false,
    blocked: false,
    policy: "disabled",
    comments: [] as object[],
  };
  const reader = await context.newPage();
  for (const tab of [reader, page]) {
    await tab.emulateMedia({
      colorScheme: info.project.name === "narrow" ? "dark" : "light",
      reducedMotion: "reduce",
    });
    await tab.route("**/api/**", (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (!path.startsWith("/api/")) return route.continue();
      if (path === "/api/session")
        return route.fulfill({
          json: {
            user: {
              id,
              name: tab === page ? "Jo" : "Sam",
              email: "member@example.test",
              isAdministrator: false,
              themePreference: "system",
            },
            impersonation: null,
          },
        });
      if (path === `/api/discussions/${id}`)
        return route.fulfill({
          json: { ...discussion, moderation: tab === page ? moderation : null },
        });
      if (path === `/api/discussions/${id}/moderation`) {
        const { change, reason } = request.postDataJSON();
        expect(reason).toBe("Community rules");
        if (change.action === "remote-policy")
          moderation.remotePolicy = change.policy;
        else {
          expect(change.commentId).toBe(comment.id);
          const approved = change.action === "approve";
          discussion.comments = approved ? [comment] : [];
          moderation.queue = [
            {
              ...comment,
              authorId: null,
              status: approved ? "approved" : "hidden",
            },
          ];
        }
        return route.fulfill({ status: 204 });
      }
      if (path === "/api/reports") {
        expect(request.postDataJSON()).toEqual({
          target: "reply",
          commentId: comment.id,
          revision,
          reason: "Private concern",
        });
        return route.fulfill({ status: 204 });
      }
      return route.fulfill({ json: [] });
    });
    await tab.goto(`/discussion/${id}`);
  }
  const confirm = async () => {
    await page.getByLabel("Reason").fill("Community rules");
    await page.getByRole("button", { name: "Confirm" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  };
  await expect(page.getByRole("heading", { name: "Moderation" })).toBeVisible();
  const policy = page.getByLabel("Workspace remote replies");
  const enable = page.getByRole("button", { name: "Enable remote replies" });
  await enable.focus();
  await enable.press("Enter");
  await expect(page.getByRole("dialog")).toContainText("first post");
  await confirm();
  await expect(policy).toHaveValue("first-post");
  moderation.queue = [{ ...comment, authorId: null, status: "pending" }];
  await expect(page.getByText("Awaiting review")).toBeVisible();
  await expect(reader.getByText(comment.text)).toHaveCount(0);
  await page.getByRole("button", { name: "Approve" }).click();
  await confirm();
  await expect(reader.getByText(comment.text)).toBeVisible();
  await reader.getByRole("link", { name: "Report reply" }).click();
  await reader.getByRole("textbox").fill("Private concern");
  await reader.getByRole("button", { name: "Send report" }).click();
  await expect(reader.getByText("Report sent")).toBeVisible();
  await reader.goto(`/discussion/${id}`);
  await expect(reader.getByText(comment.author)).toBeVisible();
  await page.getByRole("button", { name: "Hide" }).click();
  await confirm();
  await expect(reader.getByText(comment.text)).toHaveCount(0);
  await page.getByRole("button", { name: "Restore" }).click();
  await confirm();
  await expect(reader.getByText(comment.text)).toBeVisible();
  const child = {
    ...comment,
    id: "20000000-0000-4000-8000-000000000004",
    text: "Yes, at checkout.",
  };
  const nested = { ...child, replyTo: comment.id };
  discussion.comments = [comment, nested];
  const link = reader.getByRole("link", { name: "In reply to" });
  await expect(link).toHaveAttribute("href", `#comment-${comment.id}`);
  const original = comment.text;
  comment.text = "Can I use two gift cards?";
  moderation.version = "20000000-0000-4000-8000-000000000005";
  moderation.queue = [{ ...comment, authorId: null, status: "pending" }];
  discussion.comments = [child];
  await expect(page.getByText("Awaiting review")).toBeVisible();
  await expect(reader.getByText(original)).toHaveCount(0);
  await expect(reader.getByText(comment.text)).toHaveCount(0);
  await expect(link).toHaveCount(0);
  await expect(reader.getByText(child.text)).toBeVisible();
  await page.getByRole("button", { name: "Approve" }).click();
  await confirm();
  discussion.comments = [comment, nested];
  await expect(reader.getByText(comment.text)).toBeVisible();
  await expect(link).toBeVisible();
  moderation.queue = [];
  discussion.comments = [child];
  await expect(reader.getByText(comment.text)).toHaveCount(0);
  await expect(link).toHaveCount(0);
  await expect(reader.getByText(child.text)).toBeVisible();
  await policy.selectOption("disabled");
  await confirm();
  await expect(enable).toBeVisible();
});

test("reply to a public comment or cancel without losing the draft", async ({
  page,
}, info) => {
  const id = "20000000-0000-4000-8000-000000000001";
  const parent = {
    id: "20000000-0000-4000-8000-000000000002",
    author: "Sam",
    text: "Can I pay by card?",
    createdAt: "2026-12-14T12:00:00Z",
  };
  const text = "Do you accept debit cards?";
  const reply = {
    ...parent,
    id: "20000000-0000-4000-8000-000000000003",
    replyTo: parent.id,
    text,
  };
  let posted = false;
  await page.emulateMedia({
    colorScheme: info.project.name === "narrow" ? "dark" : "light",
    reducedMotion: "reduce",
  });
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    (route) => {
      const request = route.request();
      if (request.url().endsWith("/api/session"))
        return route.fulfill({
          json: {
            user: {
              id,
              name: "Sam",
              email: "sam@example.test",
              themePreference: "system",
              isAdministrator: false,
            },
            impersonation: null,
          },
        });
      if (!request.url().endsWith(`/api/discussions/${id}`))
        return route.fulfill({ json: [] });
      if (request.method() === "POST") {
        expect(request.postDataJSON()).toEqual({ text, replyTo: parent.id });
        posted = true;
        return route.fulfill({ status: 201, json: { approved: true } });
      }
      return route.fulfill({
        json: {
          title: "Checkout",
          policy: "immediate",
          locked: false,
          blocked: false,
          comments: posted ? [parent, reply] : [parent],
          moderation: null,
        },
      });
    },
  );
  await page.goto(`/discussion/${id}`);
  const input = page.getByLabel("Your comment");
  await input.fill(text);
  const respond = page.getByRole("button", { name: "Reply", exact: true });
  await respond.click();
  await expect(input).toBeFocused();
  await page.getByRole("button", { name: "Cancel reply" }).click();
  await expect(input).toHaveValue(text);
  await respond.click();
  await page.getByRole("button", { name: "Post reply" }).click();
  await expect(page.getByText(text)).toBeVisible();
  await expect(page.getByRole("link", { name: "In reply to" })).toHaveAttribute(
    "href",
    `#comment-${parent.id}`,
  );
  await expect(
    page.getByRole("button", { name: "Post comment" }),
  ).toBeDisabled();
});

test("public discussion updates posting controls when moderation changes", async ({
  page,
}, info) => {
  await page.emulateMedia({
    colorScheme: info.project.name === "narrow" ? "dark" : "light",
    reducedMotion: "reduce",
  });
  const id = "20000000-0000-4000-8000-000000000001";
  const user = {
    id,
    name: "Jo",
    email: "jo@example.test",
    isAdministrator: false,
    themePreference: "system",
  };
  const discussion = {
    title: "Checkout",
    locked: false,
    blocked: false,
    policy: "review-all",
    comments: [],
    moderation: null,
  };
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path === "/api/session")
        return route.fulfill({ json: { user, impersonation: null } });
      if (path === `/api/discussions/${id}`) {
        if (request.method() === "POST") {
          expect(request.postDataJSON()).toEqual({
            text: "Can I use a gift card?",
          });
          return route.fulfill({ status: 201, json: { approved: false } });
        }
        return route.fulfill({ json: discussion });
      }
      return route.fulfill({ json: [] });
    },
  );
  await page.goto(`/discussion/${id}`);
  const comment = page.getByLabel("Your comment");
  await comment.fill("Can I use a gift card?", { timeout: 10000 });
  await page.getByRole("button", { name: "Post comment" }).click();
  await expect(page.getByText("Awaiting review")).toBeVisible();
  await expect(page.getByText("Can I use a gift card?")).toHaveCount(0);
  await expect(page.getByText("Moderation")).toHaveCount(0);
  discussion.locked = true;
  await expect(page.getByText("This discussion is locked.")).toBeVisible();
  await expect(comment).toHaveCount(0);
  discussion.locked = false;
  discussion.blocked = true;
  await expect(
    page.getByText("You cannot comment in this workspace."),
  ).toBeVisible();
  await expect(comment).toHaveCount(0);
  discussion.blocked = false;
  await expect(comment).toBeVisible();
});
