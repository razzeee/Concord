import { expect, test, type Page } from "@playwright/test";

async function openDock(
  page: Page,
  privateValue = false,
  answeredElsewhere = false,
) {
  const workspaceId = "7a2be443-babb-4f19-ad45-8d2d18713034";
  const threadId = "04fbd4a1-9fd9-46e1-a763-9199692081d7";
  const sessionId = "11111111-1111-4111-8111-111111111111";
  const commandId = "22222222-2222-4222-8222-222222222222";
  const grantId = "33333333-3333-4333-8333-333333333333";
  const userId = "44444444-4444-4444-8444-444444444444";
  const digest = "a".repeat(64);
  const nowIso = new Date().toISOString();

  const thread = {
    id: threadId,
    number: 1,
    workspaceId,
    title: "Verify always allow grants",
    status: "active",
    permissionMode: "supervised",
    branch: "grants-ui",
    baseBranch: "main",
    createdBy: { id: userId, name: "Engineer", email: "eng@example.com" },
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  let commandStatus:
    | "waiting_for_approval"
    | "execution_queued"
    | "review_denied"
    | "cancelled" = "waiting_for_approval";
  let commandReview: Record<string, unknown> | null = null;
  let commandGrants: Array<{
    id: string;
    threadId: string;
    executable: string;
    commandPrefix: string[];
    commandPattern: string;
    grantedBy: { id: string; name: string; email: string };
    createdAt: string;
  }> = [];

  const approvePayloads: unknown[] = [];
  const decisions: unknown[] = [];
  const revokedGrantIds: string[] = [];

  await page.addInitScript(() => {
    const NativeEventSource = window.EventSource;
    window.EventSource = class extends NativeEventSource {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
      }
    };
  });

  const root = `/api/workspaces/${workspaceId}/workbench/threads`;
  await page.route(/^https?:\/\/[^/]+\/api\//, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (!path.startsWith("/api/")) return route.continue();

    if (path.endsWith("/stream")) return route.fulfill({ status: 204 });
    if (
      req.method() === "POST" &&
      path === `${root}/${threadId}/private-requests/${commandId}`
    ) {
      const decision = req.postDataJSON();
      decisions.push(decision);
      if (decision.action === "answer") {
        commandStatus = "execution_queued";
        commandReview = { outcome: "approved", reviewerUserId: userId };
        if (answeredElsewhere)
          return route.fulfill({
            status: 409,
            json: { error: { code: "command_already_reviewed" } },
          });
      } else {
        commandStatus =
          decision.action === "cancel" ? "cancelled" : "review_denied";
      }
      return route.fulfill({ status: 204 });
    }

    if (
      req.method() === "POST" &&
      path ===
        `/api/workspaces/${workspaceId}/analysis-sessions/${sessionId}/commands/${commandId}/approve`
    ) {
      const payload = req.postDataJSON() as Record<string, unknown>;
      approvePayloads.push(payload);
      commandStatus = "execution_queued";
      commandReview = {
        id: "55555555-5555-4555-8555-555555555555",
        commandId,
        policyDecisionId: "66666666-6666-4666-8666-666666666666",
        commandDigest: digest,
        reviewerUserId: userId,
        outcome: "approved",
        note: null,
        decidedAt: nowIso,
      };
      if (payload.alwaysAllow === true) {
        commandGrants = [
          {
            id: grantId,
            threadId,
            executable: "pnpm",
            commandPrefix: ["test"],
            commandPattern: "pnpm test",
            grantedBy: {
              id: userId,
              name: "Engineer",
              email: "eng@example.com",
            },
            createdAt: nowIso,
          },
        ];
      }
      return route.fulfill({ json: { review: commandReview } });
    }

    if (
      req.method() === "DELETE" &&
      path === `${root}/${threadId}/command-grants/${grantId}`
    ) {
      revokedGrantIds.push(grantId);
      commandGrants = [];
      return route.fulfill({ status: 204 });
    }

    const fixtures: Record<string, unknown> = {
      "/api/account/theme": { themePreference: "system" },
      "/api/session": {
        user: {
          id: userId,
          name: "Engineer",
          email: "eng@example.com",
          themePreference: "system",
        },
      },
      "/api/workspaces": [
        {
          id: workspaceId,
          slug: "billing",
          name: "Billing",
          roles: ["engineer"],
          actions: ["engineering.use", "reviews.manage"],
          capabilities: ["core"],
        },
      ],
      [`/api/workspaces/${workspaceId}/artifacts`]: { artifacts: [] },
      [`/api/workspaces/${workspaceId}/repositories`]: [],
      [`/api/workspaces/${workspaceId}/agents/models`]: [],
      [`/api/workspaces/${workspaceId}/code-reviews`]: [],
      [root]: [thread],
      [`${root}/${threadId}`]: {
        thread,
        diff: { changedFiles: [], diff: "" },
        commands: [
          {
            id: commandId,
            status: commandStatus,
            digest,
            requestedByUserId: privateValue ? "another-user" : userId,
            privateRequest: privateValue
              ? {
                  threadId,
                  requester: "Sam",
                  purpose: "Read a package",
                  canRespond: commandStatus === "waiting_for_approval",
                  canAnswer: commandStatus === "waiting_for_approval",
                  expectedDigest: digest,
                }
              : undefined,
            requestedDestination: null,
            requestedSecretName: null,
            decision: {
              expiresAt: privateValue
                ? new Date(Date.now() + 300000).toISOString()
                : null,
            },
            review: commandReview,
            request: {
              analysisSessionId: sessionId,
              command: {
                workingDirectory: ".",
                executable: "pnpm",
                arguments: ["test"],
              },
            },
          },
        ],
        commandGrants,
        view: {
          busy: false,
          items: [],
          activeTools: [],
          streamingText: "",
          queuedInputs: 0,
          pendingQuestions: [],
        },
      },
    };
    return route.fulfill({ json: fixtures[path] ?? { sessions: [] } });
  });

  await page.goto(`/billing/workbench/1`);

  const banner = page.locator('[data-slot="composer-approval-banner"]');
  await expect(banner).toBeVisible();
  return {
    banner,
    digest,
    sessionId,
    decisions,
    approvePayloads,
    revokedGrantIds,
    grantId,
  };
}

for (const colorScheme of ["light", "dark"] as const) {
  for (const outcome of ["accepted", "already answered"]) {
    test(`answer privately in the Workbench dock in ${colorScheme} mode: ${outcome}`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme });
      const retained: string[] = [];
      page.on("console", (message) => retained.push(message.text()));
      page.on("request", (request) => retained.push(request.url()));
      const { banner, decisions, digest, sessionId } = await openDock(
        page,
        true,
        outcome === "already answered",
      );
      const field = banner.getByLabel("Private value");
      await expect(field).toHaveAttribute("type", "password");
      const value = crypto.randomUUID();
      await field.fill(value);
      await banner.getByRole("button", { name: "Send once" }).click();
      await expect(banner).toHaveCount(0);
      expect(decisions).toEqual([
        { sessionId, expectedDigest: digest, action: "answer", value },
      ]);
      retained.push(await page.content());
      await page.reload();
      await expect(
        page.getByText("Private request answered", { exact: true }),
      ).toBeVisible();
      await expect(page.getByLabel("Private value")).toHaveCount(0);
      retained.push(
        await page.content(),
        JSON.stringify(await page.context().storageState({ indexedDB: true })),
        await page.evaluate(() =>
          JSON.stringify([sessionStorage, history.state]),
        ),
      );
      expect(retained.some((entry) => entry.includes(value))).toBe(false);
      expect(page.url()).not.toContain(value);
    });
  }
}

for (const action of ["decline", "cancel"]) {
  test(`${action} a private request in the Workbench dock`, async ({
    page,
  }) => {
    await page.emulateMedia({
      colorScheme: action === "decline" ? "light" : "dark",
    });
    const { banner, decisions, digest, sessionId } = await openDock(page, true);
    await expect(banner).toContainText("Sam");
    await expect(banner).toContainText("Read a package");
    await expect(banner).toContainText("pnpm");
    await expect(
      banner.getByRole("button", { name: /Approve|Always allow/ }),
    ).toHaveCount(0);
    await banner
      .getByRole("button", {
        name: action === "decline" ? "Decline request" : "Cancel command",
      })
      .click();
    await expect(banner).toHaveCount(0);
    expect(decisions).toEqual([{ sessionId, expectedDigest: digest, action }]);
    await page.reload();
    await expect(
      page.getByText(
        action === "decline" ? "Private request declined" : "Command cancelled",
        { exact: true },
      ),
    ).toBeVisible();
  });
}

test("grant always-allow and revoke thread command grants in the Workbench dock", async ({
  page,
}) => {
  const { banner, digest, approvePayloads, revokedGrantIds, grantId } =
    await openDock(page);
  const alwaysAllowButton = banner.getByRole("button", {
    name: "Always allow",
  });
  await expect(alwaysAllowButton).toBeVisible();

  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);

  await alwaysAllowButton.click();

  await expect.poll(() => approvePayloads.length).toBe(1);
  expect(approvePayloads[0]).toMatchObject({
    expectedDigest: digest,
    alwaysAllow: true,
  });

  const grantsStrip = page.locator('[data-slot="composer-command-grants"]');
  await expect(grantsStrip).toBeVisible();
  await expect(grantsStrip).toContainText("pnpm test");
  await expect(grantsStrip).toContainText("Engineer");

  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);

  await grantsStrip.getByRole("button", { name: /Revoke/ }).click();

  await expect.poll(() => revokedGrantIds).toEqual([grantId]);
  await expect(grantsStrip).toHaveCount(0);
});
