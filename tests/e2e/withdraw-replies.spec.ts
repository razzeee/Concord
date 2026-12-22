import { expect, test } from "@playwright/test";

for (const source of ["home", "local"]) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`withdraw a ${source} reply after opt-out in ${colorScheme} mode`, async ({
      page,
    }, info) => {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      const storyId = crypto.randomUUID();
      const user = {
        id: crypto.randomUUID(),
        name: "Ada",
        email: "ada@example.test",
        themePreference: "system",
      };
      const actor = "https://peer.example/groups/roads";
      const objectUri = `${actor}/stories/${storyId}`;
      const author = "@ada@social.example.test";
      const id = crypto.randomUUID();
      const text = "Can I cycle across?";
      const parent = {
        id,
        author,
        text,
        createdAt: "2026-12-14T12:00:00Z",
        delivery: "sent",
        objectUri: `https://social.example.test/replies/${id}`,
        parent: objectUri,
      };
      let status = "";
      await page.route(
        (url) => url.pathname.startsWith("/api/"),
        async (route) => {
          const request = route.request();
          const path = new URL(request.url()).pathname;
          if (path === "/api/session")
            return route.fulfill({ json: { user, impersonation: null } });
          if (path === "/api/account/federation")
            return route.fulfill({
              json: {
                handle: "ada",
                domain: "social.example.test",
                enabled: false,
                operatorEnabled: true,
                originReady: true,
                proxyReady: true,
                workspaces: [],
                version: crypto.randomUUID(),
              },
            });
          if (path === "/api/account/federation/withdraw") {
            expect(request.postDataJSON()).toEqual({
              source,
              id,
              ...(status ? { retry: true } : {}),
            });
            status = status ? "sent" : "pending";
            return route.fulfill({ status: 204 });
          }
          const child = {
            id: storyId,
            text: "Yes, the east lane is open.",
            author: "https://peer.example/users/sam",
            createdAt: parent.createdAt,
            replyTo: status ? undefined : id,
            parent: status ? null : parent.objectUri,
            objectUri: `${actor}/answers/1`,
            delivery: null,
          };
          const replies = status ? [child] : [parent, child];
          const withdrawals = status ? [{ id, status }] : [];
          const title = "Safer crossings";
          if (path === `/api/discussions/${storyId}`)
            return route.fulfill({
              json: {
                title,
                policy: "immediate",
                locked: true,
                blocked: false,
                moderation: null,
                comments: replies,
                outgoing: status ? [] : [{ id, text, status: "sent" }],
                withdrawals,
              },
            });
          if (path === "/api/account/federation/following")
            return route.fulfill({
              json: [
                {
                  id: storyId,
                  status: "accepted",
                  delivery: "sent",
                  workspace: {
                    actor,
                    name: "Roads",
                    handle: "@roads@peer.example",
                  },
                  stories: [
                    {
                      title,
                      summary: "Walk and ride across the river.",
                      objectUri,
                      permalink: objectUri,
                      replies,
                      withdrawals,
                    },
                  ],
                },
              ],
            });
          return route.fulfill({ json: [] });
        },
      );
      await page.goto(
        source === "local" ? `/discussion/${storyId}` : "/-/settings/profile",
      );
      const view =
        source === "local"
          ? page.locator("main").last()
          : page.getByRole("region", { name: "Remote workspaces" });
      const capture = (state: string) =>
        view.screenshot({
          path: info.outputPath(`${source}-${colorScheme}-${state}.png`),
        });
      await expect(view.getByText(text, { exact: true })).toBeVisible();
      await expect(
        view.getByRole("button", { name: "Reply", exact: true }),
      ).toHaveCount(0);
      await capture("thread");
      const press = (name: string) =>
        view.getByRole("button", { name, exact: true }).press("Enter");
      await press("Withdraw reply");
      await expect(
        view.getByText(/Other servers may keep copies that identify you/),
      ).toBeVisible();
      await capture("confirm");
      await press("Cancel");
      await press("Withdraw reply");
      await press("Confirm withdrawal");
      await expect(view.getByText("Removal pending.")).toBeVisible();
      await expect(view.getByText(text)).toHaveCount(0);
      await expect(view.getByText("Yes, the east lane is open.")).toBeVisible();
      await expect(view.getByRole("link", { name: "In reply to" })).toHaveCount(
        0,
      );
      await capture("pending");
      status = "failed";
      await expect(view.getByText("Removal failed.")).toBeVisible({
        timeout: 10000,
      });
      await capture("failed");
      await press("Retry removal");
      await expect(view.getByText("Removal request accepted.")).toBeVisible();
      await capture("sent");
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(page.viewportSize()!.width);
    });
  }
}
