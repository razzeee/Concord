import { expect, test } from "@playwright/test";

test("issue links stay on their original PR head and can be unlinked after a push", async ({ page }) => {
  const workspaceId = "625d32a1-88c4-4004-ba31-9fc5cfc57149";
  const source = { connectionId: "8a885382-b805-4afd-8ba0-7ff261a1dac2", sourceGeneration: 1 };
  const base = `/api/workspaces/${workspaceId}`;
  const issueUrl = "https://errors.example/acme/issues/17";
  const first = "a".repeat(40);
  let head = first;
  let linked = false;
  const issue = { ...source, id: "c77448d0-491b-4786-a3f7-236f347a579d", repository: "team/app", issueUrl, revision: first, tag: null };
  await page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === `${base}/delivery/issue-links`) {
      expect(route.request().postDataJSON()).toEqual({ ...source, issueUrl, target: { commit: first } });
      linked = true;
      return route.fulfill({ status: 201, json: issue });
    }
    if (path === `${base}/delivery/issue-links/${issue.id}` && route.request().method() === "DELETE") {
      linked = false;
      return route.fulfill({ json: { deleted: true } });
    }
    const responses: Record<string, unknown> = {
      "/api/session": { user: { name: "Engineer", email: "eng@example.com" } },
      "/api/workspaces": [{ id: workspaceId, name: "Delivery test", role: "engineer", capabilities: ["core", "delivery"], actions: ["workspace.view", "delivery.use"] }],
      [`${base}/pull-requests`]: { repositoryFullName: "team/app", repositoryUrl: "https://forge.example/team/app",
        pullRequests: [{ number: 7, title: "Handle refunds", state: "open", headRef: "refunds", baseRef: "main", body: "refunds.md", headSha: head,
          url: "https://forge.example/team/app/pulls/7", commitStatus: head === first ? "success" : "none" }],
        delivery: { source, unavailable: false, issueLinks: linked ? [issue] : [] } },
      [`${base}/artifacts`]: { artifacts: [{ path: "refunds.md", title: "Refunds" }] },
    };
    return route.fulfill({ json: responses[path] ?? [] });
  });
  await page.goto(`/workspaces/${workspaceId}/modules/delivery`);
  await expect(page.getByText("CI: Passed")).toBeVisible();
  await page.getByLabel("Sentry or GlitchTip issue URL").fill(issueUrl);
  await page.getByLabel("Full commit SHA or release tag").fill(first);
  await page.getByRole("button", { name: "Link issue", exact: true }).click();
  await expect(page.getByText("Head issue:")).toBeVisible();
  head = "b".repeat(40);
  await page.reload();
  await expect(page.getByText("CI: No status reported")).toBeVisible();
  await expect(page.getByText("Head issue:")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "errors.example/acme/issues/17" })).toHaveAttribute("href", issueUrl);
  await page.getByRole("button", { name: "Unlink" }).click();
  await expect(page.getByText("No issues linked.")).toBeVisible();
});
