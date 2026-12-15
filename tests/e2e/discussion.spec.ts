import { expect, test } from "@playwright/test";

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
