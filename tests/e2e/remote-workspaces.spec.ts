import { expect, test } from "@playwright/test";

for (const colorScheme of ["light", "dark"] as const) {
  test(`follow a remote workspace in ${colorScheme} mode`, async ({
    page,
  }, info) => {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    const user = {
      id: crypto.randomUUID(),
      name: "Ada",
      email: "ada@example.test",
      themePreference: "system",
    };
    const actor = "https://peer.example/groups/roads";
    const workspace = {
      actor,
      inbox: `${actor}/inbox`,
      name: "Roads",
      handle: "@roads@peer.example",
    };
    let id: string | null = null;
    let status = "pending";
    let delivery = "queued";
    const story = {
      objectUri: `${actor}/stories/${crypto.randomUUID()}`,
      title: "Safer crossings",
      summary: "Walk & ride across the river.",
      permalink: `https://peer.example/api/public/stories/${crypto.randomUUID()}?revision=${crypto.randomUUID()}`,
    };
    const stories = [story];
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/**", async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (!path.startsWith("/api/")) return route.continue();
      if (path === "/api/session") return route.fulfill({ json: { user } });
      if (path === "/api/account/federation")
        return route.fulfill({
          json: {
            handle: "ada",
            domain: "social.example.test",
            enabled: true,
            operatorEnabled: true,
            originReady: true,
            proxyReady: true,
            version: crypto.randomUUID(),
            workspaces: [],
          },
        });
      if (path !== "/api/account/federation/following")
        return route.fulfill({ json: [] });
      if (request.method() === "POST") {
        if (request.postDataJSON().address !== workspace.handle)
          return route.fulfill({
            status: 400,
            json: {
              error: {
                message: "Could not verify this workspace.",
                code: "invalid_workspace",
                requestId: "lookup",
              },
            },
          });
        await wait;
        return route.fulfill({ json: workspace });
      }
      if (request.method() === "PUT") {
        const change = request.postDataJSON();
        expect(change.previous).toBe(id);
        expect(change.workspace).toEqual(workspace);
        if (change.action === "follow") id = crypto.randomUUID();
        status = change.action === "unfollow" ? "unfollowed" : "pending";
        delivery =
          change.action === "retry" || status === "unfollowed"
            ? "sent"
            : "queued";
      }
      return route.fulfill({
        json: id
          ? [
              {
                id,
                status,
                delivery,
                workspace,
                stories: status === "accepted" ? stories : [],
              },
            ]
          : [],
      });
    });
    await page.goto("/-/settings/profile");
    const section = page.getByRole("region", { name: "Remote workspaces" });
    const capture = async (state: string) =>
      section.screenshot({
        path: info.outputPath(`${state}-${colorScheme}.png`),
      });
    const address = section.getByLabel("Workspace handle or actor URL");
    await address.fill("invalid");
    await address.press("Enter");
    await expect(section.getByRole("alert")).toContainText("Could not verify");
    await capture("invalid");
    await address.fill(workspace.handle);
    await address.press("Enter");
    await expect(section.getByText("Looking up workspace...")).toBeVisible();
    await capture("loading");
    release();
    await expect(section.getByText(actor, { exact: true })).toBeVisible();
    await capture("confirm");
    const click = (name: string) =>
      section.getByRole("button", { name, exact: true }).press("Enter");
    await click("Follow");
    await expect(section.getByText("Pending", { exact: true })).toBeVisible();
    await capture("pending");
    delivery = "failed";
    await expect(section.getByText("Follow failed")).toBeVisible({
      timeout: 10000,
    });
    await capture("failed");
    await click("Retry");
    await expect(section.getByText("Pending", { exact: true })).toBeVisible();
    status = "accepted";
    await expect(section.getByText("Accepted")).toBeVisible({ timeout: 10000 });
    await capture("accepted");
    const revision = section.getByRole("link", { name: story.title });
    await expect(revision).toHaveAttribute("href", story.permalink);
    await expect(section.getByText(story.summary)).toBeVisible();
    await revision.focus();
    await expect(revision).toBeFocused();
    story.summary = "The crossing now has a cycle lane.";
    await expect(section.getByText(story.summary)).toBeVisible({
      timeout: 10000,
    });
    await capture("updated");
    stories.pop();
    await expect(revision).toHaveCount(0, { timeout: 10000 });
    await capture("removed");
    await click("Unfollow");
    await expect(section.getByText("Unfollowed")).toBeVisible();
    await capture("unfollowed");
    await click("Follow again");
    await expect(section.getByText("Pending", { exact: true })).toBeVisible();
    status = "rejected";
    delivery = "sent";
    await expect(section.getByText("Rejected")).toBeVisible({ timeout: 10000 });
    await capture("rejected");
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(page.viewportSize()!.width);
  });
}
