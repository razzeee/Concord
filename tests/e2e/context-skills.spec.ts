import { expect, test } from "@playwright/test";

test("a proposed skill change links to review without reporting it as active", async ({
  page,
}) => {
  const id = "2ec2e12b-826b-4eb8-a51b-49912c035be1";
  let submitted = false;
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/events"))
        return route.fulfill({ contentType: "text/event-stream", body: "" });
      if (path.endsWith("/skills/reviews"))
        return route.fulfill({
          json: {
            reviews: submitted
              ? [
                  {
                    number: 3,
                    url: "https://git.example.test/team/context/pulls/3",
                    state: "open",
                  },
                ]
              : [],
            next: null,
          },
        });
      if (path.endsWith("/skills/sync-lock")) submitted = true;
      if (
        path.endsWith("/skills/sync-lock") ||
        path.endsWith("/skills/import-bulk")
      )
        return route.fulfill({
          status: 202,
          json: {
            reviewUrl: "https://git.example.test/team/context/pulls/3",
            created: 1,
            updated: 0,
            unchanged: 0,
            ...(path.endsWith("/sync-lock")
              ? { failed: [{ name: "missing", reason: "Skill not found" }] }
              : {
                  source: "team/skills",
                  ref: "HEAD",
                  total: 2,
                  failed: [
                    { skillPath: "missing/SKILL.md", reason: "HTTP 404" },
                  ],
                }),
          },
        });
      const responses: Record<string, unknown> = {
        "/api/session": {
          user: { name: "Owner", email: "owner@example.test" },
        },
        "/api/account/theme": { themePreference: "system" },
        "/api/workspaces": [
          {
            id,
            name: "Workspace",
            slug: "workspace",
            roles: ["admin"],
            actions: ["workspace.setup", "workspace.view", "engineering.use"],
            capabilities: ["core"],
          },
        ],
      };
      return route.fulfill({ json: responses[path] ?? [] });
    },
  );
  await page.goto("/workspace/agents");
  await page.getByRole("tab", { name: /^Skills/ }).click();
  await page.getByRole("button", { name: "Sync lockfile" }).click();
  await expect(
    page.getByRole("link", { name: "Open the pull request" }),
  ).toHaveAttribute("href", "https://git.example.test/team/context/pulls/3");
  await expect(
    page.getByText("No workspace skills configured yet"),
  ).toBeVisible();
  await expect(page.getByText("Lockfile synced")).toHaveCount(0);
  const counts = page.getByText(
    "Proposed changes: 1 added, 0 updated, 0 unchanged, 1 failed.",
  );
  await expect(counts).toBeVisible();
  await expect(page.getByText("missing: Skill not found")).toBeVisible();
  await page
    .getByLabel("GitHub repository or skills.sh URL")
    .fill("team/skills");
  await page
    .getByRole("button", { name: "Import all skills from repo" })
    .click();
  await expect(page.getByText("missing/SKILL.md: HTTP 404")).toBeVisible();
  await expect(counts).toBeVisible();
  await expect(page.getByText("Bulk import complete")).toHaveCount(0);
  await page.reload();
  await page.getByRole("tab", { name: /^Skills/ }).click();
  await expect(page.getByRole("link", { name: "Review #3" })).toHaveAttribute(
    "href",
    "https://git.example.test/team/context/pulls/3",
  );
  await expect(page.getByText("Awaiting review")).toBeVisible();
});
