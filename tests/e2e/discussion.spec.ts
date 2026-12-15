import { expect, test } from "@playwright/test";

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
