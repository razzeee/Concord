import { expect, test } from "@playwright/test";

for (const theme of ["light", "dark"] as const)
  test(`answer and dismiss questions in the ${theme} Workbench`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: theme });
    const workspaceId = "7a2be443-babb-4f19-ad45-8d2d18713034";
    const thread = {
      id: "04fbd4a1-9fd9-46e1-a763-9199692081d7",
      number: 1,
      title: "Review tax rounding",
      createdBy: { id: "engineer", name: "Engineer", email: "eng@example.com" },
      hasClarificationSource: true,
      status: "active",
      branch: "rounding",
      baseBranch: "main",
      updatedAt: new Date().toISOString(),
    };
    const root = `/api/workspaces/${workspaceId}/workbench/threads`;
    const questions = [
      {
        id: "round",
        header: "Rounding",
        question: "Which rule?",
        options: [
          { label: "Round up" },
          { label: "Nearest", value: "nearest" },
        ],
      },
      {
        id: "apply",
        header: "Scope",
        question: "Apply to which items?",
        allowCustomAnswer: true,
        multiSelect: true,
        options: [{ label: "Food" }, { label: "Books" }],
      },
    ];
    let task = 1;
    let includeQuestion = true;
    let queuedInputs = 0;
    const view = () => ({
      busy: task < 5,
      items:
        task === 5
          ? [
              {
                id: "10",
                kind: "question",
                text: "pnpm",
                questionAnswers: [
                  {
                    prompt: "Which package manager does this project use?",
                    answer: "pnpm",
                  },
                ],
                delegation: {
                  parentProfileName: "Researcher",
                  parentNumber: 2,
                  source: `5.${"a".repeat(64)}`,
                  initiator: { name: "Engineer" },
                },
              },
            ]
          : [],
      activeTools: [],
      streamingText: "",
      queuedInputs,
      pendingQuestions:
        includeQuestion && task < 5
          ? [
              {
                taskId: String(task),
                factual: task === 4,
                createdAt: thread.updatedAt,
                questions:
                  task === 4
                    ? [
                        {
                          id: "package-manager",
                          header: "Package manager",
                          question:
                            "Which package manager does this project use?",
                          options: [{ label: "npm" }, { label: "pnpm" }],
                        },
                      ]
                    : task === 3
                      ? [
                          {
                            id: "disclosure",
                            header: "External request",
                            question:
                              "Fetch these 2 URLs together?\nhttps://docs.example.org/releases?version=5\nhttps://docs.example.org/releases/changelog.txt",
                            options: [
                              { label: "Decline", value: "deny" },
                              { label: "Allow once", value: "allow" },
                            ],
                          },
                        ]
                      : questions,
              },
            ]
          : [],
    });
    await page.addInitScript(() => {
      const NativeEventSource = window.EventSource;
      window.EventSource = class extends NativeEventSource {
        constructor(url: string | URL, init?: EventSourceInit) {
          super(url, init);
          window.addEventListener("fixture-stream-update", (event) =>
            this.dispatchEvent(
              new MessageEvent("update", {
                data: (event as CustomEvent).detail,
              }),
            ),
          );
          window.addEventListener("fixture-stream-error", () =>
            this.dispatchEvent(new Event("error")),
          );
        }
      };
    });
    const responses: unknown[] = [];
    let sendRequestId: string | undefined;
    await page.route("**/api/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === `${root}/${thread.id}/questions/${task}/respond`) {
        responses.push(route.request().postDataJSON());
        task++;
        return route.fulfill({ json: { responded: true } });
      }
      if (path.endsWith("/stream")) return route.fulfill({ status: 204 });
      if (path.endsWith("/messages")) {
        expect(route.request().postDataJSON()).toMatchObject({
          content: "Check discounts next",
          mode: "follow-up",
          requestId: expect.any(String),
        });
        const { requestId } = route.request().postDataJSON();
        if (!sendRequestId) {
          sendRequestId = requestId;
          return route.fulfill({ status: 503 });
        }
        expect(requestId).toBe(sendRequestId);
        queuedInputs++;
        return route.fulfill({
          status: 202,
          json: { submissionId: "follow-up", mode: "follow-up" },
        });
      }
      const fixtures: Record<string, unknown> = {
        "/api/account/theme": { themePreference: "system" },
        "/api/session": {
          user: {
            id: "engineer",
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
            actions: ["engineering.use"],
            capabilities: ["core"],
          },
        ],
        [`/api/workspaces/${workspaceId}/artifacts`]: { artifacts: [] },
        [`/api/workspaces/${workspaceId}/repositories`]: [],
        [`/api/workspaces/${workspaceId}/agents/models`]: [],
        [`/api/workspaces/${workspaceId}/code-reviews`]: [],
        [root]: [thread],
        [`${root}/${thread.id}`]: {
          thread,
          diff: { changedFiles: [], diff: "" },
          commands: [
            {
              id: "receipt",
              status: "waiting_for_approval",
              requestedByUserId: "engineer",
              decision: { expiresAt: null },
              review: null,
              request: {
                analysisSessionId: "session",
                command: {
                  workingDirectory: ".",
                  executable: "git",
                  arguments: ["diff"],
                },
              },
            },
          ],
          view: view(),
        },
      };
      return route.fulfill({ json: fixtures[path] ?? { sessions: [] } });
    });
    await page.goto(`/billing/workbench/${thread.number}`);
    const dock = page.getByRole("region", { name: "Pending question" });
    await expect(dock).toBeVisible();
    await expect(
      page.getByText("Awaiting answer", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText("Thinking…")).toHaveCount(0);
    await expect(
      page.locator('[data-slot="composer-approval-banner"]'),
    ).toBeVisible();
    includeQuestion = false;
    await page.reload();
    await expect(
      page.locator("header").getByText("Awaiting approval", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByPlaceholder(/Resolve this approval request/),
    ).toBeVisible();
    includeQuestion = true;
    await page.evaluate(
      (data) =>
        window.dispatchEvent(
          new CustomEvent("fixture-stream-update", { detail: data }),
        ),
      JSON.stringify(view()),
    );
    await dock.getByRole("button", { name: "Hide question" }).click();
    await expect(dock.getByRole("radio")).toHaveCount(0);
    await dock.getByRole("button", { name: "Show question" }).click();
    await page.keyboard.press("2");
    await expect(dock).toContainText("2/2");
    await dock.getByRole("checkbox", { name: /Food/ }).check();
    const custom = dock.getByRole("textbox", { name: "Custom answer" });
    const option = await dock
      .getByRole("checkbox", { name: /Books/ })
      .boundingBox();
    expect((await custom.boundingBox())!.y).toBeGreaterThan(
      option!.y + option!.height,
    );
    await custom.fill("Group ");
    await custom.press("End");
    await custom.press("2");
    await expect(
      dock.getByRole("checkbox", { name: /Books/ }),
    ).not.toBeChecked();
    await page.evaluate(() =>
      window.dispatchEvent(new Event("fixture-stream-error")),
    );
    await expect(custom).toHaveValue("Group 2");
    await dock.getByRole("button", { name: "Write a message" }).click();
    await dock.getByRole("textbox").fill("Check discounts next");
    await dock.getByRole("button", { name: "Queue", exact: true }).click();
    await expect(dock).toContainText("1 queued");
    await dock.getByRole("button", { name: "Show question" }).click();
    await expect(dock).toContainText("1 queued");
    await expect(custom).toHaveValue("Group 2");
    await custom.press("Enter");
    await expect(dock).toContainText("Which rule?");
    expect(responses).toEqual([
      {
        kind: "answered",
        answers: [
          { id: "round", values: ["nearest"] },
          { id: "apply", values: ["Food"], custom: "Group 2" },
        ],
      },
    ]);
    await dock.getByRole("button", { name: "Dismiss" }).click();
    await expect(dock).toContainText(
      "https://docs.example.org/releases?version=5",
    );
    await expect(dock.getByText(/Fetch these 2 URLs together/)).toHaveCSS(
      "white-space",
      "pre-wrap",
    );
    await expect(dock).toContainText(
      "https://docs.example.org/releases/changelog.txt",
    );
    expect(responses[1]).toEqual({ kind: "dismissed" });
    const delegate = dock.getByRole("button", {
      name: "Let parent agent answer once",
    });
    await expect(delegate).toHaveCount(0);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await dock.getByRole("radio", { name: /Allow once/ }).press("Space");
    await expect(delegate).toBeVisible();
    await delegate.press("Enter");
    await expect(dock).toHaveCount(0);
    expect(responses[3]).toEqual({ kind: "delegate" });
    await expect(
      page.getByText("Researcher answered for Engineer"),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Source in thread 2" }),
    ).toHaveAttribute("href", /workbench\/2\?message=5\./);
    expect(responses[2]).toEqual({
      kind: "answered",
      answers: [{ id: "disclosure", values: ["allow"] }],
    });
    await expect(
      page.getByPlaceholder(/Resolve this approval request/),
    ).toBeVisible();
  });
