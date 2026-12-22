import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";

for (const colorScheme of ["light", "dark"] as const) {
  test(`follow a remote workspace in ${colorScheme} mode`, async ({
    page,
    browser,
  }, info) => {
    test.setTimeout(60000);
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
    const replies: {
      id: string;
      author: string;
      parent: string | null;
      text: string;
      objectUri: string;
      delivery: string | null;
      mentioned: boolean;
    }[] = [];
    const storyId = crypto.randomUUID();
    const revisionId = crypto.randomUUID();
    const story = {
      replies,
      objectUri: `${actor}/stories/${crypto.randomUUID()}`,
      title: "Safer crossings",
      summary: "Walk & ride across the river.",
      permalink: `https://peer.example/api/public/stories/${storyId}?revision=${revisionId}`,
    };
    const stories = [story];
    const attempts: string[] = [];
    let releaseReply!: () => void;
    const sending = new Promise<void>((resolve) => {
      releaseReply = resolve;
    });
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
      if (path === "/api/account/federation/replies") {
        const data = request.postDataJSON();
        expect(data).toMatchObject({
          identity: "@ada@social.example.test",
          audience: "public",
          followId: id,
          parent: story.objectUri,
          text: attempts.length < 2 ? "Can I cross?" : "Can I cycle across?",
        });
        attempts.push(data.id);
        if (attempts.length <= 2) {
          await sending;
          return route.fulfill({
            status: 409,
            json: {
              error: {
                message:
                  "Check your personal identity and refresh the discussion.",
                code: "reply_unavailable",
                requestId: "reply",
              },
            },
          });
        }
        if (data.retry) {
          expect(data.id).toBe(replies[0]!.id);
          replies[0]!.delivery = "sent";
          replies.push({
            id: crypto.randomUUID(),
            author: "https://peer.example/users/grace",
            parent: replies[0]!.objectUri,
            text: "Yes, the east lane is open.",
            objectUri: "https://peer.example/users/grace/notes/1",
            delivery: null,
            mentioned: true,
          });
        } else
          replies.push({
            id: data.id,
            author: "https://social.example.test/people/ada",
            objectUri: "https://social.example.test/people/ada/replies/1",
            parent: data.parent,
            text: data.text,
            delivery: "queued",
            mentioned: false,
          });
        return route.fulfill({ json: { id: data.id } });
      }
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
        if (change.action !== "retry")
          status = change.action === "unfollow" ? "unfollowed" : "pending";
        delivery =
          change.action === "retry"
            ? "sent"
            : status === "unfollowed"
              ? "failed"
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
    const anonymous = await browser.newContext({
      javaScriptEnabled: false,
      colorScheme,
      viewport: page.viewportSize(),
    });
    try {
      const reader = await anonymous.newPage();
      await reader.route(story.permalink, (route) => {
        expect(route.request().headers().cookie).toBeUndefined();
        return route.fulfill({
          contentType: "text/html",
          body: execFileSync(
            process.execPath,
            [
              "--import",
              "tsx",
              "test/public-revision.ts",
              storyId,
              revisionId,
              story.title,
              story.summary,
            ],
            { cwd: "apps/api" },
          ),
        });
      });
      await reader.goto((await revision.getAttribute("href"))!);
      await expect(
        reader.getByRole("heading", { name: story.title }),
      ).toBeVisible();
      await expect(reader.getByText(story.summary)).toBeVisible();
    } finally {
      await anonymous.close();
    }
    await expect(section.getByText(story.summary)).toBeVisible();
    await revision.focus();
    await expect(revision).toBeFocused();
    await click("Reply");
    const composer = section.getByRole("textbox", { name: "Public reply" });
    await expect(
      section.getByRole("button", { name: "Send publicly" }),
    ).toBeDisabled();
    await capture("compose");
    await click("Cancel");
    await expect(composer).toHaveCount(0);
    await click("Reply");
    await composer.fill("Can I cross?");
    await capture("draft");
    await click("Send publicly");
    await expect(section.getByText("Sending reply...")).toBeVisible();
    await capture("sending");
    releaseReply();
    await expect(section.getByRole("alert")).toContainText(
      "Check your personal identity",
    );
    await expect(composer).toHaveValue("Can I cross?");
    await capture("error");
    await click("Send publicly");
    await expect.poll(() => attempts.length).toBe(2);
    expect(attempts[1]).toBe(attempts[0]);
    await composer.fill("Can I cycle across?");
    await click("Send publicly");
    await expect(section.getByText("Pending delivery")).toBeVisible();
    expect(attempts[2]).not.toBe(attempts[1]);
    await capture("queued");
    replies[0]!.delivery = "failed";
    await expect(section.getByText("Delivery failed")).toBeVisible({
      timeout: 10000,
    });
    await capture("reply-failed");
    await click("Retry public reply");
    await expect(section.getByText("Mentioned you")).toBeVisible();
    const answer = section.getByText("Yes, the east lane is open.");
    await expect(
      section
        .getByRole("listitem")
        .filter({ hasText: "Can I cycle across?" })
        .last()
        .getByText("Yes, the east lane is open."),
    ).toBeVisible();
    await expect(answer).toHaveCount(1);
    await capture("thread");
    story.summary = "The crossing now has a cycle lane.";
    await expect(section.getByText(story.summary)).toBeVisible({
      timeout: 10000,
    });
    await capture("updated");
    replies.splice(1, 1, {
      ...replies[0]!,
      id: crypto.randomUUID(),
      objectUri: "https://social.example.test/people/ada/replies/2",
      parent: null,
      text: "I crossed safely today.",
      delivery: "failed",
    });
    await expect(section.getByText("I crossed safely today.")).toBeVisible({
      timeout: 10000,
    });
    await expect(answer).toHaveCount(0);
    await expect(
      section.getByRole("button", { name: "Retry public reply" }),
    ).toHaveCount(0);
    await capture("parent-removed");
    stories.pop();
    await expect(revision).toHaveCount(0, { timeout: 10000 });
    await capture("removed");
    await click("Unfollow");
    await expect(section.getByText("Unfollow failed")).toBeVisible();
    await address.fill(workspace.handle);
    await address.press("Enter");
    await expect(
      section.getByText("Select Retry below to unfollow this workspace."),
    ).toBeVisible();
    await expect(
      section.getByRole("button", { name: "Follow", exact: true }),
    ).toHaveCount(0);
    await click("Retry");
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
