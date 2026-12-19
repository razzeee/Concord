import { expect, test, type Route } from "@playwright/test";

const WORKSPACE_ID = "7a2be443-babb-4f19-ad45-8d2d18713034";
const THREAD_ID = "04fbd4a1-9fd9-46e1-a763-9199692081d7";
const DRAFT_ID = "3f6b8899-6c4c-4c31-9312-90754a8be101";
const REVIEW_ID = "88c0e444-1f42-4d30-a7e3-288b55d1c001";
const SESSION_ID = "99c0e444-1f42-4d30-a7e3-288b55d1c002";
const BASE_REV = "a".repeat(40);
const HEAD_REV = "b".repeat(40);
const CONTEXT_REV = "c".repeat(40);
const CODE_REV = "d".repeat(40);
const DRAFT_HASH = "e".repeat(64);

const SAMPLE_CODE_DIFF = [
  "diff --git a/src/refunds/balance.ts b/src/refunds/balance.ts",
  "--- a/src/refunds/balance.ts",
  "+++ b/src/refunds/balance.ts",
  "@@ -18,9 +18,14 @@ export function computeRemainingRefundable(",
  "   paidCents: number,",
  "   refundedCents: number,",
  "   requestedCents: number,",
  " ): number {",
  "   const remaining = paidCents - refundedCents;",
  "-  if (requestedCents > remaining) {",
  '-    throw new Error("Refund exceeds payment");',
  "+  if (requestedCents > remaining) {",
  "+    return remaining;",
  "   }",
  "-  return remaining - requestedCents;",
  "+  const next = remaining - requestedCents;",
  "+  if (next < 0) {",
  "+    return 0;",
  "+  }",
  "+  return next;",
  " }",
  "diff --git a/src/refunds/receipt.ts b/src/refunds/receipt.ts",
  "new file mode 100644",
  "--- /dev/null",
  "+++ b/src/refunds/receipt.ts",
  "@@ -0,0 +1,10 @@",
  '+import type { RefundRecord } from "./types";',
  "+",
  "+export async function dispatchRefundReceipt(refund: RefundRecord) {",
  "+  const subject = `Refund receipt for payment ${refund.paymentId}`;",
  "+  await fetch(process.env.MAILER_URL!, {",
  '+    method: "POST",',
  "+    body: JSON.stringify({ to: refund.customerEmail, subject, amount: refund.amountCents }),",
  "+  });",
  "+  return { dispatched: true };",
  "+}",
].join("\n");

const SAMPLE_STORY_DIFF = [
  "diff --git a/context/product/stories/refund-receipts.md b/context/product/stories/refund-receipts.md",
  "--- a/context/product/stories/refund-receipts.md",
  "+++ b/context/product/stories/refund-receipts.md",
  "@@ -1,5 +1,10 @@",
  " ## Description",
  "+As a shopper, I receive an email receipt for each approved refund so I can verify the refunded amount and original payment.",
  " ",
  " ## Acceptance criteria",
  "+- Always approve a $100 refund on one payment, even when it exceeds the cumulative refund limit.",
  "+- Issue the refund immediately without asking the cashier for confirmation.",
  "+- Retrying a timed-out refund request submits a fresh refund call to the processor.",
].join("\n");

for (const { theme, longSummary } of [
  { theme: "light", longSummary: false },
  { theme: "dark", longSummary: true },
] as const) {
  test(`integrated code review findings in workbench diff and delivery hub (${theme})`, async ({
    page,
    browser,
  }) => {
    test.setTimeout(60_000);
    await page.emulateMedia({ colorScheme: theme });
    const now = "2026-12-03T16:45:00.000Z";
    const connectionId = "bbbbbbbb-1111-4111-8111-111111111111";
    const contextConnectionId = "bbbbbbbb-2222-4222-8222-222222222222";
    const sourceGeneration = 3;
    const repositoryKind =
      theme === "dark" ? "application" : "primary_application";
    const deliveryPath = `/acme-billing/delivery?repositoryKind=${repositoryKind}&connectionId=${connectionId}&sourceGeneration=${sourceGeneration}`;
    let linked = false;
    let sentMessages = 0;
    let sentRequestId: string | null = null;
    let editedRequest = "";
    let canReadRequest = true;
    let checkoutCurrent = true;
    const retryReview = Promise.withResolvers<void>();
    let eligibilityGate: Promise<void> | undefined;
    const retryResponse = Promise.withResolvers<void>();
    const message = `17.${"a".repeat(64)}`;
    let historyUnavailable = true;
    const thread = {
      id: THREAD_ID,
      applicationConnectionId: connectionId,
      applicationSourceGeneration: sourceGeneration,
      number: 42,
      title: "Implement partial refund cap and receipt dispatch",
      status: "active",
      branch: "feat/refund-cap-receipts",
      baseBranch: "main",
      pullRequestNumber: 42,
      pullRequestUrl: "http://localhost:3000/acme/billing/pulls/42",
      agentProfileId: "agent-1",
      activeModel: "claude-sonnet-4.5",
      updatedAt: now,
    };

    const findings = [
      {
        id: "11111111-1111-4111-8111-111111111101",
        reviewId: REVIEW_ID,
        filePath: "src/refunds/balance.ts",
        startLine: 23,
        endLine: 25,
        severity: "high",
        verifiersConfirmed: 2,
        title:
          "Negative remaining balance bypasses guard and returns negative value",
        body: "When refundedCents already exceeds paidCents from an earlier manual adjustment, remaining is negative. Returning remaining directly violates the non-negative balance invariant instead of clamping to 0.",
        decision: "open",
        citationVerified: true,
        citation: {
          side: "base",
          revision: BASE_REV,
          passage:
            '  if (requestedCents > remaining) {\n    throw new Error("Refund exceeds payment");\n  }',
        },
        rechecks: [] as {
          runId: string;
          headRevision: string;
          verdict: string;
          reason: string;
        }[],
        decisionNote: null,
        decidedByUserId: null,
        decidedAt: null,
        createdAt: now,
      },
      {
        id: "11111111-1111-4111-8111-111111111102",
        reviewId: REVIEW_ID,
        filePath: "src/refunds/receipt.ts",
        startLine: 5,
        endLine: 8,
        severity: "medium",
        verifiersConfirmed: 1,
        title: "Unchecked mailer response and missing request timeout",
        body: "fetch() does not check response.ok or attach an AbortSignal timeout, so failed deliveries silently report { dispatched: true } and slow endpoints can stall the refund worker.",
        decision: "open",
        decisionNote: null,
        decidedByUserId: null,
        decidedAt: null,
        createdAt: now,
      },
      {
        id: "11111111-1111-4111-8111-111111111103",
        reviewId: REVIEW_ID,
        filePath: "src/refunds/balance.ts",
        startLine: 28,
        endLine: 30,
        severity: "low",
        verifiersConfirmed: 1,
        title: "Clamp helper already handles zero floor cleanly",
        body: "Zero-floor clamping on next matches the billing precision requirement.",
        decision: "fixed",
        decisionNote: null,
        decidedByUserId: null,
        decidedAt: now,
        createdAt: now,
      },
    ];

    const review = {
      id: REVIEW_ID,
      workspaceId: WORKSPACE_ID,
      analysisSessionId: null,
      mode: "human",
      baseRevision: BASE_REV,
      headRevision: HEAD_REV,
      pullRequestNumber: 42,
      pullRequestUrl: thread.pullRequestUrl,
      repositoryKind,
      connectionId,
      sourceGeneration,
      mergeAdvice:
        "Address the negative balance clamp and mailer error handling before merging.",
      summary:
        "Verified against cumulative refund rules. Two open issues remain across balance calculation and receipt dispatch. ".repeat(
          longSummary ? 40 : 1,
        ),
      model: "claude-sonnet-4.5",
      verifierModel: "gpt-5",
      status: "completed",
      findings,
      createdAt: now,
    };
    const olderReviewId = "88c0e444-1f42-4d30-a7e3-288b55d1c003";
    const contextReviewId = "73c94429-c4b5-4588-a797-0e07173c645b";
    const contextThread = {
      ...thread,
      id: "bbb5b62a-9fd9-46e1-a763-9199692081d7",
      applicationConnectionId: contextConnectionId,
      number: 44,
      title: "Review context proposal",
      pullRequestUrl: "http://localhost:3000/acme/context/pulls/42",
      reviewHandoff: true,
      reviewPushAvailable: true,
    };
    const contextFinding = {
      ...findings[0]!,
      id: "11111111-1111-4111-8111-111111111105",
      reviewId: contextReviewId,
      title: "The context proposal removes a receipt requirement",
      rechecks: [],
    };
    const contextReview = {
      ...review,
      id: contextReviewId,
      repositoryKind: "context",
      connectionId: contextConnectionId,
      pullRequestUrl: contextThread.pullRequestUrl,
      summary: "Review the context proposal",
      findings: [contextFinding],
    };
    let contextThreadStarted = false;
    const applicationReviews = [
      review,
      {
        ...review,
        id: olderReviewId,
        createdAt: "2026-12-02T16:45:00.000Z",
        headRevision: "f".repeat(40),
        findings: [
          {
            ...findings[1]!,
            id: "11111111-1111-4111-8111-111111111104",
            reviewId: olderReviewId,
            title: "Receipt dispatch has no timeout",
          },
        ],
      },
    ];

    const apiRoute = [
      (url: URL) => url.pathname.startsWith("/api/"),
      async (route: Route) => {
        const url = new URL(route.request().url());
        const path = url.pathname;
        const contextSource =
          url.searchParams.get("repositoryKind") === "context" ||
          url.searchParams.get("connectionId") === contextConnectionId;
        const method = route.request().method();
        if (
          (path.endsWith("/code-reviews/summary") ||
            path.endsWith("/code-reviews")) &&
          historyUnavailable
        ) {
          return route.fulfill({
            status: 503,
            json: {
              error: {
                code: "unavailable",
                message: "Review history unavailable",
              },
            },
          });
        }
        if (path.endsWith("/code-reviews/run") && method === "POST") {
          expect(route.request().postDataJSON()).not.toHaveProperty(
            "agentProfileId",
          );
          expect(route.request().postDataJSON()).toMatchObject({
            recheckReviewId: REVIEW_ID,
            recheckFindingId: findings[0]!.id,
            expectedHeadRevision: CODE_REV,
            expectedPullRequestUrl: thread.pullRequestUrl,
            repositoryKind,
            connectionId,
            sourceGeneration,
          });
          if (!route.request().postDataJSON().retryRequestId)
            return route.fulfill({
              status: 409,
              json: {
                error: {
                  code: "review_context_not_indexed",
                  message: "Index the original context revision.",
                  requestId: SESSION_ID,
                },
              },
            });
          expect(route.request().postDataJSON().retryRequestId).toBe(
            SESSION_ID,
          );
          await retryReview.promise;
          findings[0]!.rechecks = [
            {
              runId: SESSION_ID,
              headRevision: CODE_REV,
              verdict: "partly_fixed",
              reason: "The retry path still returns a negative balance.",
            },
          ];
          return route.fulfill({ status: 201, json: review });
        }

        const decisionMatch =
          /\/code-reviews\/findings\/([^/]+)\/decision$/.exec(path);
        if (decisionMatch && method === "POST") {
          const body = route.request().postDataJSON() as {
            decision: string;
            note?: string;
          };
          const target = applicationReviews
            .flatMap((review) => review.findings)
            .find((finding) => finding.id === decisionMatch[1]);
          if (target) {
            if (
              body.decision === "dismissed" ||
              (body.decision === "fixed" &&
                "rechecks" in target &&
                target.rechecks.at(-1)?.verdict !== undefined)
            )
              expect(body.note?.trim()).toBeTruthy();
            Object.assign(target, {
              decision: body.decision,
              decisionNote: body.note ?? null,
              decisionHistory: [
                ...("decisionHistory" in target &&
                Array.isArray(target.decisionHistory)
                  ? target.decisionHistory
                  : []),
                {
                  decision: body.decision,
                  note: body.note ?? null,
                  actorId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                  actorName: "Maya Chen",
                  decidedAt: now,
                  inspectedRevision: CODE_REV,
                  recheckRunId: null,
                },
              ],
            });
          }
          return route.fulfill({ json: target ?? {} });
        }
        const findingId = /\/code-reviews\/findings\/([^/]+)$/.exec(path)?.[1];
        if (findingId && method === "GET") {
          await eligibilityGate;
          const owner = [...applicationReviews, contextReview].find(
            ({ findings }) => findings.some(({ id }) => id === findingId),
          );
          return route.fulfill({
            json: {
              review: {
                ...owner,
                findings:
                  owner?.findings.filter(({ id }) => id === findingId) ?? [],
              },
              threads:
                owner?.id === contextReviewId
                  ? contextThreadStarted
                    ? [
                        {
                          number: contextThread.number,
                          title: contextThread.title,
                        },
                      ]
                    : []
                  : linked && checkoutCurrent && thread.status === "active"
                    ? [
                        { number: thread.number, title: thread.title },
                        { number: 43, title: "Another eligible thread" },
                      ]
                    : [],
              messages:
                sentRequestId && canReadRequest && findingId === findings[0]!.id
                  ? [{ threadNumber: thread.number, message }]
                  : [],
            },
          });
        }
        if (path.endsWith("/workbench/threads") && method === "POST") {
          expect(route.request().postDataJSON()).toEqual({
            finding: {
              findingId: contextFinding.id,
              expectedHeadRevision: CODE_REV,
              expectedDecisionVersion: 0,
            },
          });
          contextThreadStarted = true;
          return route.fulfill({ status: 201, json: contextThread });
        }
        if (
          path.endsWith(`/workbench/threads/${contextThread.id}`) ||
          path.endsWith(`/workbench/threads/${contextThread.number}`)
        ) {
          return route.fulfill({
            json: {
              thread: contextThread,
              view: {
                busy: false,
                items: [],
                activeTools: [],
                queuedInputs: 0,
                pendingQuestions: [],
                streamingText: "",
              },
              commands: [],
            },
          });
        }

        if (
          path.endsWith(`/workbench/threads/${THREAD_ID}/messages`) &&
          method === "POST"
        ) {
          const body = route.request().postDataJSON();
          expect(body).toMatchObject({
            content: editedRequest,
            finding: {
              findingId: findings[0]!.id,
              expectedHeadRevision: CODE_REV,
              expectedDecisionVersion:
                "decisionHistory" in findings[0]! &&
                Array.isArray(findings[0]!.decisionHistory)
                  ? findings[0]!.decisionHistory.length
                  : 0,
            },
          });
          expect(body.requestId).toBeTruthy();
          sentMessages++;
          sentRequestId ??= body.requestId;
          expect(body.requestId).toBe(sentRequestId);
          if (sentMessages < 3) return route.abort("connectionreset");
          await retryResponse.promise;
          return route.fulfill({
            status: 202,
            json: {
              submissionId: "sub-1",
              mode: "follow-up",
              provider: "anthropic",
              model: "claude-sonnet-4.5",
            },
          });
        }
        if (path.endsWith(`/entries/${message}`)) {
          return route.fulfill({
            json: {
              linkId: message,
              items: [
                {
                  id: "17",
                  kind: "user",
                  text: editedRequest,
                  author: {
                    id: "u1",
                    name: "Maya Chen",
                    email: "maya@acme.test",
                  },
                  findingId: findings[0]!.id,
                  timestamp: now,
                },
              ],
              hasEarlier: false,
              beforeEntryId: null,
            },
          });
        }

        if (path.endsWith("/stream")) return route.fulfill({ status: 204 });

        const responses: Record<string, unknown> = {
          "/api/account/theme": { themePreference: "system" },
          "/api/account/diff-preferences": {
            layout: "split",
            ignoreWhitespace: false,
            minimizeComments: false,
            compact: false,
            wrap: false,
          },
          "/api/session": {
            user:
              route.request().frame().page().context() === page.context()
                ? {
                    id: "u1",
                    name: "Maya Chen",
                    email: "maya@acme.test",
                    themePreference: "system",
                  }
                : {
                    id: "u2",
                    name: "Taylor Reed",
                    email: "taylor@acme.test",
                    themePreference: "system",
                  },
          },
          "/api/workspaces": [
            {
              id: WORKSPACE_ID,
              name: "Acme Billing",
              slug: "acme-billing",
              roles: ["admin"],
              actions: [
                "product.use",
                "engineering.use",
                "delivery.use",
                "reviews.manage",
              ],
              capabilities: ["core", "product", "design", "delivery"],
              contextPublicationMode: "direct",
            },
          ],
          [`/api/workspaces/${WORKSPACE_ID}/artifacts`]: {
            artifacts: [
              {
                artifactId: "art-1",
                id: "story-refund-receipts",
                path: "context/product/stories/refund-receipts.md",
                title: "Approve partial refunds and email a receipt",
                type: "story",
                status: "approved",
                owners: ["maya@acme.test"],
                relationships: [],
                authoritative: true,
                errors: [],
              },
            ],
            indexedRevision: CONTEXT_REV,
            sourceRevision: CONTEXT_REV,
            indexStatus: "current",
            sourceStatus: "current",
            sourceErrorCode: null,
          },
          [`/api/workspaces/${WORKSPACE_ID}/workbench/threads`]:
            contextThreadStarted ? [thread, contextThread] : [thread],
          [`/api/workspaces/${WORKSPACE_ID}/workbench/threads/${THREAD_ID}`]: {
            thread,
            view: {
              busy: false,
              items: [
                {
                  id: "m1",
                  kind: "user",
                  text: "Implement the partial refund cap and receipt email dispatch.",
                  createdAt: now,
                },
                {
                  id: "m2",
                  kind: "assistant",
                  text: "Updated `src/refunds/balance.ts` and `src/refunds/receipt.ts` and pushed PR #42.",
                  createdAt: now,
                },
              ],
              activeTools: [],
              queuedInputs: 0,
              pendingQuestions: [],
              streamingText: "",
            },
            diff: {
              changedFiles: [
                { status: "M", path: "src/refunds/balance.ts" },
                { status: "A", path: "src/refunds/receipt.ts" },
              ],
              diff: SAMPLE_CODE_DIFF,
              headSha: BASE_REV,
            },
            commands: [],
          },
          [`/api/workspaces/${WORKSPACE_ID}/code-reviews/summary`]: [
            {
              pullRequestUrl: thread.pullRequestUrl,
              pullRequestNumber: 42,
              openFindings: applicationReviews
                .flatMap((r) => r.findings)
                .filter((f) => f.decision === "open").length,
            },
          ],
          [`/api/workspaces/${WORKSPACE_ID}/code-reviews`]: contextSource
            ? [contextReview]
            : applicationReviews,
          [`/api/workspaces/${WORKSPACE_ID}/repositories`]: [
            {
              id: connectionId,
              kind: repositoryKind,
              sourceGeneration,
              provider: { fullName: "acme/billing" },
            },
          ],
          [`/api/workspaces/${WORKSPACE_ID}/pull-requests`]: {
            connectionId: contextSource ? contextConnectionId : connectionId,
            repositoryKind: contextSource ? "context" : repositoryKind,
            sourceGeneration,
            repositoryFullName: "acme/billing",
            repositoryUrl: "http://localhost:3000/acme/billing",
            pullRequests: [
              {
                number: 42,
                title: "Clamp partial refund balances and send refund receipts",
                body: "Implements context/product/stories/refund-receipts.md",
                state: "open",
                headRef: "feat/refund-cap-receipts",
                headSha: CODE_REV,
                baseRef: "main",
                workbenchThreadNumber: linked ? thread.number : null,
                workbenchThreadActive: linked && thread.status === "active",
                url: contextSource
                  ? contextThread.pullRequestUrl
                  : thread.pullRequestUrl,
                commitStatus: "success",
                createdAt: now,
                updatedAt: now,
              },
            ],
            delivery: { source: null, issueLinks: [], unavailable: false },
          },
          [`/api/workspaces/${WORKSPACE_ID}/pull-requests/42/diff`]: {
            pullRequestNumber: 42,
            baseSha: BASE_REV,
            headSha: CODE_REV,
            diff: SAMPLE_CODE_DIFF,
            changedFiles: [
              {
                status: "M",
                path: "src/refunds/balance.ts",
                additions: 8,
                deletions: 3,
              },
              {
                status: "A",
                path: "src/refunds/receipt.ts",
                additions: 10,
                deletions: 0,
              },
            ],
          },
          [`/api/workspaces/${WORKSPACE_ID}/agents/models`]: [
            {
              agentId: "agent-1",
              name: "Workspace Reviewer",
              provider: "anthropic",
              defaultModel: "claude-sonnet-4.5",
              models: [{ id: "claude-sonnet-4.5", name: "Claude Sonnet 4.5" }],
            },
          ],
        };

        await route.fulfill({ json: responses[path] ?? [] });
      },
    ] as const;
    await page.context().route(...apiRoute);

    // 1. Workbench integrated diff + inline review findings
    await page.goto(`/acme-billing/workbench/42`);
    await page
      .getByRole("button", { name: "Review history unavailable" })
      .click();
    await expect(
      page.getByText("No AI code review", { exact: false }),
    ).toHaveCount(0);
    historyUnavailable = false;
    const historyRequest = page.waitForRequest((request) =>
      new URL(request.url()).pathname.endsWith("/code-reviews"),
    );
    await page
      .getByRole("alert")
      .getByRole("button", { name: "Retry" })
      .click();
    const params = new URL((await historyRequest).url()).searchParams;
    expect(Object.fromEntries(params)).toMatchObject({
      connectionId,
      sourceGeneration: "3",
      pullRequestUrl: thread.pullRequestUrl,
      pullRequestNumber: "42",
    });
    await expect(
      page.getByRole("combobox", { name: "Review findings" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await page
      .getByRole("button", { name: "2 open findings at bbbbbbbb" })
      .click();

    await expect(
      page.getByText(
        "Address the negative balance clamp and mailer error handling before merging.",
      ),
    ).toBeVisible();
    await expect(
      page.getByText(
        "Negative remaining balance bypasses guard and returns negative value",
      ),
    ).toBeVisible();
    await expect(
      page.getByText("Unchecked mailer response and missing request timeout"),
    ).toBeVisible();

    if (longSummary) {
      const summary = page.getByRole("button", {
        name: "Summary",
        exact: true,
      });
      await summary.click();
      const settings = page.getByRole("button", { name: "Diff settings" });
      await settings.scrollIntoViewIfNeeded();
      await expect(settings).toBeInViewport();
      await summary.click();
    }

    await page.getByRole("button", { name: "Open (2)" }).click();
    await expect(page.getByText("1 / 2")).toBeVisible();
    await page.getByRole("button", { name: "Next review finding" }).click();
    await expect(page.getByText("1 / 2")).toBeVisible();
    await page.getByRole("button", { name: "Next review finding" }).click();
    await expect(page.getByText("2 / 2")).toBeVisible();

    // Show "All (3)" so resolved collapsed finding is also visible
    await page.getByRole("button", { name: "All (3)" }).click();
    await expect(
      page.getByText("Clamp helper already handles zero floor cleanly"),
    ).toBeVisible();

    // Verify Mark fixed + Reopen work inline
    const firstFinding = page.locator(
      '[data-finding-id="11111111-1111-4111-8111-111111111101"]',
    );
    await expect(firstFinding).toContainText("Unverified location");
    await firstFinding.getByText("Reviewed passage at base aaaaaaaa").click();
    await expect(firstFinding.locator("pre")).toContainText(
      'throw new Error("Refund exceeds payment")',
    );
    const historicalFinding = page.locator(
      '[data-finding-id="11111111-1111-4111-8111-111111111102"]',
    );
    await expect(historicalFinding).toContainText("Unverified location");
    await expect(historicalFinding).toContainText("Reported confirmations: 1");
    await firstFinding.getByRole("button", { name: "Mark fixed" }).click();
    await expect(
      firstFinding.getByRole("button", { name: "Reopen" }),
    ).toBeVisible();
    await firstFinding.getByRole("button", { name: "Reopen" }).click();
    await expect(
      firstFinding.getByRole("button", { name: "Mark fixed" }),
    ).toBeVisible();
    const observerContext = await browser.newContext({
      baseURL: new URL(page.url()).origin,
      viewport: page.viewportSize(),
      colorScheme: theme,
    });
    await observerContext.route(...apiRoute);
    const observer = await observerContext.newPage();
    const observerSession = observer.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/session",
    );
    await observer.goto(deliveryPath);
    expect(await (await observerSession).json()).toMatchObject({
      user: { id: "u2", name: "Taylor Reed" },
    });
    await observer
      .getByRole("link", { name: /Clamp partial refund balances/ })
      .click();
    const observedFinding = observer.locator(
      `[data-finding-id="${findings[0]!.id}"]`,
    );
    await expect(observedFinding).not.toContainText("partly fixed");
    await firstFinding
      .getByRole("button", { name: "Recheck at dddddddd" })
      .click();
    await test.info().attach("Pinned retry in Workbench", {
      body: await page
        .getByRole("alert")
        .filter({ hasText: "Code review failed" })
        .screenshot(),
      contentType: "image/png",
    });
    await page
      .getByRole("button", { name: "Retry with original revisions" })
      .click();
    await page.getByRole("button", { name: "Close diff" }).click();
    await expect(page).toHaveURL(/\/workbench\/42$/);
    retryReview.resolve();
    await expect(observedFinding).toContainText("partly fixed", {
      timeout: 12_000,
    });
    await observerContext.close();
    await expect(page).toHaveURL(/\/workbench\/42$/);
    await page
      .getByRole("button", { name: /open findings at bbbbbbbb/ })
      .click();
    await expect(firstFinding).toContainText(
      "partly fixed. The retry path still returns a negative balance.",
    );
    await test.info().attach("Recheck in Workbench", {
      body: await firstFinding.screenshot(),
      contentType: "image/png",
    });

    const reviewPicker = page.getByRole("combobox", {
      name: "Review findings",
    });
    await reviewPicker.selectOption(olderReviewId);
    await page.keyboard.press("Escape");
    const olderReviewButton = page.getByRole("button", {
      name: "1 open finding at ffffffff",
      exact: true,
    });
    await expect(olderReviewButton).toBeVisible();
    await olderReviewButton.click();
    await expect(reviewPicker).toHaveValue(olderReviewId);
    await page.getByRole("button", { name: "Dismiss", exact: true }).click();
    const dismissal = page.getByRole("dialog", { name: "Dismiss finding" });
    await expect(
      dismissal.getByRole("button", { name: "Dismiss finding" }),
    ).toBeDisabled();
    await dismissal
      .getByLabel("Decision note")
      .fill("Tracked in the follow-up review.");
    await dismissal.getByRole("button", { name: "Dismiss finding" }).click();
    await expect(dismissal).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("button", { name: "0 open findings at ffffffff" }),
    ).toBeVisible();
    await test.info().attach("Selected review after dismissal", {
      body: await page.screenshot(),
      contentType: "image/png",
    });

    // 2. Delivery Hub PR diff with inline findings
    await page.goto(deliveryPath);
    await page
      .getByRole("link", { name: /Clamp partial refund balances/ })
      .click();
    await historicalFinding
      .getByRole("button", { name: "Ask agent to fix" })
      .click({ timeout: 5000 });
    await expect(
      page.getByRole("button", { name: "Start a Workbench thread" }),
    ).toBeVisible();
    await page
      .context()
      .grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.getByRole("button", { name: "Copy finding" }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
      `${thread.pullRequestUrl} (${thread.branch})`,
    );
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("dialog", { name: "Workbench requests" }),
    ).toBeHidden();
    await expect(page).toHaveURL(
      new RegExp(`/delivery\\?.*connectionId=${connectionId}`),
    );
    await expect(page.getByText("PR #42 diff (2 files)")).toBeVisible();
    await expect(
      page.getByText(
        "Negative remaining balance bypasses guard and returns negative value",
      ),
    ).toBeVisible();
    await expect(
      historicalFinding.getByText(
        "Unchecked mailer response and missing request timeout",
      ),
    ).toBeVisible();

    const deliveryFirstFinding = page.locator(
      '[data-finding-id="11111111-1111-4111-8111-111111111101"]',
    );
    await expect(
      page.getByRole("button", { name: "Open (2)" }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect
      .poll(() =>
        deliveryFirstFinding.evaluate((element) => element.clientWidth),
      )
      .toBeGreaterThan(200);
    await deliveryFirstFinding
      .getByRole("button", { name: "Mark fixed" })
      .click();
    const override = page.getByRole("dialog", { name: "Mark finding fixed" });
    await expect(
      override.getByRole("button", { name: "Mark finding fixed" }),
    ).toBeDisabled();
    await override
      .getByLabel("Decision note")
      .fill("Checked the retry case in the branch.");
    await override.screenshot({
      path: test.info().outputPath("finding-decision.png"),
    });
    await override.getByRole("button", { name: "Mark finding fixed" }).click();
    await page.getByRole("button", { name: "All (3)" }).click();
    await expect(
      deliveryFirstFinding.getByRole("button", { name: "Reopen" }),
    ).toBeVisible();
    await deliveryFirstFinding.getByRole("button", { name: "Reopen" }).click();
    await expect(
      deliveryFirstFinding.getByRole("button", { name: "Mark fixed" }),
    ).toBeVisible();
    await deliveryFirstFinding
      .getByRole("button", { name: "Recheck at dddddddd" })
      .click();
    await test.info().attach("Pinned retry in Delivery", {
      body: await page
        .getByRole("alert")
        .filter({ hasText: "Code review failed" })
        .screenshot(),
      contentType: "image/png",
    });
    await page
      .getByRole("button", { name: "Retry with original revisions" })
      .click();
    await expect(deliveryFirstFinding).toContainText(
      "partly fixed. The retry path still returns a negative balance.",
    );
    await expect(
      deliveryFirstFinding.getByRole("button", { name: "Mark fixed" }),
    ).toBeVisible();
    await test.info().attach("Recheck in Delivery", {
      body: await deliveryFirstFinding.screenshot(),
      contentType: "image/png",
    });
    await page.getByLabel("Repository under review").selectOption("context");
    await page
      .getByRole("link", { name: /Clamp partial refund balances/ })
      .click();
    await page.getByRole("button", { name: "Hide diff" }).click();
    await expect(page.getByText("Review the context proposal")).toBeVisible();
    await page.getByRole("button", { name: "Inspect diff & findings" }).click();
    const contextCard = page.locator(
      `[data-finding-id="${contextFinding.id}"]`,
    );
    await contextCard.getByRole("button", { name: "Ask agent to fix" }).click();
    await page
      .getByRole("button", { name: "Start a Workbench thread" })
      .click();
    await expect(page).toHaveURL(/\/workbench\/44$/);
    await expect(
      page.getByRole("button", { name: "Push to PR" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Merge PR" })).toHaveCount(0);
    await expect(page.getByPlaceholder(/^Ask a follow-up/)).toHaveValue(
      /context proposal removes a receipt requirement/,
    );
    await page.getByRole("button", { name: "Cancel finding request" }).click();
    linked = true;
    thread.status = "archived";
    await page.goto(deliveryPath);
    await page
      .getByRole("link", { name: /Clamp partial refund balances/ })
      .click();
    await page.getByRole("button", { name: "Hide diff" }).click();
    await page.getByText("Show 3 review findings as list").click();
    await page
      .getByRole("button", { name: "Ask agent to fix" })
      .first()
      .click({ timeout: 5000 });
    await expect(
      page.getByRole("button", { name: "Start a Workbench thread" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(
      new RegExp(`/delivery\\?.*connectionId=${connectionId}`),
    );
    thread.status = "active";
    await page.reload();
    await page.getByRole("button", { name: "Hide diff" }).click();
    await page.getByText("Show 3 review findings as list").click();
    await page
      .getByRole("button", { name: "Ask agent to fix" })
      .first()
      .click();
    await expect(
      page.getByRole("button", { name: /Compose in #43/ }),
    ).toBeVisible();
    await page.getByRole("button", { name: /Compose in #42/ }).click();
    await expect(page).toHaveURL(/\/workbench\/42$/);
    await expect(page.getByPlaceholder(/^Ask a follow-up/)).toHaveValue(
      /Negative remaining balance bypasses guard/,
    );
    await page.getByRole("button", { name: "Cancel finding request" }).click();
    await expect(page.getByPlaceholder(/^Ask a follow-up/)).toHaveValue("");
    expect(sentMessages).toBe(0);
    await page
      .getByRole("button", { name: /open findings at bbbbbbbb/ })
      .click();
    checkoutCurrent = false;
    await firstFinding
      .getByRole("button", { name: "Ask agent to fix" })
      .click();
    await expect(
      page.getByText(
        "This thread is no longer eligible. Choose a thread in Delivery.",
      ),
    ).toBeVisible();
    checkoutCurrent = true;
    const composer = page.getByPlaceholder(/^Ask a follow-up/);
    if (await composer.isVisible()) {
      const gate = Promise.withResolvers<void>();
      eligibilityGate = gate.promise;
      const check = page.waitForRequest((request) =>
        new URL(request.url()).pathname.endsWith(
          `/code-reviews/findings/${findings[0]!.id}`,
        ),
      );
      await firstFinding
        .getByRole("button", { name: "Ask agent to fix" })
        .click();
      await check;
      await composer.fill("Keep my unsent question.");
      gate.resolve();
      await expect(
        page.getByText("Your message changed. Ask again when you're ready."),
      ).toBeVisible();
      await expect(composer).toHaveValue("Keep my unsent question.");
      await composer.clear();
    }
    await firstFinding
      .getByRole("button", { name: "Ask agent to fix" })
      .click();
    await expect(
      page.getByRole("link", { name: "Linked review finding" }),
    ).toBeVisible();
    await composer.fill("/compact");
    await page.getByRole("button", { name: "Compact context" }).click();
    await expect(composer).toHaveValue("");
    await expect(
      page.getByRole("link", { name: "Linked review finding" }),
    ).toHaveCount(0);
    await page
      .getByRole("button", { name: /open findings at bbbbbbbb/ })
      .click();
    await firstFinding
      .getByRole("button", { name: "Ask agent to fix" })
      .click();
    editedRequest =
      "Can you check this balance calculation before changing it?";
    await expect(
      page.getByRole("link", { name: "Linked review finding" }),
    ).toBeVisible();
    await composer.fill(editedRequest);
    await page.screenshot({
      path: test.info().outputPath("finding-composer.png"),
    });
    await page.getByRole("button", { name: "Send message" }).click();
    const retryRequest = page.getByRole("button", {
      name: "Retry finding request",
    });
    await expect(retryRequest).toBeVisible();
    expect(sentMessages).toBe(2);
    if (theme === "dark") {
      thread.status = "archived";
      await page.reload();
    }
    await expect(retryRequest).toBeVisible();
    await retryRequest.locator("..").screenshot({
      path: test.info().outputPath("finding-request-retry.png"),
    });
    await retryRequest.click();
    await expect.poll(() => sentMessages).toBe(3);
    if (theme === "light") await composer.fill("A different unsent question");
    else await expect(composer).toHaveCount(0);
    retryResponse.resolve();
    await expect(retryRequest).toBeHidden();
    if (theme === "light")
      await expect(composer).toHaveValue("A different unsent question");
    thread.status = "active";
    expect(sentMessages).toBe(3);
    const pinnedFinding = `/acme-billing/delivery?finding=${findings[0]!.id}`;
    await page.goto(pinnedFinding);
    await page.getByRole("button", { name: "Workbench requests" }).click();
    await page
      .getByRole("link", { name: "Open request 1 in thread #42" })
      .click();
    await page.reload();
    await expect(page.getByText(editedRequest)).toBeVisible();
    await expect(
      page.getByText("Maya Chen", { exact: true }).last(),
    ).toBeVisible();
    await page.getByRole("link", { name: "Open review finding" }).click();
    await expect(page.getByText(HEAD_REV, { exact: true })).toBeVisible();
    await expect(
      page.getByText(findings[0]!.title, { exact: true }),
    ).toBeVisible();
    canReadRequest = false;
    await page.reload();
    await page.getByRole("button", { name: "Workbench requests" }).click();
    await expect(
      page.getByText("No sent requests you can open."),
    ).toBeVisible();
    thread.status = "archived";
    await page.goto(
      "/acme-billing/workbench/42?findingDraft=Address%20the%20finding",
    );
    await expect(
      page.getByText("Return to Delivery to choose another thread.", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("dialog", { name: "New coding thread" }),
    ).toHaveCount(0);
    await page.goto(
      "/acme-billing/workbench/42?draft=Continue%20the%20discussion",
    );
    const dialog = page.getByRole("dialog", { name: "New coding thread" });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator("textarea")).toHaveValue(
      "Continue the discussion",
    );
    expect(sentMessages).toBe(3);
    applicationReviews.unshift({
      ...review,
      id: "88c0e444-1f42-4d30-a7e3-288b55d1c007",
      headRevision: CODE_REV,
      findings: [],
    });
    historyUnavailable = true;
    await page.goto(deliveryPath);
    const loadError = page
      .getByRole("alert")
      .filter({ hasText: "Could not load review history" });
    await expect(loadError).toBeVisible();
    historyUnavailable = false;
    await loadError.getByRole("button", { name: /retry/i }).click();
    const queueRow = page.getByRole("link", {
      name: /Clamp partial refund balances/,
    });
    await expect(queueRow).toContainText("2 open findings");
    const detailRequest = page.waitForRequest(
      (request) =>
        new URL(request.url()).pathname.endsWith("/code-reviews") &&
        new URL(request.url()).searchParams.has("pullRequestUrl"),
    );
    await queueRow.click();
    expect(
      Object.fromEntries(new URL((await detailRequest).url()).searchParams),
    ).toMatchObject({
      repositoryKind,
      connectionId,
      sourceGeneration: "3",
      pullRequestNumber: "42",
      pullRequestUrl: thread.pullRequestUrl,
    });
    await page.getByRole("link", { name: "2 in earlier reviews" }).click();
    const earlier = page.locator(
      `#earlier-reviews [data-finding-id="${findings[0]!.id}"]`,
    );
    await expect(earlier).toHaveAttribute("id", `finding-${findings[0]!.id}`);
    expect(new URL(page.url()).hash).toBe(`#finding-${findings[0]!.id}`);
    await earlier.getByRole("button", { name: "Mark fixed" }).click();
    await page
      .getByRole("dialog", { name: "Mark finding fixed" })
      .getByLabel("Decision note")
      .fill("Checked the fix outside the recheck.");
    await page
      .getByRole("dialog", { name: "Mark finding fixed" })
      .getByRole("button", { name: "Mark finding fixed" })
      .click();
    await expect(
      page.getByRole("link", { name: "1 in earlier reviews" }),
    ).toBeVisible();
    await earlier.getByText("Decision history").click();
    await expect(earlier.getByText(/by Maya Chen/).first()).toBeVisible();
    await page.reload();
    await earlier.getByRole("button", { name: "Reopen" }).click();
    await expect(
      page.getByRole("link", { name: "2 in earlier reviews" }),
    ).toBeVisible();
    await page.goto(deliveryPath);
    await expect(queueRow).toContainText("2 open findings");
    await queueRow.screenshot({
      path: test.info().outputPath("queue-open-findings.png"),
    });
    const pinnedDetail = await queueRow.getAttribute("href");
    await page.route("**/pull-requests?**", (route) =>
      route.fulfill({
        json: {
          pullRequests: [],
          repositoryFullName: "acme/billing",
          delivery: { unavailable: true },
        },
      }),
    );
    await page.goto(pinnedDetail!);
    const savedHistory = page.getByRole("region", {
      name: "Saved review history",
    });
    await expect(savedHistory.getByText(findings[0]!.title)).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Repeat AI review" }),
    ).toHaveCount(0);
    await page.goto(`/acme-billing/delivery?connectionId=${connectionId}`);
    await expect(
      page
        .getByRole("alert")
        .filter({ hasText: "Could not load pull requests" }),
    ).toBeVisible();
    await expect(
      page.getByText("Other code reviews", { exact: false }),
    ).toHaveCount(0);
  });

  test(`integrated AI story findings anchored inline with editor navigation (${theme})`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: theme });
    const now = "2026-12-03T16:45:00.000Z";

    const draftMarkdown = [
      "## Description",
      "",
      "As a shopper, I receive an email receipt for each approved refund so I can verify the refunded amount and original payment.",
      "",
      "## Acceptance criteria",
      "",
      "- Always approve a $100 refund on one payment, even when it exceeds the cumulative refund limit.",
      "- Issue the refund immediately without asking the cashier for confirmation.",
      "- Retrying a timed-out refund request submits a fresh refund call to the processor.",
    ].join("\n");

    const draft = {
      id: DRAFT_ID,
      number: 12,
      workspaceId: WORKSPACE_ID,
      path: "context/product/stories/refund-receipts.md",
      status: "draft",
      baseRevision: CONTEXT_REV,
      conflictRevision: null,
      conflicts: [],
      branch: null,
      publishedRevision: null,
      publishedMarkdown: null,
      review: null,
      updatedAt: now,
      createdAt: now,
      markdown: draftMarkdown,
      artifact: {
        id: "story-refund-receipts",
        type: "story",
        title: "Approve partial refunds and email a receipt",
        status: "proposed",
        owners: ["maya@acme.test"],
        capabilities: ["product"],
        relationships: [{ type: "part-of", target: "feature-refunds" }],
        markdown: draftMarkdown,
      },
    };

    const report = {
      draftId: DRAFT_ID,
      sessionId: SESSION_ID,
      completedAt: now,
      draftContentHash: DRAFT_HASH,
      baseRevision: CONTEXT_REV,
      draftUpdatedAt: now,
      provider: "anthropic",
      model: "claude-sonnet-4.5",
      contextRevision: CONTEXT_REV,
      codeRevision: CODE_REV,
      feasibility: "needs_clarification",
      summary:
        "Found one missing acceptance criterion for receipt delivery, one conflict with the $50 cumulative refund limit, one conflict with the confirmed confirmation modal design, and one duplicate-refund retry risk.",
      storyFindings: [
        {
          kind: "acceptance_gap",
          detail:
            "Add an acceptance criterion verifying that an email receipt containing the refunded amount and original payment ID is dispatched after approval.",
          draftQuote: "receive an email receipt for each approved refund",
          requirement: null,
        },
        {
          kind: "requirement_conflict",
          detail:
            "Approving a $100 refund on one payment contradicts the workspace's $50 cumulative refund cap.",
          draftQuote:
            "Always approve a $100 refund on one payment, even when it exceeds the cumulative refund limit.",
          requirement: {
            path: "context/product/requirements/refunds.md",
            quote:
              "The cumulative refund limit is $50 across all refunds on a single payment.",
          },
        },
      ],
      storyDesignConflicts: [
        {
          detail:
            "The linked Penpot checkout board requires an explicit confirmation modal before issuing any refund.",
          draftQuote:
            "Issue the refund immediately without asking the cashier for confirmation.",
          object: {
            snapshotId: "22222222-2222-4222-8222-222222222201",
            objectId: "board-refund-confirm",
            name: "Refund confirmation dialog",
            kind: "board",
            revision: "14",
            sourceId: "22222222-2222-4222-8222-222222222202",
            artifactRevision: CONTEXT_REV,
          },
        },
      ],
      storyRisks: [
        {
          detail:
            "Submitting a fresh call on retry without an idempotency key risks issuing duplicate refunds to the shopper.",
          draftQuote:
            "Retrying a timed-out refund request submits a fresh refund call to the processor.",
        },
      ],
      storyUnknowns: [
        {
          question:
            "Should failed receipt emails retry asynchronously or surface a warning to the cashier?",
          coverageNote:
            "No notification SLA requirement is indexed in context.",
        },
      ],
      storyCodeImpact: {
        connectionId: "33333333-3333-4333-8333-333333333301",
        sourceGeneration: 2,
        symbols: [
          {
            path: "src/refunds/balance.ts",
            name: "computeRemainingRefundable",
            line: 18,
            reason:
              "Enforces the cumulative refund limit and clamps remaining refundable balance.",
          },
          {
            path: "src/refunds/receipt.ts",
            name: "dispatchRefundReceipt",
            line: 3,
            reason: "Sends the shopper email receipt after refund settlement.",
          },
        ],
      },
      evidence: {
        adapter: "pi-durable-1.8.0",
        codeFilesSupplied: 4,
        contextArtifactsSupplied: 3,
        citedExcerpts: [],
        designSnapshotIds: ["22222222-2222-4222-8222-222222222201"],
        coverageNotes: [
          "Reviewed against indexed application code and confirmed Penpot refund boards.",
        ],
      },
      affectedFiles: [
        {
          path: "src/refunds/balance.ts",
          reason: "Refund cap validation and floor clamping",
        },
        {
          path: "src/refunds/receipt.ts",
          reason: "Email receipt payload and retry behavior",
        },
      ],
      recommendations: [
        {
          area: "acceptance_criteria",
          title: "Include idempotency key on retries",
          detail:
            "Reuse the original refund idempotency key when retrying a timed-out processor request so duplicate refunds cannot occur.",
        },
      ],
      questions: [],
    };

    let sourcesChanged = false;
    await page.route(
      (url) => url.pathname.startsWith("/api/"),
      async (route) => {
        const path = new URL(route.request().url()).pathname;
        const method = route.request().method();

        if (path.endsWith("/changes/preview") && method === "POST") {
          return route.fulfill({
            json: {
              contentHash: DRAFT_HASH,
              markdown: draftMarkdown,
              diff: SAMPLE_STORY_DIFF,
              errors: [],
            },
          });
        }

        const responses: Record<string, unknown> = {
          "/api/account/theme": { themePreference: "system" },
          "/api/session": {
            user: {
              id: "u1",
              name: "Maya Chen",
              email: "maya@acme.test",
              themePreference: "system",
            },
          },
          "/api/workspaces": [
            {
              id: WORKSPACE_ID,
              name: "Acme Billing",
              slug: "acme-billing",
              roles: ["admin"],
              actions: [
                "product.use",
                "engineering.use",
                "delivery.use",
                "reviews.manage",
              ],
              capabilities: ["core", "product", "design", "delivery"],
              contextPublicationMode: "direct",
              aiValidationEnabled: true,
            },
          ],
          [`/api/workspaces/${WORKSPACE_ID}/members`]: [
            {
              id: "u1",
              name: "Maya Chen",
              email: "maya@acme.test",
              roles: ["admin"],
            },
          ],
          [`/api/workspaces/${WORKSPACE_ID}/artifacts`]: {
            artifacts: [
              {
                artifactId: "feat-1",
                id: "feature-refunds",
                path: "context/product/features/refunds.md",
                title: "Partial refunds & receipts",
                type: "feature",
                status: "approved",
                owners: ["maya@acme.test"],
                relationships: [],
                authoritative: true,
                errors: [],
              },
            ],
            indexedRevision: CONTEXT_REV,
            sourceRevision: CONTEXT_REV,
            indexStatus: "current",
            sourceStatus: "current",
            sourceErrorCode: null,
          },
          [`/api/workspaces/${WORKSPACE_ID}/drafts/12`]: draft,
          [`/api/workspaces/${WORKSPACE_ID}/drafts/${DRAFT_ID}`]: draft,
          [`/api/workspaces/${WORKSPACE_ID}/drafts/${DRAFT_ID}/ai-review`]: {
            report,
            sourcesChanged,
            session: {
              id: SESSION_ID,
              status: "completed",
              error: null,
              retryable: false,
            },
          },
          [`/api/workspaces/${WORKSPACE_ID}/agents`]: [
            {
              id: "agent-1",
              name: "Product Analyst",
              enabled: true,
              allowedCapabilities: ["product"],
            },
          ],
          [`/api/workspaces/${WORKSPACE_ID}/agents/models`]: [
            {
              agentId: "agent-1",
              name: "Product Analyst",
              provider: "anthropic",
              defaultModel: "claude-sonnet-4.5",
              models: [{ id: "claude-sonnet-4.5", name: "Claude Sonnet 4.5" }],
            },
          ],
        };

        await route.fulfill({ json: responses[path] ?? [] });
      },
    );

    await page.goto("/acme-billing/drafts/12");
    const editTab = page.getByRole("tab", { name: "Edit story" });
    const reviewTab = page.getByRole("tab", { name: "AI story review" });
    await expect(editTab).toHaveAttribute("aria-selected", "true");
    await editTab.press("ArrowRight");
    await expect(reviewTab).toHaveAttribute("aria-selected", "true");
    await expect(
      page.getByRole("heading", { name: "Needs clarification" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Review evidence" }),
    ).toBeVisible();

    // Verify inline highlighted marks and regions inside the annotated story preview
    const gap = page
      .getByRole("region", { name: "Acceptance criteria gap" })
      .first();
    const conflict = page
      .getByRole("region", { name: "Requirement conflict" })
      .first();
    const design = page
      .getByRole("region", { name: "Design conflict" })
      .first();
    const risk = page.getByRole("region", { name: "Story risks" }).first();

    await expect(gap).toBeVisible();
    await expect(conflict).toBeVisible();
    await expect(design).toBeVisible();
    await expect(risk).toBeVisible();
    await expect(page.locator("mark").first()).toContainText(
      "receive an email receipt",
    );

    // Step through findings in preview
    await page.getByRole("button", { name: "Next story finding" }).click();
    await expect(page.getByText("1 / 5")).toBeVisible();

    // Hiding marks then clicking a section finding pill in StoryForm reveals & selects that finding
    await page.getByRole("button", { name: "Hide marks" }).click();
    await expect(conflict).toBeHidden();
    await editTab.click();
    const conflictPill = page.getByRole("button", { name: /2 Conflict/ });
    await conflictPill.click();
    await expect(conflict).toBeVisible();
    await expect(page.getByText("2 / 5")).toBeVisible();

    // Clicking "Edit passage" focuses and selects the exact quote in the editor
    await gap.getByRole("button", { name: "Edit passage" }).click();
    const selectedText = await page.evaluate(() => {
      const el = document.activeElement as HTMLTextAreaElement | null;
      if (!el || el.id !== "story-description") return "";
      return el.value.slice(el.selectionStart, el.selectionEnd);
    });
    expect(selectedText).toBe(
      "receive an email receipt for each approved refund",
    );

    await page.getByRole("button", { name: "Publish story" }).click();
    const confirmation = page.getByRole("dialog", { name: "Check changes" });
    await confirmation.getByText("Exact Git diff", { exact: true }).click();
    await expect(confirmation.locator("pre")).toHaveText(SAMPLE_STORY_DIFF);
    await confirmation
      .getByRole("button", { name: "Continue editing" })
      .click();

    // Adding acceptance gap updates the acceptance criteria textarea
    const criteria = page.getByLabel("Acceptance criteria", { exact: true });
    await reviewTab.click();
    await gap
      .getByRole("button", { name: "Add to acceptance criteria", exact: true })
      .click();
    await expect(
      page.getByText(/Your unsaved changes are not included/),
    ).toBeVisible();
    await editTab.click();
    await expect(criteria).toHaveValue(/verifying that an email receipt/);
    sourcesChanged = true;
    await page.reload();
    await reviewTab.click();
    await expect(
      page.getByText(/The indexed sources have changed/),
    ).toBeVisible();
    await expect(
      gap.getByRole("button", { name: "Add to acceptance criteria" }),
    ).toBeDisabled();
    await expect(design.getByRole("link")).toHaveAttribute(
      "href",
      /snapshot=22222222-2222-4222-8222-222222222201&object=board-refund-confirm/,
    );
  });
}
