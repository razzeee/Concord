import { artifactUrl, workspaceUrl } from "./workspace-url";
import { expect, test, type Page } from "@playwright/test";
import { selectComboboxOption } from "./combobox";
import { createServer, request as forward } from "node:http";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

async function login(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Account menu" }),
  ).toBeVisible();
}

test("start an editable plan from an approved requirement and a selected design", async ({
  page,
}) => {
  const workspace = process.env.PLAN_WORKSPACE;
  test.skip(
    !workspace,
    "Requires a Delivery editor and indexed planning fixture",
  );
  await login(
    page,
    process.env.FEATURE_REVIEW_EMAIL!,
    process.env.FEATURE_REVIEW_PASSWORD!,
  );
  const root = await workspaceUrl(page, workspace!);
  const revision = process.env.IMPACT_AFTER!;
  const endpoint = `/api/workspaces/${workspace}/implementation-plans`;
  const designPath = "context/design/screens/refund-confirmation.md";
  const proposed = "context/product/requirements/proposed-refund.md";
  await page.goto(artifactUrl(root, proposed));
  await expect(
    page.getByRole("heading", { name: "Proposed refund rule" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Start implementation plan" }),
  ).toHaveCount(0);
  const denied = await page.request.post(endpoint, {
    headers: { origin: new URL(page.url()).origin },
    data: { requirementPath: proposed, designPath, baseRevision: revision },
  });
  expect(denied.status()).toBe(409);
  expect(await denied.json()).toMatchObject({
    error: { code: "approved_requirement_required" },
  });
  const approved = "context/product/requirements/refunds.md";
  const outdated = await page.request.post(endpoint, {
    headers: { origin: new URL(page.url()).origin },
    data: {
      requirementPath: approved,
      designPath,
      baseRevision: process.env.IMPACT_BEFORE,
    },
  });
  expect(outdated.status()).toBe(409);
  expect(await outdated.json()).toMatchObject({
    error: { code: "stale_base" },
  });
  await page.goto(artifactUrl(root, approved));
  await selectComboboxOption(
    page.getByLabel("Design document", { exact: true }),
    designPath,
  );
  const creating = page.waitForResponse(
    (r) => r.url().endsWith(endpoint) && r.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Start implementation plan" }).click();
  const response = await creating;
  expect(response.status()).toBe(201);
  const draft = await response.json();
  expect(draft).toMatchObject({
    status: "draft",
    baseRevision: revision,
    artifact: {
      type: "plan",
      status: "proposed",
      relationships: expect.arrayContaining([
        { type: "implements", target: "refund-limit" },
        { type: "depends-on", target: "refund-confirmation" },
      ]),
    },
  });
  await expect(page).toHaveURL(new RegExp(`/drafts/${draft.number}$`));
  await page.reload();
  const body = page.locator('textarea[name="markdown"]');
  await expect(body).toBeEditable();
  for (const passage of [
    `${approved} @ ${revision}`,
    `${designPath} @ ${revision}`,
    "The limit is $50 across all refunds on one payment.",
    "Show the remaining balance before confirmation.",
  ])
    expect(await body.inputValue()).toContain(passage);
  const code = process.env.IMPACT_CODE!;
  const plan = page.getByRole("region", { name: "Saved implementation plan" });
  await expect(plan).toContainText(
    `context/product/decisions/cumulative-limit.md @ ${revision}`,
  );
  await expect(plan).toContainText(
    `context/delivery/acceptance-evidence/refund-receipt.md @ ${revision}`,
  );
  await expect(plan).toContainText(
    "Unresolved application reference: src/refund.ts#imaginarySymbol",
  );
  await expect(plan).toContainText(
    "Test execution and acceptance outcomes are unverified.",
  );
  const risk = plan.locator("p").filter({
    hasText: "Changing remainingBalance could affect both features",
  });
  await expect(risk).toContainText("Check each workflow before rollout.");
  for (const feature of ["partial-refunds", "refund-estimate"]) {
    const path = `context/product/features/${feature}.md`;
    const link = risk.getByRole("link", {
      name: `${path} @ ${revision}`,
      exact: true,
    });
    await link.click();
    expect(new URL(page.url()).searchParams.get("revision")).toBe(revision);
    expect(new URL(page.url()).searchParams.get("path")).toBe(path);
    await expect(
      page.getByText(/app:src\/refund\.ts#remainingBalance/).first(),
    ).toBeVisible();
    await page.goBack();
  }
  const riskCode = risk.getByRole("link", {
    name: `src/refund.ts:2 · remainingBalance @ ${code}`,
    exact: true,
  });
  await riskCode.click();
  expect(new URL(page.url()).searchParams.get("revision")).toBe(code);
  await expect(page.locator("#L2")).toContainText("return paid - refunded;");
  await page.goBack();
  await followRefundCitations(page, code);
  await page
    .getByRole("button", { name: /^(Publish document|Request review)$/ })
    .click();
  await expect(
    page
      .getByRole("dialog")
      .getByRole("button", { name: /^(Publish document|Request review)$/ }),
  ).toBeEnabled();
});

async function followRefundCitations(page: Page, code: string) {
  const plan = page.getByRole("region", { name: "Saved implementation plan" });
  for (const [label, file, line, expected] of [
    [
      `src/refund.ts:2 · remainingBalance @ ${code}`,
      "src/refund.ts",
      "2",
      "export function remainingBalance(paid: number, refunded: number) { return paid - refunded; }",
    ],
    [
      `tests/refund.test.ts:1 @ ${code}`,
      "tests/refund.test.ts",
      "1",
      'test("rejects cumulative over-refunds"',
    ],
  ]) {
    await plan.getByRole("link", { name: label, exact: true }).first().click();
    const citation = new URL(page.url());
    expect(citation.searchParams.get("revision")).toBe(code);
    expect(citation.searchParams.get("path")).toBe(file);
    expect(citation.hash).toBe(`#L${line}`);
    await expect(page.locator(citation.hash)).toContainText(expected!);
    await page.goBack();
  }
}

test("a plan retains pinned implementation and tests when Design is disabled", async ({
  page,
}) => {
  const workspace = process.env.PLAN_NO_DESIGN_WORKSPACE;
  test.skip(
    !workspace,
    "Requires an approved requirement with indexed application evidence in a workspace without Design",
  );
  await login(
    page,
    process.env.FEATURE_REVIEW_EMAIL!,
    process.env.FEATURE_REVIEW_PASSWORD!,
  );
  const access = await page.request.get("/api/workspaces");
  expect(access.ok()).toBe(true);
  const { capabilities } = (await access.json()).find(
    (item: { id: string }) => item.id === workspace,
  );
  expect(capabilities).toEqual(expect.arrayContaining(["core", "delivery"]));
  expect(capabilities).not.toContain("design");
  const path = "context/product/requirements/refunds.md";
  await page.goto(artifactUrl(await workspaceUrl(page, workspace!), path));
  const start = page.getByRole("button", { name: "Start implementation plan" });
  await expect(start).toBeEnabled();
  await expect(page.getByLabel("Design document", { exact: true })).toHaveCount(
    0,
  );
  await start.click();
  await expect(page).toHaveURL(/\/drafts\/[^/]+$/);
  await page.reload();
  const plan = page.getByRole("region", { name: "Saved implementation plan" });
  await expect(plan).toContainText(`${path} @ ${process.env.IMPACT_AFTER}`);
  await expect(plan).toContainText(
    "Design evidence is unavailable because Design is disabled in this workspace.",
  );
  await expect(plan).not.toContainText(
    "Show the remaining balance before confirmation.",
  );
  await followRefundCitations(page, process.env.IMPACT_CODE!);
});

test("a stale plan preserves its citations and rejects the obsolete preview", async ({
  page,
}) => {
  const workspace = process.env.PLAN_STALE_WORKSPACE;
  const repo = process.env.PLAN_STALE_DISPOSABLE_CHECKOUT;
  test.skip(
    !workspace || !repo,
    "Requires an owner and a dedicated disposable context checkout",
  );
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo!, ...args], { encoding: "utf8" }).trim();
  const path = "context/product/requirements/refunds.md";
  const before = process.env.IMPACT_AFTER!;
  expect(git("rev-parse", "HEAD")).toBe(before);
  await login(
    page,
    process.env.FEATURE_REVIEW_EMAIL!,
    process.env.FEATURE_REVIEW_PASSWORD!,
  );
  await page.goto(artifactUrl(await workspaceUrl(page, workspace!), path));
  await selectComboboxOption(
    page.getByLabel("Design document", { exact: true }),
    "context/design/screens/refund-confirmation.md",
  );
  const created = page.waitForResponse(
    (r) =>
      r.url().endsWith("/implementation-plans") &&
      r.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Start implementation plan" }).click();
  const draft = await (await created).json();
  const draftUrl = `/api/workspaces/${workspace}/drafts/${draft.id}`;
  const checked = page.waitForResponse(
    (r) =>
      r.url().endsWith("/changes/preview") && r.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Publish document" }).click();
  const preview = await (await checked).json();
  expect(preview.errors).toEqual([]);
  const publish = page
    .getByRole("dialog")
    .getByRole("button", { name: "Publish document" });
  await expect(publish).toBeEnabled();

  const original = "The limit is $50 across all refunds on one payment.";
  const replacement = "The limit is $35 across all refunds on one payment.";
  const file = join(repo!, path);
  const contents = readFileSync(file, "utf8");
  expect(contents).toContain(original);
  writeFileSync(file, contents.replace(original, replacement));
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=test@example.test",
    "commit",
    "-m",
    "Lower approved refund limit",
    "--",
    path,
  );
  git("push", "origin", "HEAD:main");
  const after = git("rev-parse", "HEAD");
  const headers = { origin: new URL(page.url()).origin };
  const sync = await page.request.post(
    `/api/workspaces/${workspace}/repositories/context/synchronize`,
    { headers },
  );
  expect(sync.status()).toBe(202);
  await expect
    .poll(
      async () =>
        (
          await (
            await page.request.get(
              `/api/workspaces/${workspace}/artifacts?type=requirement`,
            )
          ).json()
        ).indexedRevision,
      { timeout: 60_000 },
    )
    .toBe(after);
  await page.reload();
  await expect(
    page.getByText("Context repository changed", { exact: true }),
  ).toBeVisible();
  await expect(publish).toHaveCount(0);
  const saved = await (await page.request.get(draftUrl)).json();
  expect(saved).toMatchObject({
    status: "stale",
    baseRevision: before,
    conflictRevision: after,
    artifact: draft.artifact,
  });
  const plan = page.getByRole("region", { name: "Saved implementation plan" });
  await expect(plan).toContainText(original);
  await expect(plan).not.toContainText(replacement);
  await plan
    .getByRole("link", { name: `${path} @ ${before}`, exact: true })
    .first()
    .click();
  await expect(page).toHaveURL(/context-evidence/);
  expect(new URL(page.url()).searchParams.get("revision")).toBe(before);
  await expect(
    page.getByText(original, { exact: false }).first(),
  ).toBeVisible();
  await page.goBack();
  await followRefundCitations(page, process.env.IMPACT_CODE!);
  const rejected = await page.request.post(
    `/api/workspaces/${workspace}/changes/submit`,
    {
      headers,
      data: {
        ...(await checked).request().postDataJSON(),
        publicationMode: "direct",
        contentHash: preview.contentHash,
      },
    },
  );
  expect(rejected.status()).toBe(409);
  expect(await rejected.json()).toMatchObject({
    error: { code: "stale_base" },
  });
  expect(git("ls-remote", "origin", "refs/heads/main").split(/\s/)[0]).toBe(
    after,
  );
  expect(git("ls-tree", "HEAD", "--", draft.path)).toBe("");
});

test("recover the existing plan pull request when its creation response is lost", async ({
  page,
  request,
}) => {
  const workspace = process.env.PLAN_RECOVERY_WORKSPACE;
  const remote = process.env.IMPACT_PUBLICATION_REPO_API;
  const port = Number(process.env.PLAN_RECOVERY_PROXY_PORT);
  test.skip(
    !workspace || !remote || !port,
    "Requires a dedicated protected Forgejo repository and connection via the fault listener",
  );
  test.setTimeout(180_000);
  const target = new URL(remote!);
  const listPath = `${target.pathname}/pulls`;
  const author = { authorization: `token ${process.env.IMPACT_AUTHOR_TOKEN}` };
  let creations = 0;
  let lostResponse = false;
  let reconciliations = 0;
  let restore!: () => void;
  const restored = new Promise<void>((resolve) => {
    restore = resolve;
  });
  // Only interrupt the response to a successful creation. Hold subsequent
  // lookups until both sides of the partial failure have been observed.
  const gateway = createServer(async (incoming, outgoing) => {
    const path = incoming.url!.split("?")[0];
    if (lostResponse && incoming.method === "GET" && path === listPath) {
      await restored;
      reconciliations++;
    }
    const upstream = forward(
      {
        hostname: target.hostname,
        port: target.port,
        method: incoming.method,
        path: incoming.url,
        headers: { ...incoming.headers, host: target.host },
      },
      (response) => {
        if (
          incoming.method === "POST" &&
          path === listPath &&
          response.statusCode === 201
        ) {
          creations++;
          if (!lostResponse) {
            response.resume();
            response.once("end", () => {
              lostResponse = true;
              outgoing.destroy();
            });
            return;
          }
        }
        outgoing.writeHead(response.statusCode!, response.headers);
        response.pipe(outgoing);
      },
    );
    upstream.on("error", () => outgoing.destroy());
    incoming.pipe(upstream);
  });
  await new Promise<void>((resolve, reject) =>
    gateway.once("error", reject).listen(port, "127.0.0.1", resolve),
  );
  try {
    const allPulls = async () => {
      const response = await request.get(`${remote}/pulls?state=all&limit=50`, {
        headers: author,
      });
      expect(response.ok()).toBe(true);
      return response.json();
    };
    expect(await allPulls()).toHaveLength(0);
    await login(
      page,
      process.env.IMPACT_PUBLISHER_EMAIL!,
      process.env.IMPACT_PUBLISHER_PASSWORD!,
    );
    await page.goto(
      artifactUrl(
        await workspaceUrl(page, workspace!),
        "context/product/requirements/refunds.md",
      ),
    );
    const created = page.waitForResponse(
      (r) =>
        r.url().endsWith("/implementation-plans") &&
        r.request().method() === "POST",
    );
    await page
      .getByRole("button", { name: "Start implementation plan" })
      .click();
    const draft = await (await created).json();
    const draftUrl = `/api/workspaces/${workspace}/drafts/${draft.id}`;
    await page.getByRole("button", { name: "Request review" }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Request review" })
      .click();
    await expect(
      page.getByText("Review temporarily unavailable", { exact: true }),
    ).toBeVisible({ timeout: 60_000 });
    expect(lostResponse).toBe(true);
    const partial = await (await page.request.get(draftUrl)).json();
    expect(partial).toMatchObject({
      status: "reviewing",
      review: { state: "unavailable", pullRequest: null },
    });
    const pulls = await allPulls();
    expect(pulls).toHaveLength(1);
    const [pr] = pulls;
    expect(pr.head.sha).toBe(partial.review.head.revision);
    expect(pr.body).toContain(draft.path);
    restore();
    // The real review-opening queue retries and reconciles against Forgejo.
    const link = page.getByRole("link", {
      name: `Open pull request #${pr.number} in Forgejo`,
    });
    await expect(link).toHaveAttribute("href", pr.html_url, {
      timeout: 90_000,
    });
    await page.reload();
    await expect(link).toHaveAttribute("href", pr.html_url);
    expect(
      (await (await page.request.get(draftUrl)).json()).review,
    ).toMatchObject({
      state: "open",
      pullRequest: { id: pr.id, number: pr.number, url: pr.html_url },
    });
    expect((await allPulls()).map((item: { id: number }) => item.id)).toEqual([
      pr.id,
    ]);
    expect(creations).toBe(1);
    expect(reconciliations).toBeGreaterThan(0);
    console.info("Recovered plan review", {
      draft: draft.id,
      pr: pr.number,
      head: pr.head.sha,
      creations,
      reconciliations,
    });
  } finally {
    restore();
    gateway.closeAllConnections();
    await new Promise<void>((resolve) => gateway.close(() => resolve()));
  }
});

test("publish the previewed implementation plan only after protected review and merge", async ({
  page,
  request,
}) => {
  const workspace = process.env.PLAN_PUBLICATION_WORKSPACE;
  const remote = process.env.IMPACT_PUBLICATION_REPO_API;
  test.skip(
    !workspace || !remote,
    "Requires a disposable protected repository with separate author and reviewer accounts",
  );
  test.setTimeout(180_000);
  const author = { authorization: `token ${process.env.IMPACT_AUTHOR_TOKEN}` };
  const reviewer = {
    authorization: `token ${process.env.IMPACT_REVIEWER_TOKEN}`,
  };
  const head = async () =>
    (
      await (
        await request.get(`${remote}/branches/main`, { headers: author })
      ).json()
    ).commit.id;
  const base = await head();
  await login(
    page,
    process.env.IMPACT_PUBLISHER_EMAIL!,
    process.env.IMPACT_PUBLISHER_PASSWORD!,
  );
  await page.goto(
    artifactUrl(
      await workspaceUrl(page, workspace!),
      "context/product/requirements/refunds.md",
      base,
    ),
  );
  await selectComboboxOption(
    page.getByLabel("Design document", { exact: true }),
    "context/design/screens/refund-confirmation.md",
  );
  const creating = page.waitForResponse(
    (r) =>
      r.url().endsWith("/implementation-plans") &&
      r.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Start implementation plan" }).click();
  const draft = await (await creating).json();
  expect(draft).toMatchObject({ status: "draft", baseRevision: base });
  const contents = (ref: string) =>
    request.get(`${remote}/contents/${draft.path}?ref=${ref}`, {
      headers: author,
    });
  const unchanged = async () => {
    expect(await head()).toBe(base);
    expect((await contents("main")).status()).toBe(404);
  };
  await unchanged();
  const body = page.getByLabel("Markdown body");
  await body.fill(
    `${await body.inputValue()}\n\nRun the refund suite before rollout.`,
  );
  const checked = page.waitForResponse(
    (r) =>
      r.url().endsWith("/changes/preview") && r.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Request review" }).click();
  const preview = await (await checked).json();
  expect(preview.errors).toEqual([]);
  expect(preview.diff).toContain("+Run the refund suite before rollout.");
  expect(preview.markdown).toContain(
    `src/refund.ts:2 · remainingBalance @ ${process.env.IMPACT_CODE}`,
  );
  await expect(page.getByText("Exact Git diff", { exact: true })).toBeVisible();
  await unchanged();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Request review" })
    .click();
  const link = page.getByRole("link", { name: /Open pull request #/ });
  await expect(link).toBeVisible({ timeout: 60_000 });
  const pr = `${remote}/pulls/${(await link.getAttribute("href"))!.split("/").at(-1)}`;
  const proposed = (await (await request.get(pr, { headers: author })).json())
    .head.sha;
  const matchesPreview = async (ref: string) => {
    const file = await contents(ref);
    expect(file.ok()).toBe(true);
    expect(
      Buffer.from((await file.json()).content, "base64").equals(
        Buffer.from(preview.markdown),
      ),
    ).toBe(true);
  };
  await matchesPreview(proposed);
  const merge = { Do: "merge", head_commit_id: proposed };
  expect(
    (
      await request.post(`${pr}/merge`, { headers: author, data: merge })
    ).status(),
  ).toBe(405);
  await unchanged();
  const approved = await request.post(`${pr}/reviews`, {
    headers: reviewer,
    data: {
      event: "APPROVED",
      commit_id: proposed,
      body: "Checked plan sources and rollout steps.",
    },
  });
  expect(approved.ok()).toBe(true);
  await expect(
    page.getByText("Approved, waiting for merge", { exact: true }),
  ).toBeVisible({ timeout: 60_000 });
  await unchanged();
  expect(
    (await request.post(`${pr}/merge`, { headers: author, data: merge })).ok(),
  ).toBe(true);
  await expect(
    page.getByText("Changes published", { exact: true }),
  ).toBeVisible({ timeout: 60_000 });
  const merged = await head();
  expect(merged).not.toBe(base);
  await matchesPreview("main");
  console.info("Protected plan publication", {
    draft: draft.id,
    base,
    proposed,
    merged,
  });
});
