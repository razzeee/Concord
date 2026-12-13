import { expect, test } from "@playwright/test";

for (const colorScheme of ["light", "dark"] as const) {
  test(`participants disable and restore a shared tool by keyboard in ${colorScheme}`, async ({
    page,
    context,
  }) => {
    const workspaceId = "7a2be443-babb-4f19-ad45-8d2d18713034";
    const root = `/api/workspaces/${workspaceId}/workbench/threads`;
    const thread = {
      id: "04fbd4a1-9fd9-46e1-a763-9199692081d7",
      number: 1,
      title: "Review the billing changes",
      status: "active",
      branch: "billing",
      baseBranch: "main",
      permissionMode: "supervised",
      updatedAt: new Date().toISOString(),
    };
    const path = `${root}/${thread.id}`;
    const other = await context.newPage();
    let version = 0;
    let disabled = false;
    let profileDisabled = false;
    let profileVersion = 0;
    let stale = false;
    const skill = "skill:invoice-review";
    const profileId = "120bc495-044e-446b-89a8-3040d27aae93";
    let changedBy: { name: string; id: string } | null = null;
    const tool = "workspace_overview";
    for (const [tab, name] of [
      [page, "Ada"],
      [other, "Grace"],
    ] as const) {
      await tab.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await tab.addInitScript(() => {
        const NativeEventSource = window.EventSource;
        window.EventSource = class extends NativeEventSource {
          constructor(url: string | URL, init?: EventSourceInit) {
            super(url, init);
            this.addEventListener("error", (event) =>
              event.stopImmediatePropagation(),
            );
            window.addEventListener("tools-updated", () =>
              this.dispatchEvent(new MessageEvent("thread_updated")),
            );
          }
        };
      });
      await tab.route(/^https?:\/\/[^/]+\/api\//, async (route) => {
        const req = route.request();
        const url = new URL(req.url()).pathname;
        if (url.endsWith("/stream")) return route.fulfill({ status: 204 });
        if (url === `${path}/tools` && req.method() === "PATCH") {
          const change = req.postDataJSON();
          if (stale) {
            stale = false;
            profileVersion++;
            return route.fulfill({
              status: 409,
              json: { error: { message: "Settings changed" } },
            });
          }
          if (change.profileId) {
            expect(change).toEqual({
              version: profileVersion,
              profileId,
              name: skill,
              disabled: !profileDisabled,
            });
            profileDisabled = change.disabled;
            profileVersion++;
          } else {
            expect(change).toEqual({
              version,
              name: tool,
              disabled: !disabled,
            });
            disabled = change.disabled;
            changedBy = { id: name, name };
            version++;
          }
          await (tab === page ? other : page).evaluate(() =>
            window.dispatchEvent(new Event("tools-updated")),
          );
          return route.fulfill({ status: 204 });
        }
        const fixtures: Record<string, unknown> = {
          "/api/session": {
            user: {
              id: name,
              name,
              email: `${name}@example.com`,
              themePreference: "system",
            },
          },
          "/api/account/theme": { themePreference: "system" },
          "/api/workspaces": [
            {
              id: workspaceId,
              slug: "billing",
              name: "Billing",
              roles: ["engineer"],
              actions: ["workspace.view", "engineering.use"],
              capabilities: ["core"],
            },
          ],
          [root]: [thread],
          [path]: {
            thread,
            commands: [],
            view: {
              busy: false,
              items: [],
              queuedInputs: 0,
              streamingText: "",
              pendingQuestions: [],
              activeTools: [],
            },
            diff: { changedFiles: [], diff: "" },
          },
          [`${path}/tools`]: {
            version,
            changedBy,
            canEdit: true,
            profile: {
              id: profileId,
              name: "Billing reviewer",
              canEdit: name === "Ada",
              version: profileVersion,
              changedBy: profileVersion ? { id: "Ada", name: "Ada" } : null,
            },
            tools: [
              {
                name: skill,
                source: "Workspace skill",
                disabled: false,
                profileDisabled,
                reason: profileDisabled ? "Disabled by profile" : null,
              },
              {
                name: tool,
                source: "Concord",
                disabled,
                reason: disabled ? "Disabled in this thread" : null,
              },
              {
                name: "read",
                source: "Workbench",
                disabled: false,
                reason: null,
              },
              {
                name: "list_penpot_designs",
                source: "Concord",
                disabled: false,
                reason: "Design disabled",
              },
            ],
          },
        };
        return route.fulfill({ json: fixtures[url] ?? [] });
      });
      await tab.goto("/billing/workbench/1");
      await tab
        .getByRole("button", { name: "Tools", exact: true })
        .press("Enter", { timeout: 8000 });
      await expect(
        tab.getByRole("button", { name: `Disable ${tool}` }),
      ).toBeVisible();
    }
    await page.getByRole("button", { name: `Disable ${tool}` }).press("Space");
    await expect(other.getByText("Last changed by Ada")).toBeVisible();
    await expect(other.getByText("Disabled in this thread")).toBeVisible();
    await other.getByRole("button", { name: `Restore ${tool}` }).press("Enter");
    await expect(page.getByText("Last changed by Grace")).toBeVisible();
    await expect(
      page.getByRole("button", { name: `Disable ${tool}` }),
    ).toBeVisible();
    await expect(page.getByText("Disabled in this thread")).toHaveCount(0);
    await page
      .getByRole("button", { name: "Profile: Billing reviewer" })
      .press("Enter");
    await page.getByRole("button", { name: `Disable ${skill}` }).press("Space");
    await expect(other.getByText("Disabled by profile")).toBeVisible();
    await expect(
      other.getByRole("button", { name: `Restore ${skill}` }),
    ).toHaveCount(0);
    await expect(page.getByText("Last changed by Ada")).toBeVisible();
    await expect(other.getByText("Profile changed by Ada")).toBeVisible();
    stale = true;
    await page.getByRole("button", { name: `Restore ${skill}` }).press("Enter");
    await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
      "Check the latest settings",
    );
    await expect(other.getByText("Disabled by profile")).toBeVisible();
    await page.getByRole("button", { name: `Restore ${skill}` }).press("Enter");
    await expect(
      other.getByRole("button", { name: `Disable ${skill}` }),
    ).toBeVisible();
  });
}
